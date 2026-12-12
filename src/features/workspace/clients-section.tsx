"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Search, Trash2, UserRound, X } from "lucide-react";
import type { ClientRecord, ClientRef, Role } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { getClient } from "@/lib/api/session";
import { ClientFormDialog } from "./client-form-dialog";
import {
  canManageClients, clientRecordName, clientSearchMinLength, filterClients, isClientSearchQuery,
  mapClientPage,
} from "./clients-model";
import { clientDisplayName, describeApiError, errorCode, isUnauthenticated, mapClientRef } from "./workspace-model";

const PAGE_SIZE = 25;
const SEARCH_LIMIT = 20;

/**
 * Clientes module. The administrator manages the directory; a technician only
 * searches clients to select one. Hiding controls is not security: every call
 * is authorized again by the backend.
 */
export function ClientsSection({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  return canManageClients(role)
    ? <AdminClients onSessionLost={onSessionLost} />
    : <TechnicianClients onSessionLost={onSessionLost} />;
}

type AdminState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: ClientRecord[]; nextOffset: number | null; skipped: number };

type Notice = { kind: "success" | "error"; message: string };

function AdminClients({ onSessionLost }: { onSessionLost: () => void }) {
  const [state, setState] = useState<AdminState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<ClientRecord | "create" | null>(null);
  const [deleting, setDeleting] = useState<ClientRecord | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<{ code: string; message: string } | null>(null);

  const reload = useCallback((message?: string) => {
    setNotice(message ? { kind: "success", message } : null);
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("clients.list", { offset: 0, limit: PAGE_SIZE })
      .then((raw) => {
        if (!active) return;
        const page = mapClientPage(raw);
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
    try {
      const page = mapClientPage(await client.call<unknown>("clients.list", { offset: state.nextOffset, limit: PAGE_SIZE }));
      if (!page) { setNotice({ kind: "error", message: describeApiError("INVALID_RESPONSE") }); return; }
      setState((current) => current.status === "ready"
        ? { status: "ready", items: [...current.items, ...page.items], nextOffset: page.nextOffset, skipped: current.skipped + page.skipped }
        : current);
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setNotice({ kind: "error", message: describeApiError(errorCode(error)) });
    } finally {
      setLoadingMore(false);
    }
  }

  function openDelete(client: ClientRecord) {
    setNotice(null);
    setDeleteError(null);
    setDeleting(client);
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await client.call("clients.delete", { id: deleting.id, version: deleting.version });
      setDeleting(null);
      reload("Cliente eliminado del taller.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setDeleteError({
        code,
        message: code === "RELATED_RECORDS"
          ? "Este cliente tiene reparaciones asociadas. Elimina o reasigna esas reparaciones antes de borrar su ficha."
          : describeApiError(code),
      });
    } finally {
      setDeleteBusy(false);
    }
  }

  const items = state.status === "ready" ? state.items : [];
  const visible = filterClients(items, query);

  function directory() {
    if (state.status === "loading") {
      return <DataState kind="loading" title="Cargando clientes" description="Consultando el directorio del taller mediante Apps Script." />;
    }
    if (state.status === "error") {
      return <DataState kind="error" title="No pudimos cargar los clientes" description={describeApiError(state.code)} action={<button className="secondary-button" onClick={() => reload()}>Volver a intentar</button>} />;
    }
    if (visible.length === 0) {
      return query
        ? <DataState kind="search" title="Ningún cliente coincide" description="Prueba con otro término. La búsqueda se limita a los clientes cargados hasta ahora." action={<>
          <button className="secondary-button" onClick={() => setQuery("")}>Limpiar búsqueda</button>
          {state.nextOffset !== null && <button className="secondary-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más clientes"}</button>}
        </>} />
        : <DataState kind="empty" title="Sin clientes registrados" description="Cuando registres el primer cliente aparecerá aquí." action={<button className="secondary-button" onClick={() => setEditor("create")}>Registrar cliente<Plus size={15} aria-hidden="true" /></button>} />;
    }
    return <>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">Clientes del taller</caption>
          <thead><tr><th scope="col">Cliente</th><th scope="col">Teléfono</th><th scope="col">Correo</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>{visible.map((client) => <tr key={client.id}>
            <td><span className="device-cell"><span className="device-icon"><UserRound size={19} strokeWidth={1.5} aria-hidden="true" /></span><span><strong>{clientRecordName(client)}</strong><span className="device-subtitle">{client.id}</span></span></span></td>
            <td>{client.phone || <span className="muted">Sin teléfono</span>}</td>
            <td>{client.email || <span className="muted">Sin correo</span>}</td>
            <td><div className="client-row-actions">
              <button className="row-button" aria-label={`Editar a ${clientRecordName(client)}`} onClick={() => { setNotice(null); setEditor(client); }}><Pencil size={16} aria-hidden="true" /></button>
              <button className="row-button danger" aria-label={`Eliminar a ${clientRecordName(client)}`} onClick={() => openDelete(client)}><Trash2 size={16} aria-hidden="true" /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <ul className="client-cards" aria-label="Clientes del taller">{visible.map((client) => <li key={client.id}>
        <div className="client-card">
          <div className="client-card-heading">
            <span className="device-icon"><UserRound size={19} strokeWidth={1.5} aria-hidden="true" /></span>
            <div><strong>{clientRecordName(client)}</strong><span>{client.phone || "Sin teléfono"}</span></div>
          </div>
          <p>{client.email || "Sin correo registrado"}</p>
          <div className="client-row-actions">
            <button className="secondary-button" onClick={() => { setNotice(null); setEditor(client); }}>Editar</button>
            <button className="danger-button" onClick={() => openDelete(client)}>Eliminar</button>
          </div>
        </div>
      </li>)}</ul>
      {state.skipped > 0 && <p className="table-note">{state.skipped} {state.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {state.skipped === 1 ? "omitió" : "omitieron"}.</p>}
      {state.nextOffset !== null && <p className="table-note">Hay más clientes en el taller. La búsqueda se limita a los cargados hasta ahora.</p>}
      <div className="table-footer">
        <span role="status" aria-live="polite" aria-atomic="true">{visible.length} {visible.length === 1 ? "cliente" : "clientes"}{visible.length !== items.length && ` de ${items.length}`}</span>
        {state.nextOffset !== null
          ? <button className="text-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más clientes"}</button>
          : <span>No hay más clientes.</span>}
      </div>
    </>;
  }

  return <>
    <section className="clients-section" aria-labelledby="clients-title">
      <div className="section-heading">
        <div>
          <h2 id="clients-title">Directorio de clientes{state.status === "ready" && <span className="section-count">{items.length}</span>}</h2>
          <p>Consulta, registra y actualiza los datos de contacto del taller.</p>
        </div>
        <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" icon={<Plus size={17} aria-hidden="true" />} iconPosition="start" onClick={() => { setNotice(null); setEditor("create"); }}>Nuevo cliente</GlassButton>
      </div>
      {notice && <div className="clients-notice"><OperationFeedback kind={notice.kind}>{notice.message}</OperationFeedback></div>}
      <div className="table-panel glass">
        <div className="table-toolbar">
          <GlassInput size="md" type="search" aria-label="Buscar cliente por nombre, apellido, teléfono, correo o identificador" placeholder="Buscar cliente, teléfono o correo"
            value={query} onValueChange={setQuery} start={<Search size={16} aria-hidden="true" />} clearLabel="Limpiar búsqueda" className="w-full flex-1" />
        </div>
        {directory()}
      </div>
    </section>
    {editor && <ClientFormDialog
      client={editor === "create" ? null : editor}
      onClose={() => setEditor(null)}
      onSaved={(message) => { setEditor(null); reload(message); }}
      onReloadRequested={() => { setEditor(null); reload("Listado actualizado con los datos del servidor."); }}
      onSessionLost={onSessionLost}
    />}
    {deleting && <GlassDialog className="client-dialog" labelId="client-delete-title" onClose={() => setDeleting(null)}>
      <button autoFocus className="icon-button detail-close" aria-label="Cerrar confirmación" onClick={() => setDeleting(null)}><X size={19} /></button>
      <p className="eyebrow">ELIMINAR CLIENTE</p>
      <h2 id="client-delete-title">¿Eliminar a {clientRecordName(deleting)}?</h2>
      <p className="dialog-intro">Esta acción no se puede deshacer.</p>
      {deleteError && <OperationFeedback kind="error">
        {deleteError.message}
        {deleteError.code === "CONFLICT" && <button type="button" className="text-button" onClick={() => { setDeleting(null); reload("Listado actualizado con los datos del servidor."); }}>Cerrar y recargar listado</button>}
      </OperationFeedback>}
      <div className="dialog-actions">
        <GlassButton size="lg" type="button" onClick={() => setDeleting(null)}>Cancelar</GlassButton>
        <GlassButton size="lg" type="button" material="tinted" className="bg-rose-600 text-white" disabled={deleteBusy} onClick={() => void confirmDelete()}>{deleteBusy ? "Eliminando…" : "Eliminar cliente"}</GlassButton>
      </div>
    </GlassDialog>}
  </>;
}

function TechnicianClients({ onSessionLost }: { onSessionLost: () => void }) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ClientRef[] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ClientRef | null>(null);

  async function search(event: FormEvent) {
    event.preventDefault();
    const value = query.trim();
    if (!isClientSearchQuery(value)) {
      setInputError(`Escribe al menos ${clientSearchMinLength} caracteres para buscar.`);
      return;
    }
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setInputError(null);
    setError(null);
    setSearching(true);
    setResults(null);
    setSelected(null);
    try {
      const raw = await client.call<{ items?: unknown; next_offset?: unknown }>("clients.search", { query: value, limit: SEARCH_LIMIT });
      setResults(Array.isArray(raw?.items)
        ? raw.items.map(mapClientRef).filter((item): item is ClientRef => item !== null)
        : []);
      setNextOffset(typeof raw?.next_offset === "number" ? raw.next_offset : null);
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setError(describeApiError(errorCode(error)));
    } finally {
      setSearching(false);
    }
  }

  return <section className="clients-section" aria-labelledby="clients-title">
    <div className="section-heading">
      <div>
        <h2 id="clients-title">Buscar cliente</h2>
        <p>Encuentra un cliente por nombre, apellido o teléfono para seleccionarlo.</p>
      </div>
    </div>
    <div className="table-panel glass client-search-panel">
      <form className="client-search technician-search" onSubmit={search} noValidate>
        <label htmlFor="technician-client-query">Nombre, apellido o teléfono</label>
        <div className="client-search-row">
          <GlassInput id="technician-client-query" type="search" size="lg" className="w-full flex-1" start={<Search size={18} aria-hidden="true" />} placeholder="Buscar cliente" clearLabel="Limpiar búsqueda" value={query} aria-invalid={!!inputError} aria-describedby={inputError ? "technician-client-error" : "technician-client-help"} onValueChange={(value) => { setQuery(value); setInputError(null); setResults(null); setNextOffset(null); setError(null); setSelected(null); }} />
          <GlassButton size="lg" type="submit" disabled={searching}>{searching ? "Buscando…" : "Buscar"}</GlassButton>
        </div>
        <p id="technician-client-help">Se requieren al menos dos caracteres.</p>
        {inputError && <p id="technician-client-error" className="field-error" role="alert">{inputError}</p>}
        {error && <OperationFeedback kind="error">{error}</OperationFeedback>}
        {searching && <DataState kind="loading" title="Buscando clientes" description="Consultando el directorio del taller mediante Apps Script." />}
        {!searching && results !== null && (results.length === 0
          ? <DataState kind="search" title="Ningún cliente coincide" description="Prueba con otro nombre, apellido o teléfono." />
          : <ul className="client-results" aria-label="Clientes encontrados">{results.map((client) => <li key={client.id}>
            <button type="button" aria-pressed={selected?.id === client.id} className={selected?.id === client.id ? "selected" : ""} onClick={() => setSelected(client)}>
              <strong>{clientDisplayName(client)}</strong>
              <span>{client.phone || "Sin teléfono"} · {client.id}</span>
            </button>
          </li>)}</ul>)}
        {!searching && results !== null && nextOffset !== null && <p className="context-note">Hay más resultados. Refina la búsqueda para acotar la lista.</p>}
        {selected && <div className="client-selected-card" role="status">
          <span className="device-icon"><UserRound size={19} strokeWidth={1.5} aria-hidden="true" /></span>
          <div>
            <strong>{clientDisplayName(selected)}</strong>
            <span>{selected.phone || "Sin teléfono"}</span>
            <small>Identificador de selección: {selected.id}.</small>
          </div>
        </div>}
      </form>
    </div>
  </section>;
}
