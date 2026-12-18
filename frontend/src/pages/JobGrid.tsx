import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Bot, CheckCircle2, ChevronLeft, ChevronRight, Cpu, ImagePlus, Sparkles, Upload, Webhook, X } from "lucide-react";
import { api } from "../api";
import type { Annotation, JobDetail, JobStatus, LabelClass, ModelOptions, PredictionModel, PrelabelResponse } from "../types";
import { JOB_TRANSITIONS, skeletonFor } from "../types";
import { ProjectLayout } from "../components/Layout";
import SplitModal from "../components/SplitModal";
import ConfirmModal from "../components/ConfirmModal";

interface Props { jobId: number; navigate: (path: string) => void; onLogout: () => void }

const PAGE_SIZE = 100;

function AnnotationOverlay({ annotations, classes }: { annotations: Annotation[]; classes: LabelClass[] }) {
  return <svg viewBox="0 0 1 1" preserveAspectRatio="none">{annotations.filter((annotation) => annotation.type !== "classification").map((annotation) => annotation.type === "polygon"
    ? <polygon key={annotation.id} points={annotation.points.map((point) => `${point.x},${point.y}`).join(" ")} />
    : <g key={annotation.id}><rect x={annotation.x} y={annotation.y} width={annotation.width} height={annotation.height} />{annotation.type === "keypoints" && <>{skeletonFor(classes.find((item) => item.id === annotation.class_id) || { id: annotation.class_id, name: "", color: "" }).map(([from, to]) => {
      const start = annotation.keypoints[from - 1];
      const end = annotation.keypoints[to - 1];
      return start && end && <line key={`${from}-${to}`} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />;
    })}{annotation.keypoints.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={0.008} />)}</>}</g>)}
  </svg>;
}

