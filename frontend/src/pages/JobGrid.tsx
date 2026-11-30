import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, ImagePlus, Upload } from "lucide-react";
import { api } from "../api";
import type { Annotation, JobDetail, JobStatus } from "../types";
import { JOB_TRANSITIONS } from "../types";
import { ProjectLayout } from "../components/Layout";
import SplitModal from "../components/SplitModal";
import ConfirmModal from "../components/ConfirmModal";

interface Props { jobId: number; navigate: (path: string) => void; onLogout: () => void }

function AnnotationOverlay({ annotations }: { annotations: Annotation[] }) {
  return <svg viewBox="0 0 1 1" preserveAspectRatio="none">{annotations.filter((annotation) => annotation.type !== "classification").map((annotation) => annotation.type === "polygon"
    ? <polygon key={annotation.id} points={annotation.points.map((point) => `${point.x},${point.y}`).join(" ")} />
    : <g key={annotation.id}><rect x={annotation.x} y={annotation.y} width={annotation.width} height={annotation.height} />{annotation.type === "keypoints" && <><polyline points={annotation.keypoints.map((point) => `${point.x},${point.y}`).join(" ")} />{annotation.keypoints.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={0.008} />)}</>}</g>)}
  </svg>;
}

export default function JobGrid({ jobId, navigate }: Props) {
  const [job, setJob] = useState<JobDetail>();
  const [filter, setFilter] = useState<"all" | "done" | "pending">("all");
  const [splitTarget, setSplitTarget] = useState<"review" | "dataset">();
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const load = () => api<JobDetail>(`/api/jobs/${jobId}`).then(setJob).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [jobId]);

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
  const tasks = job?.tasks.filter((task) => filter === "all" || (filter === "done" ? task.done : !task.done)) || [];
  const progress = job?.image_count ? Math.round(job.annotated_count / job.image_count * 100) : 0;

  const canUpload = job ? job.status !== "review" && job.status !== "dataset" : false;

  return <ProjectLayout project={job?.project} navigate={navigate} active="annotate">
    <header className="workspace-header job-header"><div><button className="back-link" onClick={() => navigate(`/projects/${job?.project_id}`)}><ArrowLeft size={16} /> Board</button><h1>{job?.tag || "Cargando…"}</h1></div><div className="header-actions">{job?.status === "review" && <button className="primary" onClick={() => setConfirmFinish(true)}><CheckCircle2 size={17} /> Finalizar revisión</button>}{canUpload && <button className="secondary" onClick={() => input.current?.click()}><Upload size={17} /> Subir imágenes</button>}<select value={job?.status_id ?? 0} onChange={(event) => void changeStatus(Number(event.target.value))}>{(["unassigned", "in_progress", "review", "dataset"] as JobStatus[]).filter((status) => status === job?.status || (job && JOB_TRANSITIONS[job.status].includes(status))).map((status) => <option key={status} value={{ unassigned: 0, in_progress: 1, review: 2, dataset: 3 }[status]}>{{ unassigned: "Sin asignar", in_progress: "En etiquetado", review: "Enviar a revisión", dataset: "Aprobar para dataset" }[status]}</option>)}</select></div></header>
    {error && <div className="error-message board-error">{error}</div>}
    <div className="job-content">
      <aside className="job-summary"><span className="eyebrow">PROGRESO</span><div className="summary-number"><strong>{progress}%</strong><span>{job?.annotated_count || 0} de {job?.image_count || 0}</span></div><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><div className="summary-section"><span className="eyebrow">CLASES</span>{job?.project.classes.map((item) => <div className="class-row" key={item.id}><i style={{ background: item.color }} />{item.name}</div>)}</div><div className="summary-tip"><CheckCircle2 size={18} /><p>Selecciona una imagen para comenzar a etiquetar.</p></div></aside>
      <section className="image-browser"><div className="image-tabs"><button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>Todas <span>{job?.image_count || 0}</span></button><button className={filter === "pending" ? "active" : ""} onClick={() => setFilter("pending")}>Sin etiquetar</button><button className={filter === "done" ? "active" : ""} onClick={() => setFilter("done")}>Etiquetadas</button></div>
        {tasks.length ? <div className="image-grid">{tasks.map((task) => <button className="image-card" key={task.id} onClick={() => navigate(`/tasks/${task.id}`)}><div className="image-thumb"><img src={task.image_url} alt={task.name} loading="lazy" /><AnnotationOverlay annotations={task.annotations} />{task.done && <span className="done-badge"><CheckCircle2 size={14} /></span>}</div><span title={task.name}>{task.name}</span><div className="image-card-footer"><small>{job?.project.project_type_id === 4 ? task.caption || "Sin descripción" : job?.project.project_type_id === 2 ? job.project.classes.find((item) => item.id === task.annotations[0]?.class_id)?.name || "Sin clase" : task.done && !task.annotations.length ? "Nula" : `${task.annotations.length} anotaciones`}</small>{task.split && <span className="split-badge">{task.split}</span>}</div></button>)}</div> : <div className="empty-images"><ImagePlus size={38} /><h2>{job?.image_count ? "No hay imágenes en este filtro" : "Este job está listo para tus imágenes"}</h2><p>PNG, JPG o WEBP. Puedes subir varias a la vez.</p>{canUpload && <button className="primary" onClick={() => input.current?.click()}><Upload size={17} /> Seleccionar imágenes</button>}</div>}
      </section>
    </div>
    <input ref={input} type="file" accept="image/*" multiple hidden onChange={(event) => void upload(event.target.files)} />
    {job && splitTarget && <SplitModal jobs={[job]} target={splitTarget} onClose={() => setSplitTarget(undefined)} onDone={load} />}
    {job && confirmFinish && <ConfirmModal title="Finalizar revisión" message={`Se aprobarán ${job.tasks.filter((task) => task.done).length} imágenes al dataset y ${job.tasks.filter((task) => !task.done).length} rechazadas volverán a etiquetado.`} confirmLabel="Finalizar revisión" danger={false} busy={busy} onConfirm={() => void finishReview()} onClose={() => setConfirmFinish(false)} />}
  </ProjectLayout>;
}
