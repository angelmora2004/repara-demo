"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Search, UserRoundCog } from "lucide-react";
import type { Role, TechnicianRecord, UserAccountRef } from "@/contracts/domain";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { getClient } from "@/lib/api/session";
import { TechnicianFormDialog } from "./technician-form-dialog";
import {
  accountEmail, canManageTechnicians, filterTechnicians, mapAccountPage, mapTechnicianPage, technicianAvailableLabel,
} from "./technicians-model";
import { describeApiError, errorCode, isUnauthenticated, shortId } from "./workspace-model";

const PAGE_SIZE = 25;
const ACCOUNT_LIMIT = 100;

/**
 * Técnicos module. Only the administrator manages technician profiles; the
 * shell hides the module from technicians and every call is authorized again
 * by the backend.
 */
export function TechniciansSection({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  if (!canManageTechnicians(role)) {
    return <section className="clients-section" aria-labelledby="technicians-title">
      <div className="section-heading">
        <div>
          <h2 id="technicians-title">Técnicos</h2>
          <p>La gestión de técnicos está reservada al administrador del taller.</p>
        </div>
      </div>
      <div className="table-panel glass">
        <DataState kind="auth" title="Acceso restringido" description="Tu cuenta no tiene permiso para gestionar técnicos." />
      </div>
    </section>;
  }
  return <AdminTechnicians onSessionLost={onSessionLost} />;
}

type AdminState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: TechnicianRecord[]; nextOffset: number | null; skipped: number; accounts: UserAccountRef[] | null; accountsTruncated: boolean };

type Notice = { kind: "success" | "error"; message: string };