export default function JobGrid({ jobId, navigate }: Props) {
  const [job, setJob] = useState<JobDetail>();
  const [filter, setFilter] = useState<"all" | "done" | "pending">("all");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [splitTarget, setSplitTarget] = useState<"review" | "dataset">();
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const load = async () => { setReload((current) => current + 1); };
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
    if (filter !== "all") params.set("done", String(filter === "done"));
    api<JobDetail>(`/api/jobs/${jobId}?${params}`).then((data) => {
      if (!active) return;
      if (page > data.pages) setPage(data.pages);
      else setJob(data);
    }).catch((reason) => { if (active) setError(reason.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [jobId, page, filter, reload]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const data = new FormData();
    Array.from(files).forEach((file) => data.append("files", file));
    try { await api(`/api/jobs/${jobId}/tasks`, { method: "POST", body: data }); await load(); }
    catch (reason) { setError((reason as Error).message); }
  };
  const changeStatus = async (status: number) => {
    if ((status === 2 || status === 3) && job?.status_id !== status) {
      setSplitTarget(status === 2 ? "review" : "dataset");
      return;
    }
    try {
      await api(`/api/jobs/${jobId}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await load();
    } catch (reason) { setError((reason as Error).message); }
  };
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [busy, setBusy] = useState(false);
  const finishReview = async () => {
    if (!job) return;
    setBusy(true);
    try {
      await api(`/api/jobs/${jobId}/finish-review`, { method: "POST" });
      setConfirmFinish(false);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const [models, setModels] = useState<PredictionModel[]>([]);
  const [prelabelOpen, setPrelabelOpen] = useState(false);
  const [prelabelModel, setPrelabelModel] = useState<number>();
  const [prelabelResult, setPrelabelResult] = useState<PrelabelResponse>();
  const projectId = job?.project_id;
  useEffect(() => {
    if (!projectId) return;
    Promise.all([api<PredictionModel[]>(`/api/projects/${projectId}/models`), api<ModelOptions>("/api/model-options")]).then(([items, options]) => {
      const usable = items.filter((model) => options.methods.includes(model.method) && (model.method !== "yolo" || model.config.has_weights));
      setModels(usable);
      setPrelabelModel(usable[0]?.id);
    }).catch(() => setModels([]));
  }, [projectId]);
  const prelabel = async () => {
    if (prelabelModel === undefined) return;
    setBusy(true);
    setError("");
    try {
      setPrelabelResult(await api<PrelabelResponse>(`/api/jobs/${jobId}/prelabel`, { method: "POST", body: JSON.stringify({ model_id: prelabelModel }) }));
      await load();
    } catch (reason) { setError((reason as Error).message); setPrelabelOpen(false); }
    finally { setBusy(false); }
  };
  const closePrelabel = () => { setPrelabelOpen(false); setPrelabelResult(undefined); };
  const tasks = job?.tasks || [];
  const progress = job?.image_count ? Math.round(job.annotated_count / job.image_count * 100) : 0;

  const canUpload = job ? job.status !== "review" && job.status !== "dataset" : false;

  return <ProjectLayout project={job?.project} navigate={navigate} active="annotate">
    <header className="workspace-header job-header"><div><button className="back-link" onClick={() => navigate(`/projects/${job?.project_id}`)}><ArrowLeft size={16} /> Board</button><h1>{job?.tag || "Cargando…"}</h1></div><div className="header-actions">{job?.status === "review" && <button className="primary" onClick={() => setConfirmFinish(true)}><CheckCircle2 size={17} /> Finalizar revisión</button>}{canUpload && models.length > 0 && <button className="secondary" onClick={() => setPrelabelOpen(true)}><Bot size={17} /> Preetiquetar</button>}{canUpload && <button className="secondary" onClick={() => input.current?.click()}><Upload size={17} /> Subir imágenes</button>}<select value={job?.status_id ?? 0} onChange={(event) => void changeStatus(Number(event.target.value))}>{(["unassigned", "in_progress", "review", "dataset"] as JobStatus[]).filter((status) => status === job?.status || (job && JOB_TRANSITIONS[job.status].includes(status))).map((status) => <option key={status} value={{ unassigned: 0, in_progress: 1, review: 2, dataset: 3 }[status]}>{{ unassigned: "Sin asignar", in_progress: "En etiquetado", review: "Enviar a revisión", dataset: "Aprobar para dataset" }[status]}</option>)}</select></div></header>
    {error && <div className="error-message board-error">{error}</div>}
    <div className="job-content">
      <aside className="job-summary"><span className="eyebrow">PROGRESO</span><div className="summary-number"><strong>{progress}%</strong><span>{job?.annotated_count || 0} de {job?.image_count || 0}</span></div><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><div className="summary-section"><span className="eyebrow">CLASES</span>{job?.project.classes.map((item) => <div className="class-row" key={item.id}><i style={{ background: item.color }} />{item.name}</div>)}</div><div className="summary-tip"><CheckCircle2 size={18} /><p>Selecciona una imagen para comenzar a etiquetar.</p></div></aside>
      <section className="image-browser"><div className="image-tabs"><button className={filter === "all" ? "active" : ""} onClick={() => { setFilter("all"); setPage(1); }}>Todas <span>{job?.image_count || 0}</span></button><button className={filter === "pending" ? "active" : ""} onClick={() => { setFilter("pending"); setPage(1); }}>Sin etiquetar <span>{job ? job.image_count - job.annotated_count : 0}</span></button><button className={filter === "done" ? "active" : ""} onClick={() => { setFilter("done"); setPage(1); }}>Etiquetadas <span>{job?.annotated_count || 0}</span></button></div>
        {loading ? <div className="empty-images"><h2>Cargando imágenes…</h2></div> : tasks.length ? <div className="image-grid">{tasks.map((task) => <button className="image-card" key={task.id} onClick={() => navigate(`/tasks/${task.id}`)}><div className="image-thumb"><img src={task.image_url} alt={task.name} loading="lazy" /><AnnotationOverlay annotations={task.annotations} classes={job?.project.classes || []} />{task.done && <span className="done-badge"><CheckCircle2 size={14} /></span>}</div><span title={task.name}>{task.name}</span><div className="image-card-footer"><small>{job?.project.project_type_id === 4 ? task.caption || "Sin descripción" : job?.project.project_type_id === 2 ? job.project.classes.find((item) => item.id === task.annotations[0]?.class_id)?.name || "Sin clase" : task.done && !task.annotations.length ? "Nula" : `${task.annotations.length} anotaciones`}</small>{task.split && <span className="split-badge">{task.split}</span>}</div></button>)}</div> : <div className="empty-images"><ImagePlus size={38} /><h2>{job?.image_count ? "No hay imágenes en este filtro" : "Este job está listo para tus imágenes"}</h2><p>PNG, JPG o WEBP. Puedes subir varias a la vez.</p>{canUpload && <button className="primary" onClick={() => input.current?.click()}><Upload size={17} /> Seleccionar imágenes</button>}</div>}
        {!loading && job && job.total > 0 && <nav className="resource-pagination" aria-label="Paginación de imágenes"><button className="secondary" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}><ChevronLeft size={16} /> Anterior</button><span>Página {page} de {job.pages} · {job.total} imágenes</span><button className="secondary" disabled={page >= job.pages} onClick={() => setPage((current) => current + 1)}>Siguiente <ChevronRight size={16} /></button></nav>}
      </section>
    </div>
    <input ref={input} type="file" accept="image/*" multiple hidden onChange={(event) => void upload(event.target.files)} />
    {job && splitTarget && <SplitModal jobs={[job]} target={splitTarget} onClose={() => setSplitTarget(undefined)} onDone={load} />}
    {job && confirmFinish && <ConfirmModal title="Finalizar revisión" message={`Se aprobarán ${job.annotated_count} imágenes al dataset y ${job.image_count - job.annotated_count} rechazadas volverán a etiquetado.`} confirmLabel="Finalizar revisión" danger={false} busy={busy} onConfirm={() => void finishReview()} onClose={() => setConfirmFinish(false)} />}
    {job && prelabelOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) closePrelabel(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="prelabel-title">
        {!busy && <button className="modal-close icon-button" aria-label="Cerrar" onClick={closePrelabel}><X size={18} /></button>}
        <span className="eyebrow">{job.image_count - job.annotated_count} IMÁGENES PENDIENTES</span>
        <h2 id="prelabel-title">Preetiquetar job</h2>
        {prelabelResult ? <>
          <p>{prelabelResult.status === "failed" ? `La solicitud falló: ${prelabelResult.error}` : prelabelResult.status === "queued" ? `Solicitud en cola: el worker procesará ${prelabelResult.task_count} imágenes en segundo plano. Sigue el progreso en la pestaña Modelos y recarga el job al terminar.` : prelabelResult.summary ? `El modelo devolvió ${prelabelResult.summary.accepted} resultados; se aplicaron ${prelabelResult.summary.applied} a imágenes sin anotaciones.` : "El modelo recibió la solicitud y enviará los resultados más tarde. Revisa su estado en la pestaña Modelos del proyecto."}</p>
          {!!prelabelResult.summary?.rejected.length && <div className="distribution-note">{prelabelResult.summary.rejected.length} resultados rechazados. Primer error: {prelabelResult.summary.rejected[0].error}</div>}
          <div className="modal-actions"><button className="primary" onClick={closePrelabel}>Cerrar</button></div>
        </> : <>
          <p>Se envían al modelo las imágenes sin terminar de este job. Las predicciones solo se aplican a las que no tienen anotaciones.</p>
          <div className="method-options prelabel-models" role="radiogroup" aria-label="Modelo">
            {models.map((model) => {
              const Icon = { api: Webhook, llm: Sparkles, yolo: Cpu }[model.method];
              const detail = model.method === "llm" ? `LLM · ${model.config.model}` : model.method === "yolo" ? `YOLO · ${model.config.weights_name}` : `API externa · ${model.url.replace(/^https?:\/\//, "")}`;
              return <button type="button" key={model.id} role="radio" aria-checked={prelabelModel === model.id} className={prelabelModel === model.id ? "selected" : ""} disabled={busy} onClick={() => setPrelabelModel(model.id)}>
                <Icon size={18} /><span><strong>{model.name}</strong><small>{detail}</small></span>
              </button>;
            })}
          </div>
          {busy && <div className="operation-progress" role="progressbar" aria-label="Esperando al modelo"><i /></div>}
          <div className="modal-actions"><button className="secondary" onClick={closePrelabel} disabled={busy}>Cancelar</button><button className="primary" onClick={() => void prelabel()} disabled={busy || prelabelModel === undefined}>{busy ? "Esperando al modelo…" : "Preetiquetar"}</button></div>
        </>}
      </section>
    </div>}
  </ProjectLayout>;
}
