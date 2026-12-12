import { repairStatuses } from "@/contracts/domain";
import type { ClientRef, DashboardSummary, DiagnosisRecord, DeviceType, RepairImage, RepairRecord, RepairStatus, Role } from "@/contracts/domain";

/** Presentation state of the workspace. It never fabricates records. */
export type WorkspaceState =
  | { status: "unconfigured" }
  | { status: "checking" }
  | { status: "unavailable"; code: string }
  | { status: "signed-out" }
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; repairs: readonly RepairRecord[]; dashboard: DashboardSummary; skipped: number; truncated: boolean };

/**
 * The workshop shell is only reachable with a session. Without a user, or
 * after the API reports the session ended, the login takes the whole screen.
 */
export function requiresLogin(hasUser: boolean, status: WorkspaceState["status"]): boolean {
  return !hasUser || status === "signed-out";
}

export const deviceLabels: Record<DeviceType, string> = {
  smartphone: "Teléfono", tablet: "Tablet", laptop: "Portátil",
  desktop: "Computadora de escritorio", smartwatch: "Reloj inteligente", other: "Otro dispositivo",
};

const statusSet: ReadonlySet<string> = new Set(repairStatuses);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
function readNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}
function readInteger(value: unknown): number | null {
  const parsed = readNumber(value);
  return parsed !== null && Number.isInteger(parsed) ? parsed : null;
}

/** Normalize a backend repair row. Optional display names are used only when the API provides them. */
export function mapRepair(raw: unknown): RepairRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const status = readString(row.status);
  if (!id || !status || !statusSet.has(status)) return null;
  const deviceType = readString(row.device_type);
  return {
    id,
    device: readString(row.device) ?? "",
    deviceType: deviceType && Object.hasOwn(deviceLabels, deviceType) ? deviceType as DeviceType : "other",
    issue: readString(row.reported_issue) ?? "",
    status: status as RepairStatus,
    clientId: readString(row.client_id) ?? "",
    clientName: readString(row.customer_name) ?? readString(row.client_name),
    technicianId: readString(row.technician_id) ?? "",
    technicianName: readString(row.technician_name),
    estimatedCost: readNumber(row.estimated_cost),
    finalCost: readNumber(row.final_cost),
    receivedAt: readString(row.created_at) ?? "",
    updatedAt: readString(row.updated_at) ?? "",
    version: readInteger(row.version) ?? 0,
  };
}

export function mapDashboard(raw: unknown): DashboardSummary | null {
  const row = record(raw);
  if (!row) return null;
  const total = readInteger(row.total);
  if (total === null) return null;
  const counts = record(row.by_status) ?? {};
  const byStatus = Object.fromEntries(
    repairStatuses.map((status) => [status, readInteger(counts[status]) ?? 0]),
  ) as Record<RepairStatus, number>;
  return { total, byStatus };
}

export function mapDiagnosis(raw: unknown): DiagnosisRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const repairId = readString(row.repair_id);
  const description = readString(row.description);
  if (!id || !repairId || !description) return null;
  return {
    id, repairId, description,
    authorId: readString(row.author_id) ?? "",
    createdAt: readString(row.created_at) ?? "",
  };
}

/** A cancellation request the backend derives from the activity ledger. */
export interface CancellationPending {
  activityId: string;
  requestedBy: string;
  requestedAt: string;
}

export interface CancellationState {
  repairId: string;
  pending: CancellationPending | null;
}

/**
 * Normalize `repairs.cancellation`. A pending request is only accepted with
 * its full identity: a partial row is reported as invalid, never invented.
 */
export function mapCancellation(raw: unknown): CancellationState | null {
  const row = record(raw);
  if (!row) return null;
  const repairId = readString(row.repair_id);
  if (!repairId) return null;
  if (row.pending === null) return { repairId, pending: null };
  const pending = record(row.pending);
  if (!pending) return null;
  const activityId = readString(pending.activity_id);
  const requestedBy = readString(pending.requested_by);
  const requestedAt = readString(pending.requested_at);
  if (!activityId || !requestedBy || !requestedAt) return null;
  return { repairId, pending: { activityId, requestedBy, requestedAt } };
}

