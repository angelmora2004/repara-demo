/** Presentation contracts for the workspace. They never replace backend authorization. */
export const repairStatuses = [
  "received", "diagnosing", "awaiting_approval", "repairing", "ready", "delivered", "cancelled",
] as const;
export type RepairStatus = (typeof repairStatuses)[number];
export type DeviceType = "smartphone" | "tablet" | "laptop" | "desktop" | "smartwatch" | "other";
export type Role = "admin" | "technician";

export const statusLabels: Record<RepairStatus, string> = {
  received: "Recibido",
  diagnosing: "En diagnóstico",
  awaiting_approval: "Esperando aprobación",
  repairing: "En reparación",
  ready: "Listo para entrega",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

/** A repair row already authorized by the backend, normalized for presentation. */
export interface RepairRecord {
  id: string;
  device: string;
  deviceType: DeviceType;
  issue: string;
  status: RepairStatus;
  clientId: string;
  clientName: string | null;
  technicianId: string;
  technicianName: string | null;
  estimatedCost: number | null;
  finalCost: number | null;
  receivedAt: string;
  updatedAt: string;
  version: number;
}

export interface DashboardSummary {
  total: number;
  byStatus: Record<RepairStatus, number>;
}

export interface DiagnosisRecord {
  id: string;
  repairId: string;
  authorId: string;
  description: string;
  createdAt: string;
}

/**
 * Image reference returned by `images.list` / `images.upload`. The URL lives
 * outside REPARA. `id` is the stable photo reference used by `images.delete`;
 * it is empty only when an older backend does not provide one, and deletion is
 * then not offered.
 */
export interface RepairImage {
  id: string;
  url: string;
  repairId: string;
  version: number;
}

/** Minimal client projection returned by `clients.search`. */
export interface ClientRef {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
}

/** A client row returned by `clients.list`, normalized for the admin directory. */
export interface ClientRecord {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  createdAt: string;
  version: number;
}

/** A technician row returned by `technicians.list`, normalized for the admin directory. */
export interface TechnicianRecord {
  id: string;
  userId: string;
  displayName: string;
  available: boolean;
  createdAt: string;
  version: number;
}

/** Minimal account projection from `users.list`, used to link a technician profile. */
export interface UserAccountRef {
  id: string;
  email: string;
  role: Role;
  active: boolean;
}

/**
 * An account row from `users.list`, normalized for the admin directory.
 * The version is required to update access or reset a password.
 */
export interface UserRecord {
  id: string;
  email: string;
  role: Role;
  active: boolean;
  version: number;
}

/**
 * A parameter row from `settings.list`, normalized for the admin panel.
 * The version is required to save a change without overwriting another edit.
 */
export interface SettingRecord {
  key: string;
  value: string;
  version: number;
}

/**
 * A ledger row from `activity.list`, normalized for the activity log.
 * The backend already authorized and filtered the row; optional fields stay
 * empty instead of being invented. `changes` is the raw audit JSON string.
 */
export interface ActivityRecord {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  repairId: string | null;
  createdAt: string;
  changes: string | null;
}
