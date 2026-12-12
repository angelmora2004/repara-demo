"use client";

import { useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { TechnicianRecord, UserAccountRef } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { Checkbox } from "@/components/liquid-glass/controls/Checkbox";
import { getClient } from "@/lib/api/session";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";
import {
  accountEmail, emptyTechnicianDraft, linkableAccounts, technicianFieldLimits, validateTechnicianDraft,
  type TechnicianDraft, type TechnicianFormErrors,
} from "./technicians-model";

/**
 * Create or edit one technician profile. The backend validates the data,
 * the administrator permission and the record version.
 */
export function TechnicianFormDialog({ technician, accounts, technicians, accountsTruncated, onClose, onSaved, onReloadRequested, onSessionLost }: {
  technician: TechnicianRecord | null;
  accounts: UserAccountRef[] | null;
  technicians: TechnicianRecord[];
  accountsTruncated: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const editing = technician !== null;
  const [draft, setDraft] = useState<TechnicianDraft>(() => technician
    ? { user_id: technician.userId, display_name: technician.displayName, available: technician.available }
    : { ...emptyTechnicianDraft });
  const [errors, setErrors] = useState<TechnicianFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const errorSummary = useRef<HTMLDivElement>(null);
  const linkable = linkableAccounts(accounts ?? [], technicians);

  function update<K extends keyof TechnicianDraft>(key: K, value: TechnicianDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFailure(null);
    // A changed payload needs a new request id; an identical retry keeps the old one.
    requestId.current = null;
  }

  /** Contextual hints for codes the backend raises with a technician-specific cause. */
  function failureMessage(code: string): string {
    if (code === "ALREADY_EXISTS") return "Esa cuenta ya tiene una ficha de técnico vinculada.";
    if (code === "INVALID_ASSIGNMENT") return "La cuenta elegida no es un técnico activo. Revisa su rol o su estado de acceso.";
    return describeApiError(code);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = validateTechnicianDraft(draft, editing);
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
      const displayName = draft.display_name.trim();
      if (technician) {
        await api.call("technicians.update", { id: technician.id, version: technician.version, display_name: displayName, available: draft.available }, requestId.current);
      } else {
        await api.call("technicians.create", { user_id: draft.user_id, display_name: displayName }, requestId.current);
      }
      requestId.current = null;
      onSaved(technician ? "Técnico actualizado con los datos del servidor." : "Técnico registrado en el taller.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: failureMessage(code) });
    } finally {
      setSaving(false);
    }
  }

  function inputProps(key: "display_name") {
    return {
      id: `technician-${key}`,
      "aria-invalid": !!errors[key],
      "aria-describedby": errors[key] ? `technician-error-${key}` : undefined,
    };
  }
  const error = (key: keyof TechnicianDraft) => errors[key] && <span className="field-error" id={`technician-error-${key}`}>{errors[key]}</span>;
  const linkedAccount = technician ? accountEmail(accounts ?? [], technician.userId) : null;

  return <GlassDialog className="client-dialog" labelId="technician-form-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label={editing ? "Cerrar edición del técnico" : "Cerrar registro del técnico"} onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">{editing ? "FICHA DEL TÉCNICO" : "NUEVO TÉCNICO"}</p>
    <h2 id="technician-form-title">{editing ? "Editar técnico" : "Registrar técnico"}</h2>
    {failure && <OperationFeedback kind="error">
      {failure.message}
      {(failure.code === "CONFLICT" || failure.code === "NOT_FOUND") && <button type="button" className="text-button" onClick={onReloadRequested}>Cerrar y recargar listado</button>}
    </OperationFeedback>}
    <form noValidate onSubmit={save}>
      {Object.values(errors).some(Boolean) && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de guardar.</div>}
      <div className="form-grid">
        {editing
          ? <p className="context-note field-wide">Cuenta vinculada: {linkedAccount ?? (technician.userId || "sin registrar")}.</p>
          : <div className="glass-field field-wide">
              <GlassSelect label="Cuenta de acceso" placeholder="Selecciona una cuenta" value={draft.user_id || null}
                disabled={accounts === null} onValueChange={(value) => update("user_id", value ?? "")}
                options={linkable.map((account) => ({ value: account.id, label: account.email }))} className="w-full" />
              <span className="field-guidance" id="technician-user_id-help">{accounts === null
                ? "No pudimos cargar las cuentas de acceso. Cierra esta ventana e intenta de nuevo desde el listado."
                : linkable.length === 0
                  ? "No hay cuentas de técnico activas sin ficha vinculada."
                  : accountsTruncated
                    ? "La lista se limita a las primeras 100 cuentas cargadas."
                    : null}</span>
              {error("user_id")}
            </div>}
        <Field name="display_name" className="glass-field field-wide">
          <FieldLabel>Nombre visible</FieldLabel>
          <GlassInput {...inputProps("display_name")} size="lg" clearLabel="Limpiar nombre visible" autoComplete="name" required maxLength={technicianFieldLimits.display_name} value={draft.display_name} onValueChange={(value) => update("display_name", value)} />
          {error("display_name")}
        </Field>
        {editing && <div className="field-wide"><Checkbox label="Disponible para asignaciones" checked={draft.available} onChange={(checked) => update("available", checked)} /></div>}
      </div>
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
        <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={saving}>{saving ? "Guardando…" : editing ? "Guardar cambios" : "Registrar técnico"}</GlassButton>
      </div>
    </form>
  </GlassDialog>;
}
