import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script only runs workspace-model.test.mjs,
// which imports this suite. The model has only type imports, so a data URL is enough.
function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const source = await readFile(new URL("../src/features/workspace/technicians-model.ts", import.meta.url), "utf8");
const model = await import(`data:text/javascript;base64,${Buffer.from(transpile(source)).toString("base64")}`);
const {
  mapTechnicianRecord, mapTechnicianPage, mapUserAccount, mapAccountPage, linkableAccounts,
  accountEmail, technicianAvailableLabel, validateTechnicianDraft, canManageTechnicians,
  filterTechnicians, emptyTechnicianDraft, technicianFieldLimits,
} = model;

const rawTechnician = {
  id: "tec-1", user_id: "usr-1", display_name: "Luis Méndez", available: true,
  created_at: "2026-01-02T10:00:00.000Z", version: 3,
};

test("mapTechnicianRecord normaliza una fila completa de technicians.list", () => {
  assert.deepEqual(mapTechnicianRecord(rawTechnician), {
    id: "tec-1", userId: "usr-1", displayName: "Luis Méndez", available: true,
    createdAt: "2026-01-02T10:00:00.000Z", version: 3,
  });
  const sparse = mapTechnicianRecord({ ...rawTechnician, user_id: "", available: "false", created_at: undefined });
  assert.equal(sparse.userId, "");
  assert.equal(sparse.available, false);
  assert.equal(sparse.createdAt, "");
  assert.equal(mapTechnicianRecord({ ...rawTechnician, available: "true" }).available, true);
});
test("mapTechnicianRecord recorta espacios y descarta filas sin identidad, nombre o versión", () => {
  assert.equal(mapTechnicianRecord({ ...rawTechnician, display_name: "  Luis  " }).displayName, "Luis");
  for (const raw of [
    null, [], "texto", {},
    { ...rawTechnician, id: "" },
    { ...rawTechnician, display_name: " " },
    { ...rawTechnician, version: undefined },
    { ...rawTechnician, version: -1 },
    { ...rawTechnician, version: 1.5 },
  ]) assert.equal(mapTechnicianRecord(raw), null, JSON.stringify(raw));
});
test("mapTechnicianPage cuenta filas ilegibles y acepta next_offset solo cuando es válido", () => {
  const page = mapTechnicianPage({ items: [rawTechnician, { id: "roto" }, { ...rawTechnician, id: "tec-2" }], next_offset: 50 });
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 50);
  assert.equal(mapTechnicianPage({ items: [], next_offset: null }).nextOffset, null);
  assert.equal(mapTechnicianPage({ items: [], next_offset: "50" }).nextOffset, null);
  for (const raw of [null, [], {}, { items: "no" }]) assert.equal(mapTechnicianPage(raw), null);
});

const rawAccount = { id: "usr-1", email: "luis@example.invalid", role: "technician", active: true, version: 2 };

test("mapUserAccount acepta solo cuentas con identidad, correo y rol conocido", () => {
  assert.deepEqual(mapUserAccount(rawAccount), { id: "usr-1", email: "luis@example.invalid", role: "technician", active: true });
  assert.equal(mapUserAccount({ ...rawAccount, role: "admin" }).role, "admin");
  assert.equal(mapUserAccount({ ...rawAccount, active: "false" }).active, false);
  for (const raw of [
    null, [], {},
    { ...rawAccount, id: "" },
    { ...rawAccount, email: "" },
    { ...rawAccount, role: "owner" },
  ]) assert.equal(mapUserAccount(raw), null, JSON.stringify(raw));
});
test("mapAccountPage cuenta cuentas ilegibles y valida next_offset", () => {
  const page = mapAccountPage({ items: [rawAccount, { id: "roto" }], next_offset: 100 });
  assert.equal(page.items.length, 1);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 100);
  assert.equal(mapAccountPage({ items: [] }).nextOffset, null);
  assert.equal(mapAccountPage(null), null);
});

