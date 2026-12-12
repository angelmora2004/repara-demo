"use client";

import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import type { RepairRecord, RepairStatus, Role, TechnicianRecord } from "@/contracts/domain";
import { statusLabels } from "@/contracts/domain";
import { OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { toast } from "@/components/liquid-glass/glass-toast";
import { getClient } from "@/lib/api/session";
import { mapTechnicianPage } from "./technicians-model";
import {
  describeApiError, errorCode, isUnauthenticated, mapRepair, shortId, technicianLabel,
} from "./workspace-model";
import {
  adminStatusOptions, assignableTechnicianOptions, moneyInputValue, needsStatusConfirmation,
  parseMoneyInput, repairActionAvailability, retryRequestId, statusConfirmationText,
  technicianNextStatus, validateMoneyInput, type PendingRequest,
} from "./repair-actions-model";

type RepairAction = "repairs.status" | "repairs.assign" | "repairs.update" | "repairs.delete";
type BusyKind = "status" | "assign" | "costs" | "details" | "delete";
type Feedback = { kind: "success" | "error"; message: string };
type TechniciansView =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: TechnicianRecord[]; truncated: boolean };

const TECHNICIAN_PAGE_SIZE = 100;

/**
 * Operative actions of a repair: status, assignment, costs, device details and
 * deletion, limited to what the backend contract allows per role. The server
 * re-authorizes every request; this component only mirrors its rules.
 */
