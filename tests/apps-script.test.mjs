import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Compiles the adapter with the existing TypeScript dependency; no runner or new packages.
function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
function dataUrl(code) {
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}
async function loadModule(path, aliases = {}) {
  let source = await readFile(path, "utf8");
  for (const [specifier, url] of Object.entries(aliases)) source = source.split(`"${specifier}"`).join(`"${url}"`);
  const url = dataUrl(transpile(source));
  return { url, module: await import(url) };
}
const guard = await loadModule(new URL("../src/lib/api/request-guard.ts", import.meta.url));
const { ApiError, AppsScriptClient, isAppsScriptEndpoint, readCacheTtlMs } = (await loadModule(new URL("../src/lib/api/apps-script.ts", import.meta.url), { "./request-guard": guard.url })).module;

const ENDPOINT = "https://script.google.com/macros/s/AbC-123_x/exec";
const TOKEN = "a".repeat(64);
const FUTURE = new Date(Date.now() + 3600_000).toISOString();
const USER = { id: "user-1", email: "admin@example.invalid", role: "admin", active: true, version: 1 };
const reply = (body) => ({ ok: true, json: async () => body });

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}
const rejectsWith = (promise, code) => assert.rejects(promise, (error) => error instanceof ApiError && error.code === code);

test("rechaza una dirección que no sea la URL /exec de Apps Script", () => {
  assert.throws(() => new AppsScriptClient("https://example.invalid/"), (error) => error instanceof ApiError && error.code === "INVALID_ENDPOINT");
});

test("isAppsScriptEndpoint acepta solo la implementación web /exec", () => {
  assert.equal(isAppsScriptEndpoint(ENDPOINT), true);
  for (const value of [
    "", "https://example.invalid/",
    "https://script.google.com/macros/s/AbC-123_x/dev",
    "http://script.google.com/macros/s/AbC-123_x/exec",
    "https://script.google.com/macros/s/AbC-123_x/exec/",
  ]) assert.equal(isAppsScriptEndpoint(value), false, value);
});

test("expone el vencimiento de la sesión y lo elimina al cerrar sesión", async () => {
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    return reply({ ok: true, data: {} });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    assert.equal(client.expiresAt, null);
    await client.login("a@b.c", "secreto123");
    assert.equal(client.expiresAt, Date.parse(FUTURE));
    await client.logout();
    assert.equal(client.expiresAt, null);
  });
});

test("un fallo de red se convierte en TRANSPORT_ERROR", async () => {
  await withFetch(async () => { throw new TypeError("offline"); }, async () => {
    await rejectsWith(new AppsScriptClient(ENDPOINT).login("a@b.c", "secreto123"), "TRANSPORT_ERROR");
  });
});

test("una respuesta HTTP no exitosa se informa como HTTP_ERROR", async () => {
  await withFetch(async () => ({ ok: false, json: async () => ({}) }), async () => {
    await rejectsWith(new AppsScriptClient(ENDPOINT).login("a@b.c", "secreto123"), "HTTP_ERROR");
  });
});

test("un JSON ilegible se informa como TRANSPORT_ERROR", async () => {
  await withFetch(async () => ({ ok: true, json: async () => { throw new SyntaxError("bad json"); } }), async () => {
    await rejectsWith(new AppsScriptClient(ENDPOINT).login("a@b.c", "secreto123"), "TRANSPORT_ERROR");
  });
});

test("conserva el código de error de negocio del backend", async () => {
  await withFetch(async () => reply({ ok: false, error: { code: "FORBIDDEN" } }), async () => {
    await rejectsWith(new AppsScriptClient(ENDPOINT).login("a@b.c", "secreto123"), "FORBIDDEN");
  });
});

test("un sobre sin forma válida se rechaza como INVALID_RESPONSE", async () => {
  for (const body of [{}, { ok: true }, { ok: false }, { ok: false, error: {} }]) {
    await withFetch(async () => reply(body), async () => {
      await rejectsWith(new AppsScriptClient(ENDPOINT).login("a@b.c", "secreto123"), "INVALID_RESPONSE");
    });
  }
});

