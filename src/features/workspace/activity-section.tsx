"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity as ActivityIcon } from "lucide-react";
import type { ActivityRecord, Role } from "@/contracts/domain";
import { DataState, OperationFeedback } from "@/components/data-state";
import { getClient, getUser } from "@/lib/api/session";
import {
  activityActionLabel, activityActorLabel, activityReference, activityScopeDescription,
  activityStatusChange, activityStatusDetail, canViewActivity, isActivityAccessDenied, mapActivityPage,
} from "./activity-model";
import { describeApiError, errorCode, formatDate, isUnauthenticated } from "./workspace-model";

const PAGE_SIZE = 25;

/**
 * Actividad module. The backend decides which ledger rows each role may read:
 * the administrator gets the whole workshop and a technician only the rows of
 * repairs assigned to them. The interface never widens that set and states the
 * scope instead of promising more.
 */
export function ActivitySection({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  if (!canViewActivity(role)) {
    return <section className="clients-section" aria-labelledby="activity-title">
      <div className="section-heading">
        <div>
          <h2 id="activity-title">Actividad</h2>
          <p>El historial está reservado a las cuentas activas del taller.</p>
        </div>
      </div>
      <div className="table-panel glass">
        <DataState kind="auth" title="Acceso restringido" description="Tu cuenta no tiene permiso para consultar la actividad." />
      </div>
    </section>;
  }
  return <ActivityLog role={role} onSessionLost={onSessionLost} />;
}

type ActivityState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: ActivityRecord[]; nextOffset: number | null; skipped: number };

function ActivityLog({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  const [state, setState] = useState<ActivityState>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const currentUserId = getUser()?.id ?? null;

  const reload = useCallback(() => {
    setNotice(null);
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("activity.list", { offset: 0, limit: PAGE_SIZE })
      .then((raw) => {
        if (!active) return;
        const page = mapActivityPage(raw);
        if (!page) { setState({ status: "error", code: "INVALID_RESPONSE" }); return; }
        setState({ status: "ready", items: page.items, nextOffset: page.nextOffset, skipped: page.skipped });
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (isUnauthenticated(error)) onSessionLost();
        else setState({ status: "error", code: errorCode(error) });
      });
    return () => { active = false; };
  }, [revision, onSessionLost]);

  async function loadMore() {
    if (loadingMore || state.status !== "ready" || state.nextOffset === null) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setLoadingMore(true);
    setNotice(null);
    try {
      const page = mapActivityPage(await client.call<unknown>("activity.list", { offset: state.nextOffset, limit: PAGE_SIZE }));
      if (!page) { setNotice(describeApiError("INVALID_RESPONSE")); return; }
      setState((current) => current.status === "ready"
        ? { status: "ready", items: [...current.items, ...page.items], nextOffset: page.nextOffset, skipped: current.skipped + page.skipped }
        : current);
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setNotice(describeApiError(errorCode(error)));
    } finally {
      setLoadingMore(false);
    }
  }

  const items = state.status === "ready" ? state.items : [];
  const caption = role === "technician" ? "Actividad de mis reparaciones asignadas" : "Registro de actividad del taller";

  function history() {
    if (state.status === "loading") {
      return <DataState kind="loading" title="Cargando actividad" description="Consultando el historial del taller mediante Apps Script." />;
    }
    if (state.status === "error") {
      return isActivityAccessDenied(state.code)
        ? <DataState kind="auth" title="Acceso restringido" description={describeApiError(state.code)} />
        : <DataState kind="error" title="No pudimos cargar la actividad" description={describeApiError(state.code)} action={<button className="secondary-button" onClick={reload}>Volver a intentar</button>} />;
    }
    if (items.length === 0) {
      return <DataState
        kind="empty"
        title={role === "technician" ? "Sin actividad en tus reparaciones" : "Sin actividad registrada"}
        description={role === "technician"
          ? "Cuando haya movimientos en las reparaciones asignadas a tu usuario aparecerán aquí."
          : "Los movimientos del taller aparecerán aquí a medida que se registren."}
      />;
    }
    return <>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">{caption}</caption>
          <thead><tr><th scope="col">Acción</th><th scope="col">Referencia</th><th scope="col">Responsable</th><th scope="col">Fecha</th></tr></thead>
          <tbody>{items.map((item) => {
            const change = activityStatusChange(item);
            return <tr key={item.id}>
              <td><span className="device-cell"><span className="device-icon"><ActivityIcon size={19} strokeWidth={1.5} aria-hidden="true" /></span><span><strong>{activityActionLabel(item.action)}</strong>{change && <span className="device-subtitle">{activityStatusDetail(change)}</span>}</span></span></td>
              <td>{activityReference(item) ?? <span className="muted">Sin referencia</span>}</td>
              <td>{activityActorLabel(item.actorId, currentUserId)}</td>
              <td>{formatDate(item.createdAt)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <ul className="client-cards" aria-label={caption}>{items.map((item) => {
        const change = activityStatusChange(item);
        return <li key={item.id}>
          <div className="client-card">
            <div className="client-card-heading">
              <span className="device-icon"><ActivityIcon size={19} strokeWidth={1.5} aria-hidden="true" /></span>
              <div><strong>{activityActionLabel(item.action)}</strong><span>{formatDate(item.createdAt)}</span></div>
            </div>
            {change && <p>{activityStatusDetail(change)}</p>}
            <p>{activityReference(item) ?? "Sin referencia"} · {activityActorLabel(item.actorId, currentUserId)}</p>
          </div>
        </li>;
      })}</ul>
      {state.skipped > 0 && <p className="table-note">{state.skipped} {state.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {state.skipped === 1 ? "omitió" : "omitieron"}.</p>}
      {state.nextOffset !== null && <p className="table-note">El historial continúa.</p>}
      <div className="table-footer">
        <span role="status" aria-live="polite" aria-atomic="true">{items.length} {items.length === 1 ? "movimiento" : "movimientos"}</span>
        {state.nextOffset !== null
          ? <button className="text-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más actividad"}</button>
          : <span>No hay más actividad.</span>}
      </div>
    </>;
  }

  return <section className="clients-section" aria-labelledby="activity-title">
    <div className="section-heading">
      <div>
        <h2 id="activity-title">Registro de actividad{state.status === "ready" && <span className="section-count">{items.length}</span>}</h2>
        <p>{activityScopeDescription(role)}</p>
      </div>
    </div>
    {notice && <div className="clients-notice"><OperationFeedback kind="error">{notice}</OperationFeedback></div>}
    <div className="table-panel glass">
      {history()}
    </div>
  </section>;
}
