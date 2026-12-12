/**
 * Client-side request guards for the Apps Script adapter. They reduce the
 * number of simultaneous executions (Apps Script runs roughly 30 at once and
 * has a daily quota): identical work is shared, recent reads are cached and
 * abandoned callers stop waiting. The backend still authorizes every call.
 */

export interface AbortedError extends Error {
  code: "ABORTED";
}

/** A caller-initiated abort: expected when a view unmounts, never shown as a failure. */
export function abortedError(): AbortedError {
  return Object.assign(new Error("ABORTED"), { code: "ABORTED" as const });
}

interface Flight {
  key: string;
  promise: Promise<unknown>;
  controller: AbortController;
  subscribers: number;
}

/**
 * Share one in-flight task per key. Concurrent callers await the same
 * promise; a caller that passes a signal only cancels its own wait, and the
 * shared task is aborted when every subscriber has aborted. The task receives
 * the shared signal so a fetch can stop when nobody is waiting anymore.
 */
export class SingleFlight {
  private readonly flights = new Map<string, Flight>();

  get size(): number {
    return this.flights.size;
  }

  run<T>(key: string, task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const created: Flight = { key, promise: task(controller.signal), controller, subscribers: 0 };
      created.promise.then(
        () => this.releaseKey(key, created),
        () => this.releaseKey(key, created),
      );
      this.flights.set(key, created);
      flight = created;
    }
    flight.subscribers += 1;
    return this.wait<T>(flight, signal);
  }

  private releaseKey(key: string, flight: Flight): void {
    if (this.flights.get(key) === flight) this.flights.delete(key);
  }

  private wait<T>(flight: Flight, signal?: AbortSignal): Promise<T> {
    if (!signal) return flight.promise as Promise<T>;
    if (signal.aborted) {
      this.release(flight);
      return Promise.reject(abortedError());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        cleanup();
        this.release(flight);
        reject(abortedError());
      };
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      (flight.promise as Promise<T>).then(
        (value) => { cleanup(); resolve(value); },
        (error: unknown) => { cleanup(); reject(error); },
      );
    });
  }

  private release(flight: Flight): void {
    flight.subscribers -= 1;
    if (flight.subscribers > 0) return;
    // Nobody waits anymore: free the key before aborting so a remount starts fresh.
    if (this.flights.get(flight.key) === flight) this.flights.delete(flight.key);
    flight.controller.abort();
  }
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

/** Small in-memory cache with a fixed time-to-live; expired entries are dropped on read. */
export class TtlCache {
  private readonly entries = new Map<string, CacheEntry>();
  constructor(private readonly ttlMs: number, private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T): void {
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface Debouncer<T> {
  schedule(value: T): void;
  cancel(): void;
  readonly pending: boolean;
}

/** Trailing-edge debounce: only the last value of a burst reaches `run`. */
export function createDebouncer<T>(delayMs: number, run: (value: T) => void): Debouncer<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule(value: T) {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; run(value); }, delayMs);
    },
    cancel() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
    },
    get pending() {
      return timer !== null;
    },
  };
}