const technicianA = mapTechnicianRecord(rawTechnician);
const technicianB = mapTechnicianRecord({ ...rawTechnician, id: "tec-2", user_id: "usr-2", display_name: "Sofía Ríos", available: false });
const accountA = mapUserAccount(rawAccount);
const accountB = mapUserAccount({ ...rawAccount, id: "usr-2", email: "sofia@example.invalid" });
const accountAdmin = mapUserAccount({ ...rawAccount, id: "usr-3", email: "admin@example.invalid", role: "admin" });
const accountInactive = mapUserAccount({ ...rawAccount, id: "usr-4", email: "inactivo@example.invalid", active: false });
const accountFree = mapUserAccount({ ...rawAccount, id: "usr-5", email: "libre@example.invalid" });

test("linkableAccounts ofrece solo cuentas activas de técnico sin ficha vinculada", () => {
  const linkable = linkableAccounts([accountA, accountB, accountAdmin, accountInactive, accountFree], [technicianA, technicianB]);
  assert.deepEqual(linkable.map((account) => account.id), ["usr-5"]);
  assert.deepEqual(linkableAccounts([accountAdmin, accountInactive], []), []);
  assert.deepEqual(linkableAccounts([accountFree], []).map((account) => account.id), ["usr-5"]);
});
test("accountEmail resuelve la cuenta vinculada sin inventar correos", () => {
  assert.equal(accountEmail([accountA, accountB], "usr-2"), "sofia@example.invalid");
  assert.equal(accountEmail([accountA], "usr-9"), null);
  assert.equal(accountEmail([accountA], ""), null);
});
test("technicianAvailableLabel describe la disponibilidad", () => {
  assert.equal(technicianAvailableLabel(true), "Disponible");
  assert.equal(technicianAvailableLabel(false), "No disponible");
});

const validCreate = { ...emptyTechnicianDraft, user_id: "usr-5", display_name: "Nuevo Técnico" };

test("el alta exige cuenta de acceso y nombre visible", () => {
  const errors = validateTechnicianDraft({ ...emptyTechnicianDraft, user_id: " ", display_name: " " }, false);
  assert.deepEqual(Object.keys(errors).sort(), ["display_name", "user_id"]);
  assert.deepEqual(validateTechnicianDraft(validCreate, false), {});
});
test("la edición no exige cuenta porque no se cambia desde el formulario", () => {
  assert.deepEqual(validateTechnicianDraft({ ...emptyTechnicianDraft, display_name: "Luis" }, true), {});
  assert.ok(validateTechnicianDraft({ ...emptyTechnicianDraft, user_id: "usr-1", display_name: "" }, true).display_name);
});
test("el nombre respeta el límite de longitud del backend y la validación no muta el borrador", () => {
  assert.ok(validateTechnicianDraft({ ...validCreate, display_name: "a".repeat(technicianFieldLimits.display_name + 1) }, false).display_name);
  assert.deepEqual(validateTechnicianDraft({ ...validCreate, display_name: "a".repeat(technicianFieldLimits.display_name) }, false), {});
  const draft = { ...validCreate, display_name: " " };
  const before = { ...draft };
  validateTechnicianDraft(draft, false);
  assert.deepEqual(draft, before);
});
test("solo el administrador puede gestionar técnicos desde la interfaz", () => {
  assert.equal(canManageTechnicians("admin"), true);
  assert.equal(canManageTechnicians("technician"), false);
  assert.equal(canManageTechnicians(null), false);
});
test("filterTechnicians busca sin distinguir acentos ni mayúsculas en nombre, cuenta o id", () => {
  const technicians = [technicianA, technicianB];
  const accounts = [accountA, accountB];
  assert.deepEqual(filterTechnicians(technicians, "MENDEZ", accounts).map((technician) => technician.id), ["tec-1"]);
  assert.deepEqual(filterTechnicians(technicians, "sofia@example", accounts).map((technician) => technician.id), ["tec-2"]);
  assert.deepEqual(filterTechnicians(technicians, "tec-2", accounts).map((technician) => technician.id), ["tec-2"]);
  assert.deepEqual(filterTechnicians(technicians, "usr-1", accounts).map((technician) => technician.id), ["tec-1"]);
  assert.equal(filterTechnicians(technicians, "   ", accounts).length, 2);
  assert.deepEqual(filterTechnicians(technicians, "zzz", accounts), []);
});
