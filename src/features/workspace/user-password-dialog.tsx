"use client";

import { useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { UserRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { getClient } from "@/lib/api/session";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";
import {
  emptyPasswordDraft, isOwnAccount, userRoleLabel, validatePasswordDraft,
  type PasswordDraft, type PasswordFormErrors,
} from "./users-model";

/**
 * Reset one account password (`users.password`). The backend revokes every
 * session of that account; the new password is never displayed, logged or
 * persisted, and the fields are cleared once the server confirms.
 */
export function UserPasswordDialog({ user, currentUserId, onClose, onSaved, onReloadRequested, onSessionLost }: {
  user: UserRecord;
  currentUserId: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const own = isOwnAccount(user, currentUserId);
  const [draft, setDraft] = useState<PasswordDraft>({ ...emptyPasswordDraft });
  const [errors, setErrors] = useState<PasswordFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const errorSummary = useRef<HTMLDivElement>(null);

  function update<K extends keyof PasswordDraft>(key: K, value: PasswordDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFailure(null);
    // A changed payload needs a new request id; an identical retry keeps the old one.
    requestId.current = null;
  }

  function failureMessage(code: string): string {
    if (code === "FORBIDDEN") return "Tu cuenta no tiene permiso para restablecer contraseñas.";
    return describeApiError(code);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = validatePasswordDraft(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }
    const api = getClient();
    if (!api) { onSessionLost(); return; }
    requestId.current ??= crypto.randomUUID();
    setSaving(true);
    setFailure(null);
    try {
      await api.call("users.password", {
        id: user.id,
        version: user.version,
        // Never trim or normalize: the backend stores the exact value.
        password: draft.password,
      }, requestId.current);
      requestId.current = null;
      // Drop the secrets from component state as soon as the server confirms.
      setDraft({ ...emptyPasswordDraft });
      onSaved("Contraseña restablecida. Las sesiones de esa cuenta se cerraron.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: failureMessage(code) });
    } finally {
      setSaving(false);
    }
  }

  function inputProps(key: keyof PasswordDraft) {
    return {
      id: `user-password-${key}`,
      "aria-invalid": !!errors[key],
      "aria-describedby": errors[key] ? `user-password-error-${key}` : "user-password-help",
    };
  }
  const error = (key: keyof PasswordDraft) => errors[key] && <span className="field-error" id={`user-password-error-${key}`}>{errors[key]}</span>;

  return <GlassDialog className="client-dialog" labelId="user-password-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar restablecimiento de contraseña" onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">RESTABLECER CONTRASEÑA</p>
    <h2 id="user-password-title">Restablecer contraseña</h2>
    <p className="dialog-intro">{user.email} · Rol {userRoleLabel(user.role)}</p>
    <OperationFeedback kind="info">Al restablecer la contraseña se cerrarán todas las sesiones abiertas de esa cuenta.{own ? " Es tu propia cuenta: al terminar tendrás que iniciar sesión de nuevo." : ""}</OperationFeedback>
    {failure && <OperationFeedback kind="error">
      {failure.message}
      {(failure.code === "CONFLICT" || failure.code === "NOT_FOUND") && <button type="button" className="text-button" onClick={onReloadRequested}>Cerrar y recargar listado</button>}
    </OperationFeedback>}
    <form noValidate onSubmit={save}>
      {Object.values(errors).some(Boolean) && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de guardar.</div>}
      <div className="form-grid">
        <Field name="password" className="glass-field field-wide">
          <FieldLabel>Contraseña nueva</FieldLabel>
          <GlassInput {...inputProps("password")} size="lg" type="password" autoComplete="new-password" spellCheck={false} clearable={false} required value={draft.password} onValueChange={(value) => update("password", value)} />
          {error("password")}
        </Field>
        <Field name="confirm" className="glass-field field-wide">
          <FieldLabel>Repetir contraseña</FieldLabel>
          <GlassInput {...inputProps("confirm")} size="lg" type="password" autoComplete="new-password" spellCheck={false} clearable={false} required value={draft.confirm} onValueChange={(value) => update("confirm", value)} />
          {error("confirm")}
        </Field>
      </div>
      <p className="context-note" id="user-password-help">Mínimo 8 caracteres.</p>
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
        <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={saving}>{saving ? "Guardando…" : "Restablecer contraseña"}</GlassButton>
      </div>
    </form>
  </GlassDialog>;
}
