import { useEffect, useState } from "react";
import { Bot, Copy, Download, Eye, FolderKanban, History, Images, Plus, RefreshCw, Tags, Terminal, Trash2, X } from "lucide-react";
import { api, apiBlob } from "../api";
import type { Augmentation, DatasetSplit, DatasetVersion, ProjectDetail, SplitProportions, VersionDetail } from "../types";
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
  const datasetImages = datasetJobs.reduce((sum, job) => sum + job.annotated_count, 0);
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
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button>{project?.project_type_id !== 4 && <button onClick={() => navigate(`/projects/${projectId}/classes`)}><Tags size={16} /> Clases</button>}<button className="active"><History size={16} /> Versiones</button><button onClick={() => navigate(`/projects/${projectId}/models`)}><Bot size={16} /> Modelos</button></div>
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

const AUGMENTATION_LABELS: Record<Augmentation["type"], string> = {
  crop: "Crop", rotate: "Rotation", shear: "Shear", hue: "Hue",
  horizontal_flip: "Horizontal Flip", vertical_flip: "Vertical Flip",
  brightness_contrast: "Brightness / Contrast", blur: "Gaussian Blur",
  noise: "Gaussian Noise", grayscale: "Grayscale",
};

function defaultAugmentation(type: Augmentation["type"]): Augmentation {
  if (type === "crop") return { type, min_zoom: 0, max_zoom: 25, probability: 1 };
  if (type === "rotate") return { type, limit: 14, probability: 1 };
  if (type === "shear") return { type, horizontal: 12, vertical: 13, probability: 1 };
  if (type === "hue") return { type, limit: 35, probability: 1 };
  if (type === "brightness_contrast") return { type, brightness: 0.2, contrast: 0.2, probability: 1 };
  if (type === "blur") return { type, limit: 5, probability: 1 };
  if (type === "noise") return { type, std: 0.05, probability: 1 };
  return { type, probability: 1 };
}

function AugmentationFields({ step, disabled, onChange }: { step: Augmentation; disabled: boolean; onChange: (step: Augmentation) => void }) {
  const setFields = (values: Record<string, number>) => onChange({ ...step, ...values } as Augmentation);
  return <div className="augmentation-params">
    {step.type === "crop" && <><label><span>Zoom mínimo (%)</span><input type="number" min={0} max={90} value={step.min_zoom} onChange={(event) => setFields({ min_zoom: Number(event.target.value) })} disabled={disabled} /></label><label><span>Zoom máximo (%)</span><input type="number" min={0} max={90} value={step.max_zoom} onChange={(event) => setFields({ max_zoom: Number(event.target.value) })} disabled={disabled} /></label></>}
    {(step.type === "rotate" || step.type === "hue") && <label><span>{step.type === "rotate" ? "Rotación máxima (°)" : "Cambio de tono máximo (°)"}</span><input type="number" min={1} max={step.type === "rotate" ? 180 : 179} value={step.limit} onChange={(event) => setFields({ limit: Number(event.target.value) })} disabled={disabled} /></label>}
    {step.type === "shear" && <><label><span>Horizontal (°)</span><input type="number" min={0} max={80} value={step.horizontal} onChange={(event) => setFields({ horizontal: Number(event.target.value) })} disabled={disabled} /></label><label><span>Vertical (°)</span><input type="number" min={0} max={80} value={step.vertical} onChange={(event) => setFields({ vertical: Number(event.target.value) })} disabled={disabled} /></label></>}
    {step.type === "brightness_contrast" && <><label><span>Brillo</span><input type="number" min={0} max={1} step={0.1} value={step.brightness} onChange={(event) => setFields({ brightness: Number(event.target.value) })} disabled={disabled} /></label><label><span>Contraste</span><input type="number" min={0} max={1} step={0.1} value={step.contrast} onChange={(event) => setFields({ contrast: Number(event.target.value) })} disabled={disabled} /></label></>}
    {step.type === "blur" && <label><span>Intensidad (impar)</span><input type="number" min={3} max={21} step={2} value={step.limit} onChange={(event) => setFields({ limit: Number(event.target.value) })} disabled={disabled} /></label>}
    {step.type === "noise" && <label><span>Ruido (0–0.5)</span><input type="number" min={0.01} max={0.5} step={0.01} value={step.std} onChange={(event) => setFields({ std: Number(event.target.value) })} disabled={disabled} /></label>}
    <label><span>Probabilidad (0–1)</span><input type="number" min={0} max={1} step={0.1} value={step.probability} onChange={(event) => setFields({ probability: Number(event.target.value) })} disabled={disabled} /></label>
  </div>;
}

