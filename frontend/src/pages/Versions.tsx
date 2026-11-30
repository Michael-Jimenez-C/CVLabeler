import { useEffect, useState } from "react";
import { Copy, Download, FolderKanban, History, Images, Plus, Tags, Terminal, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { DatasetSplit, DatasetVersion, ProjectDetail, SplitProportions, VersionDetail } from "../types";
import { ProjectLayout } from "../components/Layout";
import SplitSlider, { applyBoundary, SplitLabels, SplitModeSelector } from "../components/SplitSlider";
import ConfirmModal from "../components/ConfirmModal";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

export default function Versions({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [versions, setVersions] = useState<DatasetVersion[]>([]);
  const [selectedId, setSelectedId] = useState<number>();
  const [detail, setDetail] = useState<VersionDetail>();
  const [creating, setCreating] = useState(false);
  const [downloading, setDownloading] = useState<VersionDetail>();
  const [error, setError] = useState("");

  useEffect(() => { api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message)); }, [projectId]);
  const loadVersions = () => api<DatasetVersion[]>(`/api/projects/${projectId}/versions`).then(setVersions).catch((reason) => setError(reason.message));
  useEffect(() => { void loadVersions(); }, [projectId]);
  useEffect(() => {
    if (selectedId === undefined) { setDetail(undefined); return; }
    api<VersionDetail>(`/api/versions/${selectedId}`).then(setDetail).catch((reason) => setError(reason.message));
  }, [selectedId]);

  const datasetJobs = project?.jobs.filter((job) => job.status === "dataset") || [];
  const datasetImages = datasetJobs.reduce((sum, job) => sum + job.image_count, 0);
  const unannotated = datasetJobs.reduce((sum, job) => sum + (job.image_count - job.annotated_count), 0);

  const [deleting, setDeleting] = useState<DatasetVersion>();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/versions/${deleting.id}`, { method: "DELETE" });
      if (selectedId === deleting.id) setSelectedId(undefined);
      setDeleting(undefined);
      await loadVersions();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Versions</h1></div><button className="primary" onClick={() => setCreating(true)} disabled={!datasetImages}><Plus size={17} /> Crear versión</button></header>
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button>{project?.project_type_id !== 4 && <button onClick={() => navigate(`/projects/${projectId}/classes`)}><Tags size={16} /> Clases</button>}<button className="active"><History size={16} /> Versiones</button></div>
    {error && <div className="error-message board-error">{error}</div>}
    {!versions.length && <div className="empty-column versions-empty"><History size={28} /><p>No hay versiones todavía. Crea una con las imágenes en estado dataset.</p></div>}
    {!!versions.length && <div className="versions-layout">
      <aside className="version-list">
        {versions.map((version) => <button key={version.id} className={`version-item ${selectedId === version.id ? "selected" : ""}`} onClick={() => setSelectedId(version.id)}>
          <span className="version-badge">v{version.number}</span>
          <strong>{version.name}</strong>
          <small>{version.created_by} · {version.image_count} imágenes</small>
        </button>)}
      </aside>
      {detail && <section className="version-detail">
        <div className="version-detail-head">
          <div><span className="eyebrow">DATASET VERSION · {detail.export_format.toUpperCase()}</span><h2><span className="version-badge">v{detail.number}</span> {detail.name}</h2><p>Por {detail.created_by} · {new Date(detail.created_at).toLocaleString("es-CO")}</p></div>
          <div className="header-actions"><button className="secondary" onClick={() => setDownloading(detail)}><Download size={16} /> Descargar dataset</button><button className="secondary danger-button" onClick={() => setDeleting(detail)}><Trash2 size={16} /> Eliminar</button></div>
        </div>
        <h3 className="version-section-title">{detail.image_count} imágenes en total</h3>
        {!!detail.items.length && <div className="version-thumbs">{detail.items.slice(0, 12).map((item) => item.thumb_url ? <img key={item.task_id || item.thumb_url} src={item.thumb_url} alt="" loading="lazy" /> : <span key={item.task_id} className="version-thumb-placeholder"><Images size={20} /></span>)}</div>}
        <h3 className="version-section-title">Dataset split</h3>
        <div className="version-splits">
          {([["train", "#8b5cf6"], ["valid", "#38bdf8"], ["test", "#f59e0b"]] as Array<[DatasetSplit, string]>).map(([split, color]) => <div className="version-split-card" key={split} style={{ borderColor: color }}><span style={{ color }}>{split} set</span><strong>{detail.splits[split] || 0} imágenes</strong></div>)}
        </div>
      </section>}
    </div>}
    {creating && <CreateVersionModal
      projectId={projectId}
      imageCount={datasetImages}
      classesCount={project?.classes.length || 0}
      unannotated={unannotated}
      canKeep={datasetJobs.some((job) => job.has_splits)}
      onClose={() => setCreating(false)}
      onDone={async (id) => { setCreating(false); await loadVersions(); setSelectedId(id); }}
    />}
    {downloading && <DownloadModal version={downloading} onClose={() => setDownloading(undefined)} />}
    {deleting && <ConfirmModal title={`Eliminar v${deleting.number} “${deleting.name}”`} message="Se eliminará la versión y su archivo de descarga. Esta acción no se puede deshacer." busy={busy} onConfirm={() => void remove()} onClose={() => setDeleting(undefined)} />}
  </ProjectLayout>;
}

function CreateVersionModal({ projectId, imageCount, classesCount, unannotated, canKeep, onClose, onDone }: { projectId: number; imageCount: number; classesCount: number; unannotated: number; canKeep: boolean; onClose: () => void; onDone: (id: number) => Promise<void> }) {
  const [name, setName] = useState(() => new Date().toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }));
  const [format, setFormat] = useState("coco");
  const [compression, setCompression] = useState("zip");
  const [keep, setKeep] = useState(canKeep);
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const version = await api<DatasetVersion>(`/api/projects/${projectId}/versions`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() || undefined, export_format: format, compression, split_proportions: proportions, keep_splits: keep }),
      });
      await onDone(version.id);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="create-version-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    <span className="eyebrow">NUEVA VERSIÓN</span><h2 id="create-version-title">Crear versión</h2>
    <p>Congela las imágenes en estado dataset con sus anotaciones y un reparto train/valid/test en un archivo descargable.</p>
    <label className="version-name-field"><span>Nombre de la versión</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} disabled={busy} /></label>
    <div className="distribution-note"><span>Imágenes: <strong>{imageCount}</strong> · Clases: <strong>{classesCount}</strong> · Sin anotar: <strong>{unannotated}</strong></span></div>
    {canKeep && <SplitModeSelector keep={keep} disabled={busy} onChange={setKeep} />}
    {!keep && <>
      <h3 className="version-section-title">Train/Test split</h3>
      <SplitLabels proportions={proportions} imageCount={imageCount} />
      <SplitSlider proportions={proportions} disabled={busy} onBoundary={(handle, value) => setProportions((current) => applyBoundary(current, handle, value))} />
    </>}
    <div className="export-fields">
      <label><span>Formato</span><select value={format} onChange={(event) => setFormat(event.target.value)} disabled={busy}><option value="coco">COCO (annotations.json)</option><option value="raw">Raw (annotations.json)</option></select></label>
      <label><span>Compresión</span><select value={compression} onChange={(event) => setCompression(event.target.value)} disabled={busy}><option value="zip">ZIP (.zip)</option><option value="tgz">TAR.GZ (.tar.gz)</option></select></label>
    </div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !imageCount} onClick={() => void create()}>{busy ? "Creando versión…" : "Crear"}</button></div>
  </section></div>;
}

function DownloadModal({ version, onClose }: { version: VersionDetail; onClose: () => void }) {
  const [mode, setMode] = useState<"download" | "code">("download");
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [tab, setTab] = useState<"terminal" | "url">("terminal");
  const [copied, setCopied] = useState(false);
  const [token, setToken] = useState(version.token);
  const [expiresAt, setExpiresAt] = useState(version.token_expires_at);
  const extension = version.compression === "tgz" ? "tar.gz" : "zip";
  const filename = `${version.name.replace(/\s+/g, "_")}-v${version.number}.${extension}`;
  const expired = !expiresAt || new Date(expiresAt).getTime() <= Date.now();
  const rawUrl = `${window.location.origin}/api/versions/${version.id}/download?token=${token}`;
  const snippet = `curl -L -o "${filename}" "${rawUrl}"`;
  const rotate = async () => {
    setBusy(true);
    try {
      const data = await api<{ token: string; token_expires_at: string }>(`/api/versions/${version.id}/token`, { method: "POST" });
      setToken(data.token);
      setExpiresAt(data.token_expires_at);
    } finally { setBusy(false); }
  };
  const confirm = () => {
    if (mode === "code") { setShowCode(true); return; }
    setBusy(true);
    window.location.href = `/api/versions/${version.id}/download`;
    setTimeout(onClose, 600);
  };
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="download-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    {!showCode ? <>
      <span className="eyebrow">v{version.number} · {version.export_format.toUpperCase()}</span><h2 id="download-title">Descargar</h2>
      <p>{version.export_format === "raw" ? <>Formato <strong>Raw</strong>: <code>annotations.json</code> con las anotaciones tal como se guardaron (coordenadas normalizadas), sin conversión a píxeles.</> : <>Formato <strong>COCO</strong>: <code>annotations.json</code> con cajas, polígonos, keypoints, clasificación o captions, según el tipo de proyecto.</>}</p>
      <div className="download-options">
        <button type="button" className={`download-option ${mode === "download" ? "selected" : ""}`} onClick={() => setMode("download")}><Download size={18} /><span><strong>Descargar al equipo</strong><small>Archivo {extension} con imágenes, anotaciones y clases.</small></span></button>
        <button type="button" className={`download-option ${mode === "code" ? "selected" : ""}`} onClick={() => setMode("code")}><Terminal size={18} /><span><strong>Mostrar código de descarga</strong><small>Descarga el dataset desde la terminal o con una URL directa.</small></span></button>
      </div>
      <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy} onClick={confirm}>{busy ? "Preparando descarga…" : "Continuar"}</button></div>
    </> : <>
      <span className="eyebrow">DESCARGAR v{version.number}</span><h2 id="download-title">Código de descarga</h2>
      <div className="board-tabs code-tabs"><button className={tab === "terminal" ? "active" : ""} onClick={() => setTab("terminal")}><Terminal size={15} /> Terminal</button><button className={tab === "url" ? "active" : ""} onClick={() => setTab("url")}>URL directa</button></div>
      {tab === "terminal" ? <>
        <p>Usa este comando para descargar y descomprimir el dataset en cualquier máquina con curl:</p>
        <div className="code-snippet"><code>{snippet}</code><button className="icon-button" aria-label="Copiar comando" onClick={() => copy(snippet)}><Copy size={14} /></button></div>
      </> : <>
        <p>URL con token de acceso. No la compartas fuera de tu equipo: permite descargar esta versión sin iniciar sesión.</p>
        <div className="code-snippet"><code>{rawUrl}</code><button className="icon-button" aria-label="Copiar URL" onClick={() => copy(rawUrl)}><Copy size={14} /></button></div>
      </>}
      {expired ? <div className="distribution-note"><span>El token de descarga está expirado. <button className="link-button" disabled={busy} onClick={() => void rotate()}>Generar uno nuevo</button> (válido por 7 días).</span></div> : <div className="distribution-note"><span>Token válido hasta el {new Date(expiresAt!).toLocaleDateString()}. <button className="link-button" disabled={busy} onClick={() => void rotate()}>Regenerar</button> si necesitas invalidar el anterior.</span></div>}
      {copied && <div className="distribution-note"><span>Copiado al portapapeles.</span></div>}
      <div className="modal-actions"><button className="primary" onClick={onClose}>Listo</button></div>
    </>}
  </section></div>;
}
