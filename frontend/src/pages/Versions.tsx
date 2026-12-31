import { Fragment, useEffect, useState } from "react";
import { Copy, Download, Eye, History, Images, Plus, RefreshCw, Terminal, Trash2, X } from "lucide-react";
import { api, apiBlob, backUrl, retryViaBackend } from "../api";
import { isImageLevel } from "../types";
import type { Augmentation, DatasetSplit, DatasetVersion, ImagePreprocessing, LabelClass, Preprocessing, ProjectDetail, SplitProportions, VersionDetail, VersionExport, VersionStatus } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import SplitSlider, { applyBoundary, SplitLabels, SplitModeSelector } from "../components/SplitSlider";
import ConfirmModal from "../components/ConfirmModal";

const STATUS_LABELS: Record<VersionStatus, string> = { queued: "En cola", running: "Creando", completed: "Completada", failed: "Falló" };

const isActive = (version: DatasetVersion) => version.status === "queued" || version.status === "running";

function VersionProgress({ version }: { version: DatasetVersion }) {
  return <>
    {version.status !== "completed" && <span className={`request-status ${version.status}`}>{STATUS_LABELS[version.status]}{version.status === "running" ? ` ${version.processed}/${version.image_count}` : ""}</span>}
    {version.status === "running" && <progress className="import-progress" aria-label={`Progreso de v${version.number}`} max={version.image_count} value={version.processed} />}
  </>;
}

