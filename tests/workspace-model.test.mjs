import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Compiles the TypeScript sources with the existing dependency and resolves the path alias to a data URL.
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
const model = await loadModule(new URL("../src/features/workspace/workspace-model.ts", import.meta.url), { "@/contracts/domain": domain.url });
const data = await loadModule(new URL("../src/features/workspace/workspace-data.ts", import.meta.url), { "./workspace-model": model.url });
const {
  validateReception, emptyReception, deviceLabels, mapRepair, mapDashboard, mapDiagnosis, mapClientRef, receptionDraftOperation,
  filterRepairs, formatMoney, formatDate, describeApiError, describeClientApiError, clientAlreadyExistsMessage,
  errorCode, clientLabel, technicianLabel, roleLabel,
  mapRepairImage, mapImageList, canManageRepairPhotos, canViewFinalCost, imageKey, validateImageFile, encodeBase64, imageMaxBytes,
  isSafeImgbbUrl, photoAltText, requiresLogin, modules, modulesFor, resolveSection, technicianSummary,
  technicianSummaryStatuses, mapCancellation, canRequestCancellation, canResolveCancellation, isCancellationOpen,
} = model.module;
const { loadWorkspace, loadRepairs } = data.module;

const contact = { ...emptyReception, first_name: "Nombre", last_name: "Apellido", phone: "0000000000" };
const complete = { ...contact, device_type: "other", device: "Equipo de prueba", issue: "Falla de prueba" };

test("cliente exige nombre, apellido y teléfono, incluso si solo contienen espacios", () => {
  const errors = validateReception({ ...emptyReception, first_name: " ", last_name: " ", phone: " " }, 0);
  assert.deepEqual(Object.keys(errors).sort(), ["first_name", "last_name", "phone"]);
});
test("el correo es opcional y se valida solo cuando está presente", () => {
  assert.deepEqual(validateReception(contact, 0), {});
  assert.ok(validateReception({ ...contact, email: "correo-incompleto" }, 0).email);
  assert.deepEqual(validateReception({ ...contact, email: "correo@example.invalid" }, 0), {});
});
test("equipo exige tipo aprobado, identificación y falla sin bloquear por datos del paso cliente", () => {
  assert.deepEqual(Object.keys(validateReception(emptyReception, 1)).sort(), ["device", "device_type", "issue"]);
  for (const device_type of Object.keys(deviceLabels)) assert.deepEqual(validateReception({ ...complete, device_type }, 1), {});
  for (const device_type of ["", "unknown", "__proto__"]) assert.ok(validateReception({ ...complete, device_type }, 1).device_type);
});
test("estimado permite omisión y cero, rechaza negativos, texto y valores no finitos", () => {
  for (const estimated_cost of ["", " ", "0", "12.5"]) assert.deepEqual(validateReception({ ...complete, estimated_cost }, 1), {});
  for (const estimated_cost of ["-1", "texto", "NaN", "Infinity", "1e999"]) assert.ok(validateReception({ ...complete, estimated_cost }, 1).estimated_cost);
});
test("cada campo de recepción invalida solo el request_id de su operación", () => {
  for (const key of ["first_name", "last_name", "phone", "email"]) assert.equal(receptionDraftOperation(key), "client", key);
  for (const key of ["device_type", "device", "issue", "estimated_cost"]) assert.equal(receptionDraftOperation(key), "repair", key);
});
test("la revisión valida todos los campos y no muta el borrador", () => {
  const draft = { ...complete, first_name: "", issue: "" };
  const before = { ...draft };
  const errors = validateReception(draft, 2);
  assert.deepEqual(Object.keys(errors).sort(), ["first_name", "issue"]);
  assert.deepEqual(draft, before);
  assert.deepEqual(validateReception(complete, 2), {});
  assert.deepEqual(emptyReception, { first_name: "", last_name: "", phone: "", email: "", device_type: "", device: "", issue: "", estimated_cost: "" });
});

