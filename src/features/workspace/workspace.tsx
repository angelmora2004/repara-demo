"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity, ArrowUpRight, Check, ChevronRight, CircleHelp,
  ClipboardList, Clock3, LayoutDashboard, LogOut, Menu, Monitor, Plus,
  Search, Settings2, ShieldCheck, Users, UserRoundCog, Wrench, X,
} from "lucide-react";
import type { AuthenticatedUser } from "@/lib/api/apps-script";
import { expiryDelay, getClient, getUser, isSessionExpired, signOut, type SessionEndReason } from "@/lib/api/session";
import { repairStatuses, statusLabels } from "@/contracts/domain";
import type { RepairRecord } from "@/contracts/domain";
import { GlassDialog } from "@/components/glass-dialog";
import { DataState } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassToaster } from "@/components/liquid-glass/glass-toast";
import { LoginScreen } from "@/features/auth/login-screen";
import { DeviceIcon, RepairDetail } from "./repair-detail";
import { StatusFilter } from "./status-filter";
import { ReceptionDialog } from "./reception-dialog";
import { ClientsSection } from "./clients-section";
import { TechniciansSection } from "./technicians-section";
import { UsersSection } from "./users-section";
import { ActivitySection } from "./activity-section";
import { SettingsSection } from "./settings-section";
import { loadWorkspace } from "./workspace-data";
import {
  clientLabel, describeApiError, filterRepairs, formatMoney, modules, modulesFor, requiresLogin, resolveSection, roleLabel,
  technicianLabel, technicianSummary, type WorkspaceState,
} from "./workspace-model";

const moduleIcons: Record<string, typeof Wrench> = {
  Resumen: LayoutDashboard, Reparaciones: Wrench, Clientes: Users,
  Técnicos: UserRoundCog, Usuarios: ShieldCheck, Actividad: Activity, Configuración: Settings2,
};
const summaryIcons: Record<string, typeof Wrench> = {
  received: ClipboardList, diagnosing: Search, awaiting_approval: Clock3, repairing: Wrench, ready: Check,
};
const summaryTones: Record<string, string> = {
  received: "", diagnosing: "purple", awaiting_approval: "amber", repairing: "", ready: "green",
};

