import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clock3, FolderOpen, MoreHorizontal, Pencil, Plus, Tag, Trash2, Upload, UserPlus, UserRound, UsersRound, X, Combine } from "lucide-react";
import { api } from "../api";
import type { Job, JobStatus, ProjectDetail, UploadedTask, User } from "../types";
import { JOB_TRANSITIONS, uploadAccept } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import SplitModal from "../components/SplitModal";
import OmittedNote from "../components/OmittedNote";
import MergeModal from "../components/MergeModal";
import TagsModal from "../components/TagsModal";
import PromptModal from "../components/PromptModal";
import ConfirmModal from "../components/ConfirmModal";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }
type JobAction = Job["status"] | "assign" | "delete" | "rename" | "merge" | "tags";
const columns = [
  { key: "unassigned", title: "Sin asignar", subtitle: "Imágenes por organizar" },
  { key: "in_progress", title: "En etiquetado", subtitle: "Trabajo en curso" },
  { key: "review", title: "Revisión", subtitle: "Listo para validar" },
  { key: "dataset", title: "Dataset", subtitle: "Etiquetado aprobado" },
] as const;

export default function ProjectBoard({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [uploadJob, setUploadJob] = useState<number>();
  const [menuJob, setMenuJob] = useState<number>();
  const [assignJob, setAssignJob] = useState<Job>();
  const [assignmentTarget, setAssignmentTarget] = useState<number>();
  const [splitRequest, setSplitRequest] = useState<{ jobs: Job[]; target: "review" | "dataset" }>();
  const [mergeJob, setMergeJob] = useState<Job>();
  const [tagsJob, setTagsJob] = useState<Job>();
  const [newJobOpen, setNewJobOpen] = useState(false);
  const [renameJob, setRenameJob] = useState<Job>();
  const [deleteJob, setDeleteJob] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [dropColumn, setDropColumn] = useState<Job["status"]>();
  const [invalidColumn, setInvalidColumn] = useState<Job["status"]>();
  const [dragJob, setDragJob] = useState<Job>();
  const [error, setError] = useState("");
  const [omitted, setOmitted] = useState(0);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const load = () => api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [projectId]);
  useEffect(() => {
    const close = () => setMenuJob(undefined);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("click", close);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("click", close); window.removeEventListener("keydown", escape); };
  }, []);

  const addJob = async (tag: string) => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${projectId}/jobs`, { method: "POST", body: JSON.stringify({ tag }) });
      setNewJobOpen(false);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length || !uploadJob) return;
    const data = new FormData();
    Array.from(files).forEach((file) => data.append("files", file));
    setError("");
    setUploading(true);
    try { const created = await api<UploadedTask[]>(`/api/jobs/${uploadJob}/tasks`, { method: "POST", body: data }); setOmitted(files.length - created.length); await load(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setUploading(false); }
    if (fileInput.current) fileInput.current.value = "";
  };
  const jobAction = async (job: Job, action: JobAction) => {
    setMenuJob(undefined);
    if (action === "assign") { setAssignJob(job); return; }
    if (action === "merge") { setMergeJob(job); return; }
    if (action === "tags") { setTagsJob(job); return; }
    if (action === "rename") { setRenameJob(job); return; }
    if (action === "delete") { setDeleteJob(job); return; }
    setError("");
    try {
      const status = { unassigned: 0, in_progress: 1, review: 2, dataset: 3 }[action];
      if (job.status_id === status) return;
      if (action === "review" || action === "dataset") {
        setSplitRequest({ jobs: [job], target: action });
        return;
      }
      await api(`/api/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await load();
    } catch (reason) { setError((reason as Error).message); }
  };
  const rename = async (tag: string) => {
    if (!renameJob) return;
    if (tag === renameJob.tag) { setRenameJob(undefined); return; }
    setBusy(true);
    setError("");
    try {
      await api(`/api/jobs/${renameJob.id}`, { method: "PATCH", body: JSON.stringify({ tag }) });
      setRenameJob(undefined);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const removeJob = async () => {
    if (!deleteJob) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/jobs/${deleteJob.id}`, { method: "DELETE" });
      setDeleteJob(undefined);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const dropJob = (job: Job, target: Job["status"]) => {
    if (job.status === target || !JOB_TRANSITIONS[job.status].includes(target)) return;
    if (job.status === "unassigned") {
      setAssignmentTarget({ unassigned: 0, in_progress: 1, review: 2, dataset: 3 }[target]);
      setAssignJob(job);
      return;
    }
    void jobAction(job, target);
  };

  const loading = !project && !error;

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Annotate</h1></div><button className="secondary" onClick={() => setNewJobOpen(true)}><Plus size={17} /> Nuevo job</button></header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="board" />
    {error && <div className="error-message board-error">{error}</div>}
    {omitted > 0 && <OmittedNote count={omitted} />}
    <div className="job-board" aria-busy={loading}>
      {columns.map((column) => {
        const jobs = project?.jobs.filter((job) => job.status === column.key) || [];
        const canDrop = !dragJob || dragJob.status === column.key || JOB_TRANSITIONS[dragJob.status].includes(column.key);
        return <section className={`board-column ${dropColumn === column.key ? "drop-target" : ""} ${invalidColumn === column.key ? "drop-invalid" : ""}`} key={column.key} onDragOver={(event) => { if (!canDrop) { setInvalidColumn(column.key); return; } event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropColumn(column.key); }} onDragLeave={() => { setDropColumn(undefined); setInvalidColumn(undefined); }} onDrop={(event) => { event.preventDefault(); setDropColumn(undefined); setInvalidColumn(undefined); const job = project?.jobs.find((item) => item.id === Number(event.dataTransfer.getData("text/plain"))); if (job) dropJob(job, column.key); }}><div className="column-header"><div><h2>{column.title}<span>{loading ? "…" : jobs.length}</span></h2><p>{column.subtitle}</p></div><button className="icon-button" onClick={() => setNewJobOpen(true)}><Plus size={17} /></button></div><div className="column-content">
          {jobs.map((job) => <JobCard key={job.id} job={job} uploading={uploading ? uploadJob === job.id : undefined} menuOpen={menuJob === job.id} onMenu={() => setMenuJob(menuJob === job.id ? undefined : job.id)} onAction={(action) => void jobAction(job, action)} onOpen={() => navigate(`/jobs/${job.id}`)} onUpload={() => { setUploadJob(job.id); fileInput.current?.click(); }} onDragStart={() => setDragJob(job)} onDragEnd={() => { setDragJob(undefined); setDropColumn(undefined); setInvalidColumn(undefined); }} />)}
          {loading ? [0, 1].map((index) => <div className="job-card placeholder" key={index} />) : !jobs.length && <div className="empty-column"><FolderOpen size={24} /><p>No hay jobs aquí</p></div>}
        </div></section>;
      })}
    </div>
    <input ref={fileInput} type="file" accept={uploadAccept(project?.project_type_id)} multiple hidden onChange={(event) => void upload(event.target.files)} />
    {assignJob && <AssignmentModal job={assignJob} onClose={() => { setAssignJob(undefined); setAssignmentTarget(undefined); }} onDone={async (jobs) => {
      try {
        if (assignmentTarget === 2 || assignmentTarget === 3) {
          setSplitRequest({ jobs, target: assignmentTarget === 2 ? "review" : "dataset" });
        } else if (assignmentTarget !== undefined && assignmentTarget !== 1) {
          for (const assigned of jobs) await api(`/api/jobs/${assigned.id}`, { method: "PATCH", body: JSON.stringify({ status: assignmentTarget }) });
        }
      } catch (reason) { setError((reason as Error).message); }
      finally { setAssignJob(undefined); setAssignmentTarget(undefined); await load(); }
    }} />}
    {splitRequest && <SplitModal jobs={splitRequest.jobs} target={splitRequest.target} onClose={() => setSplitRequest(undefined)} onDone={load} />}
    {mergeJob && <MergeModal job={mergeJob} jobs={project?.jobs.filter((job) => job.status === mergeJob.status) || []} onClose={() => setMergeJob(undefined)} onDone={load} />}
    {tagsJob && <TagsModal target={{ job_id: tagsJob.id }} count={tagsJob.image_count} onClose={() => setTagsJob(undefined)} onDone={() => undefined} />}
    {newJobOpen && <PromptModal title="Nuevo lote" label="Nombre del lote" defaultValue={`Lote ${(project?.jobs.length || 0) + 1}`} busy={busy} onSubmit={(tag) => void addJob(tag)} onClose={() => setNewJobOpen(false)} />}
    {renameJob && <PromptModal title="Renombrar lote" label="Nuevo nombre del lote" defaultValue={renameJob.tag} busy={busy} onSubmit={(tag) => void rename(tag)} onClose={() => setRenameJob(undefined)} />}
    {deleteJob && <ConfirmModal title={`Eliminar “${deleteJob.tag}”`} message={`Se eliminarán sus ${deleteJob.image_count} imágenes y sus anotaciones. Las imágenes que también estén en otros proyectos se conservan en ellos. Esta acción no se puede deshacer.`} busy={busy} onConfirm={() => void removeJob()} onClose={() => setDeleteJob(undefined)} />}
  </ProjectLayout>;
}

function JobCard({ job, uploading, menuOpen, onMenu, onAction, onOpen, onUpload, onDragStart, onDragEnd }: { job: Job; /** `false` si otro job está subiendo archivos. */ uploading?: boolean; menuOpen: boolean; onMenu: () => void; onAction: (action: JobAction) => void; onOpen: () => void; onUpload: () => void; onDragStart: () => void; onDragEnd: () => void }) {
  const progress = job.image_count ? Math.round(job.annotated_count / job.image_count * 100) : 0;
  const moveTargets = JOB_TRANSITIONS[job.status].filter((target) => job.status !== "unassigned" || target !== "in_progress");
  const moveLabels: Record<JobStatus, string> = { unassigned: "Mover a sin asignar", in_progress: "Mover a etiquetado", review: "Mover a revisión", dataset: "Mover a dataset" };
  return <article className="job-card" draggable onDragStart={(event) => { event.dataTransfer.setData("text/plain", String(job.id)); event.dataTransfer.effectAllowed = "move"; onDragStart(); }} onDragEnd={onDragEnd}>
    <div className="job-menu-wrap"><button className="job-menu-button" aria-label={`Opciones de ${job.tag}`} aria-expanded={menuOpen} onClick={(event) => { event.stopPropagation(); onMenu(); }}><MoreHorizontal size={18} /></button>{menuOpen && <div className="context-menu" role="menu" onClick={(event) => event.stopPropagation()}>
      {moveTargets.map((target) => <button role="menuitem" key={target} onClick={() => onAction(target)}>{target === "unassigned" ? <FolderOpen size={15} /> : target === "dataset" ? <Check size={15} /> : <Clock3 size={15} />} {moveLabels[target]}</button>)}
      <button role="menuitem" onClick={() => onAction("assign")}><UserPlus size={15} /> Asignar etiquetado</button>
      <button role="menuitem" onClick={() => onAction("rename")}><Pencil size={15} /> Renombrar</button>
      <button role="menuitem" disabled={!job.image_count} title={job.image_count ? undefined : "El job no tiene imágenes"} onClick={() => onAction("tags")}><Tag size={15} /> Añadir tag…</button>
      <button role="menuitem" onClick={() => onAction("merge")}><Combine size={15} /> Fusionar…</button>
      <div className="menu-separator" /><button role="menuitem" className="danger" onClick={() => onAction("delete")}><Trash2 size={15} /> Eliminar job</button>
    </div>}</div>
    <button className="job-card-main" onClick={onOpen}><div className="job-card-top"><span className={`status-dot status-${job.status}`} />{job.status === "dataset" ? <Check size={15} /> : <Clock3 size={15} />}</div><h3>{job.tag}</h3><p>{job.image_count} imágenes{job.assigned_name ? ` · asignado a ${job.assigned_name}` : ""}</p><div className="progress-track"><i style={{ width: `${progress}%` }} /></div><small>{progress}% etiquetado</small></button>{(job.status === "unassigned" || job.status === "in_progress") && <button className="job-upload" disabled={uploading !== undefined} onClick={onUpload}><Upload size={15} /> {uploading ? "Subiendo…" : "Subir recursos"}<ChevronDown size={14} /></button>}
  </article>;
}

function AssignmentModal({ job, onClose, onDone }: { job: Job; onClose: () => void; onDone: (jobs: Job[]) => Promise<void> }) {
  const [teamMode, setTeamMode] = useState(false);
  const [members, setMembers] = useState<User[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<User[]>("/api/members").then((items) => { setMembers(items); setSelected(new Set(items.map((item) => item.id))); }).catch((reason) => setError(reason.message));
  }, []);
  const assign = async (mode: "self" | "team") => {
    setBusy(true);
    setError("");
    try {
      const jobs = await api<Job[]>(`/api/jobs/${job.id}/assignment`, { method: "POST", body: JSON.stringify({ mode, user_ids: mode === "team" ? Array.from(selected) : [] }) });
      await onDone(jobs);
    } catch (reason) { setError((reason as Error).message); setBusy(false); }
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const countFor = (index: number) => Math.floor(job.image_count / selected.size) + (index < job.image_count % selected.size ? 1 : 0);

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal assignment-modal" role="dialog" aria-modal="true" aria-labelledby="assignment-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">ASIGNAR · {job.image_count} IMÁGENES</span><h2 id="assignment-title">{teamMode ? "Reparte el trabajo" : "¿Quién va a etiquetar?"}</h2><p>{teamMode ? `El job “${job.tag}” se reemplazará por jobs individuales.` : "Elige una persona o distribuye las imágenes entre tu equipo."}</p>
    {!teamMode ? <div className="assignment-options"><button onClick={() => void assign("self")} disabled={busy}><span className="assignment-icon"><UserRound size={23} /></span><span><strong>Etiquetar yo</strong><small>Asígnate las {job.image_count} imágenes</small></span></button><button onClick={() => setTeamMode(true)} disabled={busy}><span className="assignment-icon"><UsersRound size={23} /></span><span><strong>Etiquetar con mi equipo</strong><small>Crea un job por cada persona</small></span></button></div> : <>
      <div className="member-list">{members.map((member) => <label className={`member-option ${selected.has(member.id) ? "selected" : ""}`} key={member.id}><input type="checkbox" checked={selected.has(member.id)} onChange={() => toggle(member.id)} /><span className="avatar">{member.name[0]}</span><span><strong>{member.name}</strong><small>{member.email}</small></span>{selected.has(member.id) && <b>{countFor(members.filter((item) => selected.has(item.id)).findIndex((item) => item.id === member.id))} imágenes</b>}</label>)}</div>
      <div className="distribution-note"><UsersRound size={16} /> Se crearán {selected.size} jobs; las anotaciones existentes se conservan.</div>
    </>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions">{teamMode && <button className="secondary" onClick={() => setTeamMode(false)} disabled={busy}>Volver</button>}<button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button>{teamMode && <button className="primary" disabled={busy || !selected.size} onClick={() => void assign("team")}>{busy ? "Distribuyendo…" : `Dividir en ${selected.size} jobs`}</button>}</div>
  </section></div>;
}
