import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// The endpoint is build configuration only; set it before the module reads process.env.
const ENDPOINT = "https://script.google.com/macros/s/AbC-123_x/exec";
process.env.NEXT_PUBLIC_APPS_SCRIPT_URL = ` ${ENDPOINT} `;

function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const dataUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

const guardSource = await readFile(new URL("../src/lib/api/request-guard.ts", import.meta.url), "utf8");
const guardUrl = dataUrl(transpile(guardSource));
const adapterSource = (await readFile(new URL("../src/lib/api/apps-script.ts", import.meta.url), "utf8"))
  .split('"./request-guard"').join(`"${guardUrl}"`);
const adapterUrl = dataUrl(transpile(adapterSource));
const source = (await readFile(new URL("../src/lib/api/session.ts", import.meta.url), "utf8"))
  .split('"./apps-script"').join(`"${adapterUrl}"`);
const session = await import(dataUrl(transpile(source)));

const USER = { id: "user-1", email: "admin@example.invalid", role: "admin", active: true, version: 1 };
const fakeClient = { expiresAt: 0, logout: async () => {} };

test("la dirección sale solo de la configuración de compilación y se recorta", () => {
  assert.equal(session.getEndpoint(), ENDPOINT);
  assert.equal(session.hasEndpoint(), true);
  assert.equal(session.getUser(), null);
  assert.equal(session.getExpiresAt(), null);
  assert.equal(session.isSessionExpired(), false);
  assert.ok(session.getClient());
});

test("signIn conserva identidad y vencimiento; signOut limpia todo y cambia el cliente", () => {
  const expiry = Date.now() + 1000;
  session.signIn(fakeClient, USER, expiry);
  assert.equal(session.getUser(), USER);
  assert.equal(session.getExpiresAt(), expiry);
  assert.equal(session.isSessionExpired(expiry - 1), false);
  assert.equal(session.isSessionExpired(expiry), true);
  session.signOut("logout");
  assert.equal(session.getUser(), null);
  assert.equal(session.getExpiresAt(), null);
  assert.equal(session.sessionEndReason(), "logout");
  assert.equal(session.isSessionExpired(), false);
  assert.notEqual(session.getClient(), fakeClient);
});

test("expireIfNeeded limpia solo al vencer y deja el motivo para la interfaz", () => {
  session.signIn(fakeClient, USER, 1000);
  assert.equal(session.expireIfNeeded(999), false);
  assert.equal(session.getUser(), USER);
  assert.equal(session.expireIfNeeded(1000), true);
  assert.equal(session.getUser(), null);
  assert.equal(session.sessionEndReason(), "expired");
  assert.equal(session.expireIfNeeded(2000), false);
});

test("un vencimiento inválido no se guarda y el motivo se reinicia al iniciar sesión", () => {
  session.signOut("invalid");
  assert.equal(session.sessionEndReason(), "invalid");
  session.signIn(fakeClient, USER, Number.NaN);
  assert.equal(session.sessionEndReason(), null);
  assert.equal(session.getExpiresAt(), null);
  assert.equal(session.isSessionExpired(Number.MAX_SAFE_INTEGER), false);
});

test("expiryDelay programa el aviso de vencimiento y respeta el límite del temporizador", () => {
  assert.equal(session.expiryDelay(0), null);
  const now = 1_000_000;
  session.signIn(fakeClient, USER, now + 5_000);
  assert.equal(session.expiryDelay(now), 6_000);
  // An already expired session still fires promptly instead of waiting forever.
  assert.equal(session.expiryDelay(now + 10_000), 1_000);
  session.signIn(fakeClient, USER, now + 10_000_000_000);
  assert.equal(session.expiryDelay(now), 2_147_483_647);
  session.signOut("logout");
  assert.equal(session.expiryDelay(now), null);
});