const rawRepair = {
  id: "rep-1", client_id: "cli-1", device_type: "laptop", device: "Lenovo ThinkPad",
  reported_issue: "No enciende", status: "repairing", technician_id: "tec-1",
  estimated_cost: 45.5, final_cost: "", created_at: "2026-01-02T10:00:00.000Z",
  updated_at: "2026-01-03T10:00:00.000Z", version: 2,
};

test("mapRepair normaliza una fila real del backend sin inventar datos", () => {
  const repair = mapRepair(rawRepair);
  assert.equal(repair.id, "rep-1");
  assert.equal(repair.deviceType, "laptop");
  assert.equal(repair.status, "repairing");
  assert.equal(repair.issue, "No enciende");
  assert.equal(repair.clientId, "cli-1");
  assert.equal(repair.clientName, null);
  assert.equal(repair.technicianId, "tec-1");
  assert.equal(repair.technicianName, null);
  assert.equal(repair.estimatedCost, 45.5);
  assert.equal(repair.finalCost, null);
  assert.equal(repair.version, 2);
});
test("mapRepair usa nombres solo si la API los entrega y tolera valores vacíos o desconocidos", () => {
  const enriched = mapRepair({ ...rawRepair, customer_name: "Ana Pérez", technician_name: "Luis" });
  assert.equal(enriched.clientName, "Ana Pérez");
  assert.equal(enriched.technicianName, "Luis");
  const sparse = mapRepair({ id: "rep-2", status: "received", device_type: "inventado", estimated_cost: "12.5" });
  assert.equal(sparse.deviceType, "other");
  assert.equal(sparse.device, "");
  assert.equal(sparse.estimatedCost, 12.5);
  assert.equal(sparse.finalCost, null);
  assert.equal(sparse.version, 0);
});
test("mapRepair descarta filas sin identidad o con estado desconocido", () => {
  for (const raw of [null, [], "texto", {}, { id: "rep-3" }, { id: "rep-4", status: "inventado" }]) {
    assert.equal(mapRepair(raw), null);
  }
});
test("mapDashboard valida el total y completa los estados faltantes en cero", () => {
  const dashboard = mapDashboard({ total: 3, by_status: { received: 1, ready: 2 } });
  assert.equal(dashboard.total, 3);
  assert.equal(dashboard.byStatus.received, 1);
  assert.equal(dashboard.byStatus.ready, 2);
  assert.equal(dashboard.byStatus.cancelled, 0);
  for (const raw of [null, {}, { total: -1 }, { total: 1.5 }, { by_status: {} }]) assert.equal(mapDashboard(raw), null);
});
test("mapDiagnosis y mapClientRef aceptan solo registros con los campos mínimos", () => {
  const diagnosis = mapDiagnosis({ id: "d-1", repair_id: "rep-1", author_id: "u-1", description: "Cambio de pantalla", created_at: "2026-01-02T10:00:00.000Z" });
  assert.equal(diagnosis.description, "Cambio de pantalla");
  assert.equal(mapDiagnosis({ id: "d-2", repair_id: "rep-1" }), null);
  const client = mapClientRef({ id: "c-1", first_name: "Ana", last_name: "Pérez", phone: "0999999999" });
  assert.deepEqual(client, { id: "c-1", firstName: "Ana", lastName: "Pérez", phone: "0999999999" });
  assert.equal(mapClientRef({ id: "c-2", first_name: "Ana" }), null);
  assert.equal(mapClientRef({ id: "c-3", first_name: "Ana", last_name: "Pérez" }).phone, "");
});
test("mapRepairImage solo acepta referencias completas de ImgBB", () => {
  const image = mapRepairImage({ id: "img-1", url: "https://i.ibb.co/abc/foto.png", repair_id: "rep-1", version: 3 });
  assert.deepEqual(image, { id: "img-1", url: "https://i.ibb.co/abc/foto.png", repairId: "rep-1", version: 3 });
  // A legacy backend without the stable id keeps the photo visible but read-only.
  assert.deepEqual(mapRepairImage({ url: "https://i.ibb.co/abc/foto.png", repair_id: "rep-1", version: 3 }), {
    id: "", url: "https://i.ibb.co/abc/foto.png", repairId: "rep-1", version: 3,
  });
  for (const raw of [
    null, "texto", [], {},
    { url: "https://i.ibb.co/abc/foto.png", repair_id: "rep-1" },
    { url: "https://i.ibb.co/abc/foto.png", repair_id: "", version: 3 },
    { url: "http://i.ibb.co/abc/foto.png", repair_id: "rep-1", version: 3 },
    { url: "https://example.invalid/foto.png", repair_id: "rep-1", version: 3 },
    { url: "https://i.ibb.co/abc/foto.png", repair_id: "rep-1", version: 1.5 },
  ]) assert.equal(mapRepairImage(raw), null);
});
test("mapImageList acepta el arreglo y el sobre items y descarta filas inválidas", () => {
  const row = { id: "img-1", url: "https://i.ibb.co/abc/foto.png", repair_id: "rep-1", version: 3 };
  const malformed = { url: "https://example.invalid/foto.png", repair_id: "rep-1", version: 1 };
  assert.deepEqual(mapImageList([row, malformed]), [{ id: "img-1", url: row.url, repairId: "rep-1", version: 3 }]);
  assert.deepEqual(mapImageList({ items: [row] }), [{ id: "img-1", url: row.url, repairId: "rep-1", version: 3 }]);
  assert.deepEqual(mapImageList([]), []);
  for (const raw of [null, "texto", {}, { items: "x" }, { items: [malformed] }]) {
    const mapped = mapImageList(raw);
    assert.ok(mapped === null || mapped.length === 0, JSON.stringify(raw));
  }
});
test("canManageRepairPhotos replica la regla del backend para subir y eliminar", () => {
  const assigned = { technicianId: "tec-1" };
  assert.equal(canManageRepairPhotos("admin", assigned), true);
  assert.equal(canManageRepairPhotos("technician", assigned), true);
  assert.equal(canManageRepairPhotos("technician", { technicianId: "" }), false);
  assert.equal(canManageRepairPhotos(null, assigned), false);
});
test("el costo final es visible para el administrador y el técnico, pero un rol desconocido no lo ve", () => {
  // Editing stays administrator-only: repairActionAvailability covers that rule.
  assert.equal(canViewFinalCost("admin"), true);
  assert.equal(canViewFinalCost("technician"), true);
  assert.equal(canViewFinalCost(null), false);
});
test("imageKey usa el id estable y cae a la URL si el backend no lo entrega", () => {
  const base = { url: "https://i.ibb.co/a/b.png", repairId: "rep-1", version: 1 };
  assert.equal(imageKey({ ...base, id: "img-1" }, 0), "img-1");
  assert.equal(imageKey({ ...base, id: "" }, 2), "https://i.ibb.co/a/b.png-2");
});
test("isSafeImgbbUrl solo acepta https del host exacto i.ibb.co", () => {
  for (const url of ["https://i.ibb.co/abc/foto.png", "https://i.ibb.co/", "https://i.ibb.co:443/abc/foto.jpg"]) {
    assert.equal(isSafeImgbbUrl(url), true, url);
  }
  for (const url of [
    "", "texto", "http://i.ibb.co/abc/foto.png", "https://example.invalid/foto.png",
    "https://i.ibb.co.example.invalid/foto.png", "https://i.ibb.co@example.invalid/foto.png",
    "javascript:alert(1)", "data:image/png;base64,AAAA",
  ]) assert.equal(isSafeImgbbUrl(url), false, url);
});
test("photoAltText numera las fotos desde uno", () => {
  assert.equal(photoAltText(0), "Foto 1 de la reparación");
  assert.equal(photoAltText(4), "Foto 5 de la reparación");
});
test("validateImageFile acepta PNG/JPEG de hasta 2 MiB y rechaza el resto", () => {
  assert.equal(validateImageFile({ name: "foto.png", type: "image/png", size: 1024 }), null);
  assert.equal(validateImageFile({ name: "foto.jpg", type: "image/jpeg", size: imageMaxBytes }), null);
  for (const file of [
    { name: "foto.webp", type: "image/webp", size: 1024 },
    { name: "nota.txt", type: "text/plain", size: 10 },
    { name: "foto.png", type: "image/png", size: imageMaxBytes + 1 },
    { name: "vacia.png", type: "image/png", size: 0 },
  ]) assert.equal(typeof validateImageFile(file), "string");
});
test("encodeBase64 produce base64 estándar sin prefijo de data URI", () => {
  const samples = [[], [137], [137, 80], [137, 80, 78], [137, 80, 78, 71], [255, 216, 255, 1, 2, 3, 4, 5]];
  for (const bytes of samples) {
    const encoded = encodeBase64(Uint8Array.from(bytes));
    assert.equal(encoded, Buffer.from(bytes).toString("base64"));
    assert.ok(!encoded.startsWith("data:"));
  }
});

