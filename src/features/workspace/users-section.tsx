"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, Power, PowerOff, Search, ShieldCheck } from "lucide-react";
import type { Role, UserRecord } from "@/contracts/domain";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { getClient, getUser } from "@/lib/api/session";
import { UserAccessDialog } from "./user-access-dialog";
import { UserFormDialog } from "./user-form-dialog";
import { UserPasswordDialog } from "./user-password-dialog";
import {
  canManageUsers, filterUsers, isOwnAccount, mapUserPage, userActiveLabel, userRoleLabel,
} from "./users-model";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";

const PAGE_SIZE = 25;

/**
 * Usuarios module. Only the administrator manages access accounts; the shell
 * hides the module from technicians and every call is authorized again by the
 * backend. Role changes are not offered because the backend does not expose
 * them: `users.update` only changes the access state.
 */
export function UsersSection({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  if (!canManageUsers(role)) {
    return <section className="clients-section" aria-labelledby="users-title">
      <div className="section-heading">
        <div>
          <h2 id="users-title">Usuarios</h2>
          <p>La gestión de cuentas está reservada al administrador del taller.</p>
        </div>
      </div>
      <div className="table-panel glass">
        <DataState kind="auth" title="Acceso restringido" description="Tu cuenta no tiene permiso para gestionar usuarios." />
      </div>
    </section>;
  }
  return <AdminUsers onSessionLost={onSessionLost} />;
}

type AdminState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: UserRecord[]; nextOffset: number | null; skipped: number };

type Notice = { kind: "success" | "error"; message: string };

