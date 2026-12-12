import type { ClientRecord, Role } from "@/contracts/domain";

/**
 * Pure presentation logic for the client directory. It never replaces the
 * backend: permissions, duplicates and version checks are decided there.
 */

/** Editable client fields; names mirror the backend request contract. */
export interface ClientDraft {
  first_name: string;
  last_name: string;
  phone: string;
  email: string;
}

export const emptyClientDraft: ClientDraft = { first_name: "", last_name: "", phone: "", email: "" };

export type ClientFormErrors = Partial<Record<keyof ClientDraft, string>>;

/** Length limits mirroring the backend; it validates the real request again. */
export const clientFieldLimits = { first_name: 100, last_name: 100, phone: 40, email: 254 } as const;

export interface ClientPage {
  items: ClientRecord[];
  nextOffset: number | null;
  skipped: number;
}

/** Only the administrator manages the directory; the backend enforces it per request. */
export function canManageClients(role: Role | null): boolean {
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

/**
 * Normalize one client row. Rows without identity, names or a usable version
 * are skipped: editing and deleting require the current version.
 */
export function mapClientRecord(raw: unknown): ClientRecord | null {
  const row = record(raw);
  if (!row) return null;
  const id = readString(row.id);
  const firstName = readString(row.first_name);
  const lastName = readString(row.last_name);
  const version = readInteger(row.version);
  if (!id || !firstName || !lastName || version === null) return null;
  return {
    id,
    firstName,
    lastName,
    phone: readString(row.phone) ?? "",
    email: readString(row.email) ?? "",
    createdAt: readString(row.created_at) ?? "",
    version,
  };
}

/** Read one `clients.list` page without inventing rows. Null means a malformed envelope. */
export function mapClientPage(raw: unknown): ClientPage | null {
  const row = record(raw);
  if (!row || !Array.isArray(row.items)) return null;
  const items: ClientRecord[] = [];
  let skipped = 0;
  for (const item of row.items) {
    const mapped = mapClientRecord(item);
    if (mapped) items.push(mapped); else skipped++;
  }
  const nextOffset = typeof row.next_offset === "number" && Number.isInteger(row.next_offset) && row.next_offset >= 0
    ? row.next_offset
    : null;
  return { items, nextOffset, skipped };
}

/** Client-side validation mirroring the backend rules; the server rejects the real request. */
export function validateClientDraft(draft: ClientDraft): ClientFormErrors {
  const errors: ClientFormErrors = {};
  const first = draft.first_name.trim();
  const last = draft.last_name.trim();
  const phone = draft.phone.trim();
  const email = draft.email.trim();
  if (!first) errors.first_name = "Escribe el nombre del cliente.";
  else if (first.length > clientFieldLimits.first_name) errors.first_name = `El nombre admite hasta ${clientFieldLimits.first_name} caracteres.`;
  if (!last) errors.last_name = "Escribe el apellido del cliente.";
  else if (last.length > clientFieldLimits.last_name) errors.last_name = `El apellido admite hasta ${clientFieldLimits.last_name} caracteres.`;
  if (!phone) errors.phone = "Escribe un teléfono de contacto.";
  else if (phone.length > clientFieldLimits.phone) errors.phone = `El teléfono admite hasta ${clientFieldLimits.phone} caracteres.`;
  if (email) {
    if (email.length > clientFieldLimits.email) errors.email = "El correo es demasiado largo.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "Revisa el formato del correo electrónico.";
  }
  return errors;
}

/** Same normalization the backend applies to client searches. */
export function normalizeClientText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();
}

/**
 * Filter already loaded rows. The server stays the authority: while more pages
 * remain, the interface states that the search only covers what is loaded.
 */
export function filterClients(clients: readonly ClientRecord[], query: string): ClientRecord[] {
  const needle = normalizeClientText(query);
  if (!needle) return [...clients];
  return clients.filter((client) => normalizeClientText(
    [client.firstName, client.lastName, client.phone, client.email, client.id].join(" "),
  ).includes(needle));
}

export const clientSearchMinLength = 2;

/** `clients.search` rejects shorter queries, so the interface never sends them. */
export function isClientSearchQuery(query: string): boolean {
  return query.trim().length >= clientSearchMinLength;
}

export const clientRecordName = (client: ClientRecord): string => `${client.firstName} ${client.lastName}`;
