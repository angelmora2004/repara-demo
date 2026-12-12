"use client";

import { useEffect, useRef, useState } from "react";
import { Ban, Check, Cpu, Monitor, Smartphone, Tablet, Watch, Wrench, X } from "lucide-react";
import type { DeviceType, DiagnosisRecord, RepairRecord, Role } from "@/contracts/domain";
import { statusLabels } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { toast } from "@/components/liquid-glass/glass-toast";
import { getClient } from "@/lib/api/session";
import {
  canRequestCancellation, canResolveCancellation, canViewFinalCost, describeApiError, deviceLabels, errorCode, formatDate, formatMoney,
  isCancellationOpen, isUnauthenticated, mapCancellation, mapDiagnosis, mapRepair, shortId, type CancellationPending,
} from "./workspace-model";
import { RepairPhotos } from "./repair-photos";
import { RepairActions } from "./repair-actions";

type CancellationView =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; pending: CancellationPending | null };

type DetailTab = "info" | "diagnosis" | "photos";
const tabOptions: { value: DetailTab; label: string }[] = [
  { value: "info", label: "Información" },
  { value: "diagnosis", label: "Diagnóstico" },
  { value: "photos", label: "Fotos" },
];

export function DeviceIcon({ type }: { type: DeviceType }) {
  const Icon = { smartphone: Smartphone, tablet: Tablet, laptop: Monitor, desktop: Cpu, smartwatch: Watch, other: Wrench }[type];
  return <Icon size={21} strokeWidth={1.5} aria-hidden="true" />;
}

