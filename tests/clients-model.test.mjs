import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script only runs workspace-model.test.mjs,
// which imports this suite. The model has no runtime imports, so a data URL is enough.
function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const source = await readFile(new URL("../src/features/workspace/clients-model.ts", import.meta.url), "utf8");
const model = await import(`data:text/javascript;base64,${Buffer.from(transpile(source)).toString("base64")}`);
const {
  mapClientRecord, mapClientPage, validateClientDraft, canManageClients, filterClients,
  isClientSearchQuery, clientRecordName, emptyClientDraft, clientFieldLimits, clientSearchMinLength,
} = model;

const rawClient = {
  id: "cli-1", first_name: "Ana", last_name: "Pérez", phone: "0999999999",
  email: "ana@example.invalid", created_at: "2026-01-02T10:00:00.000Z", version: 2,
};

test("mapClientRecord normaliza una fila completa de clients.list", () => {
  assert.deepEqual(mapClientRecord(rawClient), {
    id: "cli-1", firstName: "Ana", lastName: "Pérez", phone: "0999999999",
    email: "ana@example.invalid", createdAt: "2026-01-02T10:00:00.000Z", version: 2,
  });
  const sparse = mapClientRecord({ ...rawClient, phone: "", email: undefined, created_at: undefined });
  assert.equal(sparse.phone, "");
  assert.equal(sparse.email, "");
  assert.equal(sparse.createdAt, "");
});
test("mapClientRecord recorta espacios y descarta filas sin identidad, nombres o versión", () => {
  assert.equal(mapClientRecord({ ...rawClient, first_name: "  Ana  " }).firstName, "Ana");
  for (const raw of [
    null, [], "texto", {},
    { ...rawClient, id: "" },
    { ...rawClient, first_name: " " },
    { ...rawClient, last_name: undefined },
    { ...rawClient, version: undefined },
    { ...rawClient, version: -1 },
    { ...rawClient, version: 1.5 },
  ]) assert.equal(mapClientRecord(raw), null, JSON.stringify(raw));
});
test("mapClientPage cuenta filas ilegibles y acepta next_offset solo cuando es válido", () => {
  const page = mapClientPage({ items: [rawClient, { id: "roto" }, { ...rawClient, id: "cli-2" }], next_offset: 50 });
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 50);
  assert.equal(mapClientPage({ items: [], next_offset: null }).nextOffset, null);
  assert.equal(mapClientPage({ items: [], next_offset: "50" }).nextOffset, null);
  for (const raw of [null, [], {}, { items: "no" }]) assert.equal(mapClientPage(raw), null);
});

const validDraft = { first_name: "Ana", last_name: "Pérez", phone: "0999999999", email: "" };

test("el formulario de cliente exige nombre, apellido y teléfono no vacíos", () => {
  const errors = validateClientDraft({ ...emptyClientDraft, first_name: " ", last_name: " ", phone: " " });
  assert.deepEqual(Object.keys(errors).sort(), ["first_name", "last_name", "phone"]);
  assert.deepEqual(validateClientDraft(validDraft), {});
});
test("el correo del cliente es opcional y se valida solo si está presente", () => {
  assert.deepEqual(validateClientDraft({ ...validDraft, email: "ana@example.invalid" }), {});
  assert.ok(validateClientDraft({ ...validDraft, email: "correo-incompleto" }).email);
});
test("el formulario respeta los límites de longitud del backend", () => {
  assert.ok(validateClientDraft({ ...validDraft, first_name: "a".repeat(clientFieldLimits.first_name + 1) }).first_name);
  assert.ok(validateClientDraft({ ...validDraft, last_name: "a".repeat(clientFieldLimits.last_name + 1) }).last_name);
  assert.ok(validateClientDraft({ ...validDraft, phone: "9".repeat(clientFieldLimits.phone + 1) }).phone);
  assert.ok(validateClientDraft({ ...validDraft, email: `${"a".repeat(clientFieldLimits.email)}@example.invalid` }).email);
  assert.deepEqual(validateClientDraft({ ...validDraft, first_name: "a".repeat(clientFieldLimits.first_name) }), {});
});
test("la validación del cliente no muta el borrador", () => {
  const draft = { ...validDraft, phone: " " };
  const before = { ...draft };
  validateClientDraft(draft);
  assert.deepEqual(draft, before);
});

test("solo el administrador puede gestionar clientes desde la interfaz", () => {
  assert.equal(canManageClients("admin"), true);
  assert.equal(canManageClients("technician"), false);
  assert.equal(canManageClients(null), false);
});

const clients = [
  mapClientRecord(rawClient),
  mapClientRecord({ ...rawClient, id: "cli-2", first_name: "José", last_name: "Núñez", phone: "0888888888", email: "" }),
];
test("filterClients busca sin distinguir acentos ni mayúsculas en nombre, teléfono, correo o id", () => {
  assert.deepEqual(filterClients(clients, "PEREZ").map((client) => client.id), ["cli-1"]);
  assert.deepEqual(filterClients(clients, "nunez").map((client) => client.id), ["cli-2"]);
  assert.deepEqual(filterClients(clients, "0888").map((client) => client.id), ["cli-2"]);
  assert.deepEqual(filterClients(clients, "ana@example").map((client) => client.id), ["cli-1"]);
  assert.deepEqual(filterClients(clients, "cli-1").map((client) => client.id), ["cli-1"]);
  assert.equal(filterClients(clients, "   ").length, 2);
  assert.deepEqual(filterClients(clients, "zzz"), []);
});
test("isClientSearchQuery exige al menos dos caracteres útiles", () => {
  assert.equal(clientSearchMinLength, 2);
  assert.equal(isClientSearchQuery("ab"), true);
  assert.equal(isClientSearchQuery("  ab  "), true);
  assert.equal(isClientSearchQuery(" a "), false);
  assert.equal(isClientSearchQuery(""), false);
});
test("clientRecordName compone nombre y apellido", () => {
  assert.equal(clientRecordName(clients[0]), "Ana Pérez");
});
