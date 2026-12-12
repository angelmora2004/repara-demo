"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Settings2 } from "lucide-react";
import type { Role, SettingRecord } from "@/contracts/domain";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { getClient } from "@/lib/api/session";
import { SettingFormDialog } from "./setting-form-dialog";
import {
  canManageSettings, isEditableSettingKey, mapSettingPage, missingEditableKeys,
  settingAccessLabel, settingDefinition, settingLabel, sortSettings, type EditableSettingKey,
} from "./settings-model";
import { describeApiError, errorCode, isUnauthenticated } from "./workspace-model";

const PAGE_SIZE = 100;

/**
 * Configuración module. Only the administrator sees and manages the workshop
 * parameters; the shell hides it from technicians and the backend authorizes
 * every call again. The interface only offers the keys the server accepts in
 * `settings.set`; everything else listed is read-only.
 */
export function SettingsSection({ role, onSessionLost }: { role: Role | null; onSessionLost: () => void }) {
  if (!canManageSettings(role)) {
    return <section className="clients-section" aria-labelledby="settings-title">
      <div className="section-heading">
        <div>
          <h2 id="settings-title">Configuración</h2>
          <p>La configuración del taller está reservada al administrador.</p>
        </div>
      </div>
      <div className="table-panel glass">
        <DataState kind="auth" title="Acceso restringido" description="Tu cuenta no tiene permiso para gestionar la configuración." />
      </div>
    </section>;
  }
  return <AdminSettings onSessionLost={onSessionLost} />;
}

type SettingsState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; items: SettingRecord[]; nextOffset: number | null; skipped: number };

type Notice = { kind: "success" | "error"; message: string };

/** Open editor: an existing parameter or the creation of one of the missing keys. */
type Editor = { existing: SettingRecord | null; availableKeys: readonly EditableSettingKey[] };

function AdminSettings({ onSessionLost }: { onSessionLost: () => void }) {
  const [state, setState] = useState<SettingsState>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);

  const reload = useCallback((message?: string) => {
    setNotice(message ? { kind: "success", message } : null);
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("settings.list", { offset: 0, limit: PAGE_SIZE })
      .then((raw) => {
        if (!active) return;
        const page = mapSettingPage(raw);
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
      const page = mapSettingPage(await client.call<unknown>("settings.list", { offset: state.nextOffset, limit: PAGE_SIZE }));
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

  const items = state.status === "ready" ? sortSettings(state.items) : [];
  const missing = missingEditableKeys(items);

  function openCreate() {
    setNotice(null);
    setEditor({ existing: null, availableKeys: missingEditableKeys(items) });
  }
  function openEdit(setting: SettingRecord) {
    setNotice(null);
    setEditor({ existing: setting, availableKeys: [] });
  }

  function parameterCell(setting: SettingRecord) {
    const definition = settingDefinition(setting.key);
    return <span className="device-cell">
      <span className="device-icon"><Settings2 size={19} strokeWidth={1.5} aria-hidden="true" /></span>
      <span>
        <strong>{settingLabel(setting.key)}</strong>
        {definition && <span className="device-subtitle">{setting.key}</span>}
      </span>
    </span>;
  }

  function accessChip(setting: SettingRecord) {
    return isEditableSettingKey(setting.key)
      ? <span className="status available"><span />{settingAccessLabel(setting.key)}</span>
      : <span className="status"><span />{settingAccessLabel(setting.key)}</span>;
  }

  function directory() {
    if (state.status === "loading") {
      return <DataState kind="loading" title="Cargando parámetros" description="Consultando la configuración del taller mediante Apps Script." />;
    }
    if (state.status === "error") {
      return <DataState kind="error" title="No pudimos cargar la configuración" description={describeApiError(state.code)} action={<button className="secondary-button" onClick={() => reload()}>Volver a intentar</button>} />;
    }
    if (items.length === 0) {
      return <DataState kind="empty" title="Sin parámetros configurados" description="El taller todavía no tiene parámetros guardados. Puedes definir el nombre, el teléfono o la dirección del taller." action={missing.length > 0
        ? <button className="secondary-button" onClick={openCreate}>Definir parámetro<Plus size={15} aria-hidden="true" /></button>
        : undefined} />;
    }
    return <>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">Parámetros del taller</caption>
          <thead><tr><th scope="col">Parámetro</th><th scope="col">Valor</th><th scope="col">Acceso</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
          <tbody>{items.map((setting) => <tr key={setting.key}>
            <td>{parameterCell(setting)}</td>
            <td className="setting-value">{setting.value || <span className="muted">Sin valor</span>}</td>
            <td>{accessChip(setting)}</td>
            <td><div className="client-row-actions">{isEditableSettingKey(setting.key) && <button className="row-button" aria-label={`Editar ${settingLabel(setting.key)}`} onClick={() => openEdit(setting)}><Pencil size={16} aria-hidden="true" /></button>}</div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <ul className="client-cards" aria-label="Parámetros del taller">{items.map((setting) => {
        return <li key={setting.key}>
          <div className="client-card">
            <div className="client-card-heading">
              <span className="device-icon"><Settings2 size={19} strokeWidth={1.5} aria-hidden="true" /></span>
              <div><strong>{settingLabel(setting.key)}</strong><span>{setting.key}</span></div>
            </div>
            <p className="setting-value">{setting.value || <span className="muted">Sin valor</span>}</p>
            <p>{accessChip(setting)}</p>
            {isEditableSettingKey(setting.key) && <div className="client-row-actions"><button className="secondary-button" onClick={() => openEdit(setting)}>Editar</button></div>}
          </div>
        </li>;
      })}</ul>
      {state.skipped > 0 && <p className="table-note">{state.skipped} {state.skipped === 1 ? "registro no se pudo" : "registros no se pudieron"} interpretar y se {state.skipped === 1 ? "omitió" : "omitieron"}.</p>}
      {state.nextOffset !== null && <p className="table-note">Hay más parámetros en el taller.</p>}
      <div className="table-footer">
        <span role="status" aria-live="polite" aria-atomic="true">{items.length} {items.length === 1 ? "parámetro" : "parámetros"}</span>
        {state.nextOffset !== null
          ? <button className="text-button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Cargando…" : "Cargar más parámetros"}</button>
          : <span>Listado completo.</span>}
      </div>
    </>;
  }

  return <>
    <section className="clients-section" aria-labelledby="settings-title">
      <div className="section-heading">
        <div>
          <h2 id="settings-title">Parámetros del taller{state.status === "ready" && <span className="section-count">{items.length}</span>}</h2>
          <p>Administra los datos generales del taller.</p>
        </div>
        {state.status === "ready" && missing.length > 0 && <GlassButton size="lg" material="tinted" className="bg-blue-600 text-white" icon={<Plus size={17} aria-hidden="true" />} iconPosition="start" onClick={openCreate}>Nuevo parámetro</GlassButton>}
      </div>
      {notice && <div className="clients-notice"><OperationFeedback kind={notice.kind}>{notice.message}</OperationFeedback></div>}
      <div className="table-panel glass">
        {directory()}
      </div>
    </section>
    {editor && <SettingFormDialog
      key={editor.existing?.key ?? "create"}
      existing={editor.existing}
      availableKeys={editor.availableKeys}
      onClose={() => setEditor(null)}
      onSaved={(message) => { setEditor(null); reload(message); }}
      onReloadRequested={() => { setEditor(null); reload("Listado actualizado con los datos del servidor."); }}
      onSessionLost={onSessionLost}
    />}
  </>;
}
