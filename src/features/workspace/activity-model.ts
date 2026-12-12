import { repairStatuses, statusLabels } from "@/contracts/domain";
import type { ActivityRecord, RepairStatus, Role } from "@/contracts/domain";

/**
 * Pure presentation logic for the activity log. The backend authorizes and
 * filters every row per request; this module only normalizes what it already
 * returned and never widens that set.
 */

export interface ActivityPage {
  items: ActivityRecord[];
  nextOffset: number | null;
  skipped: number;
}

const statusSet: ReadonlySet<string> = new Set(repairStatuses);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Normalize one ledger row from `activity.list`. Identity and action are the
 * minimum to display it; every other field stays empty when the API omits it.
 */
export function mapActivity(raw: unknown): ActivityRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const action = readString(row.action);
  if (!id || !action) return null;
  return {
    id,
    actorId: readString(row.actor_id) ?? "",
    action,
    entity: readString(row.entity) ?? "",
    entityId: readString(row.entity_id) ?? "",
    repairId: readString(row.repair_id),
    createdAt: readString(row.created_at) ?? "",
    changes: readString(row.changes),
  };
}

/** Read one `activity.list` page without inventing rows. Null means a malformed envelope. */
export function mapActivityPage(raw: unknown): ActivityPage | null {
  const row = record(raw);
  if (!row || !Array.isArray(row.items)) return null;
  const items: ActivityRecord[] = [];
  let skipped = 0;
  for (const item of row.items) {
    const mapped = mapActivity(item);
    if (mapped) items.push(mapped); else skipped++;
  }
  const nextOffset = typeof row.next_offset === "number" && Number.isInteger(row.next_offset) && row.next_offset >= 0
    ? row.next_offset
    : null;
  return { items, nextOffset, skipped };
}

/**
 * Spanish label per backend action. Unknown actions fall back to the raw code:
 * the interface never guesses what an operation did.
 */
const actionLabels: Record<string, string> = {
  "clients.create": "Cliente registrado",
  "clients.update": "Cliente actualizado",
  "clients.delete": "Cliente eliminado",
  "repairs.create": "Reparación recibida",
  "repairs.update": "Reparación actualizada",
  "repairs.assign": "Técnico asignado",
  "repairs.status": "Estado actualizado",
  "repairs.delete": "Reparación eliminada",
  "repairs.cancel_request": "Cancelación solicitada",
  "repairs.cancel_approve": "Cancelación aprobada",
  "repairs.cancel_reject": "Cancelación rechazada",
  "diagnoses.create": "Diagnóstico registrado",
  "images.upload": "Foto agregada",
  "users.create": "Cuenta creada",
  "users.update": "Acceso actualizado",
  "users.password": "Contraseña restablecida",
  "technicians.create": "Técnico registrado",
  "technicians.update": "Técnico actualizado",
  "settings.set": "Configuración actualizada",
};

export function activityActionLabel(action: string): string {
  return Object.hasOwn(actionLabels, action) ? actionLabels[action] : action;
}

/** Singular Spanish name per backend table, used only for non-repair references. */
const entityLabels: Record<string, string> = {
  Clientes: "Cliente",
  Reparaciones: "Reparación",
  Diagnósticos: "Diagnóstico",
  Usuarios: "Cuenta",
  Técnicos: "Técnico",
  Configuración: "Configuración",
  Sessions: "Sesión",
};

export function activityEntityLabel(entity: string): string {
  return Object.hasOwn(entityLabels, entity) ? entityLabels[entity] : entity;
}

/** Repair reference when the row belongs to one; otherwise the affected entity. */
export function activityReference(activity: ActivityRecord): string | null {
  if (activity.repairId) return `Reparación ${activity.repairId.slice(0, 8)}`;
  if (!activity.entityId) return null;
  const entity = activityEntityLabel(activity.entity);
  const id = activity.entityId.slice(0, 8);
  return entity ? `${entity} ${id}` : id;
}

/** The API returns only the actor identifier: show it shortened, never a name it did not send. */
export function activityActorLabel(actorId: string, currentUserId: string | null): string {
  if (!actorId) return "Actor no disponible";
  if (currentUserId !== null && actorId === currentUserId) return "Tú";
  return `Usuario ${actorId.slice(0, 8)}`;
}

export interface ActivityStatusChange {
  before: RepairStatus | null;
  after: RepairStatus;
}

/** Status transition read from the audit when the backend recorded one. */
export function activityStatusChange(activity: ActivityRecord): ActivityStatusChange | null {
  if (!activity.changes) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(activity.changes); } catch { return null; }
  const audit = record(parsed);
  const after = record(audit?.after);
  const next = readString(after?.status);
  if (!next || !statusSet.has(next)) return null;
  const before = record(audit?.before);
  const previous = readString(before?.status);
  return {
    before: previous && statusSet.has(previous) ? previous as RepairStatus : null,
    after: next as RepairStatus,
  };
}

export function activityStatusDetail(change: ActivityStatusChange): string {
  return change.before && change.before !== change.after
    ? `${statusLabels[change.before]} → ${statusLabels[change.after]}`
    : statusLabels[change.after];
}

/** Both workshop roles consult the log; the backend decides which rows each one receives. */
export function canViewActivity(role: Role | null): boolean {
  return role === "admin" || role === "technician";
}

/** What the current role may see, stated in the interface without promising more. */
export function activityScopeDescription(role: Role | null): string {
  if (role === "admin") return "Historial completo del taller: cada alta, cambio, asignación y diagnóstico registrado.";
  if (role === "technician") return "Solo los movimientos de las reparaciones asignadas a tu usuario.";
  return "Sin alcance definido para este rol.";
}

/** `FORBIDDEN` also covers deployments that do not expose activity.list yet. */
export function isActivityAccessDenied(code: string): boolean {
  return code === "FORBIDDEN";
}
