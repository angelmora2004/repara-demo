import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/api/login-model.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { validateLogin, loginErrorMessage, sessionNoticeMessage } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("validateLogin exige correo válido y contraseña de al menos 8 caracteres", () => {
  assert.deepEqual(Object.keys(validateLogin({ email: "", password: "" })).sort(), ["email", "password"]);
  assert.ok(validateLogin({ email: "no-es-correo", password: "12345678" }).email);
  assert.ok(validateLogin({ email: "a@b.co", password: "corta" }).password);
  assert.deepEqual(validateLogin({ email: " a@b.co ", password: "12345678" }), {});
});

test("loginErrorMessage traduce los códigos del servicio sin filtrarlos", () => {
  for (const code of ["INVALID_CREDENTIALS", "RATE_LIMITED", "API_NOT_ENABLED", "AUTH_VALIDATION_REQUIRED", "TRANSPORT_ERROR", "SERVICE_UNAVAILABLE"]) {
    const message = loginErrorMessage(code);
    assert.ok(message.length > 0, code);
    assert.ok(!message.includes(code), code);
  }
  assert.match(loginErrorMessage("INVALID_CREDENTIALS"), /correo o la contraseña/i);
  assert.match(loginErrorMessage("RATE_LIMITED"), /intentos/i);
  assert.match(loginErrorMessage("API_NOT_ENABLED"), /habilitada/i);
  assert.match(loginErrorMessage("TRANSPORT_ERROR"), /conexión/i);
  assert.equal(loginErrorMessage("OTRO"), loginErrorMessage("DESCONOCIDO"));
  assert.doesNotMatch(loginErrorMessage("OTRO"), /OTRO/);
});

test("sessionNoticeMessage avisa del vencimiento o invalidación, no de un cierre manual", () => {
  assert.match(sessionNoticeMessage("expired"), /venció/i);
  assert.match(sessionNoticeMessage("invalid"), /válida/i);
  assert.equal(sessionNoticeMessage("logout"), null);
  assert.equal(sessionNoticeMessage(null), null);
});
