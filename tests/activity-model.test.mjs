import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script only runs workspace-model.test.mjs,
// which imports this suite. activity-model imports real values from the domain contract,
// so both modules are compiled and the path alias is resolved to a data URL.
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

const domain = await loadModule(new URL("../src/contracts/domain.ts", import.meta.url));
const model = await loadModule(new URL("../src/features/workspace/activity-model.ts", import.meta.url), { "@/contracts/domain": domain.url });
const {
  mapActivity, mapActivityPage, activityActionLabel, activityEntityLabel, activityReference,
  activityActorLabel, activityStatusChange, activityStatusDetail, canViewActivity,
  activityScopeDescription, isActivityAccessDenied,
} = model.module;

const rawActivity = {
  id: "act-1",
  actor_id: "usr-1234567890",
  action: "repairs.status",
  entity: "Reparaciones",
  entity_id: "rep-1",
  repair_id: "rep-1",
  created_at: "2026-01-02T10:00:00.000Z",
  changes: JSON.stringify({ before: { status: "received" }, after: { status: "diagnosing" } }),
};

test("mapActivity normaliza una fila completa de activity.list", () => {
  const activity = mapActivity(rawActivity);
  assert.equal(activity.id, "act-1");
  assert.equal(activity.actorId, "usr-1234567890");
  assert.equal(activity.action, "repairs.status");
  assert.equal(activity.entity, "Reparaciones");
  assert.equal(activity.entityId, "rep-1");
  assert.equal(activity.repairId, "rep-1");
  assert.equal(activity.createdAt, "2026-01-02T10:00:00.000Z");
  assert.equal(typeof activity.changes, "string");
  assert.equal(mapActivity({ ...rawActivity, action: "  repairs.status  " }).action, "repairs.status");
});

test("mapActivity no inventa campos opcionales ausentes", () => {
  const activity = mapActivity({ id: "act-2", action: "users.update" });
  assert.deepEqual(activity, {
    id: "act-2", actorId: "", action: "users.update", entity: "", entityId: "",
    repairId: null, createdAt: "", changes: null,
  });
  assert.equal(mapActivity({ ...rawActivity, repair_id: "" }).repairId, null);
  assert.equal(mapActivity({ ...rawActivity, changes: "" }).changes, null);
});

test("mapActivity descarta filas sin identidad o acción", () => {
  for (const raw of [
    null, [], "texto", {},
    { ...rawActivity, id: "" },
    { ...rawActivity, id: " " },
    { ...rawActivity, action: undefined },
    { ...rawActivity, action: "" },
  ]) assert.equal(mapActivity(raw), null, JSON.stringify(raw));
});

test("mapActivityPage cuenta filas ilegibles y acepta next_offset solo cuando es válido", () => {
  const page = mapActivityPage({ items: [rawActivity, { id: "roto" }, { ...rawActivity, id: "act-3" }], next_offset: 50 });
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 50);
  assert.equal(mapActivityPage({ items: [], next_offset: null }).nextOffset, null);
  for (const invalid of ["50", -1, 1.5]) assert.equal(mapActivityPage({ items: [], next_offset: invalid }).nextOffset, null, String(invalid));
  for (const raw of [null, [], {}, { items: "no" }]) assert.equal(mapActivityPage(raw), null);
});

test("las acciones conocidas tienen etiqueta en español y las desconocidas conservan su código", () => {
  assert.equal(activityActionLabel("repairs.status"), "Estado actualizado");
  assert.equal(activityActionLabel("images.upload"), "Foto agregada");
  assert.equal(activityActionLabel("users.password"), "Contraseña restablecida");
  assert.equal(activityActionLabel("repairs.futura"), "repairs.futura");
  assert.equal(activityActionLabel(""), "");
  // Las claves heredadas del prototipo nunca se resuelven como etiquetas.
  for (const action of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(activityActionLabel(action), action, action);
    assert.equal(activityEntityLabel(action), action, action);
  }
});

test("activityEntityLabel traduce las hojas conocidas y conserva el resto", () => {
  assert.equal(activityEntityLabel("Reparaciones"), "Reparación");
  assert.equal(activityEntityLabel("Usuarios"), "Cuenta");
  assert.equal(activityEntityLabel("OtraHoja"), "OtraHoja");
  assert.equal(activityEntityLabel(""), "");
});

test("activityReference prioriza la reparación y recurre a la entidad afectada", () => {
  const base = mapActivity(rawActivity);
  assert.equal(activityReference(base), "Reparación rep-1");
  assert.equal(activityReference({ ...base, repairId: null }), "Reparación rep-1");
  assert.equal(activityReference({ ...base, repairId: null, entity: "Usuarios", entityId: "usr-abcdefghij" }), "Cuenta usr-abcd");
  assert.equal(activityReference({ ...base, repairId: null, entity: "", entityId: "x-123456789" }), "x-123456");
  assert.equal(activityReference({ ...base, repairId: null, entityId: "" }), null);
});

test("activityActorLabel usa el identificador recibido y nunca un nombre inventado", () => {
  assert.equal(activityActorLabel("usr-1234567890", "usr-1234567890"), "Tú");
  assert.equal(activityActorLabel("usr-1234567890", "usr-otro"), "Usuario usr-1234");
  assert.equal(activityActorLabel("usr-1234567890", null), "Usuario usr-1234");
  assert.equal(activityActorLabel("", "usr-1234567890"), "Actor no disponible");
});

test("activityStatusChange lee la transición del audit sin confiar en su forma", () => {
  const change = activityStatusChange(mapActivity(rawActivity));
  assert.deepEqual(change, { before: "received", after: "diagnosing" });
  assert.equal(activityStatusDetail(change), "Recibido → En diagnóstico");
  assert.equal(activityStatusDetail({ before: null, after: "ready" }), "Listo para entrega");
  assert.equal(activityStatusDetail({ before: "ready", after: "ready" }), "Listo para entrega");
});

test("activityStatusChange descarta audits inválidos, estados desconocidos o sin after", () => {
  const base = mapActivity(rawActivity);
  for (const changes of [
    null, "", "{no es json}", JSON.stringify([]),
    JSON.stringify({ after: { status: "desconocido" } }),
    JSON.stringify({ after: null }),
    JSON.stringify({ image_url: "https://i.ibb.co/x/y.png" }),
  ]) assert.equal(activityStatusChange({ ...base, changes }), null, String(changes));
  assert.deepEqual(activityStatusChange({ ...base, changes: JSON.stringify({ after: { status: "cancelled" } }) }), { before: null, after: "cancelled" });
});

test("la actividad es visible para ambos roles y el alcance se explica sin prometer más", () => {
  assert.equal(canViewActivity("admin"), true);
  assert.equal(canViewActivity("technician"), true);
  assert.equal(canViewActivity(null), false);
  assert.match(activityScopeDescription("admin"), /todo el taller|completo/i);
  assert.match(activityScopeDescription("technician"), /asignadas|filtro/i);
  assert.doesNotMatch(activityScopeDescription("technician"), /todo el taller/i);
  assert.ok(activityScopeDescription(null));
});

test("una denegación de acceso se distingue de un error genérico", () => {
  assert.equal(isActivityAccessDenied("FORBIDDEN"), true);
  for (const code of ["TRANSPORT_ERROR", "INVALID_RESPONSE", "NOT_FOUND", ""]) assert.equal(isActivityAccessDenied(code), false, code);
});
