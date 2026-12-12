import type { Role, UserRecord } from "@/contracts/domain";

/**
 * Pure presentation logic for the account directory. It never replaces the
 * backend: permissions, password rules and version checks are decided there.
 */

/** Editable account fields for creating a user; names mirror the backend request contract. */
export interface UserDraft {
  email: string;
  role: Role | "";
  password: string;
  confirm: string;
}

export const emptyUserDraft: UserDraft = { email: "", role: "", password: "", confirm: "" };

export type UserFormErrors = Partial<Record<keyof UserDraft, string>>;

/** Limits mirroring the backend; it validates the real request again. */
export const userFieldLimits = { email: 254, passwordMin: 8, passwordMax: 256 } as const;

/** New password for `users.password`; the confirmation never leaves the browser. */
export interface PasswordDraft {
  password: string;
  confirm: string;
}

export const emptyPasswordDraft: PasswordDraft = { password: "", confirm: "" };

export type PasswordFormErrors = Partial<Record<keyof PasswordDraft, string>>;

export interface UserPage {
  items: UserRecord[];
  nextOffset: number | null;
  skipped: number;
}

/** Only the administrator manages accounts; the backend enforces it per request. */
export function canManageUsers(role: Role | null): boolean {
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
 * Normalize one account row. Rows without identity, email, a known role or a
 * usable version are skipped: access changes require the current version.
 */
export function mapUserRecord(raw: unknown): UserRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const email = readString(row.email);
  const role = readString(row.role);
  const version = readInteger(row.version);
  if (!id || !email || (role !== "admin" && role !== "technician") || version === null) return null;
  return { id, email, role, active: readBoolean(row.active), version };
}

/** Read one `users.list` page without inventing rows. Null means a malformed envelope. */
export function mapUserPage(raw: unknown): UserPage | null {
  return readPage(raw, mapUserRecord);
}

/**
 * Length in Unicode code points. The backend counts code points and never
 * trims or normalizes passwords, so spaces and accents are significant.
 */
export function passwordLength(value: string): number {
  return [...value].length;
}

/** Client-side validation mirroring the backend; the server rejects the real request. */
export function validatePasswordDraft(draft: PasswordDraft): PasswordFormErrors {
  const errors: PasswordFormErrors = {};
  const length = passwordLength(draft.password);
  if (length === 0) errors.password = "Escribe una contraseña.";
  else if (length < userFieldLimits.passwordMin) errors.password = `La contraseña debe tener al menos ${userFieldLimits.passwordMin} caracteres.`;
  else if (length > userFieldLimits.passwordMax) errors.password = `La contraseña admite hasta ${userFieldLimits.passwordMax} caracteres.`;
  if (!draft.confirm) errors.confirm = "Repite la contraseña.";
  else if (draft.confirm !== draft.password) errors.confirm = "Las contraseñas no coinciden.";
  return errors;
}

/** Create form: email, role and a confirmed password. Messages never echo the password. */
export function validateUserDraft(draft: UserDraft): UserFormErrors {
  const errors: UserFormErrors = {};
  const address = draft.email.trim();
  if (!address) errors.email = "Escribe el correo de la cuenta.";
  else if (address.length > userFieldLimits.email) errors.email = `El correo admite hasta ${userFieldLimits.email} caracteres.`;
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) errors.email = "Revisa el formato del correo electrónico.";
  if (draft.role !== "admin" && draft.role !== "technician") errors.role = "Selecciona el rol de la cuenta.";
  return { ...errors, ...validatePasswordDraft({ password: draft.password, confirm: draft.confirm }) };
}

export function userRoleLabel(role: Role): string {
  return role === "admin" ? "Administrador" : "Técnico";
}

export function userActiveLabel(active: boolean): string {
  return active ? "Activa" : "Inactiva";
}

/** Whether a directory row is the signed-in account, which cannot deactivate itself. */
export function isOwnAccount(user: Pick<UserRecord, "id">, currentUserId: string | null): boolean {
  return currentUserId !== null && user.id === currentUserId;
}

/** Same accent-insensitive normalization the backend applies to text searches. */
export function normalizeUserText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();
}

/** Filter already loaded rows by email, role, access state or identifier. */
export function filterUsers(users: readonly UserRecord[], query: string): UserRecord[] {
  const needle = normalizeUserText(query);
  if (!needle) return [...users];
  return users.filter((user) => normalizeUserText(
    [user.email, user.id, user.role, userRoleLabel(user.role), userActiveLabel(user.active)].join(" "),
  ).includes(needle));
}