function CreateVersionModal({ projectId, imageCount, classesCount, unannotated, canKeep, onClose, onDone }: { projectId: number; imageCount: number; classesCount: number; unannotated: number; canKeep: boolean; onClose: () => void; onDone: (id: number) => Promise<void> }) {
  const [name, setName] = useState(() => new Date().toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }));
  const [keep, setKeep] = useState(canKeep);
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [augment, setAugment] = useState(false);
  const [copies, setCopies] = useState(1);
  const [steps, setSteps] = useState<Augmentation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [previewStep, setPreviewStep] = useState<{ step: Augmentation; index: number | null }>();
  const availableAugmentations = (Object.keys(AUGMENTATION_LABELS) as Augmentation["type"][]).filter((type) => !steps.some((step) => step.type === type));
  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const version = await api<DatasetVersion>(`/api/projects/${projectId}/versions`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() || undefined, export_format: "raw", split_proportions: proportions, keep_splits: keep, augmentations: augment ? steps : [], augmentation_copies: copies }),
      });
      await onDone(version.id);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal version-modal" role="dialog" aria-modal="true" aria-labelledby="create-version-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    <span className="eyebrow">NUEVA VERSIÓN</span><h2 id="create-version-title">Crear versión</h2>
    <p>Congela las imágenes en estado dataset con sus anotaciones raw canónicas y un reparto train/valid/test. COCO o YOLO se generan al descargar.</p>
    <label className="version-name-field"><span>Nombre de la versión</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} disabled={busy} /></label>
    <div className="distribution-note"><span>Imágenes: <strong>{imageCount}</strong> · Clases: <strong>{classesCount}</strong> · Sin etiquetar (no se incluyen): <strong>{unannotated}</strong></span></div>
    {canKeep && <SplitModeSelector keep={keep} disabled={busy} onChange={setKeep} />}
    {!keep && <>
      <h3 className="version-section-title">Train/Test split</h3>
      <SplitLabels proportions={proportions} imageCount={imageCount} />
      <SplitSlider proportions={proportions} disabled={busy} onBoundary={(handle, value) => setProportions((current) => applyBoundary(current, handle, value))} />
    </>}
    <h3 className="version-section-title">Augmentation</h3>
    <div className="split-mode-selector"><button className={!augment ? "selected" : ""} onClick={() => setAugment(false)} disabled={busy}><strong>Sin augmentation</strong><small>Exportar únicamente las imágenes originales.</small></button><button className={augment ? "selected" : ""} onClick={() => setAugment(true)} disabled={busy}><strong>Con augmentation</strong><small>Generar copias de las imágenes de entrenamiento.</small></button></div>
    {augment && <div className="augmentation-settings">
      <label><span>Copias por imagen</span><input type="number" min={1} max={10} value={copies} onChange={(event) => setCopies(Number(event.target.value))} disabled={busy} /></label>
      {steps.map((step, index) => <div className="augmentation-step" key={step.type}>
        <div className="augmentation-step-title"><strong>{index + 1}. {AUGMENTATION_LABELS[step.type]}</strong><span><button className="secondary augmentation-edit" onClick={() => setPreviewStep({ step, index })} disabled={busy}><Eye size={15} /> Configurar</button><button className="icon-button" aria-label={`Eliminar ${AUGMENTATION_LABELS[step.type]}`} onClick={() => setSteps((current) => current.filter((_, itemIndex) => itemIndex !== index))} disabled={busy}><X size={15} /></button></span></div>
      </div>)}
      {!steps.length && <p className="augmentation-empty">Elige una aumentación para configurarla y ver su resultado antes de agregarla.</p>}
      {!!availableAugmentations.length && <div className="augmentation-picker" aria-label="Agregar aumentación">
        {availableAugmentations.map((type) => <button key={type} onClick={() => setPreviewStep({ step: defaultAugmentation(type), index: null })} disabled={busy}><Plus size={16} /><span>{AUGMENTATION_LABELS[type]}</span></button>)}
      </div>}
      {!availableAugmentations.length && <div className="distribution-note"><span>Ya agregaste todas las aumentaciones disponibles.</span></div>}
      <div className="distribution-note"><span>Se conservan las imágenes originales. Las anotaciones espaciales se transforman junto con cada copia.</span></div>
    </div>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !imageCount || (augment && !steps.length)} onClick={() => void create()}>{busy ? "Creando versión…" : "Crear"}</button></div>
  </section>{previewStep && <AugmentationPreviewModal projectId={projectId} step={previewStep.step} isNew={previewStep.index === null} onApply={(next) => { setSteps((current) => previewStep.index === null ? [...current, next] : current.map((item, itemIndex) => itemIndex === previewStep.index ? next : item)); }} onClose={() => setPreviewStep(undefined)} />}</div>;
}