function AdminTechnicians({ onSessionLost }: { onSessionLost: () => void }) {
  const [state, setState] = useState<AdminState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<TechnicianRecord | "create" | null>(null);

  const reload = useCallback((message?: string) => {
    setNotice(message ? { kind: "success", message } : null);
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    // Accounts come from the same admin-only API; a failure only hides the linkage details.
    Promise.allSettled([
      client.call<unknown>("technicians.list", { offset: 0, limit: PAGE_SIZE }),
      client.call<unknown>("users.list", { offset: 0, limit: ACCOUNT_LIMIT }),
    ]).then(([techniciansResult, accountsResult]) => {
      if (!active) return;
      if (techniciansResult.status === "rejected") {
        if (isUnauthenticated(techniciansResult.reason)) onSessionLost();
        else setState({ status: "error", code: errorCode(techniciansResult.reason) });
        return;
      }
      if (accountsResult.status === "rejected" && isUnauthenticated(accountsResult.reason)) { onSessionLost(); return; }
      const page = mapTechnicianPage(techniciansResult.value);
      if (!page) { setState({ status: "error", code: "INVALID_RESPONSE" }); return; }
      const accountPage = accountsResult.status === "fulfilled" ? mapAccountPage(accountsResult.value) : null;
      setState({
        status: "ready", items: page.items, nextOffset: page.nextOffset, skipped: page.skipped,
        accounts: accountPage ? accountPage.items : null,
        accountsTruncated: accountPage ? accountPage.nextOffset !== null : false,
      });
    });
    return () => { active = false; };
  }, [revision, onSessionLost]);

  async function loadMore() {
    if (loadingMore || state.status !== "ready" || state.nextOffset === null) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setLoadingMore(true);
    try {
      const page = mapTechnicianPage(await client.call<unknown>("technicians.list", { offset: state.nextOffset, limit: PAGE_SIZE }));
      if (!page) { setNotice({ kind: "error", message: describeApiError("INVALID_RESPONSE") }); return; }
      setState((current) => current.status === "ready"
        ? { ...current, items: [...current.items, ...page.items], nextOffset: page.nextOffset, skipped: current.skipped + page.skipped }
        : current);
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setNotice({ kind: "error", message: describeApiError(errorCode(error)) });
    } finally {
      setLoadingMore(false);
    }
  }

  const items = state.status === "ready" ? state.items : [];
  const accounts = state.status === "ready" ? state.accounts : null;
  const visible = filterTechnicians(items, query, accounts ?? []);

  function directory() {
    if (state.status === "loading") {
      return <DataState kind="loading" title="Cargando técnicos" description="Consultando el equipo del taller mediante Apps Script." />;
    }
    if (state.status === "error") {
      return <DataState kind="error" title="No pudimos cargar los técnicos" description={describeApiError(state.code)} action={<button className="secondary-button" onClick={() => reload()}>Volver a intentar</button>} />;
    }
    if (visible.length === 0) {
      return query
        ? <DataState kind="search" title="Ningún técnico coincide" description="Prueba con otro término. La búsqueda se limita a los técnicos cargados hasta ahora." action={<>
          <button className="secondary-button" onClick={() => setQuery("")}>Limpiar búsqueda</button>
          {state.nextOffset !== null && <button className="secondary-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más técnicos"}</button>}
        </>} />
        : <DataState kind="empty" title="Sin técnicos registrados" description="Cuando registres el primer técnico aparecerá aquí." action={<button className="secondary-button" onClick={() => setEditor("create")}>Registrar técnico<Plus size={15} aria-hidden="true" /></button>} />;
    }
    return <>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">Técnicos del taller</caption>
          <thead><tr><th scope="col">Técnico</th><th scope="col">Cuenta vinculada</th><th scope="col">Disponibilidad</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>{visible.map((technician) => <tr key={technician.id}>
            <td><span className="device-cell"><span className="device-icon"><UserRoundCog size={19} strokeWidth={1.5} aria-hidden="true" /></span><span><strong>{technician.displayName}</strong><span className="device-subtitle">{technician.id}</span></span></span></td>
            <td>{accountEmail(accounts ?? [], technician.userId) ?? (technician.userId ? <span className="muted">Cuenta {shortId(technician.userId)}</span> : <span className="muted">Sin cuenta vinculada</span>)}</td>
            <td><span className={`status ${technician.available ? "available" : "unavailable"}`}><span />{technicianAvailableLabel(technician.available)}</span></td>
            <td><div className="client-row-actions">
              <button className="row-button" aria-label={`Editar a ${technician.displayName}`} onClick={() => { setNotice(null); setEditor(technician); }}><Pencil size={16} aria-hidden="true" /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <ul className="client-cards" aria-label="Técnicos del taller">{visible.map((technician) => <li key={technician.id}>
        <div className="client-card">
          <div className="client-card-heading">
            <span className="device-icon"><UserRoundCog size={19} strokeWidth={1.5} aria-hidden="true" /></span>
            <div><strong>{technician.displayName}</strong><span>{accountEmail(accounts ?? [], technician.userId) ?? "Sin cuenta vinculada"}</span></div>
          </div>
          <p><span className={`status ${technician.available ? "available" : "unavailable"}`}><span />{technicianAvailableLabel(technician.available)}</span></p>
          <div className="client-row-actions">
            <button className="secondary-button" onClick={() => { setNotice(null); setEditor(technician); }}>Editar</button>
          </div>
        </div>
      </li>)}</ul>
      {state.skipped > 0 && <p className="table-note">{state.skipped} {state.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {state.skipped === 1 ? "omitió" : "omitieron"}.</p>}
      {state.nextOffset !== null && <p className="table-note">Hay más técnicos en el taller. La búsqueda se limita a los cargados hasta ahora.</p>}
      {state.accounts === null && <p className="table-note">No se pudieron cargar las cuentas de acceso: se muestran solo los identificadores vinculados.</p>}
      <div className="table-footer">
        <span role="status" aria-live="polite" aria-atomic="true">{visible.length} {visible.length === 1 ? "técnico" : "técnicos"}{visible.length !== items.length && ` de ${items.length}`}</span>
        {state.nextOffset !== null
          ? <button className="text-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más técnicos"}</button>
          : <span>No hay más técnicos.</span>}
      </div>
    </>;
  }

  return <>
    <section className="clients-section" aria-labelledby="technicians-title">
      <div className="section-heading">
        <div>
          <h2 id="technicians-title">Equipo técnico{state.status === "ready" && <span className="section-count">{items.length}</span>}</h2>
          <p>Administra las fichas de los técnicos, su cuenta de acceso y su disponibilidad.</p>
        </div>
        <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" icon={<Plus size={17} aria-hidden="true" />} iconPosition="start" onClick={() => { setNotice(null); setEditor("create"); }}>Nuevo técnico</GlassButton>
      </div>
      {notice && <div className="clients-notice"><OperationFeedback kind={notice.kind}>{notice.message}</OperationFeedback></div>}
      <div className="table-panel glass">
        <div className="table-toolbar">
          <GlassInput size="md" type="search" aria-label="Buscar técnico por nombre, cuenta o identificador" placeholder="Buscar técnico, cuenta o identificador"
            value={query} onValueChange={setQuery} start={<Search size={16} aria-hidden="true" />} clearLabel="Limpiar búsqueda" className="w-full flex-1" />
        </div>
        {directory()}
      </div>
    </section>
    {editor && <TechnicianFormDialog
      technician={editor === "create" ? null : editor}
      accounts={accounts}
      technicians={items}
      accountsTruncated={state.status === "ready" && state.accountsTruncated}
      onClose={() => setEditor(null)}
      onSaved={(message) => { setEditor(null); reload(message); }}
      onReloadRequested={() => { setEditor(null); reload("Listado actualizado con los datos del servidor."); }}
      onSessionLost={onSessionLost}
    />}
  </>;
}
