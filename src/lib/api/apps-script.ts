import { SingleFlight, TtlCache } from "./request-guard";

/** Adaptador preparado para un despliegue /exec validado. Credenciales solo en memoria. */
export class ApiError extends Error {
  constructor(public readonly code: string, public readonly requestId?: string) { super(code); }
}
type ResponseEnvelope<T> = { ok: true; data: T } | { ok: false; error: { code: string } };
export interface AuthenticatedUser { id: string; email: string; role: "admin" | "technician"; active: boolean; version: number }

/** Only the deployed web app URL is accepted; a /dev URL or any other origin is rejected. */
export function isAppsScriptEndpoint(value: string): boolean {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(value);
}

/**
 * Bounded exponential backoff for BUSY_RETRY: 300 ms, 900 ms, then a 1.5 s cap.
 * BUSY_RETRY means the backend lock rejected the request before any effect, so
 * retrying is safe; the client keeps the same request_id for write deduplication.
 */
export const busyRetryDelaysMs: readonly number[] = [300, 900, 1500];

/**
 * Read-only actions. Identical calls in flight are shared and their result is
 * cached briefly; a write clears the cache. The backend still authorizes each
 * call, and a role change revalidates on the server.
 */
export const readActions: ReadonlySet<string> = new Set([
  "auth.me", "clients.search", "clients.list", "repairs.list", "repairs.get",
  "repairs.cancellation", "diagnoses.list", "images.list", "dashboard.get",
  "activity.list", "users.list", "technicians.list", "settings.list",
]);

/** Short enough to stay fresh after another operator's change, long enough to absorb bursts. */
export const readCacheTtlMs = 15_000;

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export class AppsScriptClient {
  private session: { token: string; expires_at: string } | null = null;
  private readonly reads = new SingleFlight();
  private readonly writes = new SingleFlight();
  private readonly cache: TtlCache;
  constructor(private readonly endpoint: string, private readonly retryDelaysMs: readonly number[] = busyRetryDelaysMs, now: () => number = Date.now) {
    if (!isAppsScriptEndpoint(endpoint)) throw new ApiError("INVALID_ENDPOINT");
    this.cache = new TtlCache(readCacheTtlMs, now);
  }
  /** Epoch milliseconds of the fixed 12-hour session, or null when signed out. */
  get expiresAt(): number | null {
    return this.session ? Date.parse(this.session.expires_at) : null;
  }
  private async send<T>(body: unknown, requestId?: string, signal?: AbortSignal): Promise<T> {
    // Serialize once: a retried write resends the identical request_id, so the backend deduplicates it.
    const payload = JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new ApiError("ABORTED", requestId);
      try {
        return await this.sendOnce<T>(payload, requestId, signal);
      } catch (error) {
        // Only BUSY_RETRY is retried: the lock rejected the request before applying anything.
        const retryable = error instanceof ApiError && error.code === "BUSY_RETRY" && attempt < this.retryDelaysMs.length;
        if (!retryable) throw error;
        await sleep(this.retryDelaysMs[attempt]);
      }
    }
  }
  private async sendOnce<T>(payload: string, requestId?: string, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(this.endpoint, {
        method: "POST", mode: "cors", credentials: "omit", redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: payload, signal: controller.signal,
      });
      if (!response.ok) throw new ApiError("HTTP_ERROR", requestId);
      const result: ResponseEnvelope<T> = await response.json();
      if (result?.ok === false && typeof result.error?.code === "string") throw new ApiError(result.error.code, requestId);
      if (result?.ok !== true || !("data" in result)) throw new ApiError("INVALID_RESPONSE", requestId);
      return result.data;
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === "UNAUTHENTICATED") this.session = null;
        throw error;
      }
      // The caller abandoned the request: not a transport failure.
      if (signal?.aborted) throw new ApiError("ABORTED", requestId);
      // Una escritura puede haberse aplicado aunque la respuesta se pierda. Reusar requestId.
      throw new ApiError("TRANSPORT_ERROR", requestId);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
  }
  async login(email: string, password: string): Promise<AuthenticatedUser> {
    this.session = null;
    this.cache.clear();
    const result = await this.send<{ token: string; expires_at: string; user: AuthenticatedUser }>({ action: "auth.login", data: { email, password } });
    if (!/^[a-f0-9]{64}$/.test(result.token) || !Number.isFinite(Date.parse(result.expires_at)) || !["admin", "technician"].includes(result.user?.role)) throw new ApiError("INVALID_RESPONSE");
    this.session = { token: result.token, expires_at: result.expires_at };
    return result.user;
  }
  async call<T>(action: string, data: Record<string, unknown> = {}, requestId?: string, signal?: AbortSignal): Promise<T> {
    if (!this.session || Date.now() >= Date.parse(this.session.expires_at)) {
      this.session = null; throw new ApiError("UNAUTHENTICATED");
    }
    const id = requestId ?? crypto.randomUUID();
    if (readActions.has(action)) return this.read<T>(action, data, id, signal);
    return this.write<T>(action, data, id, signal);
  }
  /** Drop cached reads after an explicit reload or a stale-version conflict. */
  invalidateCache(): void {
    this.cache.clear();
  }
  /** Share and briefly cache a read; callers may abandon their wait without cancelling it for others. */
  private async read<T>(action: string, data: Record<string, unknown>, requestId: string, signal?: AbortSignal): Promise<T> {
    const key = `${action}:${JSON.stringify(data)}`;
    const cached = this.cache.get<T>(key);
    if (cached !== undefined) return cached;
    const token = this.session?.token;
    const value = await this.reads.run(key, (flightSignal) =>
      this.send<T>({ action, data, token, request_id: requestId }, requestId, flightSignal), signal);
    this.cache.set(key, value);
    return value;
  }
  /** Share retries of the same write id and invalidate cached reads once it succeeds. */
  private async write<T>(action: string, data: Record<string, unknown>, requestId: string, signal?: AbortSignal): Promise<T> {
    const token = this.session?.token;
    const value = await this.writes.run(`${action}:${requestId}`, (flightSignal) =>
      this.send<T>({ action, data, token, request_id: requestId }, requestId, flightSignal), signal);
    this.cache.clear();
    return value;
  }
  async logout(): Promise<void> {
    try { if (this.session) await this.call("auth.logout"); } finally { this.session = null; this.cache.clear(); }
  }
}