/** Delivered and cancelled repairs are closed: no cancellation request is possible. */
export function isCancellationOpen(status: RepairStatus): boolean {
  return status !== "delivered" && status !== "cancelled";
}

/**
 * Technician request control. Only the assigned technician, only while the
 * repair is open and has no pending request. The backend re-authorizes.
 */
export function canRequestCancellation(
  role: Role | null,
  repair: Pick<RepairRecord, "technicianId" | "status">,
  pending: CancellationPending | null,
): boolean {
  return role === "technician" && repair.technicianId !== "" && isCancellationOpen(repair.status) && pending === null;
}

/** Admin resolution controls exist only while a request is pending on an open repair. */
export function canResolveCancellation(
  role: Role | null,
  repair: Pick<RepairRecord, "status">,
  pending: CancellationPending | null,
): boolean {
  return role === "admin" && pending !== null && isCancellationOpen(repair.status);
}

export function mapClientRef(raw: unknown): ClientRef | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const firstName = readString(row.first_name);
  const lastName = readString(row.last_name);
  if (!id || !firstName || !lastName) return null;
  return { id, firstName, lastName, phone: readString(row.phone) ?? "" };
}

/**
 * Accept only https URLs served by the exact ImgBB host. Used before any URL
 * reaches an <img> src as defense in depth; the backend remains the authority.
 */
export function isSafeImgbbUrl(value: string): boolean {
  if (!value.startsWith("https://")) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "i.ibb.co";
  } catch {
    return false;
  }
}

/** Accessible, numbered description for a repair photo; the index is zero-based. */
export function photoAltText(index: number): string {
  return `Foto ${index + 1} de la reparación`;
}

/**
 * Upload and delete controls mirror the backend rule: administrator, or the
 * technician assigned to the repair. The backend re-authorizes every call.
 */
export function canManageRepairPhotos(role: Role | null, repair: Pick<RepairRecord, "technicianId">): boolean {
  return role === "admin" || (role === "technician" && repair.technicianId !== "");
}

/** Stable list key for a photo: the backend id when present, otherwise the URL. */
export function imageKey(image: RepairImage, index: number): string {
  return image.id !== "" ? image.id : `${image.url}-${index}`;
}

/**
 * Final cost visibility in the repair card. The backend already limits a
 * technician to their assigned repairs, so seeing it read-only is allowed for
 * both known roles; editing it stays administrator-only. An unknown role gets
 * the least access.
 */
export function canViewFinalCost(role: Role | null): boolean {
  return role === "admin" || role === "technician";
}

/**
 * Normalize an ImgBB reference. Only the URL the backend validated is accepted.
 * The id is required by the delete contract; a legacy backend without it keeps
 * the photo visible but read-only.
 */
export function mapRepairImage(raw: unknown): RepairImage | null {
  const row = record(raw);
  if (!row) return null;
  const url = readString(row.url);
  const repairId = readString(row.repair_id);
  const version = readInteger(row.version);
  if (!url || !repairId || version === null) return null;
  if (!isSafeImgbbUrl(url)) return null;
  return { id: readString(row.id) ?? "", url, repairId, version };
}

/**
 * Normalize `images.list`. Accepts the documented item array and the
 * `{ items }` envelope so a backend rollout cannot hide every photo.
 */
export function mapImageList(raw: unknown): RepairImage[] | null {
  const list = Array.isArray(raw) ? raw : record(raw)?.items;
  if (!Array.isArray(list)) return null;
  return list.map(mapRepairImage).filter((item): item is RepairImage => item !== null);
}

/** Hard limits mirroring the backend: it validates the real bytes again. */
export const imageMaxBytes = 2 * 1024 * 1024;
export const imageTypes = ["image/png", "image/jpeg"] as const;