export function RepairDetail({ repair, role, onClose, onSessionLost, onRepairChanged }: {
  repair: RepairRecord;
  role: Role | null;
  onClose: () => void;
  onSessionLost: () => void;
  onRepairChanged?: () => void;
}) {
  const [detail, setDetail] = useState(repair);
  const [diagnoses, setDiagnoses] = useState<DiagnosisRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<DetailTab>("info");
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const [cancellation, setCancellation] = useState<CancellationView>({ status: "loading" });
  const [cancellationRevision, setCancellationRevision] = useState(0);
  const [confirming, setConfirming] = useState<"request" | "approve" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelFeedback, setCancelFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const cancelRequest = useRef<{ action: string; id: string } | null>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const requestTrigger = useRef<HTMLButtonElement>(null);
  const approveTrigger = useRef<HTMLButtonElement>(null);
  const confirmationPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    Promise.all([
      client.call<unknown>("repairs.get", { id: repair.id }, undefined, controller.signal),
      client.call<unknown>("diagnoses.list", { id: repair.id }, undefined, controller.signal),
    ]).then(([rawRepair, rawDiagnoses]) => {
      if (controller.signal.aborted) return;
      const mapped = mapRepair(rawRepair);
      if (mapped) setDetail(mapped);
      setDiagnoses(Array.isArray(rawDiagnoses)
        ? rawDiagnoses.map(mapDiagnosis).filter((item): item is DiagnosisRecord => item !== null)
        : []);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (isUnauthenticated(error)) onSessionLost();
      else setLoadError(errorCode(error));
    });
    return () => controller.abort();
  }, [repair.id, revision, onSessionLost]);

  // The pending request is derived by the backend from Actividad; the UI only mirrors it.
  useEffect(() => {
    const controller = new AbortController();
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("repairs.cancellation", { id: repair.id }, undefined, controller.signal).then((raw) => {
      if (controller.signal.aborted) return;
      const mapped = mapCancellation(raw);
      setCancellation(mapped && mapped.repairId === repair.id
        ? { status: "ready", pending: mapped.pending }
        : { status: "error", code: "INVALID_RESPONSE" });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (isUnauthenticated(error)) onSessionLost();
      else setCancellation({ status: "error", code: errorCode(error) });
    });
    return () => controller.abort();
  }, [repair.id, revision, cancellationRevision, onSessionLost]);

  useEffect(() => {
    if (confirming) confirmationPanel.current?.focus();
  }, [confirming]);

  function updateNote(value: string) {
    setNote(value); setNoteError(false); setFeedback(null); requestId.current = null;
  }

  async function saveDiagnosis() {
    const value = note.trim();
    if (!value) { setNoteError(true); noteField.current?.focus(); return; }
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    requestId.current ??= crypto.randomUUID();
    setSaving(true); setFeedback(null);
    try {
      const raw = await client.call<unknown>("diagnoses.create", { repair_id: detail.id, description: value }, requestId.current);
      const created = mapDiagnosis(raw);
      if (created) setDiagnoses((current) => [...(current ?? []), created]);
      setNote(""); requestId.current = null;
      toast.success("Diagnóstico registrado en la reparación.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setFeedback({ kind: "error", message: describeApiError(errorCode(error)) });
    } finally { setSaving(false); }
  }

  function reloadCancellation() {
    // An explicit retry must not read the short-lived cache.
    getClient()?.invalidateCache();
    setCancellation({ status: "loading" });
    setCancellationRevision((value) => value + 1);
  }

  /** Reload the whole card: a stale version or pending state cannot be retried as-is. */
  function reloadDetail() {
    getClient()?.invalidateCache();
    setCancellation({ status: "loading" });
    setConfirming(null);
    cancelRequest.current = null;
    setRevision((value) => value + 1);
  }

  function closeConfirmation(kind: "request" | "approve") {
    setConfirming(null);
    window.requestAnimationFrame(() => (kind === "request" ? requestTrigger : approveTrigger).current?.focus());
  }

  async function runCancellation(action: "repairs.cancel_request" | "repairs.cancel_approve" | "repairs.cancel_reject") {
    if (cancelling) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    // Reuse the request id only while retrying the same action, so the backend deduplicates it.
    const id = cancelRequest.current?.action === action ? cancelRequest.current.id : crypto.randomUUID();
    cancelRequest.current = { action, id };
    setCancelling(true);
    setCancelFeedback(null);
    try {
      const raw = await client.call<unknown>(action, { id: detail.id, version: detail.version }, id);
      cancelRequest.current = null;
      setConfirming(null);
      if (action === "repairs.cancel_approve") {
        const updated = mapRepair(raw);
        if (!updated) {
          setCancelFeedback({ kind: "error", message: describeApiError("INVALID_RESPONSE") });
          reloadDetail();
          return;
        }
        setDetail(updated);
        setCancellation({ status: "ready", pending: null });
        toast.success("La reparación quedó cancelada.");
        onRepairChanged?.();
      } else {
        toast.success(action === "repairs.cancel_request"
          ? "Solicitud de cancelación enviada al administrador."
          : "Solicitud de cancelación rechazada.");
        reloadCancellation();
      }
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setCancelFeedback({ kind: "error", message: describeApiError(code) });
      if (code === "CONFLICT" || code === "ALREADY_REQUESTED" || code === "NO_PENDING_REQUEST" || code === "INVALID_STATUS") reloadDetail();
    } finally { setCancelling(false); }
  }

  /** A write returned the fresh row: keep it and let the parent refresh silently. */
  function handleRepairUpdated(updated: RepairRecord) {
    setDetail(updated);
    // A status change can resolve a pending cancellation request in the backend ledger.
    setCancellationRevision((value) => value + 1);
    onRepairChanged?.();
  }

  function handleRepairDeleted() {
    onRepairChanged?.();
    onClose();
  }

  return <GlassDialog className="repair-detail-dialog" labelId="repair-detail-title" onClose={onClose}>
    <button autoFocus className="icon-button detail-close" aria-label="Cerrar reparación" onClick={onClose}><X size={19} /></button>
    <div className="repair-detail-heading"><span className="detail-device"><DeviceIcon type={detail.deviceType} /></span><div><p className="eyebrow">{detail.id}</p><h2 id="repair-detail-title">{detail.device || "Equipo sin identificar"}</h2><p>{deviceLabels[detail.deviceType]}</p></div></div>
    <div className="detail-status-line"><span className={`status ${detail.status}`}><span />{statusLabels[detail.status]}</span><span>Recepción: {formatDate(detail.receivedAt)} · Actualización: {formatDate(detail.updatedAt)}</span></div>
    <GlassTabs aria-label="Secciones de la reparación" size="lg" className="w-full flex-wrap max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs" value={tab} onValueChange={setTab} options={tabOptions} />
    <section className="detail-tab-panel" aria-label={tabOptions.find((option) => option.value === tab)?.label} tabIndex={0}>
      {tab === "info" && <>
        <div className="detail-info-grid"><section className="detail-block"><h3>Cliente y responsable</h3><dl><div><dt>Cliente</dt><dd>{detail.clientName ?? (detail.clientId || "Sin cliente registrado")}</dd></div><div><dt>Técnico asignado</dt><dd>{detail.technicianName ?? (detail.technicianId || "Sin asignar")}</dd></div></dl></section><section className="detail-block"><h3>Presupuesto</h3><dl><div><dt>Estimado · USD</dt><dd>{detail.estimatedCost === null ? "Por definir" : formatMoney(detail.estimatedCost)}</dd></div>{canViewFinalCost(role) && <div><dt>Costo final · USD</dt><dd>{detail.finalCost === null ? "Por definir" : formatMoney(detail.finalCost)}</dd></div>}</dl></section></div>
        <section className="detail-block reported-issue"><h3>Falla reportada</h3><p>{detail.issue || "Sin descripción registrada."}</p></section>
        <RepairActions repair={detail} role={role} onUpdated={handleRepairUpdated} onDeleted={handleRepairDeleted} onReloadRequested={reloadDetail} onSessionLost={onSessionLost} />
        <section className="detail-block cancellation-block" aria-labelledby="cancellation-title">
          <h3 id="cancellation-title">Cancelación</h3>
          {cancellation.status === "loading" && <p className="context-note" role="status">Consultando solicitudes de cancelación…</p>}
          {cancellation.status === "error" && <>
            <p className="context-note">No pudimos consultar la cancelación. {describeApiError(cancellation.code)}</p>
            <GlassButton size="lg" onClick={reloadCancellation}>Volver a intentar</GlassButton>
          </>}
          {cancellation.status === "ready" && <>
            {cancellation.pending
              ? <div className="cancellation-pending">
                <p><strong>Solicitud de cancelación pendiente</strong><span>Usuario {shortId(cancellation.pending.requestedBy)} · {formatDate(cancellation.pending.requestedAt)}</span></p>
              </div>
              : <p className="context-note">{isCancellationOpen(detail.status) ? "No hay solicitudes de cancelación pendientes." : "La reparación está cerrada; no admite solicitudes de cancelación."}</p>}
            {canRequestCancellation(role, detail, cancellation.pending) && (confirming === "request"
              ? <div ref={confirmationPanel} tabIndex={-1} className="cancellation-confirm" role="group" aria-labelledby="cancel-request-title">
                <p id="cancel-request-title">¿Solicitar la cancelación de esta reparación?</p>
                <div className="dialog-actions">
                  <GlassButton size="lg" type="button" disabled={cancelling} onClick={() => closeConfirmation("request")}>Volver</GlassButton>
                  <GlassButton size="lg" type="button" material="tinted" className="bg-rose-600 text-white" disabled={cancelling} onClick={() => void runCancellation("repairs.cancel_request")}>{cancelling ? "Enviando…" : "Enviar solicitud"}</GlassButton>
                </div>
              </div>
              : <div className="cancellation-actions">
                <GlassButton ref={requestTrigger} size="lg" type="button" icon={<Ban size={15} aria-hidden="true" />} iconPosition="start" onClick={() => { setConfirming("request"); setCancelFeedback(null); }}>Solicitar cancelación</GlassButton>
              </div>)}
            {canResolveCancellation(role, detail, cancellation.pending) && (confirming === "approve"
              ? <div ref={confirmationPanel} tabIndex={-1} className="cancellation-confirm" role="group" aria-labelledby="cancel-approve-title">
                <p id="cancel-approve-title">¿Aprobar la cancelación? Esta acción no se puede deshacer.</p>
                <div className="dialog-actions">
                  <GlassButton size="lg" type="button" disabled={cancelling} onClick={() => closeConfirmation("approve")}>Volver</GlassButton>
                  <GlassButton size="lg" type="button" material="tinted" className="bg-rose-600 text-white" disabled={cancelling} onClick={() => void runCancellation("repairs.cancel_approve")}>{cancelling ? "Cancelando…" : "Sí, cancelar la reparación"}</GlassButton>
                </div>
              </div>
              : <div className="cancellation-actions">
                <GlassButton ref={approveTrigger} size="lg" type="button" material="tinted" className="bg-rose-600 text-white" icon={<Check size={15} aria-hidden="true" />} iconPosition="start" onClick={() => { setConfirming("approve"); setCancelFeedback(null); }}>Aprobar cancelación</GlassButton>
                <GlassButton size="lg" type="button" disabled={cancelling} icon={<X size={15} aria-hidden="true" />} iconPosition="start" onClick={() => void runCancellation("repairs.cancel_reject")}>Rechazar solicitud</GlassButton>
              </div>)}
          </>}
          {cancelFeedback && <OperationFeedback kind={cancelFeedback.kind}>{cancelFeedback.message}</OperationFeedback>}
        </section>
      </>}
      {tab === "diagnosis" && <>
        {loadError ? <DataState kind="error" title="No pudimos consultar el diagnóstico" description={describeApiError(loadError)} action={<GlassButton onClick={() => { setLoadError(null); setRevision((value) => value + 1); }}>Volver a intentar</GlassButton>} />
          : diagnoses === null ? <DataState kind="loading" title="Consultando diagnósticos" description="Espera un momento mientras se obtienen las observaciones registradas." />
          : <>
            {diagnoses.length === 0
              ? <DataState kind="empty" title="Sin diagnósticos registrados" description="Las observaciones de la revisión aparecerán aquí en cuanto se registren." />
              : <ul className="diagnosis-list" aria-label="Diagnósticos registrados">{diagnoses.map((diagnosis) => <li key={diagnosis.id}><p>{diagnosis.description}</p><span>{formatDate(diagnosis.createdAt)}</span></li>)}</ul>}
            <div className="diagnosis-editor">
              <label className="form-field" htmlFor="diagnosis-note">Nueva observación<textarea ref={noteField} id="diagnosis-note" rows={5} value={note} aria-invalid={noteError} aria-describedby={noteError ? "diagnosis-error" : undefined} onChange={(event) => updateNote(event.target.value)} /></label>
              {noteError && <p className="field-error" id="diagnosis-error" role="alert">Escribe una observación antes de registrarla.</p>}
              {feedback && <OperationFeedback kind={feedback.kind}>{feedback.message}</OperationFeedback>}
              <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" disabled={saving} onClick={() => void saveDiagnosis()}>{saving ? "Registrando…" : "Registrar diagnóstico"}</GlassButton>
            </div>
          </>}
      </>}
      {tab === "photos" && <RepairPhotos repair={detail} role={role} onVersion={(version) => setDetail((current) => ({ ...current, version }))} onRepairChanged={onRepairChanged} onReloadRequested={reloadDetail} onSessionLost={onSessionLost} />}
    </section>
  </GlassDialog>;
}
