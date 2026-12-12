import type { Role, TechnicianRecord, UserAccountRef } from "@/contracts/domain";

/**
 * Pure presentation logic for the technician directory. It never replaces the
 * backend: permissions, account linkage and version checks are decided there.
 */

/** Editable technician fields; names mirror the backend request contract. */
export interface TechnicianDraft {
  user_id: string;
  display_name: string;
  available: boolean;
}

/** Create starts available: the backend always creates technician profiles available. */
export const emptyTechnicianDraft: TechnicianDraft = { user_id: "", display_name: "", available: true };

export type TechnicianFormErrors = Partial<Record<keyof TechnicianDraft, string>>;

/** Length limit mirroring the backend; it validates the real request again. */
export const technicianFieldLimits = { display_name: 150 } as const;

export interface TechnicianPage {
  items: TechnicianRecord[];
  nextOffset: number | null;
  skipped: number;
}

export interface AccountPage {
  items: UserAccountRef[];
  nextOffset: number | null;
  skipped: number;
}

/** Only the administrator manages technicians; the backend enforces it per request. */
export function canManageTechnicians(role: Role | null): boolean {
  return role === "admin";
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
function readInteger(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}
/** Sheets may return booleans or their text form; mirror the backend's check. */
function readBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

function readPage<T>(raw: unknown, mapItem: (item: unknown) => T | null): { items: T[]; nextOffset: number | null; skipped: number } | null {
  const row = record(raw);
  if (!row || !Array.isArray(row.items)) return null;
  const items: T[] = [];
  let skipped = 0;
  for (const item of row.items) {
    const mapped = mapItem(item);
    if (mapped) items.push(mapped); else skipped++;
  }
  const nextOffset = typeof row.next_offset === "number" && Number.isInteger(row.next_offset) && row.next_offset >= 0
    ? row.next_offset
    : null;
  return { items, nextOffset, skipped };
}

/**
 * Normalize one technician row. Rows without identity, name or a usable version
 * are skipped: editing requires the current version.
 */
export function mapTechnicianRecord(raw: unknown): TechnicianRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const displayName = readString(row.display_name);
  const version = readInteger(row.version);
  if (!id || !displayName || version === null) return null;
  return {
    id,
    userId: readString(row.user_id) ?? "",
    displayName,
    available: readBoolean(row.available),
    createdAt: readString(row.created_at) ?? "",
    version,
  };
}

/** Read one `technicians.list` page without inventing rows. Null means a malformed envelope. */
export function mapTechnicianPage(raw: unknown): TechnicianPage | null {
  return readPage(raw, mapTechnicianRecord);
}

/** Normalize one `users.list` row used to link a technician profile. */
export function mapUserAccount(raw: unknown): UserAccountRef | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const email = readString(row.email);
  const role = readString(row.role);
  if (!id || !email || (role !== "admin" && role !== "technician")) return null;
  return { id, email, role, active: readBoolean(row.active) };
}

/** Read one `users.list` page. Null means a malformed envelope. */
export function mapAccountPage(raw: unknown): AccountPage | null {
  return readPage(raw, mapUserAccount);
}

/** Accounts that can be linked: active technician accounts without a profile yet. */
export function linkableAccounts(accounts: readonly UserAccountRef[], technicians: readonly TechnicianRecord[]): UserAccountRef[] {
  const linked = new Set(technicians.map((technician) => technician.userId).filter((id) => id !== ""));
  return accounts.filter((account) => account.role === "technician" && account.active && !linked.has(account.id));
}

/** Email of the account linked to a technician, when it is among the loaded accounts. */
export function accountEmail(accounts: readonly UserAccountRef[], userId: string): string | null {
  if (!userId) return null;
  return accounts.find((account) => account.id === userId)?.email ?? null;
}

export function technicianAvailableLabel(available: boolean): string {
  return available ? "Disponible" : "No disponible";
}

/** Client-side validation mirroring the backend rules; the server rejects the real request. */
export function validateTechnicianDraft(draft: TechnicianDraft, editing: boolean): TechnicianFormErrors {
  const errors: TechnicianFormErrors = {};
  if (!editing && !draft.user_id.trim()) errors.user_id = "Selecciona la cuenta de acceso del técnico.";
  const name = draft.display_name.trim();
  if (!name) errors.display_name = "Escribe el nombre del técnico.";
  else if (name.length > technicianFieldLimits.display_name) errors.display_name = `El nombre admite hasta ${technicianFieldLimits.display_name} caracteres.`;
  return errors;
}

/** Same accent-insensitive normalization the backend applies to text searches. */
export function normalizeTechnicianText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();
}

/** Filter already loaded rows by name, identifier or linked email. */
export function filterTechnicians(technicians: readonly TechnicianRecord[], query: string, accounts: readonly UserAccountRef[] = []): TechnicianRecord[] {
  const needle = normalizeTechnicianText(query);
  if (!needle) return [...technicians];
  return technicians.filter((technician) => normalizeTechnicianText(
    [technician.displayName, technician.id, technician.userId, accountEmail(accounts, technician.userId) ?? ""].join(" "),
  ).includes(needle));
}