export interface ImageFileDescriptor { name: string; type: string; size: number }

/** Client-side pre-check so an invalid file never leaves the browser. */
export function validateImageFile(file: ImageFileDescriptor): string | null {
  if (!(imageTypes as readonly string[]).includes(file.type)) return "Selecciona una imagen PNG o JPEG.";
  if (file.size <= 0) return "El archivo está vacío. Elige otra imagen.";
  if (file.size > imageMaxBytes) return "La imagen supera 2 MiB. Elige un archivo más pequeño.";
  return null;
}

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 without a data URI prefix: the backend forwards exactly this string. */
export function encodeBase64(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += base64Alphabet[first >> 2];
    output += base64Alphabet[((first & 3) << 4) | ((second ?? 0) >> 4)];
    output += second === undefined ? "=" : base64Alphabet[((second & 15) << 2) | ((third ?? 0) >> 6)];
    output += third === undefined ? "=" : base64Alphabet[third & 63];
  }
  return output;
}

/** Read the error code without relying on a single ApiError class instance. */
export function errorCode(error: unknown): string {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && code !== "") return code;
  }
  return "UNKNOWN_ERROR";
}

export function isUnauthenticated(error: unknown): boolean {
  return errorCode(error) === "UNAUTHENTICATED";
}

const apiErrorMessages: Record<string, string> = {
  TRANSPORT_ERROR: "No pudimos comunicarnos con el servicio de Apps Script. Revisa tu conexión a internet e intenta de nuevo.",
  HTTP_ERROR: "El servicio respondió con un error HTTP. Intenta de nuevo más tarde.",
  INVALID_RESPONSE: "El servicio devolvió una respuesta inesperada. Revisa la versión desplegada de Apps Script.",
  INVALID_ENDPOINT: "La dirección del servicio no es válida. Debe ser la URL /exec de tu implementación de Apps Script.",
  UNAUTHENTICATED: "Tu sesión venció o no está iniciada. Inicia sesión de nuevo.",
  INVALID_CREDENTIALS: "El correo o la contraseña no son correctos.",
  API_NOT_ENABLED: "La API todavía no está habilitada en Apps Script.",
  AUTH_VALIDATION_REQUIRED: "Falta completar la validación de autenticación en Apps Script.",
  FORBIDDEN: "Tu cuenta no tiene permiso para esta operación.",
  RATE_LIMITED: "Demasiados intentos seguidos. Espera unos minutos antes de reintentar.",
  SERVICE_UNAVAILABLE: "El servicio no está disponible en este momento.",
  BUSY_RETRY: "El taller está procesando otra operación. Intenta de nuevo en unos segundos.",
  RECOVERY_REQUIRED: "Hay una operación pendiente de revisión. Contacta al administrador del taller.",
  CONFIGURATION_REQUIRED: "La configuración del servicio está incompleta.",
  INVALID_IMAGE: "La imagen no es válida. Usa un archivo PNG o JPEG de hasta 2 MiB.",
  IMAGE_UPLOAD_FAILED: "No pudimos subir la foto. Intenta de nuevo en unos minutos.",
  SCHEMA_NOT_READY: "La base de datos del taller no está preparada.",
  SCHEMA_MISMATCH: "La estructura de la base de datos del taller no coincide con la esperada. Un administrador debe revisar las hojas de cálculo.",
  RESTRICT_SHEET_ACCESS: "La hoja de cálculo debe seguir siendo privada. Un administrador debe revisar el acceso en Google Drive.",
  NOT_FOUND: "El registro ya no existe o no tienes acceso a él.",
  CONFLICT: "El registro cambió desde que lo abriste. Actualiza y vuelve a intentar.",
  ALREADY_REQUESTED: "Ya hay una solicitud de cancelación pendiente para esta reparación.",
  NO_PENDING_REQUEST: "La reparación no tiene una solicitud de cancelación pendiente. Actualiza la ficha para ver el estado actual.",
  INVALID_STATUS: "El estado actual de la reparación no permite esta operación.",
  INVALID_ASSIGNMENT: "La asignación del técnico no es válida.",
  RELATED_RECORDS: "El registro tiene datos relacionados y no se puede eliminar. Revisa los diagnósticos u otros movimientos asociados.",
  ALREADY_EXISTS: "Ya existe un registro con esos datos.",
  LAST_ADMIN: "No puedes desactivar tu propia cuenta. Otra persona administradora debe hacerlo.",
  CLIENT_REQUIRED: "Selecciona o crea un cliente antes de guardar.",
  INVALID_INPUT: "Alguno de los datos enviados no es válido. Revísalos e intenta de nuevo.",
};
export function describeApiError(code: string): string {
  return apiErrorMessages[code] ?? `Ocurrió un error inesperado (${code}).`;
}

