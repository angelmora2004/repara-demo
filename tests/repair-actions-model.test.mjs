import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script only runs workspace-model.test.mjs,
// which imports this suite. The model imports runtime values from the domain contract,
// so the alias is resolved to a compiled data URL.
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
const model = await loadModule(new URL("../src/features/workspace/repair-actions-model.ts", import.meta.url), { "@/contracts/domain": domain.url });
const {
  technicianNextStatus, isRepairClosed, repairActionAvailability, adminStatusOptions,
  needsStatusConfirmation, statusConfirmationText, validateMoneyInput, parseMoneyInput,
  moneyInputValue, assignableTechnicianOptions, retryRequestId, moneyLimit,
} = model.module;

const assigned = { status: "received", technicianId: "tec-1" };
const unassigned = { status: "received", technicianId: "" };

test("el técnico avanza un solo paso y las reparaciones cerradas no tienen siguiente", () => {
  assert.equal(technicianNextStatus("received"), "diagnosing");
  assert.equal(technicianNextStatus("diagnosing"), "awaiting_approval");
  assert.equal(technicianNextStatus("awaiting_approval"), "repairing");
  assert.equal(technicianNextStatus("repairing"), "ready");
  for (const status of ["ready", "delivered", "cancelled"]) assert.equal(technicianNextStatus(status), null);
  assert.equal(isRepairClosed("delivered"), true);
  assert.equal(isRepairClosed("cancelled"), true);
  assert.equal(isRepairClosed("ready"), false);
});

test("el administrador dispone de todas las acciones de la ficha", () => {
  assert.deepEqual(repairActionAvailability("admin", assigned), {
    changeStatus: true, assign: true, editEstimatedCost: true,
    editFinalCost: true, editDetails: true, delete: true,
  });
});

test("el técnico asignado avanza el estado y edita solo el estimado de su reparación", () => {
  const open = repairActionAvailability("technician", assigned);
  assert.equal(open.changeStatus, true);
  assert.equal(open.editEstimatedCost, true);
  assert.equal(open.assign, false);
  assert.equal(open.editFinalCost, false);
  assert.equal(open.editDetails, false);
  assert.equal(open.delete, false);
  // ready has no next step in the matrix.
  assert.equal(repairActionAvailability("technician", { ...assigned, status: "ready" }).changeStatus, false);
  assert.equal(repairActionAvailability("technician", { ...assigned, status: "delivered" }).changeStatus, false);
});

test("un técnico sin asignación o un rol desconocido no ven acciones", () => {
  for (const role of ["technician", null]) {
    const availability = repairActionAvailability(role, unassigned);
    assert.equal(availability.changeStatus, false);
    assert.equal(availability.editEstimatedCost, false);
  }
  for (const value of Object.values(repairActionAvailability(null, assigned))) assert.equal(value, false);
});

test("el selector administrativo ofrece todos los estados aprobados menos el actual", () => {
  const options = adminStatusOptions("repairing");
  assert.equal(options.length, 6);
  assert.ok(!options.includes("repairing"));
  assert.deepEqual(adminStatusOptions("received")[0], "diagnosing");
  assert.equal(adminStatusOptions("cancelled").at(-1), "delivered");
});

test("solo las transiciones terminales, de reapertura o de retroceso piden confirmación", () => {
  assert.equal(needsStatusConfirmation("received", "diagnosing"), false);
  assert.equal(needsStatusConfirmation("awaiting_approval", "repairing"), false);
  assert.equal(needsStatusConfirmation("repairing", "ready"), false);
  assert.equal(needsStatusConfirmation("repairing", "delivered"), true);
  assert.equal(needsStatusConfirmation("received", "cancelled"), true);
  assert.equal(needsStatusConfirmation("delivered", "repairing"), true);
  assert.equal(needsStatusConfirmation("cancelled", "received"), true);
  assert.equal(needsStatusConfirmation("repairing", "diagnosing"), true);
});

test("el texto de confirmación explica la consecuencia en español", () => {
  assert.match(statusConfirmationText("repairing", "cancelled"), /Cancelar/);
  assert.match(statusConfirmationText("repairing", "delivered"), /entregada/);
  assert.match(statusConfirmationText("delivered", "repairing"), /Reabrir/);
  assert.match(statusConfirmationText("repairing", "diagnosing"), /Retroceder/);
});

test("el monto admite vacío, cero y hasta dos decimales dentro del límite", () => {
  for (const value of ["", " ", "0", "12", "12.5", "12.50", String(moneyLimit)]) assert.equal(validateMoneyInput(value), null, value);
  for (const value of ["-1", "-0.01", "abc", "12.345", "10000000", "1e3", "0x10", ".5", "12.", "12,5"]) {
    assert.notEqual(validateMoneyInput(value), null, value);
  }
});

test("parseMoneyInput y moneyInputValue conservan el contrato del backend", () => {
  assert.equal(parseMoneyInput(""), "");
  assert.equal(parseMoneyInput("  "), "");
  assert.equal(parseMoneyInput("45.5"), 45.5);
  assert.equal(moneyInputValue(null), "");
  assert.equal(moneyInputValue(0), "0");
  assert.equal(moneyInputValue(45.5), "45.5");
});

const technician = (id, available) => ({ id, userId: `usr-${id}`, displayName: `Técnico ${id}`, available, createdAt: "", version: 1 });

test("la asignación solo ofrece técnicos disponibles, conservando al actual como contexto", () => {
  const directory = [technician("tec-1", true), technician("tec-2", false), technician("tec-3", true)];
  assert.deepEqual(assignableTechnicianOptions(directory, "tec-1", "Actual"), [
    { id: "tec-1", name: "Técnico tec-1", available: true },
    { id: "tec-3", name: "Técnico tec-3", available: true },
  ]);
  // Unavailable current technician stays visible once, even if the page lists them.
  assert.deepEqual(assignableTechnicianOptions(directory, "tec-2", "Técnico actual"), [
    { id: "tec-2", name: "Técnico actual", available: false },
    { id: "tec-1", name: "Técnico tec-1", available: true },
    { id: "tec-3", name: "Técnico tec-3", available: true },
  ]);
  // Not loaded (paged out): the label from the repair keeps the select meaningful.
  assert.equal(assignableTechnicianOptions([], "tec-9", "Técnico fuera de página")[0].name, "Técnico fuera de página");
  assert.deepEqual(assignableTechnicianOptions([], "", "Sin asignar"), []);
});

test("el identificador de la solicitud se reutiliza solo al reintentar la misma acción", () => {
  let created = 0;
  const create = () => `id-${++created}`;
  const first = retryRequestId(null, "repairs.status:{\"status\":\"ready\"}", create);
  assert.deepEqual(first, { key: "repairs.status:{\"status\":\"ready\"}", id: "id-1" });
  assert.equal(retryRequestId(first, first.key, create), first);
  const second = retryRequestId(first, "repairs.assign:{\"technician_id\":\"tec-1\"}", create);
  assert.equal(second.id, "id-2");
  assert.equal(created, 2);
});
