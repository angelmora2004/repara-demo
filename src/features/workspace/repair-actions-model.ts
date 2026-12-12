import { repairStatuses, statusLabels } from "@/contracts/domain";
import type { RepairRecord, RepairStatus, Role, TechnicianRecord } from "@/contracts/domain";

/**
 * Pure presentation logic for the repair actions (status, assignment, costs,
 * details, deletion). It mirrors the backend contract but never replaces it:
 * every request is authorized again in Apps Script.
 */

/** One-step advance the backend matrix allows for the assigned technician. */
const technicianNext: Partial<Record<RepairStatus, RepairStatus>> = {
  received: "diagnosing",
  diagnosing: "awaiting_approval",
  awaiting_approval: "repairing",
  repairing: "ready",
};

/** Next status for the assigned technician, or null when the matrix has no step. */
export function technicianNextStatus(status: RepairStatus): RepairStatus | null {
  return technicianNext[status] ?? null;
}

/** Delivered and cancelled repairs are closed for cancellation flows. */
export function isRepairClosed(status: RepairStatus): boolean {
  return status === "delivered" || status === "cancelled";
}

export interface RepairActionAvailability {
  changeStatus: boolean;
  assign: boolean;
  editEstimatedCost: boolean;
  editFinalCost: boolean;
  editDetails: boolean;
  delete: boolean;
}

/**
 * Controls a role may see for a repair. The technician branch relies on the
 * backend rule that a technician can only read assigned repairs; visibility is
 * not authorization, so hiding a control never substitutes for the server.
 */
export function repairActionAvailability(
  role: Role | null,
  repair: Pick<RepairRecord, "status" | "technicianId">,
): RepairActionAvailability {
  const isAdmin = role === "admin";
  const assignedTechnician = role === "technician" && repair.technicianId !== "";
  return {
    changeStatus: isAdmin || (assignedTechnician && technicianNextStatus(repair.status) !== null),
    assign: isAdmin,
    editEstimatedCost: isAdmin || assignedTechnician,
    editFinalCost: isAdmin,
    editDetails: isAdmin,
    delete: isAdmin,
  };
}

/** Statuses an administrator may set, in workflow order and excluding the current one. */
export function adminStatusOptions(status: RepairStatus): RepairStatus[] {
  return repairStatuses.filter((option) => option !== status);
}

/**
 * Destructive or hard-to-reverse status changes need an inline confirmation:
 * closing the repair, reopening a closed one, or moving backwards.
 */
export function needsStatusConfirmation(from: RepairStatus, to: RepairStatus): boolean {
  if (to === "delivered" || to === "cancelled") return true;
  if (isRepairClosed(from)) return true;
  return repairStatuses.indexOf(to) < repairStatuses.indexOf(from);
}

/** Spanish copy for the status confirmation panel. */
export function statusConfirmationText(from: RepairStatus, to: RepairStatus): string {
  if (to === "cancelled") return "¿Cancelar la reparación? Quedará cerrada de forma definitiva.";
  if (to === "delivered") return "¿Marcar la reparación como entregada? Quedará cerrada.";
  if (isRepairClosed(from)) return `La reparación está cerrada como «${statusLabels[from]}». ¿Reabrirla en «${statusLabels[to]}»?`;
  return `¿Retroceder el estado de «${statusLabels[from]}» a «${statusLabels[to]}»?`;
}

/** Hard limit mirroring the backend money rule; the server validates the real request. */
export const moneyLimit = 9999999.99;

/** Client-side money check: empty means "not set". Returns an error message or null. */
export function validateMoneyInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("-")) return "El monto no puede ser negativo.";
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return "Escribe un monto en USD, por ejemplo 45.50.";
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return "Escribe un monto válido.";
  if (parsed > moneyLimit) return `El monto admite hasta ${moneyLimit.toFixed(2)} USD.`;
  if (Math.abs(parsed * 100 - Math.round(parsed * 100)) > 0.000001) return "Usa como máximo dos decimales.";
  return null;
}

/** Request value for a cost field: empty string clears it, as the backend expects. */
export function parseMoneyInput(value: string): number | "" {
  const trimmed = value.trim();
  return trimmed === "" ? "" : Number(trimmed);
}

/** Initial text for a cost input; null renders as an empty field. */
export function moneyInputValue(value: number | null): string {
  return value === null ? "" : String(value);
}

export interface TechnicianOption {
  id: string;
  name: string;
  available: boolean;
}

/**
 * Technicians the backend can assign: available profiles only. The currently
 * assigned technician stays visible for context even when unavailable or when
 * the loaded page no longer contains their row.
 */
export function assignableTechnicianOptions(
  technicians: readonly TechnicianRecord[],
  currentId: string,
  currentLabel: string,
): TechnicianOption[] {
  const options = technicians
    .filter((technician) => technician.available)
    .map((technician) => ({ id: technician.id, name: technician.displayName, available: true }));
  if (currentId && !options.some((option) => option.id === currentId)) {
    options.unshift({ id: currentId, name: currentLabel, available: false });
  }
  return options;
}

export interface PendingRequest { key: string; id: string }

/**
 * Keep the same request id while retrying the identical action so the backend
 * deduplicates it; a different action or payload gets a fresh id.
 */
export function retryRequestId(current: PendingRequest | null, key: string, create: () => string): PendingRequest {
  return current?.key === key ? current : { key, id: create() };
}