export function RepairActions({ repair, role, onUpdated, onDeleted, onReloadRequested, onSessionLost }: {
  repair: RepairRecord;
  role: Role | null;
  onUpdated: (repair: RepairRecord) => void;
  onDeleted: () => void;
  onReloadRequested: () => void;
  onSessionLost: () => void;
}) {
  const isAdmin = role === "admin";
  const availability = repairActionAvailability(role, repair);
  const nextStatus = technicianNextStatus(repair.status);
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [statusTarget, setStatusTarget] = useState<RepairStatus | "">("");
  const [confirmStatus, setConfirmStatus] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [estimatedInput, setEstimatedInput] = useState(moneyInputValue(repair.estimatedCost));
  const [finalInput, setFinalInput] = useState(moneyInputValue(repair.finalCost));
  const [deviceInput, setDeviceInput] = useState(repair.device);
  const [issueInput, setIssueInput] = useState(repair.issue);
  const [costErrors, setCostErrors] = useState<{ estimated?: string | null; final?: string | null }>({});
  const [detailErrors, setDetailErrors] = useState<{ device?: string | null; issue?: string | null }>({});
  const [assignTarget, setAssignTarget] = useState(repair.technicianId);
  const [technicians, setTechnicians] = useState<TechniciansView>({ status: "loading" });
  const [technicianRevision, setTechnicianRevision] = useState(0);
  const actionRequest = useRef<PendingRequest | null>(null);
  const statusConfirmPanel = useRef<HTMLDivElement>(null);
  const deleteConfirmPanel = useRef<HTMLDivElement>(null);
  const statusTrigger = useRef<HTMLButtonElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);

  // The trigger button is replaced by the confirmation: move focus into the panel.
  useEffect(() => { if (confirmStatus) statusConfirmPanel.current?.focus(); }, [confirmStatus]);
  useEffect(() => { if (confirmDelete) deleteConfirmPanel.current?.focus(); }, [confirmDelete]);

  function closeStatusConfirmation() {
    setConfirmStatus(false);
    window.requestAnimationFrame(() => statusTrigger.current?.focus());
  }

  function closeDeleteConfirmation() {
    setConfirmDelete(false);
    window.requestAnimationFrame(() => deleteTrigger.current?.focus());
  }

  // A new server version means the previous drafts and confirmations are stale.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resyncing drafts with the authoritative row on version change
    setEstimatedInput(moneyInputValue(repair.estimatedCost));
    setFinalInput(moneyInputValue(repair.finalCost));
    setDeviceInput(repair.device);
    setIssueInput(repair.issue);
    setAssignTarget(repair.technicianId);
    setStatusTarget("");
    setConfirmStatus(false);
    setConfirmDelete(false);
    setCostErrors({});
    setDetailErrors({});
  }, [repair.id, repair.version, repair.estimatedCost, repair.finalCost, repair.device, repair.issue, repair.technicianId]);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("technicians.list", { offset: 0, limit: TECHNICIAN_PAGE_SIZE }).then((raw) => {
      if (!active) return;
      const page = mapTechnicianPage(raw);
      setTechnicians(page
        ? { status: "ready", items: page.items, truncated: page.nextOffset !== null }
        : { status: "error", code: "INVALID_RESPONSE" });
    }).catch((error: unknown) => {
      if (!active) return;
      if (isUnauthenticated(error)) onSessionLost();
      else setTechnicians({ status: "error", code: errorCode(error) });
    });
    return () => { active = false; };
  }, [isAdmin, technicianRevision, onSessionLost]);

  if (!Object.values(availability).some(Boolean)) return null;

  const technicianOptions = assignableTechnicianOptions(
    technicians.status === "ready" ? technicians.items : [],
    repair.technicianId,
    technicianLabel(repair),
  );

  async function run(action: RepairAction, payload: Record<string, unknown>, kind: BusyKind, successMessage: string) {
    if (busy) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    // Reuse the request id only while retrying the identical action, so the backend deduplicates it.
    const key = `${action}:${JSON.stringify(payload)}`;
    actionRequest.current = retryRequestId(actionRequest.current, key, () => crypto.randomUUID());
    setBusy(kind);
    setFeedback(null);
    try {
      const raw = await client.call<unknown>(action, { id: repair.id, version: repair.version, ...payload }, actionRequest.current.id);
      actionRequest.current = null;
      if (action === "repairs.delete") { toast.success(successMessage); onDeleted(); return; }
      const updated = mapRepair(raw);
      if (!updated) {
        setFeedback({ kind: "error", message: describeApiError("INVALID_RESPONSE") });
        onReloadRequested();
        return;
      }
      toast.success(successMessage);
      onUpdated(updated);
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFeedback({ kind: "error", message: describeApiError(code) });
      // A stale version or a vanished row cannot be retried as-is: reload the card.
      if (code === "CONFLICT" || code === "NOT_FOUND") onReloadRequested();
    } finally {
      setBusy(null);
    }
  }

  function submitStatus() {
    const target = isAdmin ? statusTarget : nextStatus;
    if (!target) return;
    if (isAdmin && needsStatusConfirmation(repair.status, target) && !confirmStatus) {
      setConfirmStatus(true);
      return;
    }
    void run("repairs.status", { status: target }, "status", `Estado actualizado a «${statusLabels[target]}».`);
  }

  function submitAssignment() {
    if (!assignTarget || assignTarget === repair.technicianId) return;
    const option = technicianOptions.find((item) => item.id === assignTarget);
    void run("repairs.assign", { technician_id: assignTarget }, "assign", `Reparación asignada a ${option?.name ?? shortId(assignTarget)}.`);
  }

  function submitCosts() {
    const estimated = validateMoneyInput(estimatedInput);
    const final = isAdmin ? validateMoneyInput(finalInput) : null;
    setCostErrors({ estimated, final });
    if (estimated || final) return;
    const payload: Record<string, unknown> = { estimated_cost: parseMoneyInput(estimatedInput) };
    if (isAdmin) payload.final_cost = parseMoneyInput(finalInput);
    void run("repairs.update", payload, "costs", "Costos actualizados.");
  }

  function submitDetails() {
    const device = deviceInput.trim();
    const issue = issueInput.trim();
    const deviceError = !device ? "Escribe la marca y el modelo del equipo." : device.length > 200 ? "Admite hasta 200 caracteres." : null;
    const issueError = !issue ? "Describe la falla reportada." : issue.length > 5000 ? "Admite hasta 5000 caracteres." : null;
    setDetailErrors({ device: deviceError, issue: issueError });
    if (deviceError || issueError) return;
    void run("repairs.update", { device, reported_issue: issue }, "details", "Datos del equipo actualizados.");
  }

  return <div className="repair-actions" role="group" aria-label="Acciones de la reparación">
    {feedback && <OperationFeedback kind={feedback.kind}>{feedback.message}</OperationFeedback>}

    {availability.changeStatus && <section className="detail-block action-section" aria-labelledby="action-status-title">
      <h3 id="action-status-title">Estado de la reparación</h3>
      {isAdmin ? <>
        <GlassSelect label="Nuevo estado" placeholder="Seleccionar estado" value={statusTarget || null} disabled={busy !== null}
          onValueChange={(value) => { setStatusTarget((value ?? "") as RepairStatus | ""); setConfirmStatus(false); }}
          options={adminStatusOptions(repair.status).map((status) => ({ value: status, label: statusLabels[status] }))}
          className="w-full max-w-xs" />
        {confirmStatus && statusTarget
          ? <div ref={statusConfirmPanel} tabIndex={-1} className="cancellation-confirm" role="group" aria-labelledby="status-confirm-title">
            <p id="status-confirm-title">{statusConfirmationText(repair.status, statusTarget)}</p>
            <div className="dialog-actions">
              <GlassButton size="lg" type="button" disabled={busy !== null} onClick={closeStatusConfirmation}>Volver</GlassButton>
              <GlassButton size="lg" type="button" material="tinted" className="bg-rose-600 text-white" disabled={busy !== null} onClick={() => void submitStatus()}>{busy === "status" ? "Cambiando…" : "Sí, cambiar estado"}</GlassButton>
            </div>
          </div>
          : <div className="cancellation-actions">
            <GlassButton ref={statusTrigger} size="lg" type="button" disabled={!statusTarget || busy !== null} onClick={() => void submitStatus()}>{busy === "status" ? "Cambiando…" : "Cambiar estado"}</GlassButton>
          </div>}
      </> : nextStatus
        ? <div className="cancellation-actions">
          <GlassButton size="lg" type="button" disabled={busy !== null} onClick={() => void submitStatus()}>{busy === "status" ? "Actualizando…" : `Avanzar a «${statusLabels[nextStatus]}»`}</GlassButton>
        </div>
        : <p className="context-note">No hay un siguiente estado que puedas aplicar.</p>}
    </section>}

    {availability.assign && <section className="detail-block action-section" aria-labelledby="action-assign-title">
      <h3 id="action-assign-title">Asignación</h3>
      <p className="context-note">Técnico actual: {technicianLabel(repair)}.</p>
      {technicians.status === "loading" && <p className="context-note" role="status">Cargando técnicos…</p>}
      {technicians.status === "error" && <>
        <p className="context-note">No pudimos cargar los técnicos. {describeApiError(technicians.code)}</p>
        <div className="cancellation-actions"><GlassButton size="lg" type="button" onClick={() => setTechnicianRevision((value) => value + 1)}>Volver a intentar</GlassButton></div>
      </>}
      {technicians.status === "ready" && (technicianOptions.length === 0
        ? <p className="context-note">No hay técnicos disponibles para asignar.</p>
        : <>
          <GlassSelect label="Técnico" placeholder="Seleccionar técnico" value={assignTarget || null} disabled={busy !== null}
            onValueChange={(value) => setAssignTarget(value ?? "")}
            options={technicianOptions.map((option) => ({ value: option.id, label: `${option.name}${option.available ? "" : " (no disponible)"}` }))}
            className="w-full max-w-xs" />
          {technicians.truncated && <p className="context-note">Se listan los primeros {TECHNICIAN_PAGE_SIZE} técnicos del taller.</p>}
          <div className="cancellation-actions">
            <GlassButton size="lg" type="button" disabled={busy !== null || assignTarget === "" || assignTarget === repair.technicianId} onClick={() => void submitAssignment()}>
              {busy === "assign" ? "Asignando…" : repair.technicianId ? "Reasignar técnico" : "Asignar técnico"}
            </GlassButton>
          </div>
        </>)}
    </section>}

    {(availability.editEstimatedCost || availability.editFinalCost) && <section className="detail-block action-section" aria-labelledby="action-costs-title">
      <h3 id="action-costs-title">Costos</h3>
      <div className="form-grid">
        {availability.editEstimatedCost && <Field name="estimated-cost" className="glass-field">
          <FieldLabel>Estimado · USD</FieldLabel>
          <GlassInput id="action-estimated" type="number" min="0" step="any" inputMode="decimal" size="lg" clearLabel="Limpiar estimado" value={estimatedInput} disabled={busy !== null}
            aria-invalid={costErrors.estimated ? true : undefined} aria-describedby={costErrors.estimated ? "action-estimated-error" : undefined}
            onValueChange={(value) => { setEstimatedInput(value); setCostErrors((current) => ({ ...current, estimated: null })); }} />
          {costErrors.estimated && <span className="field-error" id="action-estimated-error" role="alert">{costErrors.estimated}</span>}
        </Field>}
        {availability.editFinalCost && <Field name="final-cost" className="glass-field">
          <FieldLabel>Costo final · USD</FieldLabel>
          <GlassInput id="action-final" type="number" min="0" step="any" inputMode="decimal" size="lg" clearLabel="Limpiar costo final" value={finalInput} disabled={busy !== null}
            aria-invalid={costErrors.final ? true : undefined} aria-describedby={costErrors.final ? "action-final-error" : undefined}
            onValueChange={(value) => { setFinalInput(value); setCostErrors((current) => ({ ...current, final: null })); }} />
          {costErrors.final && <span className="field-error" id="action-final-error" role="alert">{costErrors.final}</span>}
        </Field>}
      </div>
      <div className="cancellation-actions">
        <GlassButton size="lg" type="button" disabled={busy !== null} onClick={() => void submitCosts()}>{busy === "costs" ? "Guardando…" : "Guardar costos"}</GlassButton>
      </div>
    </section>}

    {availability.editDetails && <section className="detail-block action-section" aria-labelledby="action-details-title">
      <h3 id="action-details-title">Datos del equipo</h3>
      <div className="form-grid">
        <Field name="device" className="glass-field">
          <FieldLabel>Marca y modelo</FieldLabel>
          <GlassInput id="action-device" size="lg" clearLabel="Limpiar equipo" value={deviceInput} maxLength={200} disabled={busy !== null}
            aria-invalid={detailErrors.device ? true : undefined} aria-describedby={detailErrors.device ? "action-device-error" : undefined}
            onValueChange={(value) => { setDeviceInput(value); setDetailErrors((current) => ({ ...current, device: null })); }} />
          {detailErrors.device && <span className="field-error" id="action-device-error" role="alert">{detailErrors.device}</span>}
        </Field>
        <label className="form-field field-wide" htmlFor="action-issue">Falla reportada
          <textarea id="action-issue" rows={3} value={issueInput} maxLength={5000} disabled={busy !== null}
            aria-invalid={detailErrors.issue ? true : undefined} aria-describedby={detailErrors.issue ? "action-issue-error" : undefined}
            onChange={(event) => { setIssueInput(event.target.value); setDetailErrors((current) => ({ ...current, issue: null })); }} />
          {detailErrors.issue && <span className="field-error" id="action-issue-error" role="alert">{detailErrors.issue}</span>}
        </label>
      </div>
      <div className="cancellation-actions">
        <GlassButton size="lg" type="button" disabled={busy !== null} onClick={() => void submitDetails()}>{busy === "details" ? "Guardando…" : "Guardar datos del equipo"}</GlassButton>
      </div>
    </section>}

    {availability.delete && <section className="detail-block action-section danger-zone" aria-labelledby="action-delete-title">
      <h3 id="action-delete-title">Zona de riesgo</h3>
      {confirmDelete
        ? <div ref={deleteConfirmPanel} tabIndex={-1} className="cancellation-confirm" role="alert">
          <p>¿Eliminar esta reparación? Esta acción no se puede deshacer.</p>
          <div className="dialog-actions">
            <GlassButton size="lg" type="button" disabled={busy !== null} onClick={closeDeleteConfirmation}>Volver</GlassButton>
            <GlassButton size="lg" type="button" material="tinted" className="bg-rose-600 text-white" disabled={busy !== null} onClick={() => void run("repairs.delete", {}, "delete", "La reparación quedó eliminada.")}>{busy === "delete" ? "Eliminando…" : "Sí, eliminar reparación"}</GlassButton>
          </div>
        </div>
        : <div className="cancellation-actions">
          <GlassButton ref={deleteTrigger} size="lg" type="button" material="tinted" className="bg-rose-600 text-white" icon={<Trash2 size={15} aria-hidden="true" />} iconPosition="start" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>Eliminar reparación</GlassButton>
        </div>}
    </section>}
  </div>;
}