function VersionSource({ version }: { version: DatasetVersion }) {
  if (version.file_count === version.image_count) return null;
  return <p className="import-note">Generadas a partir de {version.image_count} imágenes del proyecto, con el preprocesado y las augmentations de la versión.</p>;
}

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
  const working = versions.some(isActive);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!working) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api<DatasetVersion[]>(`/api/projects/${projectId}/versions`)
        .then((data) => { if (active) { setVersions(data); setError(""); } })
        .catch((reason) => { if (active) setError(reason.message); })
        .finally(() => { if (active) setTick((value) => value + 1); });
    }, 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [working, projectId, tick]);
  const selected = versions.find((version) => version.id === selectedId);
  // El detalle trae todos los ítems: solo se pide al terminar la versión, no mientras avanza.
  const selectedReady = selected?.status === "completed";
  useEffect(() => {
    setDetail(undefined);
    if (selectedId === undefined || !selectedReady) return;
    let active = true;
    api<VersionDetail>(`/api/versions/${selectedId}`).then((data) => { if (active) setDetail(data); }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [selectedId, selectedReady]);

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
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="versions" />
    {error && <div className="error-message board-error">{error}</div>}
    {!versions.length && <div className="empty-column versions-empty"><History size={28} /><p>No hay versiones todavía. Crea una con las imágenes en estado dataset.</p></div>}
    {!!versions.length && <div className="versions-layout">
      <aside className="version-list">
        {versions.map((version) => <button key={version.id} className={`version-item ${selectedId === version.id ? "selected" : ""}`} onClick={() => setSelectedId(version.id)}>
          <span className="version-badge">v{version.number}</span>
          <strong>{version.name}</strong>
          <small>{version.created_by} · {version.file_count} imágenes</small>
          <VersionProgress version={version} />
        </button>)}
      </aside>
      {selected && !selectedReady && <section className="version-detail">
        <div className="version-detail-head">
          <div><span className="eyebrow">DATASET VERSION</span><h2><span className="version-badge">v{selected.number}</span> {selected.name}</h2><p>Por {selected.created_by} · {new Date(selected.created_at).toLocaleString("es-CO")}</p></div>
          <div className="header-actions"><button className="secondary danger-button" onClick={() => setDeleting(selected)}><Trash2 size={16} /> {isActive(selected) ? "Cancelar" : "Eliminar"}</button></div>
        </div>
        <h3 className="version-section-title">{selected.file_count} imágenes en total</h3>
        <VersionSource version={selected} />
        <VersionProgress version={selected} />
        {selected.error ? <div className="error-message">{selected.error}</div> : <p className="import-note">La versión se crea en segundo plano: puedes salir de esta página y volver más tarde. Se podrá descargar cuando termine.</p>}
      </section>}
      {detail && <section className="version-detail">
        <div className="version-detail-head">
          <div><span className="eyebrow">DATASET VERSION · {detail.export_format.toUpperCase()}</span><h2><span className="version-badge">v{detail.number}</span> {detail.name}</h2><p>Por {detail.created_by} · {new Date(detail.created_at).toLocaleString("es-CO")}</p></div>
          <div className="header-actions"><button className="secondary" onClick={() => setDownloading(detail)}><Download size={16} /> Descargar dataset</button><button className="secondary danger-button" onClick={() => setDeleting(detail)}><Trash2 size={16} /> Eliminar</button></div>
        </div>
        <h3 className="version-section-title">{detail.file_count} imágenes en total</h3>
        <VersionSource version={detail} />
        {detail.message && <p className="import-note">{detail.message}</p>}
        {!!detail.items.length && <div className="version-thumbs">{detail.items.slice(0, 12).map((item, index) => <Fragment key={item.task_id || index}>
          {item.thumb_url ? <img src={backUrl(item.thumb_url)} alt="Imagen original" title="Original" onError={retryViaBackend} loading="lazy" /> : <span className="version-thumb-placeholder"><Images size={20} /></span>}
          {item.augmented_thumb_url && <span className="version-thumb-augmented" title="Copia aumentada"><img src={backUrl(item.augmented_thumb_url)} alt="Copia aumentada" onError={retryViaBackend} loading="lazy" /><small>Aumentada</small></span>}
        </Fragment>)}</div>}
        <h3 className="version-section-title">Dataset split</h3>
        <div className="version-splits">
          {([["train", "#8b5cf6"], ["valid", "#38bdf8"], ["test", "#f59e0b"]] as Array<[DatasetSplit, string]>).map(([split, color]) => <div className="version-split-card" key={split} style={{ borderColor: color }}><span style={{ color }}>{split} set</span><strong>{detail.file_splits[split] || 0} imágenes</strong></div>)}
        </div>
      </section>}
    </div>}
    {creating && project && <CreateVersionModal
      project={project}
      imageCount={datasetImages}
      unannotated={unannotated}
      canKeep={datasetJobs.some((job) => job.has_splits)}
      onClose={() => setCreating(false)}
      onDone={async (id) => { setCreating(false); await loadVersions(); setSelectedId(id); }}
    />}
    {downloading && <DownloadModal version={downloading} onClose={() => setDownloading(undefined)} />}
    {deleting && <ConfirmModal title={`${isActive(deleting) ? "Cancelar" : "Eliminar"} v${deleting.number} “${deleting.name}”`} message={isActive(deleting) ? "Se detendrá la creación de la versión y se eliminará lo que ya se haya copiado." : "Se eliminará la versión y su archivo de descarga. Esta acción no se puede deshacer."} busy={busy} onConfirm={() => void remove()} onClose={() => setDeleting(undefined)} />}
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

type PreprocessingStep = "classes" | "tile" | "resize";

// En el orden en que los aplica el servidor.
const PREPROCESSING_LABELS: Record<PreprocessingStep, string> = { classes: "Clases", tile: "Tiling", resize: "Resize" };

function preprocessingSteps(value: Preprocessing): PreprocessingStep[] {
  return (Object.keys(PREPROCESSING_LABELS) as PreprocessingStep[]).filter((step) => step === "classes" ? !!Object.keys(value.classes || {}).length : !!value.image?.[step]);
}

function withoutStep(value: Preprocessing, step: PreprocessingStep): Preprocessing {
  if (step === "classes") return { ...value, classes: undefined };
  const image: ImagePreprocessing = { ...value.image, [step]: undefined };
  return { ...value, image: image.tile || image.resize ? image : undefined };
}

function withDefaultStep(value: Preprocessing, step: PreprocessingStep): Preprocessing {
  if (step === "tile") return { ...value, image: { ...value.image, tile: { columns: 2, rows: 2 } } };
  if (step === "resize") return { ...value, image: { ...value.image, resize: { mode: "letterbox", width: 640, height: 640, color: "#000000" } } };
  return value;
}

function PreprocessingSettings({ project, value, disabled, onChange }: { project: ProjectDetail; value: Preprocessing; disabled: boolean; onChange: (value: Preprocessing) => void }) {
  const [editing, setEditing] = useState<PreprocessingStep>();
  const steps = preprocessingSteps(value);
  // Una etiqueta de imagen completa no describe cada tesela.
  const canTile = !isImageLevel(project.project_type_id);
  const available = (Object.keys(PREPROCESSING_LABELS) as PreprocessingStep[]).filter((step) => !steps.includes(step) && (step !== "tile" || canTile) && (step !== "classes" || project.classes.length > 1));
  return <><div className="augmentation-settings">
    {steps.map((step, index) => <div className="augmentation-step" key={step}>
      <div className="augmentation-step-title"><strong>{index + 1}. {PREPROCESSING_LABELS[step]}</strong><span><button className="secondary augmentation-edit" onClick={() => setEditing(step)} disabled={disabled}><Eye size={15} /> Configurar</button><button className="icon-button" aria-label={`Eliminar ${PREPROCESSING_LABELS[step]}`} onClick={() => onChange(withoutStep(value, step))} disabled={disabled}><X size={15} /></button></span></div>
    </div>)}
    {!steps.length && <p className="augmentation-empty">Elige un paso para configurarlo y ver su resultado antes de agregarlo.</p>}
    {!!available.length && <div className="augmentation-picker" aria-label="Agregar preprocesado">
      {available.map((step) => <button key={step} onClick={() => setEditing(step)} disabled={disabled}><Plus size={16} /><span>{PREPROCESSING_LABELS[step]}</span></button>)}
    </div>}
    {!available.length && <div className="distribution-note"><span>Ya agregaste todos los pasos disponibles.</span></div>}
    <div className="distribution-note"><span>Se aplica a train, valid y test antes de la augmentation, siempre en el orden clases, tiling y resize. Las imágenes modificadas se guardan como JPEG; las originales del proyecto no cambian.</span></div>
  </div>
    {editing && <PreprocessingModal project={project} step={editing} isNew={!steps.includes(editing)} value={steps.includes(editing) ? value : withDefaultStep(value, editing)} onApply={onChange} onClose={() => setEditing(undefined)} />}
  </>;
}

function PreprocessingModal({ project, step, isNew, value, onApply, onClose }: { project: ProjectDetail; step: PreprocessingStep; isNew: boolean; value: Preprocessing; onApply: (value: Preprocessing) => void; onClose: () => void }) {
  const [edited, setEdited] = useState(value);
  const [imageUrl, setImageUrl] = useState<string>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (step === "classes") return;
    const controller = new AbortController();
    // Con `original` el servidor ignora los pasos, pero exige al menos uno.
    apiBlob(`/api/projects/${project.id}/augmentations/preview`, {
      method: "POST", body: JSON.stringify({ augmentations: [{ type: "grayscale" }], original: true }), signal: controller.signal,
    }).then((blob) => setImageUrl(URL.createObjectURL(blob))).catch((reason) => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, [project.id, step]);
  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);
  const { tile, resize } = edited.image || {};
  const classGroups = resolvedClasses(project.classes, edited.classes || {});
  const conflict = project.project_type_id === 3 && classGroups.some((group) => group.some((item) => JSON.stringify(item.keypoints) !== JSON.stringify(group[0].keypoints)));
  const valid = step === "classes" ? !!classGroups.length && !conflict && Object.values(edited.classes || {}).some((change) => change === null || change.trim())
    : step === "tile" ? !!tile && [tile.columns, tile.rows].every((count) => Number.isInteger(count) && count >= 1 && count <= 10) && tile.columns * tile.rows > 1
      : !!resize && [resize.width, resize.height].every((size) => Number.isInteger(size) && size >= 32 && size <= 4096);
  const setTile = (values: Partial<NonNullable<ImagePreprocessing["tile"]>>) => tile && setEdited({ ...edited, image: { ...edited.image, tile: { ...tile, ...values } } });
  const setResize = (values: Partial<NonNullable<ImagePreprocessing["resize"]>>) => resize && setEdited({ ...edited, image: { ...edited.image, resize: { ...resize, ...values } } });
  return <div className="modal-backdrop augmentation-preview-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal augmentation-preview-modal" role="dialog" aria-modal="true" aria-labelledby="preprocessing-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose}><X size={18} /></button>
    <div className="augmentation-preview-heading"><div><span className="eyebrow">PREPROCESADO</span><h2 id="preprocessing-title">{PREPROCESSING_LABELS[step]}</h2></div></div>
    {step === "classes" ? <ClassFields classes={project.classes} changes={edited.classes || {}} conflict={conflict} onChange={(classes) => setEdited({ ...edited, classes })} /> : <div className="augmentation-preview-body">
      <div className="augmentation-compare">
        <figure>{imageUrl ? <img src={imageUrl} alt="Imagen original" onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} /> : <div className="augmentation-loading">Cargando original…</div>}<figcaption>Original</figcaption></figure>
        <figure>{!imageUrl ? <div className="augmentation-loading">Generando preview…</div> : <div className="preprocessing-result">
          {step === "tile" && tile && valid && size && <svg viewBox={`0 0 ${size.width} ${size.height}`} role="img" aria-label="Resultado de Tiling"><image href={imageUrl} width="100%" height="100%" />
            {Array.from({ length: tile.columns - 1 }, (_, index) => <line key={`c${index}`} x1={size.width * (index + 1) / tile.columns} x2={size.width * (index + 1) / tile.columns} y2={size.height} />)}
            {Array.from({ length: tile.rows - 1 }, (_, index) => <line key={`r${index}`} y1={size.height * (index + 1) / tile.rows} y2={size.height * (index + 1) / tile.rows} x2={size.width} />)}
          </svg>}
          {step === "resize" && resize && valid && <svg viewBox={`0 0 ${resize.width} ${resize.height}`} role="img" aria-label="Resultado de Resize"><rect width="100%" height="100%" fill={resize.color} /><image href={imageUrl} width="100%" height="100%" preserveAspectRatio={resize.mode === "stretch" ? "none" : "xMidYMid meet"} /></svg>}
        </div>}<figcaption>{step === "tile" ? "Teselas" : "Redimensionada"}</figcaption></figure>
      </div>
      <div className="augmentation-params">
        {step === "tile" && tile && <><label><span>Columnas (1–10)</span><input type="number" min={1} max={10} value={tile.columns} onChange={(event) => setTile({ columns: Number(event.target.value) })} /></label><label><span>Filas (1–10)</span><input type="number" min={1} max={10} value={tile.rows} onChange={(event) => setTile({ rows: Number(event.target.value) })} /></label></>}
        {step === "resize" && resize && <>
          <label><span>Ajuste</span><select value={resize.mode} onChange={(event) => setResize({ mode: event.target.value as "stretch" | "letterbox" })}><option value="letterbox">Letterbox (con relleno)</option><option value="stretch">Estirar</option></select></label>
          <label><span>Ancho (32–4096 px)</span><input type="number" min={32} max={4096} value={resize.width} onChange={(event) => setResize({ width: Number(event.target.value) })} /></label>
          <label><span>Alto (32–4096 px)</span><input type="number" min={32} max={4096} value={resize.height} onChange={(event) => setResize({ height: Number(event.target.value) })} /></label>
          {resize.mode === "letterbox" && <label><span>Color de relleno</span><input type="color" value={resize.color} onChange={(event) => setResize({ color: event.target.value })} /></label>}
        </>}
      </div>
    </div>}
    {step === "resize" && tile && <div className="distribution-note"><span>Con tiling, el resize se aplica a cada tesela; la muestra usa la imagen completa.</span></div>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose}>Cancelar</button><button className="primary" onClick={() => { onApply(edited); onClose(); }} disabled={!valid}>{isNew ? "Agregar" : "Guardar cambios"}</button></div>
  </section></div>;
}

