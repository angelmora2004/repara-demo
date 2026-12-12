import { AppsScriptClient, type AuthenticatedUser } from "./apps-script";

/**
 * In-memory session shared by the login page and the workspace.
 * Nothing is persisted: a reload or a new tab requires signing in again.
 * The endpoint comes only from build-time configuration (NEXT_PUBLIC_APPS_SCRIPT_URL,
 * which is not a secret); there is no manual URL entry in the interface.
 */
const configuredEndpoint: string = process.env.NEXT_PUBLIC_APPS_SCRIPT_URL?.trim() ?? "";

/** Why the last session ended, so the interface can explain it in Spanish. */
export type SessionEndReason = "expired" | "invalid" | "logout";

let client: AppsScriptClient | null = null;
let user: AuthenticatedUser | null = null;
let expiresAt: number | null = null;
let endReason: SessionEndReason | null = null;

export function getEndpoint(): string {
  return configuredEndpoint;
}

export function hasEndpoint(): boolean {
  return configuredEndpoint !== "";
}

export function getClient(): AppsScriptClient | null {
  if (!client && configuredEndpoint) {
    try { client = new AppsScriptClient(configuredEndpoint); } catch { return null; }
  }
  return client;
}

export function getUser(): AuthenticatedUser | null {
  return user;
}

export function getExpiresAt(): number | null {
  return expiresAt;
}

/**
 * Delay for the 12-hour expiry timer, clamped to the setTimeout limit.
 * Null when the session has no expiry to wait for.
 */
export function expiryDelay(now = Date.now()): number | null {
  if (expiresAt === null) return null;
  return Math.min(Math.max(expiresAt - now, 0) + 1000, 2_147_483_647);
}

export function isSessionExpired(now = Date.now()): boolean {
  return user !== null && expiresAt !== null && now >= expiresAt;
}

export function sessionEndReason(): SessionEndReason | null {
  return endReason;
}

/** Keep the authenticated client, its identity and the fixed 12-hour expiry in memory. */
export function signIn(active: AppsScriptClient, identity: AuthenticatedUser, expiry: number | null): void {
  client = active;
  user = identity;
  expiresAt = expiry !== null && Number.isFinite(expiry) ? expiry : null;
  endReason = null;
}

/** Clear a session whose 12-hour window elapsed before using it. Returns true when it cleared. */
export function expireIfNeeded(now = Date.now()): boolean {
  if (!isSessionExpired(now)) return false;
  signOut("expired");
  return true;
}

/** Drop the local session. A fresh client guarantees no token survives in memory. */
export function signOut(reason: SessionEndReason = "logout"): void {
  user = null;
  expiresAt = null;
  endReason = reason;
  client = null;
  if (configuredEndpoint) {
    try { client = new AppsScriptClient(configuredEndpoint); } catch { client = null; }
  }
}
