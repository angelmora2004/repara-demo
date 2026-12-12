"use client";

import { useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { SettingRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { getClient } from "@/lib/api/session";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";
import {
  buildSettingPayload, settingLabel, settingValueMaxLength, validateSettingDraft,
  type EditableSettingKey, type SettingFormErrors,
} from "./settings-model";

/**
 * Create or update one workshop parameter. The backend authorizes the
 * administrator, restricts the key and rejects stale versions; this dialog
 * only mirrors those rules to fail early. A parameter that the server does
 * not allow is never offered for editing.
 */
export function SettingFormDialog({ existing, availableKeys, onClose, onSaved, onReloadRequested, onSessionLost }: {
  existing: SettingRecord | null;
  availableKeys: readonly EditableSettingKey[];
  onClose: () => void;
  onSaved: (message: string) => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const [key, setKey] = useState<string>(existing?.key ?? availableKeys[0] ?? "");
  const [value, setValue] = useState(existing?.value ?? "");
  const [errors, setErrors] = useState<SettingFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const errorSummary = useRef<HTMLDivElement>(null);

  const multiline = key === "business_address";

  function update(next: Partial<{ key: string; value: string }>) {
    if (next.key !== undefined) setKey(next.key);
    if (next.value !== undefined) setValue(next.value);
    setErrors({});
    setFailure(null);
    // A changed payload needs a new request id; an identical retry keeps the old one.
    requestId.current = null;
  }

  /** Contextual hints for codes the backend raises with a settings-specific cause. */
  function failureMessage(code: string): string {
    if (code === "FORBIDDEN") return "Tu cuenta no tiene permiso para cambiar este parámetro.";
    if (code === "CONFLICT") return "El parámetro cambió desde que lo abriste. Cierra este diálogo, recarga el listado y vuelve a intentar.";
    return describeApiError(code);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = validateSettingDraft({ key, value });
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
      await api.call("settings.set", buildSettingPayload(key, value, existing), requestId.current);
      requestId.current = null;
      onSaved(existing ? "Parámetro actualizado." : "Parámetro creado.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFailure({ code, message: failureMessage(code) });
    } finally {
      setSaving(false);
    }
  }

  const hasErrors = Object.values(errors).some(Boolean);

  return <GlassDialog className="client-dialog" labelId="setting-form-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar edición del parámetro" onClick={onClose}><X size={19} /></button>
    <p className="eyebrow">CONFIGURACIÓN DEL TALLER</p>
    <h2 id="setting-form-title">{existing ? "Editar parámetro" : "Nuevo parámetro"}</h2>
    {failure && <OperationFeedback kind="error">
      {failure.message}
      {failure.code === "CONFLICT" && <button type="button" className="text-button" onClick={onReloadRequested}>Cerrar y recargar listado</button>}
    </OperationFeedback>}
    <form noValidate onSubmit={save}>
      {hasErrors && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de guardar.</div>}
      <div className="form-grid">
        {existing
          ? <p className="form-field field-wide">Parámetro<span className="device-subtitle">{settingLabel(existing.key)} · {existing.key}</span></p>
          : <div className="glass-field field-wide">
            <GlassSelect label="Parámetro" placeholder="Sin parámetros disponibles" value={key || null}
              onValueChange={(value) => update({ key: value ?? "" })}
              options={availableKeys.map((option) => ({ value: option, label: settingLabel(option) }))} className="w-full" />
            {errors.key && <span className="field-error" id="setting-error-key">{errors.key}</span>}
          </div>}
        <Field name="value" className="glass-field field-wide">
          <FieldLabel>Valor</FieldLabel>
          {multiline
            ? <textarea
              id="setting-value"
              rows={3}
              className="glass-textarea"
              maxLength={settingValueMaxLength}
              value={value}
              aria-invalid={!!errors.value}
              aria-describedby={errors.value ? "setting-error-value" : undefined}
              onChange={(event) => update({ value: event.target.value })}
            />
            : <GlassInput
              id="setting-value"
              size="lg"
              clearLabel="Limpiar valor"
              type={key === "business_phone" ? "tel" : "text"}
              inputMode={key === "business_phone" ? "tel" : undefined}
              maxLength={settingValueMaxLength}
              value={value}
              aria-invalid={!!errors.value}
              aria-describedby={errors.value ? "setting-error-value" : undefined}
              onValueChange={(next) => update({ value: next })}
            />}
          {errors.value && <span className="field-error" id="setting-error-value">{errors.value}</span>}
        </Field>
      </div>
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={onClose}>Cancelar</GlassButton>
        <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={saving}>{saving ? "Guardando…" : existing ? "Guardar cambios" : "Crear parámetro"}</GlassButton>
      </div>
    </form>
  </GlassDialog>;
}
