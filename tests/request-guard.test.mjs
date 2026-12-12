import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Compiles the guard with the existing TypeScript dependency; no runner or new packages.
const source = await readFile(new URL("../src/lib/api/request-guard.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { SingleFlight, TtlCache, createDebouncer } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("SingleFlight comparte una sola tarea por clave", async () => {
  const flight = new SingleFlight();
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const task = async () => { runs += 1; await gate; return "valor"; };
  const first = flight.run("k", task);
  const second = flight.run("k", task);
  assert.equal(runs, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), ["valor", "valor"]);
  assert.equal(flight.size, 0);
});

test("SingleFlight separa claves distintas y limpia la entrada al fallar", async () => {
  const flight = new SingleFlight();
  let runs = 0;
  await Promise.all([flight.run("a", async () => { runs += 1; }), flight.run("b", async () => { runs += 1; })]);
  assert.equal(runs, 2);
  await assert.rejects(flight.run("c", async () => { throw new Error("fallo"); }), /fallo/);
  assert.equal(flight.size, 0);
});

test("abortar una espera no cancela la tarea compartida si otro suscriptor sigue", async () => {
  const flight = new SingleFlight();
  let sharedSignal;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const task = async (signal) => { sharedSignal = signal; await gate; return "ok"; };
  const controller = new AbortController();
  const aborted = flight.run("k", task, controller.signal);
  const waiting = flight.run("k", task);
  controller.abort();
  await assert.rejects(aborted, (error) => error.code === "ABORTED");
  assert.equal(sharedSignal.aborted, false);
  release();
  assert.equal(await waiting, "ok");
});

test("abortar al último suscriptor cancela la tarea compartida y libera la clave", async () => {
  const flight = new SingleFlight();
  let sharedSignal;
  const task = (signal) => {
    sharedSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abortada"))));
  };
  const controller = new AbortController();
  const pending = flight.run("k", task, controller.signal);
  controller.abort();
  await assert.rejects(pending, (error) => error.code === "ABORTED");
  assert.equal(sharedSignal.aborted, true);
  assert.equal(flight.size, 0);
  // A remount after the abort starts a fresh task instead of joining the cancelled one.
  assert.equal(await flight.run("k", async () => "nueva"), "nueva");
});

test("TtlCache conserva valores vigentes y descarta los vencidos", () => {
  let now = 1000;
  const cache = new TtlCache(500, () => now);
  cache.set("k", { value: 1 });
  assert.deepEqual(cache.get("k"), { value: 1 });
  now = 1499;
  assert.deepEqual(cache.get("k"), { value: 1 });
  now = 1500;
  assert.equal(cache.get("k"), undefined);
  assert.equal(cache.size, 0);
});

test("TtlCache permite invalidar por clave o por completo", () => {
  const cache = new TtlCache(60_000);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.delete("a");
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("b"), 2);
  cache.clear();
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.size, 0);
});

test("createDebouncer ejecuta solo el último valor de una ráfaga", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = [];
  const debouncer = createDebouncer(300, (value) => seen.push(value));
  debouncer.schedule("a");
  t.mock.timers.tick(200);
  debouncer.schedule("b");
  t.mock.timers.tick(200);
  debouncer.schedule("c");
  assert.equal(seen.length, 0);
  t.mock.timers.tick(300);
  assert.deepEqual(seen, ["c"]);
  assert.equal(debouncer.pending, false);
});

test("createDebouncer cancela una ejecución pendiente", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = [];
  const debouncer = createDebouncer(300, (value) => seen.push(value));
  debouncer.schedule("a");
  debouncer.cancel();
  t.mock.timers.tick(300);
  assert.deepEqual(seen, []);
});