/** Clases que quedarán en la versión; las que comparten nombre, sin distinguir mayúsculas, se unen. */
function resolvedClasses(classes: LabelClass[], changes: Record<string, string | null>) {
  const groups = new Map<string, LabelClass[]>();
  for (const item of classes) {
    const change = changes[item.id];
    if (change === null) continue;
    const name = (change?.trim() || item.name).toLowerCase();
    groups.set(name, [...(groups.get(name) || []), item]);
  }
  return [...groups.values()];
}

function ClassFields({ classes, changes, conflict, onChange }: { classes: LabelClass[]; changes: Record<string, string | null>; conflict: boolean; onChange: (changes: Record<string, string | null>) => void }) {
  const setChange = (id: number, change: string | null) => {
    const next = { ...changes };
    if (change === "") delete next[id];
    else next[id] = change;
    onChange(next);
  };
  const resolved = resolvedClasses(classes, changes);
  return <><div className="preprocessing-classes"><table>
    <thead><tr><th>Clase original</th><th>Incluir</th><th>Renombrar</th></tr></thead>
    <tbody>{classes.map((item) => {
      const included = changes[item.id] !== null;
      return <tr key={item.id} className={included ? "" : "omitted"}>
        <td title={item.name}><i style={{ background: item.color }} />{item.name}</td>
        <td><input type="checkbox" aria-label={`Incluir ${item.name}`} checked={included} onChange={(event) => setChange(item.id, event.target.checked ? "" : null)} /></td>
        <td><input type="text" aria-label={`Nombre nuevo de ${item.name}`} placeholder={item.name} maxLength={50} value={changes[item.id] || ""} onChange={(event) => setChange(item.id, event.target.value)} disabled={!included} /></td>
      </tr>;
    })}</tbody>
  </table></div>
    {conflict && <div className="error-message">No se pueden unir clases con distinta plantilla de keypoints.</div>}
    <div className="distribution-note"><span>La versión tendrá <strong>{resolved.length}</strong> de <strong>{classes.length}</strong> clases. Si dejas el nombre vacío se usa el original; las clases con el mismo nombre se unen.</span></div></>;
}

