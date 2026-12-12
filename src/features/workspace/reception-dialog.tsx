"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Search, X } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { ClientRef, RepairRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { getClient } from "@/lib/api/session";
import { createDebouncer, type Debouncer } from "@/lib/api/request-guard";
import {
  clientDisplayName, describeApiError, describeClientApiError, deviceLabels, emptyReception, errorCode, formatMoney,
  isUnauthenticated, mapClientRef, mapRepair, receptionDraftOperation, validateReception,
  type ReceptionDraft, type ReceptionErrors, type ReceptionOperation,
} from "./workspace-model";

export function ReceptionDialog({ onClose, onCreated, onSessionLost }: {
  onClose: () => void;
  onCreated: () => void;
  onSessionLost: () => void;
}) {
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [draft, setDraft] = useState<ReceptionDraft>({ ...emptyReception });
  const [errors, setErrors] = useState<ReceptionErrors>({});
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [selectedClient, setSelectedClient] = useState<ClientRef | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<ClientRef[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [created, setCreated] = useState<RepairRecord | "done" | null>(null);
  // One request_id per create operation: a retry replays only the operations whose payload changed.
  const requestIds = useRef<Partial<Record<ReceptionOperation, string>>>({});
  // One debouncer per dialog: typing a name fires a single search, not one per key.
  const [debouncer] = useState<Debouncer<string>>(() => createDebouncer(300, (value) => { void searchClients(value); }));
  const searchAbort = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const errorSummary = useRef<HTMLDivElement>(null);
  const dirty = Object.values(draft).some((value) => value !== "") || selectedClient !== null || searchQuery !== "";

  useEffect(() => () => { debouncer.cancel(); searchAbort.current?.abort(); }, [debouncer]);

  function requestClose() { if (dirty && !created) setConfirmDiscard(true); else onClose(); }
  /** Clear one operation's id, or both when the whole reception changes (mode switch). */
  function resetRequest(operation?: ReceptionOperation) {
    if (operation) delete requestIds.current[operation];
    else requestIds.current = {};
  }
  function requestId(operation: ReceptionOperation) {
    return requestIds.current[operation] ??= crypto.randomUUID();
  }
  function update<K extends keyof ReceptionDraft>(key: K, value: ReceptionDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    // Only the operation that sends this field changes its payload.
    resetRequest(receptionDraftOperation(key));
  }
  function goTo(next: number) {
    setStep(next); setErrors({});
    requestAnimationFrame(() => heading.current?.focus());
  }
  function next(event: FormEvent) {
    event.preventDefault();
    if (step === 2) return;
    if (step === 0 && mode === "existing") { if (selectedClient) goTo(1); return; }
    const found = validateReception(draft, step);
    setErrors(found);
    if (Object.keys(found).length) requestAnimationFrame(() => errorSummary.current?.focus());
    else goTo(step + 1);
  }
  function inputProps(key: keyof ReceptionDraft) {
    return { id: `reception-${key}`, "aria-invalid": !!errors[key], "aria-describedby": errors[key] ? `error-${key}` : undefined };
  }
  const error = (key: keyof ReceptionDraft) => errors[key] && <span className="field-error" id={`error-${key}`}>{errors[key]}</span>;

  async function searchClients(rawQuery?: string) {
    const query = (rawQuery ?? searchQuery).trim();
    if (query.length < 2) { setSearchError("Escribe al menos dos caracteres para buscar."); return; }
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    // A newer search supersedes the previous one; aborting only ends this caller's wait.
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearching(true); setSearchError(null); setSearchResults(null);
    try {
      const result = await client.call<{ items?: unknown }>("clients.search", { query, limit: 20 }, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setSearchResults(Array.isArray(result?.items)
        ? result.items.map(mapClientRef).filter((item): item is ClientRef => item !== null)
        : []);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setSearchError(describeApiError(errorCode(error)));
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  }

  async function save() {
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setSaving(true); setSaveError(null);
    try {
      let clientId = selectedClient?.id ?? "";
      if (mode === "new") {
        const rawClient = await client.call<unknown>("clients.create", {
          first_name: draft.first_name.trim(), last_name: draft.last_name.trim(),
          phone: draft.phone.trim(), email: draft.email.trim(),
        }, requestId("client"));
        const createdClient = mapClientRef(rawClient);
        if (!createdClient) throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE" });
        clientId = createdClient.id;
      }
      if (!clientId) throw Object.assign(new Error("CLIENT_REQUIRED"), { code: "CLIENT_REQUIRED" });
      const rawRepair = await client.call<unknown>("repairs.create", {
        client_id: clientId,
        device_type: draft.device_type,
        device: draft.device.trim(),
        reported_issue: draft.issue.trim(),
        estimated_cost: draft.estimated_cost.trim() === "" ? "" : Number(draft.estimated_cost),
      }, requestId("repair"));
      requestIds.current = {};
      setCreated(mapRepair(rawRepair) ?? "done");
      onCreated();
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setSaveError(describeClientApiError(errorCode(error)));
    } finally { setSaving(false); }
  }

  return <GlassDialog className="reception-dialog" labelId="reception-title" onClose={requestClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar recepción" onClick={requestClose}><X size={19} /></button>
    <p className="eyebrow">RECEPCIÓN DE EQUIPO</p><h2 id="reception-title">Nueva reparación</h2>
    {!created && <ol className="reception-steps" aria-label="Pasos de recepción">{["Cliente", "Equipo", "Revisión"].map((label, index) => <li key={label} className={index <= step ? "step-current" : ""} aria-current={index === step ? "step" : undefined}><span>{index < step ? <Check size={13} aria-hidden="true" /> : index + 1}</span>{label}</li>)}</ol>}
    {created ? <div className="reception-success">
      <OperationFeedback kind="success">{created === "done" ? "La reparación quedó registrada." : `La reparación ${created.id} quedó registrada.`}</OperationFeedback>
      <div className="dialog-actions"><GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" onClick={onClose}>Cerrar</GlassButton></div>
    </div> : confirmDiscard ? <div className="discard-confirmation" role="alert">
      <h3>¿Descartar lo que escribiste?</h3>
      <div className="dialog-actions"><GlassButton size="lg" onClick={() => setConfirmDiscard(false)}>Seguir editando</GlassButton><GlassButton size="lg" material="tinted" className="bg-rose-600 text-white" onClick={onClose}>Descartar borrador</GlassButton></div>
    </div> : <form noValidate onSubmit={next}>
      <h3 ref={heading} tabIndex={-1} className="form-step-title">{["¿A quién pertenece el equipo?", "Cuéntanos sobre el equipo", "Revisa la recepción"][step]}</h3>
      {Object.values(errors).some(Boolean) && <div ref={errorSummary} tabIndex={-1} className="form-errors" role="alert">Revisa los campos señalados antes de continuar.</div>}
      {step === 0 && <>
        <GlassTabs aria-label="Seleccionar tipo de cliente" size="md" value={mode} onValueChange={(value) => {
          if (value === "new") { setMode("new"); setSelectedClient(null); setErrors({}); resetRequest(); debouncer.cancel(); searchAbort.current?.abort(); }
          else { setMode("existing"); setErrors({}); resetRequest(); }
        }} options={[{ value: "new", label: "Nuevo cliente" }, { value: "existing", label: "Cliente existente" }]} />
        {mode === "existing" ? <div className="client-search">
          <label htmlFor="existing-client">Buscar por nombre, apellido o teléfono</label>
          <div className="client-search-row">
            <GlassInput id="existing-client" type="search" size="lg" className="w-full flex-1" start={<Search size={18} aria-hidden="true" />} value={searchQuery} placeholder="Buscar cliente" aria-describedby="client-search-help" clearLabel="Limpiar búsqueda"
              onValueChange={(value) => { setSearchQuery(value); setSearchResults(null); setSearchError(null); if (value.trim().length >= 2) debouncer.schedule(value); else debouncer.cancel(); }}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); debouncer.cancel(); void searchClients(); } }} />
            <GlassButton size="lg" type="button" disabled={searching} onClick={() => void searchClients()}>{searching ? "Buscando…" : "Buscar"}</GlassButton>
          </div>
          <p id="client-search-help">Mínimo dos caracteres.</p>
          {searchError && <p className="field-error" role="alert">{searchError}</p>}
          {searchResults !== null && (searchResults.length === 0
            ? <p className="context-note">No se encontraron clientes con esa búsqueda.</p>
            : <ul className="client-results" aria-label="Clientes encontrados">{searchResults.map((client) => <li key={client.id}><button type="button" aria-pressed={selectedClient?.id === client.id} className={selectedClient?.id === client.id ? "selected" : ""} onClick={() => { setSelectedClient(client); resetRequest("repair"); }}><strong>{clientDisplayName(client)}</strong><span>{client.phone || "Sin teléfono"} · {client.id}</span></button></li>)}</ul>)}
          {selectedClient && <p className="client-selected" role="status">Seleccionado: {clientDisplayName(selectedClient)}</p>}
        </div> : <>
          <div className="form-grid">
            <Field name="first_name" className="glass-field">
              <FieldLabel>Nombre</FieldLabel>
              <GlassInput {...inputProps("first_name")} size="lg" clearLabel="Limpiar nombre" autoComplete="given-name" required value={draft.first_name} onValueChange={(value) => update("first_name", value)} />
              {error("first_name")}
            </Field>
            <Field name="last_name" className="glass-field">
              <FieldLabel>Apellido</FieldLabel>
              <GlassInput {...inputProps("last_name")} size="lg" clearLabel="Limpiar apellido" autoComplete="family-name" required value={draft.last_name} onValueChange={(value) => update("last_name", value)} />
              {error("last_name")}
            </Field>
            <Field name="phone" className="glass-field">
              <FieldLabel>Teléfono</FieldLabel>
              <GlassInput {...inputProps("phone")} size="lg" clearLabel="Limpiar teléfono" type="tel" autoComplete="tel" required value={draft.phone} onValueChange={(value) => update("phone", value)} />
              {error("phone")}
            </Field>
            <Field name="email" className="glass-field">
              <FieldLabel>Correo</FieldLabel>
              <GlassInput {...inputProps("email")} size="lg" clearLabel="Limpiar correo" type="email" autoComplete="email" value={draft.email} onValueChange={(value) => update("email", value)} />
              {error("email")}
            </Field>
          </div>
        </>}
      </>}
      {step === 1 && <>
        <div className="form-grid">
          <div className="glass-field">
            <GlassSelect label="Tipo de dispositivo" placeholder="Seleccionar tipo" value={draft.device_type || null}
              onValueChange={(value) => update("device_type", (value ?? "") as ReceptionDraft["device_type"])}
              options={Object.entries(deviceLabels).map(([value, label]) => ({ value, label }))} className="w-full" />
            {error("device_type")}
          </div>
          <Field name="device" className="glass-field">
            <FieldLabel>Marca y modelo</FieldLabel>
            <GlassInput {...inputProps("device")} size="lg" clearLabel="Limpiar equipo" required value={draft.device} onValueChange={(value) => update("device", value)} />
            {error("device")}
          </Field>
          <label className="form-field field-wide" htmlFor="reception-issue">Falla reportada<textarea {...inputProps("issue")} required rows={3} value={draft.issue} onChange={(e) => update("issue", e.target.value)} />{error("issue")}</label>
          <Field name="estimated_cost" className="glass-field">
            <FieldLabel>Estimado en USD</FieldLabel>
            <GlassInput {...inputProps("estimated_cost")} size="lg" clearLabel="Limpiar estimado" type="number" min="0" step="any" inputMode="decimal" value={draft.estimated_cost} onValueChange={(value) => update("estimated_cost", value)} />
            {error("estimated_cost")}
          </Field>
        </div>
      </>}
      {step === 2 && <>
        <div className="review-block"><div className="review-heading"><h4>Cliente</h4><button className="text-button" type="button" onClick={() => goTo(0)}>Editar cliente</button></div>
          {mode === "existing" && selectedClient
            ? <><strong>{clientDisplayName(selectedClient)}</strong><p>{selectedClient.phone || "Sin teléfono"} · {selectedClient.id}</p></>
            : <><strong>{draft.first_name.trim()} {draft.last_name.trim()}</strong><p>{draft.phone.trim()}{draft.email.trim() && <> · {draft.email.trim()}</>}</p></>}
        </div>
        <div className="review-block"><div className="review-heading"><h4>Equipo y servicio</h4><button className="text-button" type="button" onClick={() => goTo(1)}>Editar equipo</button></div><strong>{draft.device.trim()}</strong><p>{draft.device_type && deviceLabels[draft.device_type]}</p><dl className="review-details"><div><dt>Falla reportada</dt><dd>{draft.issue.trim()}</dd></div><div><dt>Costo estimado</dt><dd>{draft.estimated_cost.trim() ? formatMoney(Number(draft.estimated_cost)) : "Por definir"}</dd></div></dl></div>
        {saveError && <OperationFeedback kind="error">{saveError}</OperationFeedback>}
      </>}
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" icon={step > 0 ? <ArrowLeft size={15} aria-hidden="true" /> : undefined} iconPosition="start" onClick={step > 0 ? () => goTo(step - 1) : requestClose}>{step > 0 ? "Atrás" : "Cancelar"}</GlassButton>
        {step < 2
          ? <GlassButton size="lg" type="submit" material="tinted" className="bg-blue-600 text-white" disabled={step === 0 && mode === "existing" && !selectedClient} icon={<ArrowRight size={15} aria-hidden="true" />}>{step === 1 ? "Revisar información" : "Continuar"}</GlassButton>
          : <GlassButton size="lg" type="button" material="tinted" className="bg-blue-600 text-white" disabled={saving} onClick={() => void save()}>{saving ? "Guardando…" : "Guardar reparación"}</GlassButton>}
      </div>
    </form>}
  </GlassDialog>;
}