test("login valida la respuesta y envía el token y un request_id en las llamadas", async () => {
  const bodies = [];
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    return reply({ ok: true, data: { total: 0 } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    const user = await client.login("admin@example.invalid", "secreto123");
    assert.equal(user.role, "admin");
    assert.deepEqual(await client.call("dashboard.get"), { total: 0 });
    const call = bodies[1];
    assert.equal(call.token, TOKEN);
    assert.equal(call.action, "dashboard.get");
    assert.match(call.request_id, /^[0-9a-f-]{36}$/);
  });
});

test("login rechaza tokens o vencimientos inválidos y no deja sesión", async () => {
  for (const data of [
    { token: "corto", expires_at: FUTURE, user: USER },
    { token: TOKEN, expires_at: "no-es-fecha", user: USER },
    { token: TOKEN, expires_at: FUTURE, user: { ...USER, role: "otro" } },
  ]) {
    await withFetch(async () => reply({ ok: true, data }), async () => {
      const client = new AppsScriptClient(ENDPOINT);
      await rejectsWith(client.login("a@b.c", "secreto123"), "INVALID_RESPONSE");
      await rejectsWith(client.call("dashboard.get"), "UNAUTHENTICATED");
    });
  }
});

test("una sesión vencida se rechaza sin consultar la red", async () => {
  let calls = 0;
  await withFetch(async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: new Date(Date.now() - 1000).toISOString(), user: USER } });
    return reply({ ok: true, data: {} });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    const before = calls;
    await rejectsWith(client.call("dashboard.get"), "UNAUTHENTICATED");
    assert.equal(calls, before);
  });
});

test("UNAUTHENTICATED elimina el token local y las llamadas siguientes no usan la red", async () => {
  let calls = 0;
  await withFetch(async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    return reply({ ok: false, error: { code: "UNAUTHENTICATED" } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await rejectsWith(client.call("dashboard.get"), "UNAUTHENTICATED");
    const before = calls;
    await rejectsWith(client.call("dashboard.get"), "UNAUTHENTICATED");
    assert.equal(calls, before);
  });
});

test("logout elimina la credencial local aunque falle la revocación", async () => {
  let loggedIn = false;
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") { loggedIn = true; return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } }); }
    if (loggedIn && body.action === "auth.logout") throw new TypeError("offline");
    return reply({ ok: true, data: {} });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await assert.rejects(client.logout(), (error) => error instanceof ApiError && error.code === "TRANSPORT_ERROR");
    await rejectsWith(client.call("dashboard.get"), "UNAUTHENTICATED");
  });
});

test("images.list envía el id de la reparación y conserva el error de negocio", async () => {
  const bodies = [];
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    if (body.action === "images.list") return reply({ ok: false, error: { code: "FORBIDDEN" } });
    return reply({ ok: true, data: {} });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await rejectsWith(client.call("images.list", { id: "rep-1" }), "FORBIDDEN");
    assert.deepEqual(bodies.at(-1).data, { id: "rep-1" });
    // Un error de negocio no invalida la sesión local.
    await client.call("dashboard.get");
  });
});

test("images.upload reenvía solo la imagen y conserva IMAGE_UPLOAD_FAILED", async () => {
  const bodies = [];
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    return reply({ ok: false, error: { code: "IMAGE_UPLOAD_FAILED" } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    const requestId = "7f3f0f8a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
    await rejectsWith(client.call("images.upload", { repair_id: "rep-1", version: 2, image: "iVBORw0KGgo=" }, requestId), "IMAGE_UPLOAD_FAILED");
    const sent = bodies.at(-1);
    assert.deepEqual(Object.keys(sent).sort(), ["action", "data", "request_id", "token"]);
    assert.deepEqual(sent.data, { repair_id: "rep-1", version: 2, image: "iVBORw0KGgo=" });
    assert.equal(sent.request_id, requestId);
  });
});

