import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Images, Tag, Trash2, X } from "lucide-react";
import { api } from "../api";
import { isClassless } from "../types";
import type { ProjectDetail, TagCount, TaskPage } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import TaskCard from "../components/TaskCard";
import ConfirmModal from "../components/ConfirmModal";
import TagFilter from "../components/TagFilter";
import TagsModal from "../components/TagsModal";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const PAGE_SIZE = 100;
const MAX_BULK = 1000;
const NO_FILTERS = { class_id: "", split: "", assigned_id: "", name: "", tag: "" };
const STATUS_LABELS = { unassigned: "Sin asignar", in_progress: "En etiquetado", review: "Revisión", dataset: "Dataset" };

export default function Dataset({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [result, setResult] = useState<TaskPage>();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tags, setTags] = useState<TagCount[]>([]);
  // Tags de las imágenes ya vistas: la selección puede incluir otras páginas.
  const seenTags = useRef(new Map<string, string[]>());
  const [tagging, setTagging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // La selección se vacía al filtrar para que un borrado nunca incluya imágenes que ya no se ven.
  const changeFilters = (change: Partial<typeof NO_FILTERS>) => {
    setFilters((current) => ({ ...current, ...change }));
    setPage(1);
    setSelected(new Set());
  };

  useEffect(() => {
    api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
    api<TagCount[]>(`/api/tags?project_id=${projectId}`).then(setTags).catch((reason) => setError(reason.message));
  }, [projectId, reload]);
  useEffect(() => {
    const name = search.trim();
    if (name === filters.name) return;
    const timer = setTimeout(() => changeFilters({ name }), 300);
    return () => clearTimeout(timer);
  }, [search, filters.name]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
    Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value); });
    api<TaskPage>(`/api/projects/${projectId}/tasks?${params}`).then((data) => {
      if (!active) return;
      data.tasks.forEach((task) => seenTags.current.set(task.id, task.tags));
      if (page > data.pages) setPage(data.pages);
      else setResult(data);
    }).catch((reason) => { if (active) setError(reason.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, page, filters, reload]);

  const tasks = result?.tasks || [];
  const allPageSelected = tasks.length > 0 && tasks.every((task) => selected.has(task.id));
  const labelers = new Map(project?.jobs.flatMap((job) => job.assigned_id ? [[job.assigned_id, job.assigned_name] as const] : []));
  const toggle = (ids: string[], add: boolean) => setSelected((current) => {
    const next = new Set(current);
    ids.forEach((id) => { if (add) next.add(id); else next.delete(id); });
    return next;
  });
  const apply = async (method: "PATCH" | "DELETE", change: { split?: string; job_id?: number } = {}) => {
    setBusy(true);
    setError("");
    const ids = [...selected];
    try {
      for (let index = 0; index < ids.length; index += MAX_BULK) {
        const task_ids = ids.slice(index, index + MAX_BULK);
        await api(`/api/projects/${projectId}/tasks`, { method, body: JSON.stringify({ task_ids, ...change }) });
        toggle(task_ids, false);
      }
    } catch (reason) { setError((reason as Error).message); }
    finally {
      setConfirmDelete(false);
      setBusy(false);
      setReload((current) => current + 1);
    }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Dataset</h1></div></header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="dataset" />
    {error && <div className="error-message board-error" role="alert">{error}</div>}
    <section className="image-browser dataset-browser">
      <div className="resource-filters">
        <label>Nombre<input type="search" value={search} maxLength={255} placeholder="Buscar imagen" onChange={(event) => setSearch(event.target.value)} /></label>
        {!isClassless(project?.project_type_id) && <label>Clase<select value={filters.class_id} onChange={(event) => changeFilters({ class_id: event.target.value })}><option value="">Todas</option>{project?.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <label>Split<select value={filters.split} onChange={(event) => changeFilters({ split: event.target.value })}><option value="">Todos</option><option value="train">Train</option><option value="valid">Valid</option><option value="test">Test</option><option value="none">Sin split</option></select></label>
        <label>Etiquetador<select value={filters.assigned_id} onChange={(event) => changeFilters({ assigned_id: event.target.value })}><option value="">Todos</option>{[...labelers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <TagFilter tags={tags} value={filters.tag} onChange={(tag) => changeFilters({ tag })} />
      </div>
      <div className="resource-selection">
        {selected.size > 0 && <button className="icon-button" aria-label="Limpiar selección" title="Limpiar selección" onClick={() => setSelected(new Set())} disabled={busy}><X size={17} /></button>}
        <strong>{selected.size ? `${selected.size} de ${result?.total ?? 0} seleccionadas` : `${result?.total ?? 0} imágenes`}</strong>
        <button className="link-button" onClick={() => toggle(tasks.map((task) => task.id), !allPageSelected)} disabled={busy || loading || !tasks.length}>{allPageSelected ? "Deseleccionar esta página" : "Seleccionar todo en esta página"}</button>
        {selected.size > 0 && <>
          <span className="resource-selection-spacer" />
          <div className="header-actions">
            <select aria-label="Cambiar split" value="" disabled={busy} onChange={(event) => void apply("PATCH", { split: event.target.value })}><option value="" disabled>Cambiar split…</option><option value="train">Train</option><option value="valid">Valid</option><option value="test">Test</option></select>
            <select aria-label="Mover a un job" value="" disabled={busy} onChange={(event) => void apply("PATCH", { job_id: Number(event.target.value) })}><option value="" disabled>Mover a…</option>{project?.jobs.map((job) => <option key={job.id} value={job.id}>{job.tag} · {STATUS_LABELS[job.status]}</option>)}</select>
          </div>
          <button className="secondary" disabled={busy} onClick={() => setTagging(true)}><Tag size={16} /> Tags</button>
          <button className="danger-button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={16} /> Eliminar</button>
        </>}
      </div>
      {loading && !result ? <div className="image-grid" role="status" aria-label="Cargando imágenes">{Array.from({ length: 18 }, (_, index) => <div className="image-card" key={index}><div className="image-thumb placeholder" /><span className="placeholder" /></div>)}</div> : tasks.length ? <div className="image-grid" aria-busy={loading}>{tasks.map((task) => {
        const isSelected = selected.has(task.id);
        return <div className={`dataset-item ${isSelected ? "selected" : ""}`} key={task.id}>
          <TaskCard task={task} project={project} onOpen={() => navigate(`/tasks/${task.id}`)} />
          <button className="resource-select" aria-label={`Seleccionar ${task.name}`} aria-pressed={isSelected} disabled={busy || loading} onClick={() => toggle([task.id], !isSelected)}>{isSelected && <Check size={16} />}</button>
        </div>;
      })}</div> : result && <div className="empty-images"><Images size={38} /><h2>{Object.values(filters).some(Boolean) ? "No hay imágenes con estos filtros" : "El proyecto no tiene imágenes"}</h2></div>}
      {result && result.total > 0 && <nav className="resource-pagination" aria-label="Paginación de imágenes"><button className="secondary" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}><ChevronLeft size={16} /> Anterior</button><span>Página {page} de {result.pages} · {result.total} imágenes</span><button className="secondary" disabled={loading || page >= result.pages} onClick={() => setPage((current) => current + 1)}>Siguiente <ChevronRight size={16} /></button></nav>}
    </section>
    {tagging && <TagsModal target={{ task_ids: [...selected] }} count={selected.size} imageTags={[...selected].map((id) => seenTags.current.get(id) || [])} onClose={() => setTagging(false)} onDone={() => { setSelected(new Set()); setReload((current) => current + 1); }} />}
    {confirmDelete && <ConfirmModal title={`Eliminar ${selected.size} ${selected.size === 1 ? "imagen" : "imágenes"}`} message="Se eliminarán las imágenes seleccionadas, también las de otras páginas, con sus anotaciones y archivos. Las que también estén en otros proyectos se conservan en ellos. Las versiones ya creadas no cambian. Esta acción no se puede deshacer." busy={busy} onConfirm={() => void apply("DELETE")} onClose={() => setConfirmDelete(false)} />}
  </ProjectLayout>;
}
