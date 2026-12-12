import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const dataUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const transpile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
// A data: URL cannot resolve relative specifiers, so each dependency is loaded first and its import is rewritten to that module's URL.
async function loadModule(path, dependencies = {}) {
  let source = readFileSync(path, 'utf8');
  for (const [specifier, url] of Object.entries(dependencies)) source = source.split(`"${specifier}"`).join(`"${url}"`);
  const url = dataUrl(transpile(source));
  return { url, module: await import(url) };
}
const guard = await loadModule(new URL('../../src/lib/api/request-guard.ts', import.meta.url));
const { AppsScriptClient, busyRetryDelaysMs } = (await loadModule(new URL('../../src/lib/api/apps-script.ts', import.meta.url), { './request-guard': guard.url })).module;
const endpoint = 'https://script.google.com/macros/s/test-deployment/exec';

test('login mantiene token fuera de URL y logout limpia credencial', async t => {
  const requests = [];
  const token = 'a'.repeat(64);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body); requests.push({ url, body });
    if (body.action === 'auth.login') return Response.json({ ok: true, data: { token, expires_at: new Date(Date.now() + 43200000).toISOString(), user: { id: 'test-user', email: 'test@example.test', role: 'admin', active: true, version: 1 } } });
    if (body.action === 'auth.logout') return Response.json({ ok: true, data: { logged_out: true } });
    return Response.json({ ok: true, data: { id: 'test-user' } });
  });
  const client = new AppsScriptClient(endpoint);
  await client.login('test@example.test', 'test-only-password');
  await client.call('auth.me');
  assert.equal(requests.at(-1).body.token, token);
  assert.ok(requests.every(request => request.url === endpoint));
  await client.logout();
  await assert.rejects(client.call('auth.me'), error => error.code === 'UNAUTHENTICATED');
});

test('un error de autorización borra sesión y el cliente no envía solicitudes posteriores', async t => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    count++;
    if (count === 1) return Response.json({ ok: true, data: { token: 'b'.repeat(64), expires_at: new Date(Date.now() + 43200000).toISOString(), user: { role: 'admin' } } });
    return Response.json({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  });
  const client = new AppsScriptClient(endpoint);
  await client.login('test@example.test', 'test-only-password');
  await assert.rejects(client.call('auth.me'), error => error.code === 'UNAUTHENTICATED');
  await assert.rejects(client.call('dashboard.get'), error => error.code === 'UNAUTHENTICATED');
  assert.equal(count, 2);
});

const token = 'c'.repeat(64);
const user = { id: 'test-user', email: 'test@example.test', role: 'admin', active: true, version: 1 };
const loginReply = () => Response.json({ ok: true, data: { token, expires_at: new Date(Date.now() + 43200000).toISOString(), user } });
const busy = () => Response.json({ ok: false, error: { code: 'BUSY_RETRY' } });

/** Sign in with a fast retry policy; `answer` decides the response to every later request. */
async function signedIn(t, answer) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    if (body.action === 'auth.login') return loginReply();
    return answer(body, requests.filter(request => request.body.action !== 'auth.login').length);
  });
  const client = new AppsScriptClient(endpoint, [0, 0]);
  await client.login('test@example.test', 'test-only-password');
  return { client, requests };
}
const callsOf = (requests, action) => requests.filter(request => request.body.action === action);

test('la política de reintentos por defecto es acotada, creciente y termina en 1,5 s', () => {
  assert.ok(busyRetryDelaysMs.length >= 2 && busyRetryDelaysMs.length <= 3);
  assert.deepEqual([...busyRetryDelaysMs], [...busyRetryDelaysMs].sort((a, b) => a - b));
  assert.equal(busyRetryDelaysMs[0], 300);
  assert.equal(Math.max(...busyRetryDelaysMs), 1500);
});

test('reintenta BUSY_RETRY en una escritura reutilizando el mismo request_id', async t => {
  const { client, requests } = await signedIn(t, (_body, attempt) =>
    attempt < 3 ? busy() : Response.json({ ok: true, data: { updated: true } }));
  const requestId = '7f3f0f8a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  assert.deepEqual(await client.call('repairs.update', { id: 'rep-1' }, requestId), { updated: true });
  const writes = callsOf(requests, 'repairs.update');
  assert.equal(writes.length, 3);
  assert.ok(writes.every(({ body }) => body.request_id === requestId));
});

test('reintenta BUSY_RETRY en una lectura hasta obtener la respuesta', async t => {
  const { client, requests } = await signedIn(t, (_body, attempt) =>
    attempt === 1 ? busy() : Response.json({ ok: true, data: { items: [] } }));
  assert.deepEqual(await client.call('repairs.list'), { items: [] });
  assert.equal(callsOf(requests, 'repairs.list').length, 2);
});

test('reintenta BUSY_RETRY al iniciar sesión sin duplicar credenciales', async t => {
  let logins = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.action !== 'auth.login') return Response.json({ ok: true, data: {} });
    logins++;
    return logins === 1 ? busy() : loginReply();
  });
  const client = new AppsScriptClient(endpoint, [0]);
  await client.login('test@example.test', 'test-only-password');
  assert.equal(logins, 2);
});

test('deja de reintentar tras el límite acotado y expone BUSY_RETRY', async t => {
  const { client, requests } = await signedIn(t, busy);
  await assert.rejects(client.call('dashboard.get'), error => error.code === 'BUSY_RETRY');
  assert.equal(callsOf(requests, 'dashboard.get').length, 3);
});

test('no reintenta errores distintos de BUSY_RETRY', async t => {
  const { client, requests } = await signedIn(t, () => Response.json({ ok: false, error: { code: 'FORBIDDEN' } }));
  await assert.rejects(client.call('repairs.delete', { id: 'rep-1' }), error => error.code === 'FORBIDDEN');
  assert.equal(callsOf(requests, 'repairs.delete').length, 1);
});
