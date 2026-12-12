"use client";

import { useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { ClientRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { getClient } from "@/lib/api/session";
import { describeClientApiError, errorCode, isUnauthenticated } from "./workspace-model";
import {
  clientFieldLimits, emptyClientDraft, validateClientDraft,
  type ClientDraft, type ClientFormErrors,
} from "./clients-model";

/** Create or edit one client. The backend validates data, permissions and the version. */
export function ClientFormDialog({ client, onClose, onSaved, onReloadRequested, onSessionLost }: {
  client: ClientRecord | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const editing = client !== null;
  const [draft, setDraft] = useState<ClientDraft>(() => client
    ? { first_name: client.firstName, last_name: client.lastName, phone: client.phone, email: client.email }
    : { ...emptyClientDraft });
  const [errors, setErrors] = useState<ClientFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const errorSummary = useRef<HTMLDivElement>(null);

  function update<K extends keyof ClientDraft>(key: K, value: ClientDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFailure(null);
    // A changed payload needs a new request id; an identical retry keeps the old one.
    requestId.current = null;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = validateClientDraft(draft);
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
      const payload = {
        first_name: draft.first_name.trim(),
        last_name: draft.last_name.trim(),
        phone: draft.phone.trim(),
        email: draft.email.trim(),
      };
      if (client) await api.call("clients.update", { id: client.id, version: client.version, ...payload }, requestId.current);
      else await api.call("clients.create", payload, requestId.current);
      requestId.current = null;
      onSaved(client ? "Cliente actualizado con los datos del servidor." : "Cliente registrado en el taller.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: describeClientApiError(code) });
    } finally {
      setSaving(false);
    }
  }

  function inputProps(key: keyof ClientDraft) {
    return {
      id: `client-${key}`,
      "aria-invalid": !!errors[key],
      "aria-describedby": errors[key] ? `client-error-${key}` : undefined,
    };
  }
  const error = (key: keyof ClientDraft) => errors[key] && <span className="field-error" id={`client-error-${key}`}>{errors[key]}</span>;

  return <GlassDialog className="client-dialog" labelId="client-form-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label={editing ? "Cerrar edición del cliente" : "Cerrar registro del cliente"} onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">{editing ? "FICHA DEL CLIENTE" : "NUEVO CLIENTE"}</p>
    <h2 id="client-form-title">{editing ? "Editar cliente" : "Registrar cliente"}</h2>
    {failure && <OperationFeedback kind="error">
      {failure.message}
      {(failure.code === "CONFLICT" || failure.code === "NOT_FOUND") && <button type="button" className="text-button" onClick={onReloadRequested}>Cerrar y recargar listado</button>}
    </OperationFeedback>}
    <form noValidate onSubmit={save}>
      {Object.values(errors).some(Boolean) && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de guardar.</div>}
      <div className="form-grid">
        <Field name="first_name" className="glass-field">
          <FieldLabel>Nombre</FieldLabel>
          <GlassInput {...inputProps("first_name")} size="lg" clearLabel="Limpiar nombre" autoComplete="given-name" required maxLength={clientFieldLimits.first_name} value={draft.first_name} onValueChange={(value) => update("first_name", value)} />
          {error("first_name")}
        </Field>
        <Field name="last_name" className="glass-field">
          <FieldLabel>Apellido</FieldLabel>
          <GlassInput {...inputProps("last_name")} size="lg" clearLabel="Limpiar apellido" autoComplete="family-name" required maxLength={clientFieldLimits.last_name} value={draft.last_name} onValueChange={(value) => update("last_name", value)} />
          {error("last_name")}
        </Field>
        <Field name="phone" className="glass-field">
          <FieldLabel>Teléfono</FieldLabel>
          <GlassInput {...inputProps("phone")} size="lg" clearLabel="Limpiar teléfono" type="tel" autoComplete="tel" required maxLength={clientFieldLimits.phone} value={draft.phone} onValueChange={(value) => update("phone", value)} />
          {error("phone")}
        </Field>
        <Field name="email" className="glass-field">
          <FieldLabel>Correo</FieldLabel>
          <GlassInput {...inputProps("email")} size="lg" clearLabel="Limpiar correo" type="email" autoComplete="email" maxLength={clientFieldLimits.email} value={draft.email} onValueChange={(value) => update("email", value)} />
          {error("email")}
        </Field>
      </div>
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
        <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={saving}>{saving ? "Guardando…" : editing ? "Guardar cambios" : "Registrar cliente"}</GlassButton>
      </div>
    </form>
  </GlassDialog>;
}