const repairA = mapRepair(rawRepair);
const repairB = mapRepair({ ...rawRepair, id: "rep-2", device: "Impresión térmica", status: "ready", client_id: "cli-2", customer_name: "José Núñez" });

test("filterRepairs busca sin distinguir acentos ni mayúsculas y respeta el estado", () => {
  assert.deepEqual(filterRepairs([repairA, repairB], "lenovo", "all").map((repair) => repair.id), ["rep-1"]);
  assert.deepEqual(filterRepairs([repairA, repairB], "impresion", "all").map((repair) => repair.id), ["rep-2"]);
  assert.deepEqual(filterRepairs([repairA, repairB], "JOSE", "all").map((repair) => repair.id), ["rep-2"]);
  assert.deepEqual(filterRepairs([repairA, repairB], "cli-1", "all").map((repair) => repair.id), ["rep-1"]);
  assert.deepEqual(filterRepairs([repairA, repairB], "", "ready").map((repair) => repair.id), ["rep-2"]);
  assert.deepEqual(filterRepairs([repairA, repairB], "pantalla", "all"), []);
  assert.deepEqual(filterRepairs([repairA, repairB], "  ", "all").length, 2);
});
test("formatMoney usa dólares y formatDate no inventa fechas", () => {
  assert.match(formatMoney(12.5), /12[.,]50/);
  assert.match(formatMoney(0), /0/);
  assert.equal(formatDate("no-es-fecha"), "Fecha no disponible");
  assert.equal(formatDate(""), "Fecha no disponible");
  assert.notEqual(formatDate("2026-01-02T10:00:00.000Z"), "Fecha no disponible");
});
test("las etiquetas de cliente y técnico no inventan nombres", () => {
  assert.equal(clientLabel(repairA), "Cliente cli-1");
  assert.equal(technicianLabel(repairA), "Técnico tec-1");
  assert.equal(technicianLabel(mapRepair({ ...rawRepair, technician_id: "" })), "Sin asignar");
  assert.equal(clientLabel(mapRepair({ ...rawRepair, client_id: "" })), "Cliente sin registrar");
  assert.equal(roleLabel("admin"), "Administrador");
  assert.equal(roleLabel("technician"), "Técnico");
});
test("errorCode lee el código sin depender de una clase concreta y describe errores conocidos", () => {
  assert.equal(errorCode({ code: "FORBIDDEN" }), "FORBIDDEN");
  assert.equal(errorCode(new Error("sin código")), "UNKNOWN_ERROR");
  assert.equal(errorCode(null), "UNKNOWN_ERROR");
  assert.notEqual(describeApiError("TRANSPORT_ERROR"), describeApiError("OTRO"));
  assert.match(describeApiError("OTRO"), /OTRO/);
});
test("los errores de imagen y credenciales tienen un mensaje propio, no el genérico", () => {
  for (const code of ["INVALID_IMAGE", "IMAGE_UPLOAD_FAILED", "INVALID_CREDENTIALS"]) {
    const message = describeApiError(code);
    assert.ok(!message.includes("error inesperado"), code);
    assert.ok(!message.includes(code), code);
  }
});
test("los errores de estructura de hojas y acceso restringido tienen un mensaje propio", () => {
  for (const code of ["SCHEMA_MISMATCH", "RESTRICT_SHEET_ACCESS"]) {
    const message = describeApiError(code);
    assert.ok(!message.includes("error inesperado"), code);
    assert.ok(!message.includes(code), code);
  }
});