function CreateVersionModal({ project, imageCount, unannotated, canKeep, onClose, onDone }: { project: ProjectDetail; imageCount: number; unannotated: number; canKeep: boolean; onClose: () => void; onDone: (id: number) => Promise<void> }) {
  const [name, setName] = useState(() => new Date().toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }));
  const [keep, setKeep] = useState(canKeep);
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [preprocess, setPreprocess] = useState(false);
  const [preprocessing, setPreprocessing] = useState<Preprocessing>({});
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
      const version = await api<DatasetVersion>(`/api/projects/${project.id}/versions`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() || undefined, export_format: "raw", split_proportions: proportions, keep_splits: keep, preprocessing: preprocess ? preprocessing : {}, augmentations: augment ? steps : [], augmentation_copies: copies }),
      });
      await onDone(version.id);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal version-modal" role="dialog" aria-modal="true" aria-labelledby="create-version-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    <span className="eyebrow">NUEVA VERSIÓN</span><h2 id="create-version-title">Crear versión</h2>
    <p>Congela las imágenes en estado dataset con sus anotaciones raw canónicas y un reparto train/valid/test. COCO, YOLO o YOLO-OBB se generan al descargar.</p>
    <label className="version-name-field"><span>Nombre de la versión</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} disabled={busy} /></label>
    <div className="distribution-note"><span>Imágenes: <strong>{imageCount}</strong> · Clases: <strong>{project.classes.length}</strong> · Sin etiquetar (no se incluyen): <strong>{unannotated}</strong></span></div>
    {canKeep && <SplitModeSelector keep={keep} disabled={busy} onChange={setKeep} />}
    {!keep && <>
      <h3 className="version-section-title">Train/Test split</h3>
      <SplitLabels proportions={proportions} imageCount={imageCount} />
      <SplitSlider proportions={proportions} disabled={busy} onBoundary={(handle, value) => setProportions((current) => applyBoundary(current, handle, value))} />
    </>}
    <h3 className="version-section-title">Preprocesado</h3>
    <div className="split-mode-selector"><button className={!preprocess ? "selected" : ""} onClick={() => setPreprocess(false)} disabled={busy}><strong>Sin preprocesado</strong><small>Conservar las imágenes y clases tal como están.</small></button><button className={preprocess ? "selected" : ""} onClick={() => setPreprocess(true)} disabled={busy}><strong>Con preprocesado</strong><small>Redimensionar, dividir en teselas o cambiar clases en todos los splits.</small></button></div>
    {preprocess && <PreprocessingSettings project={project} value={preprocessing} disabled={busy} onChange={setPreprocessing} />}
    <h3 className="version-section-title">Augmentation</h3>
    <div className="split-mode-selector"><button className={!augment ? "selected" : ""} onClick={() => setAugment(false)} disabled={busy}><strong>Sin augmentation</strong><small>No generar copias adicionales.</small></button><button className={augment ? "selected" : ""} onClick={() => setAugment(true)} disabled={busy}><strong>Con augmentation</strong><small>Generar copias de las imágenes de entrenamiento.</small></button></div>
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
      <div className="distribution-note"><span>Cada copia se suma a su imagen de partida. Las anotaciones espaciales se transforman junto con cada copia.</span></div>
    </div>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !imageCount || (preprocess && !preprocessingSteps(preprocessing).length) || (augment && !steps.length)} onClick={() => void create()}>{busy ? "Enviando…" : "Crear"}</button></div>
  </section>{previewStep && <AugmentationPreviewModal projectId={project.id} step={previewStep.step} isNew={previewStep.index === null} onApply={(next) => { setSteps((current) => previewStep.index === null ? [...current, next] : current.map((item, itemIndex) => itemIndex === previewStep.index ? next : item)); }} onClose={() => setPreviewStep(undefined)} />}</div>;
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