/**
 * The backend reports ALREADY_EXISTS when a client repeats a phone or email.
 * The clients module and reception share this copy; other contexts keep the
 * generic message because the code also covers accounts and technician rows.
 */
export const clientAlreadyExistsMessage = "Ya existe un cliente con ese teléfono o correo; busca el cliente por nombre o teléfono antes de crear otro.";

/** Error copy with a client-specific hint for duplicate rows. */
export function describeClientApiError(code: string): string {
  return code === "ALREADY_EXISTS" ? clientAlreadyExistsMessage : describeApiError(code);
}

export function filterRepairs(repairs: readonly RepairRecord[], query: string, status: string): RepairRecord[] {
  const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();
  const needle = normalize(query);
  return repairs.filter((repair) => {
    if (status !== "all" && repair.status !== status) return false;
    if (!needle) return true;
    const haystack = [repair.id, repair.device, repair.issue, repair.clientName ?? "", repair.clientId, repair.technicianName ?? ""].join(" ");
    return normalize(haystack).includes(needle);
  });
}

export const formatMoney = (value: number) => new Intl.NumberFormat("es-EC", { style: "currency", currency: "USD" }).format(value);

const dateFormatter = new Intl.DateTimeFormat("es-EC", { dateStyle: "medium", timeStyle: "short" });
export function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? dateFormatter.format(date) : "Fecha no disponible";
}

export const shortId = (id: string) => id.slice(0, 8);
export const clientLabel = (repair: RepairRecord) => repair.clientName ?? (repair.clientId ? `Cliente ${shortId(repair.clientId)}` : "Cliente sin registrar");
export const technicianLabel = (repair: RepairRecord) => repair.technicianName ?? (repair.technicianId ? `Técnico ${shortId(repair.technicianId)}` : "Sin asignar");
export const clientDisplayName = (client: ClientRef) => `${client.firstName} ${client.lastName}`;
export const roleLabel = (role: Role) => role === "admin" ? "Administrador" : "Técnico";

/**
 * Shell module in display order. `prepared` still gates visibility (a technician
 * only sees Actividad while it is prepared); every module is prepared today, so
 * the shell no longer renders an "upcoming" variant.
 */
export interface ModuleDefinition { label: string; prepared: boolean }

export const modules: readonly ModuleDefinition[] = [
  { label: "Resumen", prepared: true },
  { label: "Reparaciones", prepared: true },
  { label: "Clientes", prepared: true },
  { label: "Técnicos", prepared: true },
  { label: "Usuarios", prepared: true },
  { label: "Actividad", prepared: true },
  { label: "Configuración", prepared: true },
];

const technicianBaseModules: ReadonlySet<string> = new Set(["Resumen", "Reparaciones", "Clientes"]);

/**
 * Modules a role may see in the shell. Unknown roles get the least set. A
 * technician sees Actividad once it is functional, scoped by the backend to
 * their own assigned repairs. Hiding navigation is not authorization: the
 * backend still checks every call.
 */
