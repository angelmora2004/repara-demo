"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ExternalLink, ImagePlus, Trash2, X } from "lucide-react";
import type { RepairImage, RepairRecord, Role } from "@/contracts/domain";
import { DataState, OperationFeedback } from "@/components/data-state";
import { GlassDialog } from "@/components/glass-dialog";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { toast } from "@/components/liquid-glass/glass-toast";
import { getClient } from "@/lib/api/session";
import {
  canManageRepairPhotos, describeApiError, encodeBase64, errorCode, imageKey, isSafeImgbbUrl,
  isUnauthenticated, mapImageList, mapRepair, mapRepairImage, photoAltText, validateImageFile,
} from "./workspace-model";

/**
 * Photos tab. The backend remains the authority: `images.list` succeeds only for
 * an admin or the repair's assigned technician, so a successful listing is the
 * current authorization proof used to offer upload and delete. Hiding a control
 * is not security; `images.delete` revalidates the role, the repair and the
 * current version, and the external ImgBB URL is never removed by REPARA.
 */
export function RepairPhotos({ repair, role, onVersion, onRepairChanged, onReloadRequested, onSessionLost }: {
  repair: RepairRecord;
  role: Role | null;
  onVersion: (version: number) => void;
  onRepairChanged?: () => void;
  onReloadRequested?: () => void;
  onSessionLost: () => void;
}) {
  const [images, setImages] = useState<RepairImage[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<{ url: string; index: number } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const requestId = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const confirmPanel = useRef<HTMLDivElement>(null);

  const canManage = canManageRepairPhotos(role, repair) && images !== null;

  useEffect(() => {
    const controller = new AbortController();
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    client.call<unknown>("images.list", { id: repair.id }, undefined, controller.signal).then((raw) => {
      if (controller.signal.aborted) return;
      const mapped = mapImageList(raw);
      if (!mapped) { setLoadError("INVALID_RESPONSE"); return; }
      setImages(mapped);
      setFailedImages(new Set());
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (isUnauthenticated(error)) onSessionLost();
      else setLoadError(errorCode(error));
    });
    return () => controller.abort();
  }, [repair.id, revision, onSessionLost]);

  // The trigger is replaced by the confirmation panel: keep keyboard focus meaningful.
  useEffect(() => { if (confirming) confirmPanel.current?.focus(); }, [confirming]);

  function closeConfirmation() {
    setConfirming(null);
    requestAnimationFrame(() => { if (deleteTrigger.current?.isConnected) deleteTrigger.current.focus(); });
  }

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] ?? null;
    requestId.current = null;
    setFeedback(null);
    if (!selected) { setFile(null); setFileError(null); return; }
    const problem = validateImageFile({ name: selected.name, type: selected.type, size: selected.size });
    if (problem) { setFile(null); setFileError(problem); event.target.value = ""; return; }
    setFile(selected); setFileError(null);
  }

  async function upload() {
    if (!file || uploading) return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    // Reuse the request id while the same file is retried so the backend deduplicates.
    requestId.current ??= crypto.randomUUID();
    setUploading(true); setFeedback(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const raw = await client.call<unknown>("images.upload", {
        repair_id: repair.id, version: repair.version, image: encodeBase64(bytes),
      }, requestId.current);
      const uploaded = mapRepairImage(raw);
      if (!uploaded) throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE" });
      setImages((current) => [...(current ?? []), uploaded]);
      onVersion(uploaded.version);
      requestId.current = null;
      setFile(null); setFileError(null);
      if (fileInput.current) fileInput.current.value = "";
      toast.success("Foto subida a la reparación.");
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      setFeedback({ kind: "error", message: describeApiError(errorCode(error)) });
    } finally { setUploading(false); }
  }

  async function remove(image: RepairImage) {
    if (deleting !== null || image.id === "") return;
    const client = getClient();
    if (!client) { onSessionLost(); return; }
    setDeleting(image.id); setFeedback(null);
    try {
      const raw = await client.call<unknown>("images.delete", {
        repair_id: repair.id, image_id: image.id, version: repair.version,
      });
      const updated = mapRepair(raw);
      if (updated) onVersion(updated.version);
      setConfirming(null);
      toast.success("La foto se quitó de la reparación.");
      // Reload the authoritative list: indexes and versions change after a deletion.
      setRevision((value) => value + 1);
      onRepairChanged?.();
    } catch (error) {
      if (isUnauthenticated(error)) { onSessionLost(); return; }
      const code = errorCode(error);
      setFeedback({ kind: "error", message: describeApiError(code) });
      // A stale version or a vanished photo cannot be retried as-is: reload card and list.
      if (code === "CONFLICT" || code === "NOT_FOUND") {
        client.invalidateCache();
        setConfirming(null);
        setRevision((value) => value + 1);
        onReloadRequested?.();
      }
    } finally { setDeleting(null); }
  }

  return <div className="photos-panel">
    {loadError
      ? <DataState kind="error" title="No pudimos consultar las fotos" description={describeApiError(loadError)} action={<GlassButton onClick={() => { setImages(null); setLoadError(null); setRevision((value) => value + 1); }}>Volver a intentar</GlassButton>} />
      : images === null
        ? <DataState kind="loading" title="Consultando fotos" description="Obteniendo las fotos registradas." />
        : <>
          {images.length === 0
            ? <DataState kind="empty" title="Sin fotos registradas" description="Aún no hay fotos de este equipo." />
            : <ul className="photo-list" aria-label="Fotos de la reparación">
              {images.map((image, index) => {
                const key = imageKey(image, index);
                const label = photoAltText(index);
                const safe = isSafeImgbbUrl(image.url);
                const confirmingThis = confirming === key;
                const linkContent = <>
                  <span className="photo-index" aria-hidden="true">{index + 1}</span>
                  <span className="photo-link-text">{image.url}</span>
                  <ExternalLink size={15} aria-hidden="true" />
                  <span className="sr-only"> (se abre en otra pestaña)</span>
                </>;
                return <li key={key}>
                  <div className="photo-row">
                    {safe && !failedImages.has(key)
                      ? <button type="button" className="photo-thumb" aria-label={`Ampliar ${label}`}
                          onClick={() => setPreview({ url: image.url, index })}>
                        {/* ImgBB hosts the file; static export cannot optimize it through next/image. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={image.url} alt={label} loading="lazy" width={72} height={72}
                          onError={() => setFailedImages((current) => new Set(current).add(key))} />
                        <span className="photo-index" aria-hidden="true">{index + 1}</span>
                        <span className="photo-thumb-hint" aria-hidden="true">Ampliar</span>
                      </button>
                      : safe
                        ? <a href={image.url} target="_blank" rel="noopener noreferrer">{linkContent}</a>
                        : <span className="photo-fallback">{linkContent}</span>}
                    {canManage && image.id !== "" && <button type="button"
                      className="icon-button photo-delete" aria-label={`Eliminar ${label}`} aria-expanded={confirmingThis}
                      disabled={deleting !== null}
                      onClick={(event) => { deleteTrigger.current = event.currentTarget; setConfirming(confirmingThis ? null : key); setFeedback(null); }}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>}
                  </div>
                  {confirmingThis && <div ref={confirmPanel} tabIndex={-1} className="photo-delete-confirm" role="group" aria-label={`Confirmar eliminación de ${label}`}>
                    <p>¿Quitar esta foto de la reparación?</p>
                    <div className="photo-delete-actions">
                      <GlassButton size="md" type="button" disabled={deleting !== null} onClick={closeConfirmation}>Cancelar</GlassButton>
                      <GlassButton size="md" type="button" material="tinted" className="bg-rose-600 text-white" disabled={deleting !== null} onClick={() => void remove(image)}>
                        {deleting === image.id ? "Eliminando…" : "Eliminar foto"}
                      </GlassButton>
                    </div>
                  </div>}
                </li>;
              })}
            </ul>}
          {feedback && <OperationFeedback kind={feedback.kind}>{feedback.message}</OperationFeedback>}
          {preview && <GlassDialog className="photo-preview-dialog" labelId="photo-preview-title" onClose={() => setPreview(null)}>
            <button autoFocus className="icon-button detail-close" aria-label="Cerrar vista ampliada" onClick={() => setPreview(null)}><X size={19} /></button>
            <h2 id="photo-preview-title">{photoAltText(preview.index)}</h2>
            {isSafeImgbbUrl(preview.url) && <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="photo-preview-image" src={preview.url} alt={photoAltText(preview.index)} />
            </>}
          </GlassDialog>}
          {canManage && <section className="photo-uploader" aria-labelledby="photo-upload-title">
            <h3 id="photo-upload-title"><ImagePlus size={15} aria-hidden="true" />Subir una foto</h3>
            <label className="form-field" htmlFor="photo-file">Archivo
              <input ref={fileInput} id="photo-file" type="file" accept="image/png,image/jpeg"
                aria-describedby={fileError ? "photo-file-help photo-file-error" : "photo-file-help"}
                aria-invalid={fileError ? true : undefined}
                disabled={uploading} onChange={selectFile} />
            </label>
            <p id="photo-file-help" className="context-note">PNG o JPEG · máximo 2 MiB.</p>
            {file && <p className="photo-selected" role="status">Seleccionado: {file.name} · {Math.ceil(file.size / 1024)} KiB</p>}
            {fileError && <p className="field-error" id="photo-file-error" role="alert">{fileError}</p>}
            {uploading
              ? <OperationFeedback kind="info">Subiendo la foto a la reparación…</OperationFeedback>
              : null}
            <GlassButton size="lg" material="tinted" className="justify-self-start bg-blue-600 text-white" aria-disabled={!file || uploading}
              onClick={() => { if (file && !uploading) void upload(); }}>
              {uploading ? "Subiendo foto…" : "Subir foto"}
            </GlassButton>
          </section>}
        </>}
  </div>;
}