function fakeClient(overrides = {}) {
  return { call: async () => ({}), ...overrides };
}

test("con sesión carga el dashboard y todas las páginas de reparaciones", async () => {
  const calls = [];
  const client = fakeClient({
    call: async (action, payload) => {
      calls.push({ action, payload });
      if (action === "dashboard.get") return { total: 2, by_status: { repairing: 1, ready: 1 } };
      if (action === "repairs.list") return payload.offset === 0
        ? { items: [rawRepair, { id: "malo", status: "inventado" }], next_offset: 2 }
        : { items: [{ ...rawRepair, id: "rep-2", status: "ready" }], next_offset: null };
      throw new Error(`acción inesperada: ${action}`);
    },
  });
  const state = await loadWorkspace(client);
  assert.equal(state.status, "ready");
  assert.equal(state.repairs.length, 2);
  assert.equal(state.skipped, 1);
  assert.equal(state.dashboard.total, 2);
  assert.equal(state.truncated, false);
  assert.deepEqual(calls.map((call) => call.action), ["dashboard.get", "repairs.list", "repairs.list"]);
  assert.deepEqual(calls[1].payload, { offset: 0, limit: 100 });
});
test("una sesión vencida vuelve al estado sin sesión y otros errores se conservan", async () => {
  const expired = fakeClient({ call: async () => { throw { code: "UNAUTHENTICATED" }; } });
  assert.deepEqual(await loadWorkspace(expired), { status: "signed-out" });
  const forbidden = fakeClient({ call: async () => { throw { code: "FORBIDDEN" }; } });
  assert.deepEqual(await loadWorkspace(forbidden), { status: "error", code: "FORBIDDEN" });
});
test("un dashboard inválido se informa como respuesta inválida", async () => {
  const client = fakeClient({ call: async (action) => action === "dashboard.get" ? { total: "muchos" } : { items: [], next_offset: null } });
  assert.deepEqual(await loadWorkspace(client), { status: "error", code: "INVALID_RESPONSE" });
});
test("loadRepairs corta al llegar al límite de páginas y lo informa", async () => {
  let page = 0;
  const client = fakeClient({ call: async () => ({ items: [rawRepair], next_offset: ++page }) });
  const result = await loadRepairs(client);
  assert.equal(result.repairs.length, 10);
  assert.equal(result.truncated, true);
});

