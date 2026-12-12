"use client";

import { useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { getClient } from "@/lib/api/session";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";
import {
  emptyUserDraft, userFieldLimits, validateUserDraft, type UserDraft, type UserFormErrors,
} from "./users-model";

/**
 * Create one access account. The backend validates the data, the administrator
 * permission and the email uniqueness. The password is sent once, never
 * displayed, logged or persisted by the interface.
 */
export function UserFormDialog({ onClose, onSaved, onSessionLost }: {
  onClose: () => void;
  onSaved: (message: string) => void;
  onSessionLost: () => void;
}) {
  const [draft, setDraft] = useState<UserDraft>({ ...emptyUserDraft });
  const [errors, setErrors] = useState<UserFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const errorSummary = useRef<HTMLDivElement>(null);

  function update<K extends keyof UserDraft>(key: K, value: UserDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFailure(null);
    // A changed payload needs a new request id; an identical retry keeps the old one.
    requestId.current = null;
  }

  /** Contextual hints for codes the backend raises with an account-specific cause. */
  function failureMessage(code: string): string {
    if (code === "ALREADY_EXISTS") return "Ya existe una cuenta con ese correo electrónico.";
    if (code === "FORBIDDEN") return "Tu cuenta no tiene permiso para crear usuarios.";
    return describeApiError(code);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = validateUserDraft(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }
    const api = getClient();
    if (!api) { onSessionLost(); return; }
    // Reuse the id while the same payload is retried so the backend deduplicates the write.
    requestId.current ??= crypto.randomUUID();
    setSaving(true);
    setFailure(null);
    try {
      await api.call("users.create", {
        email: draft.email.trim(),
        role: draft.role,
        // Never trim or normalize: the backend stores the exact value.
        password: draft.password,
      }, requestId.current);
      requestId.current = null;
      // Drop the secrets from component state as soon as the server confirms.
      setDraft({ ...emptyUserDraft });
      onSaved("Cuenta de acceso creada.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: failureMessage(code) });
    } finally {
      setSaving(false);
    }
  }

  function inputProps(key: keyof UserDraft, helpId?: string) {
    return {
      id: `user-${key}`,
      "aria-invalid": !!errors[key],
      "aria-describedby": [errors[key] ? `user-error-${key}` : "", helpId ?? ""].filter(Boolean).join(" ") || undefined,
    };
  }
  const error = (key: keyof UserDraft) => errors[key] && <span className="field-error" id={`user-error-${key}`}>{errors[key]}</span>;

  return <GlassDialog className="client-dialog" labelId="user-form-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar registro de la cuenta" onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">NUEVA CUENTA</p>
    <h2 id="user-form-title">Crear usuario</h2>
    {failure && <OperationFeedback kind="error">{failure.message}</OperationFeedback>}
    <form noValidate onSubmit={save}>
      {Object.values(errors).some(Boolean) && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de guardar.</div>}
      <div className="form-grid">
        <Field name="email" className="glass-field field-wide">
          <FieldLabel>Correo de la cuenta</FieldLabel>
          <GlassInput {...inputProps("email")} size="lg" clearLabel="Limpiar correo" type="email" autoComplete="email" required maxLength={userFieldLimits.email} value={draft.email} onValueChange={(value) => update("email", value)} />
          {error("email")}
        </Field>
        <div className="glass-field field-wide">
          <GlassSelect label="Rol" placeholder="Selecciona un rol" value={draft.role || null}
            onValueChange={(value) => update("role", (value ?? "") as UserDraft["role"])}
            options={[{ value: "technician", label: "Técnico" }, { value: "admin", label: "Administrador" }]} className="w-full" />
          {error("role")}
        </div>
        <Field name="password" className="glass-field">
          <FieldLabel>Contraseña</FieldLabel>
          <GlassInput {...inputProps("password", "user-password-help")} size="lg" type="password" autoComplete="new-password" spellCheck={false} clearable={false} required value={draft.password} onValueChange={(value) => update("password", value)} />
          <span className="field-guidance" id="user-password-help">Mínimo 8 caracteres.</span>
          {error("password")}
        </Field>
        <Field name="confirm" className="glass-field">
          <FieldLabel>Repetir contraseña</FieldLabel>
          <GlassInput {...inputProps("confirm")} size="lg" type="password" autoComplete="new-password" spellCheck={false} clearable={false} required value={draft.confirm} onValueChange={(value) => update("confirm", value)} />
          {error("confirm")}
        </Field>
      </div>
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
        <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={saving}>{saving ? "Creando…" : "Crear cuenta"}</GlassButton>
      </div>
    </form>
  </GlassDialog>;
}