const FORMAT_LABELS: Record<string, string> = { raw: "Raw", coco: "COCO", yolo: "YOLO", "yolo-obb": "YOLO-OBB (cajas giradas)", masks: "Máscaras PNG", folder: "Carpetas por clase" };

function ExportProgress({ data, container }: { data?: VersionExport; container: string }) {
  const percent = data?.total ? Math.min(100, Math.floor(data.processed * 100 / data.total)) : undefined;
  const waiting = data?.status === "queued";
  return <div className="export-progress" role="status">
    <strong>{waiting ? "Espera un momento, en cola para comprimir…" : `Espera un momento, comprimiendo en ${container}…${percent === undefined ? "" : ` ${percent} %`}`}</strong>
    <progress className="import-progress" aria-label={`Progreso del ${container}`} max={100} value={waiting ? undefined : percent} />
  </div>;
}

function DownloadModal({ version, onClose }: { version: VersionDetail; onClose: () => void }) {
  const [mode, setMode] = useState<"download" | "code">("download");
  const [format, setFormat] = useState(version.export_format);
  const derived = version.download_formats.length > 1;
  const [compression, setCompression] = useState(derived ? "zip" : version.compression);
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepared, setPrepared] = useState<VersionExport>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"terminal" | "url">("terminal");
  const [copied, setCopied] = useState(false);
  const [token, setToken] = useState(version.token);
  const [expiresAt, setExpiresAt] = useState(version.token_expires_at);
  const extension = compression === "tgz" ? "tar.gz" : "zip";
  const filename = `${version.name.replace(/\s+/g, "_")}-v${version.number}.${extension}`;
  const expired = !expiresAt || new Date(expiresAt).getTime() <= Date.now();
  const rawUrl = new URL(backUrl(`/api/versions/${version.id}/download?token=${token}&export_format=${format}&compression=${compression}`), window.location.origin).href;
  // El servidor responde 503 mientras comprime: --retry espera, y -C - continúa si se repite tras un corte.
  const snippet = `curl -fL -C - --retry 999 -o "${filename}" "${rawUrl}"`;
  const container = compression === "tgz" ? "TAR.GZ" : "ZIP";
  useEffect(() => {
    if (!preparing) return;
    let active = true;
    const update = (data: VersionExport) => {
      if (!active) return;
      setPrepared(data);
      if (data.status === "queued" || data.status === "running") {
        window.setTimeout(() => { if (active) api<VersionExport>(`/api/versions/${version.id}/exports/${data.id}`).then(update).catch(fail); }, 1500);
        return;
      }
      setPreparing(false);
      if (data.status === "failed") { setError(data.error || "No se pudo preparar la descarga"); return; }
      if (mode === "code") return;
      window.location.href = backUrl(`/api/versions/${version.id}/download?export_format=${format}&compression=${compression}`);
      window.setTimeout(onClose, 600);
    };
    const fail = (reason: Error) => { if (active) { setPreparing(false); setError(reason.message); } };
    api<VersionExport>(`/api/versions/${version.id}/exports`, { method: "POST", body: JSON.stringify({ export_format: format, compression }) }).then(update).catch(fail);
    // Al cerrar se deja de esperar, pero el worker termina el archivo. `preparing` cambia al acabar sin cancelar el cierre.
    return () => { active = false; };
  }, [preparing]);
  const rotate = async () => {
    setBusy(true);
    try {
      const data = await api<{ token: string; token_expires_at: string }>(`/api/versions/${version.id}/token`, { method: "POST" });
      setToken(data.token);
      setExpiresAt(data.token_expires_at);
    } finally { setBusy(false); }
  };
  const confirm = () => {
    setError("");
    setPrepared(undefined);
    setPreparing(true);
    if (mode === "code") setShowCode(true);
  };
  const locked = preparing || (!showCode && prepared?.status === "completed");
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="download-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    {!showCode ? <>
      <span className="eyebrow">v{version.number} · {format.toUpperCase()}</span><h2 id="download-title">Descargar</h2>
      {derived && <div className="export-fields"><label><span>Formato de anotaciones</span><select value={format} onChange={(event) => setFormat(event.target.value)} disabled={locked}>{version.download_formats.map((value) => <option key={value} value={value}>{FORMAT_LABELS[value] || value.toUpperCase()}</option>)}</select></label><label><span>Contenedor</span><select value={compression} onChange={(event) => setCompression(event.target.value)} disabled={locked}><option value="zip">ZIP (sin compresión)</option><option value="tgz">TAR.GZ</option></select></label></div>}
      <p>{format === "raw" ? <>Formato <strong>Raw</strong>: <code>annotations.json</code> con las anotaciones canónicas en coordenadas normalizadas.</> : format === "coco" ? <>Formato <strong>COCO</strong>: una carpeta por split con sus archivos y un <code>_annotations.coco.json</code> con cajas, polígonos, máscaras, keypoints, clasificación o captions, según el tipo de proyecto.</> : format === "masks" ? <>Formato <strong>Máscaras PNG</strong>: un PNG de un canal por imagen en <code>masks/</code>, donde cada píxel vale 0 (fondo) o el valor de su clase en <code>classes.json</code>.</> : format === "folder" ? <>Formato <strong>Carpetas por clase</strong>: cada imagen en <code>train/clase/</code>, <code>valid/clase/</code> o <code>test/clase/</code>, listo para YOLO de clasificación y lectores como <code>ImageFolder</code>. No incluye las imágenes cuya clase se omitió en el preprocesado.</> : format === "yolo-obb" ? <>Formato <strong>YOLO-OBB</strong>: <code>data.yaml</code> y las 4 esquinas de una caja girada por objeto. A cada polígono o máscara se le ajusta la caja más pequeña que lo contiene; las cajas normales se exportan sin giro.</> : <>Formato <strong>YOLO</strong>: <code>data.yaml</code> y etiquetas normalizadas por imagen para detección, segmentación o pose.</>}</p>
      <div className="download-options">
        <button type="button" className={`download-option ${mode === "download" ? "selected" : ""}`} disabled={locked} onClick={() => setMode("download")}><Download size={18} /><span><strong>Descargar al equipo</strong><small>Archivo {extension} con imágenes, anotaciones y clases.</small></span></button>
        <button type="button" className={`download-option ${mode === "code" ? "selected" : ""}`} disabled={locked} onClick={() => setMode("code")}><Terminal size={18} /><span><strong>Mostrar código de descarga</strong><small>Descarga el dataset desde la terminal o con una URL directa.</small></span></button>
      </div>
      {preparing && <><ExportProgress data={prepared} container={container} /><p className="import-note">La descarga empezará sola. Si cierras esta ventana, el archivo se sigue preparando y podrás descargarlo después.</p></>}
      {error && <div className="error-message" role="alert">{error}</div>}
      <div className="modal-actions"><button className="secondary" onClick={onClose}>{preparing ? "Cerrar" : "Cancelar"}</button><button className="primary" disabled={locked} onClick={confirm}>{preparing ? "Comprimiendo…" : prepared?.status === "completed" ? "Descargando…" : "Continuar"}</button></div>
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
      {preparing && <ExportProgress data={prepared} container={container} />}
      {error ? <div className="error-message" role="alert">{error}</div> : prepared?.status === "completed" && prepared.expires_at
        ? <p className="import-note">El {container} está listo hasta el {new Date(prepared.expires_at).toLocaleString("es-CO")}. Después se borra, y al usar el enlace se vuelve a preparar.</p>
        : preparing && <p className="import-note">Ya puedes usar el comando: espera a que el archivo esté listo. La URL directa en un navegador solo funciona cuando termine.</p>}
      {expired ? <div className="distribution-note"><span>El token de descarga está expirado. <button className="link-button" disabled={busy} onClick={() => void rotate()}>Generar uno nuevo</button> (válido por 7 días).</span></div> : <div className="distribution-note"><span>Token válido hasta el {new Date(expiresAt!).toLocaleDateString()}. <button className="link-button" disabled={busy} onClick={() => void rotate()}>Regenerar</button> si necesitas invalidar el anterior.</span></div>}
      {copied && <div className="distribution-note"><span>Copiado al portapapeles.</span></div>}
      <div className="modal-actions"><button className="primary" onClick={onClose}>Listo</button></div>
    </>}
  </section></div>;
}