test("requiresLogin nunca deja el caparazón visible sin sesión", () => {
  assert.equal(requiresLogin(true, "ready"), false);
  assert.equal(requiresLogin(true, "loading"), false);
  assert.equal(requiresLogin(true, "checking"), false);
  for (const status of ["signed-out", "unconfigured", "unavailable", "error"]) {
    assert.equal(requiresLogin(true, status), status === "signed-out", status);
    assert.equal(requiresLogin(false, status), true, status);
  }
});

test("el técnico ve sus módulos operativos y la actividad de sus reparaciones", () => {
  const labels = modulesFor("technician").map((module) => module.label);
  assert.deepEqual(labels, ["Resumen", "Reparaciones", "Clientes", "Actividad"]);
  for (const hidden of ["Técnicos", "Usuarios", "Configuración"]) assert.ok(!labels.includes(hidden), hidden);
  const activity = modules.find((module) => module.label === "Actividad");
  assert.equal(activity.prepared, true);
});
test("el administrador conserva todos los módulos en el mismo orden", () => {
  assert.deepEqual(modulesFor("admin").map((module) => module.label), modules.map((module) => module.label));
});
test("el módulo Técnicos está habilitado y sigue reservado al administrador", () => {
  assert.equal(modules.find((module) => module.label === "Técnicos").prepared, true);
  assert.ok(modulesFor("admin").some((module) => module.label === "Técnicos"));
  assert.ok(!modulesFor("technician").some((module) => module.label === "Técnicos"));
});
test("el módulo Usuarios está habilitado y sigue reservado al administrador", () => {
  assert.equal(modules.find((module) => module.label === "Usuarios").prepared, true);
  assert.ok(modulesFor("admin").some((module) => module.label === "Usuarios"));
  assert.ok(!modulesFor("technician").some((module) => module.label === "Usuarios"));
});
test("el módulo Configuración está habilitado y sigue reservado al administrador", () => {
  assert.equal(modules.find((module) => module.label === "Configuración").prepared, true);
  assert.ok(modulesFor("admin").some((module) => module.label === "Configuración"));
  assert.ok(!modulesFor("technician").some((module) => module.label === "Configuración"));
});
test("un rol desconocido recibe el menor conjunto de módulos", () => {
  assert.deepEqual(modulesFor(null).map((module) => module.label), modulesFor("technician").map((module) => module.label));
});
test("resolveSection mantiene solo secciones visibles y vuelve al resumen", () => {
  assert.equal(resolveSection("admin", "Usuarios"), "Usuarios");
  assert.equal(resolveSection("admin", "Resumen"), "Resumen");
  assert.equal(resolveSection("technician", "Clientes"), "Clientes");
  assert.equal(resolveSection("technician", "Actividad"), "Actividad");
  for (const hidden of ["Técnicos", "Usuarios", "Configuración", "inventada"]) {
    assert.equal(resolveSection("technician", hidden), "Resumen", hidden);
  }
  assert.equal(resolveSection(null, "Reparaciones"), "Reparaciones");
  assert.equal(resolveSection(null, "Usuarios"), "Resumen");
  assert.equal(resolveSection(null, "Actividad"), "Actividad");
});
test("el resumen del técnico describe su propia carga por estado", () => {
  const dashboard = { total: 7, byStatus: { received: 1, diagnosing: 2, awaiting_approval: 1, repairing: 2, ready: 1, delivered: 0, cancelled: 0 } };
  const cards = technicianSummary(dashboard);
  assert.deepEqual(cards.map((card) => card.status), [...technicianSummaryStatuses]);
  assert.deepEqual(cards.map((card) => card.count), [1, 2, 1, 2, 1]);
  assert.equal(cards.reduce((sum, card) => sum + card.count, 0), dashboard.total);
  for (const card of cards) {
    assert.ok(card.label, card.status);
    assert.ok(card.description, card.status);
    assert.ok(!/taller/i.test(`${card.label} ${card.description}`), card.status);
  }
});
test("el resumen del técnico no inventa conteos ausentes y no muestra estados cerrados", () => {
  const cards = technicianSummary({ total: 0, byStatus: { received: 0, diagnosing: 0, awaiting_approval: 0, repairing: 0, ready: 0, delivered: 3, cancelled: 1 } });
  assert.deepEqual(cards.map((card) => card.count), [0, 0, 0, 0, 0]);
  assert.ok(!cards.some((card) => card.status === "delivered" || card.status === "cancelled"));
});

