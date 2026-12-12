"use client";

import { useRef, useState } from "react";
import { X } from "lucide-react";
import type { UserRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { getClient } from "@/lib/api/session";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";
import { isOwnAccount, userRoleLabel } from "./users-model";

/**
 * Activate or deactivate one account (`users.update` only changes `active`).
 * Deactivation revokes the account sessions in the backend.
 */
export function UserAccessDialog({ user, currentUserId, onClose, onSaved, onReloadRequested, onSessionLost }: {
  user: UserRecord;
  currentUserId: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const nextActive = !user.active;
  const blocked = !nextActive && isOwnAccount(user, currentUserId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);

  function failureMessage(code: string): string {
    if (code === "LAST_ADMIN") return "No puedes desactivar tu propia cuenta. Pide a otro administrador que lo haga.";
    if (code === "FORBIDDEN") return "Tu cuenta no tiene permiso para cambiar el acceso de usuarios.";
    return describeApiError(code);
  }

  async function confirm() {
    if (busy || blocked) return;
    const api = getClient();
    if (!api) { onSessionLost(); return; }
    requestId.current ??= crypto.randomUUID();
    setBusy(true);
    setFailure(null);
    try {
      await api.call("users.update", { id: user.id, version: user.version, active: nextActive }, requestId.current);
      requestId.current = null;
      onSaved(nextActive
        ? "Cuenta activada. La persona ya puede iniciar sesión."
        : "Cuenta desactivada. Sus sesiones abiertas se cerraron.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: failureMessage(code) });
    } finally {
      setBusy(false);
    }
  }

  return <GlassDialog className="client-dialog" labelId="user-access-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar cambio de acceso" onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">ESTADO DE ACCESO</p>
    <h2 id="user-access-title">{nextActive ? "Activar cuenta" : "Desactivar cuenta"}</h2>
    <p className="dialog-intro">{user.email} · {userRoleLabel(user.role)}</p>
    {blocked && <OperationFeedback kind="error">No puedes desactivar tu propia cuenta. Otra persona administradora debe hacerlo.</OperationFeedback>}
    {failure && <OperationFeedback kind="error">
      {failure.message}
      {(failure.code === "CONFLICT" || failure.code === "NOT_FOUND" || failure.code === "LAST_ADMIN") && <button type="button" className="text-button" onClick={onReloadRequested}>Cerrar y recargar listado</button>}
    </OperationFeedback>}
    <div className="dialog-actions">
      <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
      <GlassButton size="lg" type="button" material="tinted" className={nextActive ? "bg-blue-600 text-white" : "bg-rose-600 text-white"} disabled={busy || blocked} onClick={() => void confirm()}>
        {busy ? "Guardando…" : nextActive ? "Activar cuenta" : "Desactivar cuenta"}
      </GlassButton>
    </div>
  </GlassDialog>;
}