export function Workspace() {
  const [user, setUser] = useState<AuthenticatedUser | null>(() => getUser());
  const [source, setSource] = useState<WorkspaceState>({ status: "checking" });
  const [requestedSection, setSection] = useState("Resumen");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const [selected, setSelected] = useState<RepairRecord | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [receptionOpen, setReceptionOpen] = useState(false);
  const main = useRef<HTMLElement>(null);
  const run = useRef(0);
  const silentRun = useRef(false);

  const clearSession = useCallback((reason: SessionEndReason) => {
    signOut(reason);
    setUser(null);
    setSelected(null);
    setReceptionOpen(false);
    setSource({ status: "signed-out" });
  }, []);

  const load = useCallback(async (silent = false) => {
    // One silent refresh at a time: overlapping ones would only duplicate the same reads.
    if (silent) {
      if (silentRun.current) return;
      silentRun.current = true;
    }
    try {
      const ticket = ++run.current;
      if (isSessionExpired()) { clearSession("expired"); return; }
      // Without a session the login is the whole screen: no probe or shell is needed.
      if (!getUser()) return;
      const client = getClient();
      if (!client) { setSource({ status: "unconfigured" }); return; }
      if (!silent) setSource({ status: "loading" });
      const next = await loadWorkspace(client);
      if (ticket !== run.current) return;
      if (next.status === "signed-out") { clearSession(isSessionExpired() ? "expired" : "invalid"); return; }
      // A silent refresh keeps the open detail visible; only a ready snapshot replaces it.
      if (silent && next.status !== "ready") return;
      setSource(next);
    } finally {
      if (silent) silentRun.current = false;
    }
  }, [clearSession]);

  const handleSignedIn = useCallback(() => {
    setUser(getUser());
    void load();
  }, [load]);

  const handleSessionLost = useCallback(() => {
    clearSession(isSessionExpired() ? "expired" : "invalid");
  }, [clearSession]);

  const handleCreated = useCallback(() => { void load(); }, [load]);

  // Initial load from the Apps Script API; the state mirrors the external service.
  useEffect(() => { void load(); }, [load]);

  // Clear the in-memory session when its fixed 12-hour window ends, without waiting for a request.
  useEffect(() => {
    if (!user) return;
    const delay = expiryDelay();
    if (delay === null) return;
    const timer = window.setTimeout(handleSessionLost, delay);
    return () => window.clearTimeout(timer);
  }, [user, handleSessionLost]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 761px)");
    const closeDrawer = () => { if (desktop.matches) setMenuOpen(false); };
    desktop.addEventListener("change", closeDrawer);
    return () => desktop.removeEventListener("change", closeDrawer);
  }, []);

  async function logout() {
    const client = getClient();
    try { await client?.logout(); } catch { /* The local session is cleared regardless. */ }
    clearSession("logout");
  }

  function navigate(label: string, nextFilter = "all") {
    setSection(label); setMenuOpen(false); setQuery(""); setFilter(nextFilter);
    requestAnimationFrame(() => main.current?.focus());
  }

  // Keep the open card in sync with the list without closing it. Deriving the
  // dialog from the list snapshot closed it whenever a silent refresh omitted the
  // row: pagination under concurrent writes, skipped malformed rows, truncation or
  // a reassignment. The card owns its own server fetch, so a stale snapshot is safe.
  useEffect(() => {
    if (source.status !== "ready") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- conservative sync: never clears the selection
    setSelected((current) => current ? source.repairs.find((repair) => repair.id === current.id) ?? current : current);
  }, [source]);

  // Permanent rule: without a session the login is the whole screen, never the workshop shell.
  if (requiresLogin(user !== null, source.status)) return <LoginScreen onSignedIn={handleSignedIn} />;

  const role = user?.role ?? null;
  // The URL-free shell keeps its section in state; resolve it against the role so a hidden module never renders.
  const section = resolveSection(role, requestedSection);
  const visibleModules = modulesFor(role);
  const data = source.status === "ready" ? source : null;
  const records = data?.repairs ?? [];
  const visible = filterRepairs(records, query, filter);
  const hasSearch = query.trim() !== "" || filter !== "all";
  const isWorkSection = section === "Resumen" || section === "Reparaciones";
  const pill = source.status === "ready" ? "Datos del taller"
    : source.status === "checking" || source.status === "loading" ? "Conectando…"
    : source.status === "signed-out" ? "Sin sesión"
    : source.status === "unconfigured" ? "Sin configurar" : "Sin conexión";

  const sidebarContent = <>
    <button type="button" className="brand" aria-label="REPARA, inicio" onClick={() => navigate("Resumen")}><span className="brand-symbol"><Wrench size={20} strokeWidth={2} /></span>repara<span className="brand-dot">.</span></button>
    <div className="workspace-label"><span className="workshop-icon"><Monitor size={17} /></span><span>Mi taller<small>Espacio de trabajo</small></span></div>
    <nav aria-label="Módulos"><p className="nav-caption">Operación</p>{visibleModules.map(({ label }) => {
      const Icon = moduleIcons[label];
      const active = section === label;
      // The current module is the sidebar's one glass pill: glass on the controls, the panel
      // stays plain. The rest stay plain rows, so the active module reads at a glance.
      return active
        ? <GlassButton key={label} material="tinted" size="md" pull={false} className="nav-item-glass bg-white/10 text-white" aria-current="page" aria-label={label} onClick={() => navigate(label)} icon={<Icon size={16} strokeWidth={1.7} aria-hidden="true" />} iconPosition="start">{label}</GlassButton>
        : <button key={label} className="nav-item" aria-label={label} onClick={() => navigate(label)}><Icon size={16} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span></button>;
    })}</nav>
    <div className="sidebar-bottom"><button className="nav-item help-button" aria-haspopup="dialog" onClick={() => { setMenuOpen(false); requestAnimationFrame(() => setHelpOpen(true)); }}><CircleHelp size={16} aria-hidden="true" />Acerca de REPARA</button><div className="profile">{user ? <><span className="avatar" aria-hidden="true">{user.email.charAt(0).toUpperCase()}</span><span className="profile-text"><span className="profile-email" title={user.email}>{user.email}</span><small>{roleLabel(user.role)}</small></span><GlassButton material="tinted" size="md" className="glass-icon-button bg-white/10 text-[#c7c7d1]" aria-label="Cerrar sesión" onClick={() => void logout()} icon={<LogOut size={16} aria-hidden="true" />} /></> : <><span className="avatar" aria-hidden="true">R</span><span>Espacio de REPARA<small>Sin sesión iniciada</small></span></>}</div></div>
  </>;

  function stateView() {
    switch (source.status) {
      case "checking":
      case "loading":
        return <DataState kind="loading" title="Conectando con tu taller" description="Obteniendo los datos del taller." />;
      case "unconfigured":
        return <DataState kind="auth" title="Falta configurar la conexión" description="Esta instalación no tiene la dirección de Apps Script. Un administrador debe definir NEXT_PUBLIC_APPS_SCRIPT_URL y volver a compilar." action={<Link className="secondary-button" href="/connection">Ver instrucciones</Link>} />;
      case "unavailable":
        return <DataState kind="error" title="La API no está disponible" description={describeApiError(source.code)} action={<><Link className="secondary-button" href="/connection">Revisar conexión</Link><button className="secondary-button" onClick={() => void load()}>Volver a intentar</button></>} />;
      case "signed-out":
        // Unreachable: the login gate above renders instead of the shell. Kept for an exhaustive state.
        return null;
      case "error":
        return <DataState kind="error" title="No pudimos cargar el taller" description={describeApiError(source.code)} action={<button className="secondary-button" onClick={() => void load()}>Volver a intentar</button>} />;
      case "ready":
        return null;
    }
  }

  function renderListState() {
    if (hasSearch) return <DataState kind="search" title="Ninguna reparación coincide" description="Prueba con otro cliente, equipo, falla o estado." action={<button className="secondary-button" onClick={() => { setQuery(""); setFilter("all"); }}>Limpiar filtros</button>} />;
    return <DataState kind="empty" title="Sin reparaciones para mostrar" description="Registra una recepción para empezar el seguimiento." action={<button className="secondary-button" onClick={() => setReceptionOpen(true)}>Preparar una recepción<Plus size={15} /></button>} />;
  }

  return <div className="workspace">
    <a className="skip-link" href="#main-content">Saltar al contenido</a>
    <aside className="sidebar desktop-sidebar" aria-label="Navegación principal">{sidebarContent}</aside>
    {menuOpen && <GlassDialog className="sidebar mobile-drawer" labelId="navigation-title" onClose={() => setMenuOpen(false)}><h2 id="navigation-title" className="sr-only">Navegación principal</h2><GlassButton autoFocus material="tinted" size="md" className="glass-icon-button drawer-close bg-white/10 text-[#c7c7d1]" aria-label="Cerrar navegación" onClick={() => setMenuOpen(false)} icon={<X size={20} aria-hidden="true" />} />{sidebarContent}</GlassDialog>}
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" aria-label="Abrir navegación" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><Menu size={20} /></button><span>Mi taller</span><ChevronRight size={13} /><strong>{section}</strong></div><div className="topbar-actions"><span className="preview-pill">{pill}</span>{user && <button className="icon-button topbar-logout" aria-label="Cerrar sesión" onClick={() => void logout()}><LogOut size={17} aria-hidden="true" /></button>}</div></header>
      <main ref={main} id="main-content" tabIndex={-1}>
        <div className="page-heading"><div><p className="eyebrow">MI TALLER</p><h1>{section}</h1><p className="page-description">{section === "Resumen" ? role === "technician" ? "Tu trabajo asignado, de un vistazo." : "Una mirada al trabajo que necesita tu atención." : section === "Reparaciones" ? "Del equipo recibido a la entrega." : section === "Clientes" ? "Los datos de contacto de cada cliente, en un solo lugar." : section === "Técnicos" ? "El equipo del taller, sus cuentas y su disponibilidad." : section === "Usuarios" ? "Las cuentas de acceso del taller, sus roles y su estado." : section === "Actividad" ? "El historial de cada movimiento del taller, según tus permisos." : section === "Configuración" ? "Los parámetros del taller." : "Este módulo forma parte de la siguiente etapa."}</p></div>{isWorkSection && data && <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" onClick={() => setReceptionOpen(true)} icon={<Plus size={17} aria-hidden="true" />} iconPosition="start">Nueva reparación</GlassButton>}</div>

        {section === "Clientes" ? <ClientsSection role={role} onSessionLost={handleSessionLost} />
          : section === "Técnicos" ? <TechniciansSection role={role} onSessionLost={handleSessionLost} />
          : section === "Usuarios" ? <UsersSection role={role} onSessionLost={handleSessionLost} />
          : section === "Actividad" ? <ActivitySection role={role} onSessionLost={handleSessionLost} />
          : section === "Configuración" ? <SettingsSection role={role} onSessionLost={handleSessionLost} />
          : isWorkSection ? (data ? <>
          {section === "Resumen" && (role === "technician"
            ? <section className="priorities-section" aria-labelledby="priorities-title"><div className="section-heading"><div><h2 id="priorities-title">Mi carga</h2></div></div><div className="priority-grid">{technicianSummary(data.dashboard).map(({ status, label, count }) => {
              const Icon = summaryIcons[status];
              return <button key={status} className="priority-card glass" onClick={() => navigate("Reparaciones", status)}><div className="priority-top"><span className={`metric-icon ${summaryTones[status]}`}><Icon size={18} aria-hidden="true" /></span><ArrowUpRight size={16} aria-hidden="true" /></div><strong className="priority-value">{count}</strong><h3>{label}</h3></button>;
            })}</div></section>
            : <section className="priorities-section" aria-labelledby="priorities-title"><div className="section-heading"><div><h2 id="priorities-title">Lo que sigue</h2></div></div><div className="priority-grid">{([
              { status: "ready", label: "Para entregar", icon: Check, color: "green" },
              { status: "awaiting_approval", label: "Por aprobar", icon: Clock3, color: "amber" },
              { status: "diagnosing", label: "En diagnóstico", icon: Search, color: "purple" },
            ] as const).map(({ status, label, icon: Icon, color }) => <button key={status} className="priority-card glass" onClick={() => navigate("Reparaciones", status)}><div className="priority-top"><span className={`metric-icon ${color}`}><Icon size={18} aria-hidden="true" /></span><ArrowUpRight size={16} aria-hidden="true" /></div><strong className="priority-value">{data.dashboard.byStatus[status]}</strong><h3>{label}</h3></button>)}</div></section>)}

          <section className="repairs-section" aria-labelledby="repairs-title"><div className="section-heading"><div><h2 id="repairs-title">{section === "Resumen" ? role === "technician" ? "Mis reparaciones" : "Mesa de trabajo" : "Equipos y seguimiento"}<span className="section-count">{data.dashboard.total}</span></h2></div>{section === "Resumen" && <button className="text-button" onClick={() => navigate("Reparaciones")}>Ver todas<ChevronRight size={15} /></button>}</div>
            <div className="table-panel glass">
              <div className="table-toolbar">
                <GlassInput size="lg" type="search" aria-label="Buscar por equipo, cliente, falla o número" placeholder="Buscar equipo, cliente, falla o número"
                  value={query} onValueChange={setQuery} start={<Search size={18} aria-hidden="true" />} clearLabel="Limpiar búsqueda" className="w-full flex-1" />
                <StatusFilter label="Filtrar por estado" value={filter} onChange={setFilter}
                  options={[{ value: "all", label: "Todos los estados" }, ...repairStatuses.map((status) => ({ value: status, label: statusLabels[status] }))]} />
                {hasSearch && <GlassButton size="lg" icon={<X size={16} aria-hidden="true" />} onClick={() => { setQuery(""); setFilter("all"); }}>Limpiar filtros</GlassButton>}
              </div>
              {visible.length > 0 ? <>
                <div className="table-scroll"><table><caption className="sr-only">{role === "technician" ? "Mis reparaciones asignadas" : "Reparaciones del taller"}</caption><thead><tr><th scope="col">Equipo y cliente</th><th scope="col">Estado</th><th scope="col">Responsable</th><th scope="col" className="cost-column">Estimado</th><th scope="col"><span className="sr-only">Detalle</span></th></tr></thead><tbody>{visible.map((repair) => <tr key={repair.id}><td><button className="device-cell device-link" onClick={() => setSelected(repair)} aria-label={`Abrir ${repair.device || repair.id}, ${clientLabel(repair)}`}><span className="device-icon"><DeviceIcon type={repair.deviceType} /></span><span><strong>{repair.device || "Equipo sin identificar"}</strong><span className="device-subtitle">{clientLabel(repair)} · {repair.id}</span></span></button></td><td><span className={`status ${repair.status}`}><span />{statusLabels[repair.status]}</span></td><td>{technicianLabel(repair)}</td><td className="cost-column">{repair.estimatedCost === null ? <span className="muted">Por definir</span> : formatMoney(repair.estimatedCost)}</td><td><button className="row-button" aria-label={`Ver ficha de ${repair.id}`} onClick={() => setSelected(repair)}><ArrowUpRight size={17} /></button></td></tr>)}</tbody></table></div>
                <ul className="repair-cards" aria-label={role === "technician" ? "Mis reparaciones asignadas" : "Reparaciones del taller"}>{visible.map((repair) => <li key={repair.id}><button className="repair-card" onClick={() => setSelected(repair)} aria-label={`Ver ficha de ${repair.id}, ${repair.device || "equipo sin identificar"}`}><span className="card-heading"><span className="device-icon"><DeviceIcon type={repair.deviceType} /></span><span><strong>{repair.device || "Equipo sin identificar"}</strong><span className="card-customer">{clientLabel(repair)}</span></span><ArrowUpRight size={18} aria-hidden="true" /></span><span className="card-meta"><span>{repair.id}</span><span className={`status ${repair.status}`}><span />{statusLabels[repair.status]}</span></span><span className="card-meta"><span>{technicianLabel(repair)}</span><span>Estimado: {repair.estimatedCost === null ? "Por definir" : formatMoney(repair.estimatedCost)}</span></span></button></li>)}</ul>
              </> : renderListState()}
              {data.truncated && <p className="table-note">Se muestran las primeras {records.length} de {data.dashboard.total} reparaciones; la búsqueda se limita a las cargadas.</p>}
              {data.skipped > 0 && <p className="table-note">{data.skipped} {data.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {data.skipped === 1 ? "omitió" : "omitieron"}.</p>}
              <div className="table-footer"><span role="status" aria-live="polite" aria-atomic="true">{visible.length} {visible.length === 1 ? "reparación" : "reparaciones"}{visible.length !== records.length && ` de ${records.length}`}</span></div>
            </div>
          </section>
        </> : <section className="workspace-state glass">{stateView()}</section>) : null}
      </main>
      <footer className="app-footer"><span>repara<span className="brand-dot">.</span></span><p>Un espacio para cuidar cada equipo.</p><span>Vista previa · 0.1</span></footer>
    </div>
    {helpOpen && <GlassDialog className="detail-panel about-dialog" labelId="help-title" onClose={() => setHelpOpen(false)}>
      <button autoFocus className="icon-button detail-close" aria-label="Cerrar información" onClick={() => setHelpOpen(false)}><X size={18} /></button>
      <p className="eyebrow">ALCANCE ACTUAL</p>
      <h2 id="help-title">Acerca de REPARA</h2>
      <p className="about-intro">Tu taller de reparaciones en un solo espacio: equipos, clientes, técnicos y actividad.</p>
      <section className="about-section" aria-labelledby="about-tasks-title">
        <h3 id="about-tasks-title"><Wrench size={14} aria-hidden="true" />Qué puedes hacer</h3>
        <ul>
          <li>Consultar reparaciones, buscar y filtrar, y abrir la ficha de cada equipo.</li>
          <li>Registrar diagnósticos y recibir equipos.</li>
          <li>Crear clientes y reparaciones.</li>
          <li>Gestionar técnicos, usuarios y configuración si eres administrador.</li>
        </ul>
      </section>
      <section className="about-section" aria-labelledby="about-session-title">
        <h3 id="about-session-title"><Clock3 size={14} aria-hidden="true" />Sesión</h3>
        <div className="about-facts">
          <div className="about-fact"><strong>12 horas</strong><span>Sin renovación automática</span></div>
          <div className="about-fact"><strong>Solo en memoria</strong><span>Al recargar, inicia sesión de nuevo</span></div>
        </div>
      </section>
      <section className="about-section" aria-labelledby="about-roles-title">
        <h3 id="about-roles-title"><ShieldCheck size={14} aria-hidden="true" />Permisos por rol</h3>
        <ul>
          <li><strong>Administrador:</strong> ve todo el taller y gestiona todos los módulos.</li>
          <li><strong>Técnico:</strong> ve solo sus reparaciones asignadas; puede crear clientes y reparaciones.</li>
          <li><strong>Actividad:</strong> el administrador ve todo el historial; el técnico, solo el de sus reparaciones.</li>
        </ul>
      </section>
      <section className="about-section" aria-labelledby="about-modules-title">
        <h3 id="about-modules-title"><LayoutDashboard size={14} aria-hidden="true" />Módulos</h3>
        <ul className="about-chips" aria-label="Módulos del taller">
          {modules.map((module) => <li key={module.label} className="about-chip">{module.label}</li>)}
        </ul>
      </section>
      <section className="about-section" aria-labelledby="about-connection-title">
        <h3 id="about-connection-title"><Monitor size={14} aria-hidden="true" />Conexión</h3>
        <p>La dirección del servicio se define al compilar con <code className="about-code">NEXT_PUBLIC_APPS_SCRIPT_URL</code>. La página de acceso explica cómo configurarla.</p>
      </section>
    </GlassDialog>}
    {receptionOpen && <ReceptionDialog onClose={() => setReceptionOpen(false)} onCreated={handleCreated} onSessionLost={handleSessionLost} />}
    {selected && <RepairDetail key={selected.id} repair={selected} role={role} onClose={() => setSelected(null)} onSessionLost={handleSessionLost} onRepairChanged={() => void load(true)} />}
    <GlassToaster gather={false} aria-label="Notificaciones" labels={{ less: "Mostrar menos", clear: "Limpiar" }} />
  </div>;
}