const pendingCancellation = { activity_id: "act-1", requested_by: "user-1", requested_at: "2026-02-01T12:00:00.000Z" };
const openRepair = { technicianId: "tec-1", status: "repairing" };

test("mapCancellation acepta la solicitud completa y rechaza respuestas incompletas", () => {
  assert.deepEqual(mapCancellation({ repair_id: "rep-1", pending: null }), { repairId: "rep-1", pending: null });
  assert.deepEqual(mapCancellation({ repair_id: "rep-1", pending: pendingCancellation }), {
    repairId: "rep-1",
    pending: { activityId: "act-1", requestedBy: "user-1", requestedAt: "2026-02-01T12:00:00.000Z" },
  });
  for (const raw of [
    null, [], "texto", {},
    { repair_id: "" },
    { repair_id: "rep-1" },
    { repair_id: "rep-1", pending: "x" },
    { repair_id: "rep-1", pending: { ...pendingCancellation, activity_id: "" } },
    { repair_id: "rep-1", pending: { ...pendingCancellation, requested_by: undefined } },
    { repair_id: "rep-1", pending: { ...pendingCancellation, requested_at: " " } },
  ]) assert.equal(mapCancellation(raw), null);
});

test("solo el técnico asignado solicita la cancelación de una reparación abierta y sin solicitud", () => {
  assert.equal(canRequestCancellation("technician", openRepair, null), true);
  for (const status of ["received", "diagnosing", "awaiting_approval", "ready"]) {
    assert.equal(canRequestCancellation("technician", { ...openRepair, status }, null), true, status);
  }
  for (const status of ["delivered", "cancelled"]) {
    assert.equal(isCancellationOpen(status), false, status);
    assert.equal(canRequestCancellation("technician", { ...openRepair, status }, null), false, status);
  }
  assert.equal(canRequestCancellation("technician", { ...openRepair, technicianId: "" }, null), false);
  assert.equal(canRequestCancellation("technician", openRepair, pendingCancellation), false);
  assert.equal(canRequestCancellation("admin", openRepair, null), false);
  assert.equal(canRequestCancellation(null, openRepair, null), false);
});

