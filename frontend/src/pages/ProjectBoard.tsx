import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clock3, FolderOpen, MoreHorizontal, Plus, Upload } from "lucide-react";
import { api } from "../api";
import type { Job, ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }
const columns = [
  { key: "unassigned", title: "Sin asignar", subtitle: "Imágenes por organizar" },
  { key: "in_progress", title: "En etiquetado", subtitle: "Trabajo en curso" },
  { key: "review", title: "Revisión", subtitle: "Listo para validar" },
  { key: "dataset", title: "Dataset", subtitle: "Etiquetado aprobado" },
];

export default function ProjectBoard({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [uploadJob, setUploadJob] = useState<number>();
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const load = () => api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [projectId]);

  const addJob = async () => {
    const tag = window.prompt("Nombre del nuevo lote", `Lote ${(project?.jobs.length || 0) + 1}`);
    if (!tag?.trim()) return;
    await api(`/api/projects/${projectId}/jobs`, { method: "POST", body: JSON.stringify({ tag }) });
    await load();
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length || !uploadJob) return;
    const data = new FormData();
    Array.from(files).forEach((file) => data.append("files", file));
    setError("");
    try { await api(`/api/jobs/${uploadJob}/tasks`, { method: "POST", body: data }); await load(); }
    catch (reason) { setError((reason as Error).message); }
    if (fileInput.current) fileInput.current.value = "";
  };

  return <ProjectLayout project={project} onProjects={() => navigate("/")}>
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Annotate</h1></div><button className="secondary" onClick={addJob}><Plus size={17} /> Nuevo job</button></header>
    <div className="board-tabs"><button className="active"><FolderOpen size={16} /> Board</button></div>
    {error && <div className="error-message board-error">{error}</div>}
    <div className="job-board">
      {columns.map((column) => {
        const jobs = project?.jobs.filter((job) => job.status === column.key) || [];
        return <section className="board-column" key={column.key}><div className="column-header"><div><h2>{column.title}<span>{jobs.length}</span></h2><p>{column.subtitle}</p></div><button className="icon-button" onClick={addJob}><Plus size={17} /></button></div><div className="column-content">
          {jobs.map((job) => <JobCard key={job.id} job={job} onOpen={() => navigate(`/jobs/${job.id}`)} onUpload={() => { setUploadJob(job.id); fileInput.current?.click(); }} />)}
          {!jobs.length && <div className="empty-column"><FolderOpen size={24} /><p>No hay jobs aquí</p></div>}
        </div></section>;
      })}
    </div>
    <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(event) => void upload(event.target.files)} />
  </ProjectLayout>;
}

function JobCard({ job, onOpen, onUpload }: { job: Job; onOpen: () => void; onUpload: () => void }) {
  const progress = job.image_count ? Math.round(job.annotated_count / job.image_count * 100) : 0;
  return <article className="job-card"><button className="job-card-main" onClick={onOpen}><div className="job-card-top"><span className={`status-dot status-${job.status}`} />{job.status === "dataset" ? <Check size={15} /> : <Clock3 size={15} />}<span className="job-options"><MoreHorizontal size={18} /></span></div><h3>{job.tag}</h3><p>{job.image_count} imágenes</p><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><small>{progress}% etiquetado</small></button><button className="job-upload" onClick={onUpload}><Upload size={15} /> Subir imágenes<ChevronDown size={14} /></button></article>;
}