export function modulesFor(role: Role | null): ModuleDefinition[] {
  if (role === "admin") return [...modules];
  return modules.filter((module) => technicianBaseModules.has(module.label) || (module.label === "Actividad" && module.prepared));
}

/** Keep the requested section only when the role can see it; otherwise fall back to the summary. */
export function resolveSection(role: Role | null, requested: string): string {
  return modulesFor(role).some((module) => module.label === requested) ? requested : "Resumen";
}

/** Statuses that make up a technician's own workload, in workflow order. */
export const technicianSummaryStatuses = ["received", "diagnosing", "awaiting_approval", "repairing", "ready"] as const;

export interface TechnicianSummaryCard {
  status: (typeof technicianSummaryStatuses)[number];
  label: string;
  description: string;
  count: number;
}

const technicianSummaryCopy: Record<(typeof technicianSummaryStatuses)[number], { label: string; description: string }> = {
  received: { label: "Recibidos", description: "Equipos recién ingresados a tu cargo." },
  diagnosing: { label: "En diagnóstico", description: "Equipos que estás revisando." },
  awaiting_approval: { label: "Por aprobar", description: "Esperando la respuesta del cliente." },
  repairing: { label: "En reparación", description: "Trabajo en curso en tus manos." },
  ready: { label: "Listos", description: "Preparados para la entrega." },
};

/**
 * Cards for the technician summary. Counts come from the backend dashboard,
 * which already limits them to the signed-in technician's assigned repairs:
 * no workshop-wide or other-technician metric is derived here.
 */
export function technicianSummary(dashboard: DashboardSummary): TechnicianSummaryCard[] {
  return technicianSummaryStatuses.map((status) => ({ status, ...technicianSummaryCopy[status], count: dashboard.byStatus[status] }));
}

export interface ReceptionDraft {
  first_name: string;
  last_name: string;
  phone: string;
  email: string;
  device_type: DeviceType | "";
  device: string;
  issue: string;
  estimated_cost: string;
}

export const emptyReception: ReceptionDraft = {
  first_name: "", last_name: "", phone: "", email: "",
  device_type: "", device: "", issue: "", estimated_cost: "",
};

export type ReceptionErrors = Partial<Record<keyof ReceptionDraft, string>>;

export type ReceptionOperation = "client" | "repair";

const clientDraftFields: ReadonlySet<keyof ReceptionDraft> = new Set(["first_name", "last_name", "phone", "email"]);

/**
 * Create request a reception field belongs to. Editing a field invalidates only
 * that operation's request_id, so retrying after a partial save replays the
 * unchanged operation instead of repeating it under a fresh id.
 */
export function receptionDraftOperation(key: keyof ReceptionDraft): ReceptionOperation {
  return clientDraftFields.has(key) ? "client" : "repair";
}

export function validateReception(draft: ReceptionDraft, step: number): ReceptionErrors {
  const errors: ReceptionErrors = {};
  if (step === 0 || step === 2) {
    if (!draft.first_name.trim()) errors.first_name = "Escribe el nombre del cliente.";
    if (!draft.last_name.trim()) errors.last_name = "Escribe el apellido del cliente.";
    if (!draft.phone.trim()) errors.phone = "Escribe un teléfono de contacto.";
    if (draft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
      errors.email = "Revisa el formato del correo electrónico.";
    }
  }
  if (step === 1 || step === 2) {
    if (!Object.hasOwn(deviceLabels, draft.device_type)) errors.device_type = "Selecciona el tipo de dispositivo.";
    if (!draft.device.trim()) errors.device = "Escribe la marca y el modelo del equipo.";
    if (!draft.issue.trim()) errors.issue = "Describe la falla reportada por el cliente.";
    if (draft.estimated_cost.trim() && (!Number.isFinite(Number(draft.estimated_cost)) || Number(draft.estimated_cost) < 0)) {
      errors.estimated_cost = "Escribe un monto válido de cero o más, o deja el campo vacío.";
    }
  }
  return errors;
}