test("solo el administrador resuelve una solicitud pendiente de una reparación abierta", () => {
  assert.equal(canResolveCancellation("admin", openRepair, pendingCancellation), true);
  assert.equal(canResolveCancellation("admin", openRepair, null), false);
  assert.equal(canResolveCancellation("admin", { ...openRepair, status: "cancelled" }, pendingCancellation), false);
  assert.equal(canResolveCancellation("admin", { ...openRepair, status: "delivered" }, pendingCancellation), false);
  assert.equal(canResolveCancellation("technician", openRepair, pendingCancellation), false);
  assert.equal(canResolveCancellation(null, openRepair, pendingCancellation), false);
});

test("los errores de cancelación tienen un mensaje propio en español", () => {
  for (const code of ["ALREADY_REQUESTED", "NO_PENDING_REQUEST", "INVALID_STATUS"]) {
    const message = describeApiError(code);
    assert.ok(message.length > 0, code);
    assert.ok(!message.includes("error inesperado"), code);
    assert.ok(!message.includes(code), code);
  }
});
test("el error de registros relacionados al eliminar tiene un mensaje propio", () => {
  const message = describeApiError("RELATED_RECORDS");
  assert.ok(!message.includes("error inesperado"));
  assert.ok(!message.includes("RELATED_RECORDS"));
});
test("el duplicado de cliente explica que ya existe por teléfono o correo y sugiere buscarlo", () => {
  assert.equal(describeClientApiError("ALREADY_EXISTS"), clientAlreadyExistsMessage);
  assert.match(clientAlreadyExistsMessage, /cliente/);
  assert.match(clientAlreadyExistsMessage, /teléfono o correo/);
  assert.match(clientAlreadyExistsMessage, /busca/);
  // clients.search only matches name, last name or phone: never promise email search.
  assert.match(clientAlreadyExistsMessage, /nombre o teléfono/);
  // Other codes keep the shared copy so users and technicians see their own context.
  assert.equal(describeClientApiError("CONFLICT"), describeApiError("CONFLICT"));
  assert.equal(describeClientApiError("OTRO"), describeApiError("OTRO"));
});
