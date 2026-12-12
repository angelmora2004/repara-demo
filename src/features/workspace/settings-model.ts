import type { Role, SettingRecord } from "@/contracts/domain";

/**
 * Pure presentation logic for the workshop settings. It never replaces the
 * backend: the administrator permission, the allowed keys and the version
 * check are decided there.
 */

/** Meaning the interface knows for one parameter. */
export interface SettingDefinition {
  key: string;
  label: string;
  description: string;
}

/**
 * Keys the backend accepts in `settings.set`. Any other listed key is
 * read-only: the server rejects it even if the browser sends it.
 */
export const editableSettingKeys = ["business_name", "business_phone", "business_address"] as const;
export type EditableSettingKey = (typeof editableSettingKeys)[number];

const settingDefinitions: Record<EditableSettingKey, SettingDefinition> = {
  business_name: { key: "business_name", label: "Nombre del taller", description: "Nombre comercial con el que se identifica el taller." },
  business_phone: { key: "business_phone", label: "Teléfono del taller", description: "Número de contacto del taller." },
  business_address: { key: "business_address", label: "Dirección del taller", description: "Ubicación física del taller." },
};

/** Only the administrator manages the workshop configuration. */
export function canManageSettings(role: Role | null): boolean {
  return role === "admin";
}

/** Whether the backend allows changing this parameter from the interface. */
export function isEditableSettingKey(key: string): key is EditableSettingKey {
  return (editableSettingKeys as readonly string[]).includes(key);
}

/** Internal keys (login limits and similar) are never listed nor editable. */
export function isProtectedSettingKey(key: string): boolean {
  return key.startsWith("security:");
}

/**
 * Known meaning of a parameter. Unknown keys return null so the interface
 * shows the key verbatim instead of inventing a description.
 */
export function settingDefinition(key: string): SettingDefinition | null {
  return isEditableSettingKey(key) ? settingDefinitions[key] : null;
}

export function settingLabel(key: string): string {
  return settingDefinition(key)?.label ?? key;
}

export function settingAccessLabel(key: string): string {
  return isEditableSettingKey(key) ? "Editable" : "Solo lectura";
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
 * Normalize one `settings.list` row. Rows without key or version are skipped
 * (a change needs the current version), and protected keys are dropped as
 * defense in depth even though the backend already filters them.
 * A numeric-looking value may arrive as a number from Sheets; keep its text.
 */
export function mapSettingRecord(raw: unknown): SettingRecord | null {
  const row = record(raw);
  if (!row) return null;
  const key = readString(row.key);
  const version = readInteger(row.version);
  if (!key || version === null || isProtectedSettingKey(key)) return null;
  const value = row.value;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return null;
  return { key, value: String(value), version };
}

export interface SettingPage {
  items: SettingRecord[];
  nextOffset: number | null;
  skipped: number;
}

/** Read one `settings.list` page without inventing rows. Null means a malformed envelope. */
export function mapSettingPage(raw: unknown): SettingPage | null {
  const row = record(raw);
  if (!row || !Array.isArray(row.items)) return null;
  const items: SettingRecord[] = [];
  let skipped = 0;
  for (const item of row.items) {
    const mapped = mapSettingRecord(item);
    if (mapped) items.push(mapped); else skipped++;
  }
  const nextOffset = typeof row.next_offset === "number" && Number.isInteger(row.next_offset) && row.next_offset >= 0
    ? row.next_offset
    : null;
  return { items, nextOffset, skipped };
}

const settingOrder = new Map<string, number>(editableSettingKeys.map((key, index) => [key, index] as const));

/** Known parameters first in their canonical order, then any other key alphabetically. */
export function sortSettings(items: readonly SettingRecord[]): SettingRecord[] {
  return [...items].sort((left, right) => {
    const leftOrder = settingOrder.get(left.key) ?? editableSettingKeys.length;
    const rightOrder = settingOrder.get(right.key) ?? editableSettingKeys.length;
    return leftOrder !== rightOrder ? leftOrder - rightOrder : left.key.localeCompare(right.key);
  });
}

/** Editable parameters the workshop has not defined yet; they can be created. */
export function missingEditableKeys(items: readonly SettingRecord[]): EditableSettingKey[] {
  const present = new Set(items.map((item) => item.key));
  return editableSettingKeys.filter((key) => !present.has(key));
}

export interface SettingDraft {
  key: string;
  value: string;
}

export type SettingFormErrors = Partial<Record<"key" | "value", string>>;

/** Mirrors the backend limit for a parameter value. */
export const settingValueMaxLength = 500;

/** Client-side validation mirroring the backend; the server rejects the real request. */
export function validateSettingDraft(draft: SettingDraft): SettingFormErrors {
  const errors: SettingFormErrors = {};
  if (!isEditableSettingKey(draft.key)) errors.key = "Selecciona un parámetro que el servidor permita editar.";
  const value = draft.value.trim();
  if (!value) errors.value = "Escribe el valor del parámetro.";
  else if (value.length > settingValueMaxLength) errors.value = `El valor admite hasta ${settingValueMaxLength} caracteres.`;
  else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) errors.value = "El valor contiene caracteres no permitidos.";
  return errors;
}

/**
 * Body for `settings.set`. A missing parameter is created with version 0;
 * an existing one sends the version the list showed, so the backend rejects
 * a change built on stale data with CONFLICT.
 */
export function buildSettingPayload(key: string, value: string, existing: SettingRecord | null): { key: string; value: string; version: number } {
  return { key, value: value.trim(), version: existing?.version ?? 0 };
}
