import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script only runs workspace-model.test.mjs,
// which imports this suite. The model has only type imports, so a data URL is enough.
function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const source = await readFile(new URL("../src/features/workspace/users-model.ts", import.meta.url), "utf8");
const model = await import(`data:text/javascript;base64,${Buffer.from(transpile(source)).toString("base64")}`);
const {
  mapUserRecord, mapUserPage, canManageUsers, passwordLength, validatePasswordDraft, validateUserDraft,
  userRoleLabel, userActiveLabel, isOwnAccount, filterUsers, emptyUserDraft, emptyPasswordDraft,
  userFieldLimits,
} = model;

const rawUser = { id: "usr-1", email: "ana@example.invalid", role: "admin", active: true, version: 4 };

test("mapUserRecord normaliza una fila completa de users.list", () => {
  assert.deepEqual(mapUserRecord(rawUser), {
    id: "usr-1", email: "ana@example.invalid", role: "admin", active: true, version: 4,
  });
  assert.equal(mapUserRecord({ ...rawUser, active: "false" }).active, false);
  assert.equal(mapUserRecord({ ...rawUser, active: "true" }).active, true);
  assert.equal(mapUserRecord({ ...rawUser, version: "4" }).version, 4);
  assert.equal(mapUserRecord({ ...rawUser, email: "  ana@example.invalid  " }).email, "ana@example.invalid");
});
test("mapUserRecord descarta filas sin identidad, correo, rol conocido o versión", () => {
  for (const raw of [
    null, [], "texto", {},
    { ...rawUser, id: "" },
    { ...rawUser, email: " " },
    { ...rawUser, role: "owner" },
    { ...rawUser, role: undefined },
    { ...rawUser, version: undefined },
    { ...rawUser, version: -1 },
    { ...rawUser, version: 1.5 },
  ]) assert.equal(mapUserRecord(raw), null, JSON.stringify(raw));
});
test("mapUserPage cuenta filas ilegibles y acepta next_offset solo cuando es válido", () => {
  const page = mapUserPage({ items: [rawUser, { id: "roto" }, { ...rawUser, id: "usr-2" }], next_offset: 50 });
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 50);
  assert.equal(mapUserPage({ items: [], next_offset: null }).nextOffset, null);
  assert.equal(mapUserPage({ items: [], next_offset: "50" }).nextOffset, null);
  for (const raw of [null, [], {}, { items: "no" }]) assert.equal(mapUserPage(raw), null);
});
test("solo el administrador puede gestionar usuarios desde la interfaz", () => {
  assert.equal(canManageUsers("admin"), true);
  assert.equal(canManageUsers("technician"), false);
  assert.equal(canManageUsers(null), false);
});

test("passwordLength cuenta puntos de código, no unidades UTF-16", () => {
  assert.equal(passwordLength("🔐🔐"), 2);
  assert.equal(passwordLength("12345678"), 8);
  assert.equal(passwordLength(""), 0);
});
test("la contraseña exige mínimo 8 caracteres y nunca se recorta", () => {
  assert.ok(validatePasswordDraft({ ...emptyPasswordDraft }).password);
  assert.ok(validatePasswordDraft({ password: "1234567", confirm: "1234567" }).password);
  assert.deepEqual(validatePasswordDraft({ password: "12345678", confirm: "12345678" }), {});
  // Spaces are significant: the backend stores the exact value.
  assert.deepEqual(validatePasswordDraft({ password: "  123456", confirm: "  123456" }), {});
  assert.ok(validatePasswordDraft({ password: "12345678", confirm: "1234567" }).confirm);
  assert.ok(validatePasswordDraft({ password: "12345678", confirm: "" }).confirm);
});
test("la contraseña admite hasta 256 puntos de código", () => {
  const max = "a".repeat(userFieldLimits.passwordMax);
  assert.deepEqual(validatePasswordDraft({ password: max, confirm: max }), {});
  assert.ok(validatePasswordDraft({ password: max + "a", confirm: max + "a" }).password);
});
test("los mensajes de contraseña nunca incluyen el valor escrito", () => {
  const secret = "mi-clave-secreta";
  const messages = Object.values(validatePasswordDraft({ password: secret, confirm: "otra-cosa" })).join(" ");
  assert.ok(!messages.includes(secret));
  assert.ok(!messages.includes("otra-cosa"));
  assert.ok(!Object.values(validatePasswordDraft({ password: "corta", confirm: "corta" })).join(" ").includes("corta"));
});
test("la validación de contraseña no muta el borrador", () => {
  const draft = { password: "corta", confirm: "otra" };
  const before = { ...draft };
  validatePasswordDraft(draft);
  assert.deepEqual(draft, before);
});

test("el alta exige correo válido, rol y contraseña confirmada", () => {
  const errors = validateUserDraft({ ...emptyUserDraft, email: " ", role: "", password: "12345678", confirm: "12345678" });
  assert.deepEqual(Object.keys(errors).sort(), ["email", "role"]);
  assert.deepEqual(validateUserDraft({ ...emptyUserDraft, email: "nueva@example.invalid", role: "technician", password: "12345678", confirm: "12345678" }), {});
});
test("el correo se valida sin espacios y con formato", () => {
  assert.ok(validateUserDraft({ ...emptyUserDraft, email: "sin-arroba", role: "admin", password: "12345678", confirm: "12345678" }).email);
  assert.deepEqual(validateUserDraft({ ...emptyUserDraft, email: "  admin@example.invalid  ", role: "admin", password: "12345678", confirm: "12345678" }), {});
  assert.ok(validateUserDraft({ ...emptyUserDraft, email: "a".repeat(userFieldLimits.email + 1), role: "admin", password: "12345678", confirm: "12345678" }).email);
});
test("el alta reutiliza la validación de contraseña", () => {
  const errors = validateUserDraft({ ...emptyUserDraft, email: "nueva@example.invalid", role: "admin", password: "corta", confirm: "corta" });
  assert.ok(errors.password);
  assert.equal(errors.confirm, undefined);
});

test("las etiquetas describen rol y estado de acceso", () => {
  assert.equal(userRoleLabel("admin"), "Administrador");
  assert.equal(userRoleLabel("technician"), "Técnico");
  assert.equal(userActiveLabel(true), "Activa");
  assert.equal(userActiveLabel(false), "Inactiva");
});
test("solo la cuenta propia se reconoce como propia", () => {
  assert.equal(isOwnAccount({ id: "usr-1" }, "usr-1"), true);
  assert.equal(isOwnAccount({ id: "usr-1" }, "usr-2"), false);
  assert.equal(isOwnAccount({ id: "usr-1" }, null), false);
});

const userA = mapUserRecord(rawUser);
const userB = mapUserRecord({ ...rawUser, id: "usr-2", email: "luis@example.invalid", role: "technician", active: false });

test("filterUsers busca sin distinguir acentos ni mayúsculas en correo, rol, estado o id", () => {
  const users = [userA, userB];
  assert.deepEqual(filterUsers(users, "ANA@EXAMPLE").map((user) => user.id), ["usr-1"]);
  assert.deepEqual(filterUsers(users, "tecnico").map((user) => user.id), ["usr-2"]);
  assert.deepEqual(filterUsers(users, "inactiva").map((user) => user.id), ["usr-2"]);
  assert.deepEqual(filterUsers(users, "usr-1").map((user) => user.id), ["usr-1"]);
  assert.equal(filterUsers(users, "   ").length, 2);
  assert.deepEqual(filterUsers(users, "zzz"), []);
});