function AugmentationPreviewModal({ projectId, step, isNew, onApply, onClose }: { projectId: number; step: Augmentation; isNew: boolean; onApply: (step: Augmentation) => void; onClose: () => void }) {
  const [edited, setEdited] = useState(() => ({ ...step }));
  const [originalUrl, setOriginalUrl] = useState<string>();
  const [augmentedUrl, setAugmentedUrl] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [seed, setSeed] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setBusy(true);
      setError("");
      const request = (original: boolean) => apiBlob(`/api/projects/${projectId}/augmentations/preview`, {
        method: "POST", body: JSON.stringify({ augmentations: [edited], seed, original }), signal: controller.signal,
      });
      Promise.all([request(true), request(false)]).then(([originalBlob, augmentedBlob]) => {
        setOriginalUrl(URL.createObjectURL(originalBlob));
        setAugmentedUrl(URL.createObjectURL(augmentedBlob));
      }).catch((reason) => {
        if (!controller.signal.aborted) setError((reason as Error).message);
      }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    }, 300);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [projectId, edited, seed]);
  useEffect(() => () => { if (originalUrl) URL.revokeObjectURL(originalUrl); }, [originalUrl]);
  useEffect(() => () => { if (augmentedUrl) URL.revokeObjectURL(augmentedUrl); }, [augmentedUrl]);
  return <div className="modal-backdrop augmentation-preview-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal augmentation-preview-modal" role="dialog" aria-modal="true" aria-labelledby="augmentation-preview-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    <div className="augmentation-preview-heading"><div><span className="eyebrow">AUGMENTATION</span><h2 id="augmentation-preview-title">{AUGMENTATION_LABELS[step.type]}</h2></div><button className="icon-button" aria-label="Generar otra muestra" title="Generar otra muestra" onClick={() => setSeed((current) => current + 1)} disabled={busy}><RefreshCw size={16} /></button></div>
    <div className="augmentation-preview-body">
      <div className="augmentation-compare">
        <figure>{originalUrl ? <img src={originalUrl} alt="Imagen original" className={busy ? "loading" : ""} /> : <div className="augmentation-loading">Cargando original…</div>}<figcaption>Original</figcaption></figure>
        <figure>{augmentedUrl ? <img src={augmentedUrl} alt={`Resultado de ${AUGMENTATION_LABELS[edited.type]}`} className={busy ? "loading" : ""} /> : <div className="augmentation-loading">Generando preview…</div>}<figcaption>Aumentada</figcaption></figure>
      </div>
      <div><AugmentationFields step={edited} disabled={busy} onChange={setEdited} /></div>
    </div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" onClick={() => { onApply(edited); onClose(); }} disabled={busy}>{isNew ? "Agregar" : "Guardar cambios"}</button></div>
  </section></div>;
}

const FORMAT_LABELS: Record<string, string> = { raw: "Raw", coco: "COCO", yolo: "YOLO", masks: "Máscaras PNG" };

function DownloadModal({ version, onClose }: { version: VersionDetail; onClose: () => void }) {
  const [mode, setMode] = useState<"download" | "code">("download");
  const [format, setFormat] = useState(version.export_format);
  const derived = version.download_formats.length > 1;
  const [compression, setCompression] = useState(derived ? "zip" : version.compression);
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [tab, setTab] = useState<"terminal" | "url">("terminal");
  const [copied, setCopied] = useState(false);
  const [token, setToken] = useState(version.token);
  const [expiresAt, setExpiresAt] = useState(version.token_expires_at);
  const extension = compression === "tgz" ? "tar.gz" : "zip";
  const filename = `${version.name.replace(/\s+/g, "_")}-v${version.number}.${extension}`;
  const expired = !expiresAt || new Date(expiresAt).getTime() <= Date.now();
  const rawUrl = `${window.location.origin}/api/versions/${version.id}/download?token=${token}&export_format=${format}&compression=${compression}`;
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
    window.location.href = `/api/versions/${version.id}/download?export_format=${format}&compression=${compression}`;
    setTimeout(onClose, 600);
  };
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="download-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    {!showCode ? <>
      <span className="eyebrow">v{version.number} · {format.toUpperCase()}</span><h2 id="download-title">Descargar</h2>
      {derived && <div className="export-fields"><label><span>Formato de anotaciones</span><select value={format} onChange={(event) => setFormat(event.target.value)} disabled={busy}>{version.download_formats.map((value) => <option key={value} value={value}>{FORMAT_LABELS[value] || value.toUpperCase()}</option>)}</select></label><label><span>Contenedor</span><select value={compression} onChange={(event) => setCompression(event.target.value)} disabled={busy}><option value="zip">ZIP (sin compresión)</option><option value="tgz">TAR.GZ</option></select></label></div>}
      <p>{format === "raw" ? <>Formato <strong>Raw</strong>: <code>annotations.json</code> con las anotaciones canónicas en coordenadas normalizadas.</> : format === "coco" ? <>Formato <strong>COCO</strong>: <code>annotations.json</code> con cajas, polígonos, máscaras, keypoints, clasificación o captions, según el tipo de proyecto.</> : format === "masks" ? <>Formato <strong>Máscaras PNG</strong>: un PNG de un canal por imagen en <code>masks/</code>, donde cada píxel vale 0 (fondo) o el valor de su clase en <code>classes.json</code>.</> : <>Formato <strong>YOLO</strong>: <code>data.yaml</code> y etiquetas normalizadas por imagen para detección, segmentación o pose.</>}</p>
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