test("UNAUTHENTICATED en images.upload elimina la credencial local", async () => {
  let calls = 0;
  await withFetch(async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    return reply({ ok: false, error: { code: "UNAUTHENTICATED" } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await rejectsWith(client.call("images.upload", { repair_id: "rep-1", version: 1, image: "iVBORw0KGgo=" }), "UNAUTHENTICATED");
    const before = calls;
    await rejectsWith(client.call("images.list", { id: "rep-1" }), "UNAUTHENTICATED");
    assert.equal(calls, before);
  });
});

test("images.delete envía la referencia y la versión vigentes y conserva NOT_FOUND", async () => {
  const bodies = [];
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    if (body.action === "images.delete") return reply({ ok: false, error: { code: "NOT_FOUND" } });
    return reply({ ok: true, data: {} });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await rejectsWith(client.call("images.delete", { repair_id: "rep-1", image_id: "user-1:req-1", version: 4 }), "NOT_FOUND");
    assert.deepEqual(bodies.at(-1).data, { repair_id: "rep-1", image_id: "user-1:req-1", version: 4 });
  });
});

test("la caché de lecturas dura entre 10 y 30 segundos", () => {
  assert.ok(readCacheTtlMs >= 10_000 && readCacheTtlMs <= 30_000, String(readCacheTtlMs));
});

test("dos lecturas idénticas en vuelo comparten una sola petición", async () => {
  let fetches = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    fetches++;
    await gate;
    return reply({ ok: true, data: { total: 1 } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    const first = client.call("dashboard.get");
    const second = client.call("dashboard.get");
    release();
    assert.deepEqual(await Promise.all([first, second]), [{ total: 1 }, { total: 1 }]);
    assert.equal(fetches, 1);
  });
});

test("una lectura repetida usa la caché breve y una escritura la invalida", async () => {
  let reads = 0;
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    if (body.action === "dashboard.get") { reads++; return reply({ ok: true, data: { total: reads } }); }
    return reply({ ok: true, data: { id: "rep-1", status: "received", version: 2 } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    assert.deepEqual(await client.call("dashboard.get"), { total: 1 });
    assert.deepEqual(await client.call("dashboard.get"), { total: 1 });
    assert.equal(reads, 1);
    await client.call("repairs.update", { id: "rep-1", version: 1, device: "x" });
    assert.deepEqual(await client.call("dashboard.get"), { total: 2 });
    assert.equal(reads, 2);
  });
});

test("la caché de lecturas vence con el tiempo y no repite la consulta vencida", async () => {  let now = 0;
  let reads = 0;
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    reads++;
    return reply({ ok: true, data: { total: reads } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT, undefined, () => now);
    await client.login("a@b.c", "secreto123");
    await client.call("dashboard.get");
    now = readCacheTtlMs - 1;
    await client.call("dashboard.get");
    assert.equal(reads, 1);
    now = readCacheTtlMs;
    await client.call("dashboard.get");
    assert.equal(reads, 2);
  });
});

test("invalidateCache descarta la caché para una recarga explícita", async () => {
  let reads = 0;
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    reads++;
    return reply({ ok: true, data: { total: reads } });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    await client.call("dashboard.get");
    client.invalidateCache();
    await client.call("dashboard.get");
    assert.equal(reads, 2);
  });
});

test("abortar la única espera de una lectura cancela la petición de red", async () => {
  let fetches = 0;
  let sawAbort = false;
  await withFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "auth.login") return reply({ ok: true, data: { token: TOKEN, expires_at: FUTURE, user: USER } });
    fetches++;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => { sawAbort = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
    });
  }, async () => {
    const client = new AppsScriptClient(ENDPOINT);
    await client.login("a@b.c", "secreto123");
    const controller = new AbortController();
    const pending = client.call("dashboard.get", {}, undefined, controller.signal);
    controller.abort();
    await assert.rejects(pending, (error) => error.code === "ABORTED");
    assert.equal(sawAbort, true);
    assert.equal(fetches, 1);
  });
});