function AdminUsers({ onSessionLost }: { onSessionLost: () => void }) {
  const [state, setState] = useState<AdminState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [creating, setCreating] = useState(false);
  const [accessTarget, setAccessTarget] = useState<UserRecord | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<UserRecord | null>(null);
  const currentUserId = getUser()?.id ?? null;

  const reload = useCallback((message?: string) => {
    setNotice(message ? { kind: "success", message } : null);
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("users.list", { offset: 0, limit: PAGE_SIZE })
      .then((raw) => {
        if (!active) return;
        const page = mapUserPage(raw);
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
      const page = mapUserPage(await client.call<unknown>("users.list", { offset: state.nextOffset, limit: PAGE_SIZE }));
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
  const visible = filterUsers(items, query);

  function directory() {
    if (state.status === "loading") {
      return <DataState kind="loading" title="Cargando usuarios" description="Consultando las cuentas del taller mediante Apps Script." />;
    }
    if (state.status === "error") {
      return <DataState kind="error" title="No pudimos cargar los usuarios" description={describeApiError(state.code)} action={<button className="secondary-button" onClick={() => reload()}>Volver a intentar</button>} />;
    }
    if (visible.length === 0) {
      return query
        ? <DataState kind="search" title="Ningún usuario coincide" description="Prueba con otro término. La búsqueda se limita a los usuarios cargados hasta ahora." action={<>
          <button className="secondary-button" onClick={() => setQuery("")}>Limpiar búsqueda</button>
          {state.nextOffset !== null && <button className="secondary-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más usuarios"}</button>}
        </>} />
        : <DataState kind="empty" title="Sin usuarios registrados" description="Cuando registres la primera cuenta aparecerá aquí." action={<button className="secondary-button" onClick={() => setCreating(true)}>Crear cuenta<Plus size={15} aria-hidden="true" /></button>} />;
    }
    return <>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">Cuentas de acceso del taller</caption>
          <thead><tr><th scope="col">Cuenta</th><th scope="col">Rol</th><th scope="col">Acceso</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>{visible.map((user) => {
            const own = isOwnAccount(user, currentUserId);
            return <tr key={user.id}>
              <td><span className="device-cell"><span className="device-icon"><ShieldCheck size={19} strokeWidth={1.5} aria-hidden="true" /></span><span><strong>{user.email}</strong><span className="device-subtitle">{user.id}{own ? " · Tu cuenta" : ""}</span></span></span></td>
              <td>{userRoleLabel(user.role)}</td>
              <td><span className={`status ${user.active ? "available" : "unavailable"}`}><span />{userActiveLabel(user.active)}</span></td>
              <td><div className="client-row-actions">
                {!own && <button className={`row-button ${user.active ? "danger" : ""}`} aria-label={`${user.active ? "Desactivar" : "Activar"} la cuenta de ${user.email}`} onClick={() => { setNotice(null); setAccessTarget(user); }}>{user.active ? <PowerOff size={16} aria-hidden="true" /> : <Power size={16} aria-hidden="true" />}</button>}
                <button className="row-button" aria-label={`Restablecer la contraseña de ${user.email}`} onClick={() => { setNotice(null); setPasswordTarget(user); }}><KeyRound size={16} aria-hidden="true" /></button>
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <ul className="client-cards" aria-label="Usuarios del taller">{visible.map((user) => {
        const own = isOwnAccount(user, currentUserId);
        return <li key={user.id}>
          <div className="client-card">
            <div className="client-card-heading">
              <span className="device-icon"><ShieldCheck size={19} strokeWidth={1.5} aria-hidden="true" /></span>
              <div><strong>{user.email}</strong><span>{userRoleLabel(user.role)}{own ? " · Tu cuenta" : ""}</span></div>
            </div>
            <p><span className={`status ${user.active ? "available" : "unavailable"}`}><span />{userActiveLabel(user.active)}</span></p>
            <div className="client-row-actions">
              <button className="secondary-button" onClick={() => { setNotice(null); setPasswordTarget(user); }}>Restablecer contraseña</button>
              {!own && <button className={user.active ? "danger-button" : "secondary-button"} onClick={() => { setNotice(null); setAccessTarget(user); }}>{user.active ? "Desactivar" : "Activar"}</button>}
            </div>
          </div>
        </li>;
      })}</ul>
      {state.skipped > 0 && <p className="table-note">{state.skipped} {state.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {state.skipped === 1 ? "omitió" : "omitieron"}.</p>}
      {state.nextOffset !== null && <p className="table-note">Hay más usuarios en el taller. La búsqueda se limita a los cargados hasta ahora.</p>}
      <div className="table-footer">
        <span role="status" aria-live="polite" aria-atomic="true">{visible.length} {visible.length === 1 ? "usuario" : "usuarios"}{visible.length !== items.length && ` de ${items.length}`}</span>
        {state.nextOffset !== null
          ? <button className="text-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más usuarios"}</button>
          : <span>No hay más usuarios.</span>}
      </div>
    </>;
  }

  return <>
    <section className="clients-section" aria-labelledby="users-title">
      <div className="section-heading">
        <div>
          <h2 id="users-title">Cuentas de acceso{state.status === "ready" && <span className="section-count">{items.length}</span>}</h2>
          <p>Administra quién puede entrar al taller, con qué rol y si su acceso está activo.</p>
        </div>
        <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" icon={<Plus size={17} aria-hidden="true" />} iconPosition="start" onClick={() => { setNotice(null); setCreating(true); }}>Nueva cuenta</GlassButton>
      </div>
      {notice && <div className="clients-notice"><OperationFeedback kind={notice.kind}>{notice.message}</OperationFeedback></div>}
      <div className="table-panel glass">
        <div className="table-toolbar">
          <GlassInput size="md" type="search" aria-label="Buscar usuario por correo, rol, estado o identificador" placeholder="Buscar usuario, rol o estado"
            value={query} onValueChange={setQuery} start={<Search size={16} aria-hidden="true" />} clearLabel="Limpiar búsqueda" className="w-full flex-1" />
        </div>
        {directory()}
      </div>
    </section>
    {creating && <UserFormDialog
      onClose={() => setCreating(false)}
      onSaved={(message) => { setCreating(false); reload(message); }}
      onSessionLost={onSessionLost}
    />}
    {accessTarget && <UserAccessDialog
      user={accessTarget}
      currentUserId={currentUserId}
      onClose={() => setAccessTarget(null)}
      onSaved={(message) => { setAccessTarget(null); reload(message); }}
      onReloadRequested={() => { setAccessTarget(null); reload("Listado actualizado con los datos del servidor."); }}
      onSessionLost={onSessionLost}
    />}
    {passwordTarget && <UserPasswordDialog
      user={passwordTarget}
      currentUserId={currentUserId}
      onClose={() => setPasswordTarget(null)}
      onSaved={(message) => {
        const own = isOwnAccount(passwordTarget, currentUserId);
        setPasswordTarget(null);
        // Resetting your own password revokes your session too: end it locally instead of failing later.
        if (own) onSessionLost(); else reload(message);
      }}
      onReloadRequested={() => { setPasswordTarget(null); reload("Listado actualizado con los datos del servidor."); }}
      onSessionLost={onSessionLost}
    />}
  </>;
}
