import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Images, Play, ShieldAlert, Tag, Trash2, X } from "lucide-react";
import { api, backUrl, retryViaBackend } from "../api";
import type { Project, TagCount, User, WorkspaceResource, WorkspaceResourcePage } from "../types";
import { AccountMenu, Brand } from "../components/Layout";
import TagFilter from "../components/TagFilter";
import TagList from "../components/TagList";
import TagsModal from "../components/TagsModal";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

const PAGE_SIZE = 100;
const EMPTY_PAGE: WorkspaceResourcePage = { items: [], total: 0, orphan_total: 0, page: 1, page_size: PAGE_SIZE, pages: 1 };

export default function Resources({ user, navigate, onLogout }: Props) {
  const [result, setResult] = useState<WorkspaceResourcePage>(EMPTY_PAGE);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<Map<number, WorkspaceResource>>(new Map());
  const [toDelete, setToDelete] = useState<WorkspaceResource[]>();
  const [deletingOrphans, setDeletingOrphans] = useState(false);
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("");
  const [tags, setTags] = useState<TagCount[]>([]);
  const [tagging, setTagging] = useState(false);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user.workspace_id) api<Project[]>("/api/projects").then(setProjects).catch((reason) => setError(reason.message));
  }, [user.workspace_id]);

  useEffect(() => {
    if (user.workspace_id) api<TagCount[]>("/api/tags").then(setTags).catch((reason) => setError(reason.message));
  }, [user.workspace_id, reload]);

  useEffect(() => {
    if (!user.workspace_id) {
      setResult(EMPTY_PAGE);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
    if (typeFilter !== "all") params.set("resource_type", typeFilter);
    if (projectFilter === "orphans") params.set("orphans_only", "true");
    else if (projectFilter !== "all") params.set("project_id", projectFilter);
    if (tagFilter) params.set("tag", tagFilter);
    api<WorkspaceResourcePage>(`/api/resources?${params}`).then((data) => {
      if (!active) return;
      if (page > data.pages) setPage(data.pages);
      else setResult(data);
    }).catch((reason) => { if (active) setError(reason.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.workspace_id, page, typeFilter, projectFilter, tagFilter, reload]);

  const resources = result.items;
  const selectedResources = [...selected.values()];
  const deletableSelected = selectedResources.filter((resource) => !resource.project_id);
  const allPageSelected = resources.length > 0 && resources.every((resource) => selected.has(resource.id));
  const hasFilters = typeFilter !== "all" || projectFilter !== "all" || !!tagFilter;

  const toggleResource = (resource: WorkspaceResource) => {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(resource.id)) next.delete(resource.id);
      else next.set(resource.id, resource);
      return next;
    });
  };
  const togglePage = () => {
    setSelected((current) => {
      const next = new Map(current);
      resources.forEach((resource) => {
        if (allPageSelected) next.delete(resource.id);
        else next.set(resource.id, resource);
      });
      return next;
    });
  };

  const deleteResources = async (ids: number[]) => {
    for (let index = 0; index < ids.length; index += 1000) {
      await api("/api/resources", { method: "DELETE", body: JSON.stringify({ resource_ids: ids.slice(index, index + 1000) }) });
    }
  };
  const afterDelete = () => {
    setToDelete(undefined);
    setDeletingOrphans(false);
    setSelected(new Map());
    setReload((current) => current + 1);
  };
  const orphansToDelete = toDelete?.filter((resource) => !resource.project_id) ?? [];

  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><AccountMenu user={user} navigate={navigate} onLogout={onLogout} /></header>
    <main className="projects-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">ALMACENAMIENTO DEL WORKSPACE</span><h1>Recursos</h1><p>{result.total} recursos{hasFilters ? " en este filtro" : ""} · {result.orphan_total} sin proyecto en el workspace</p></div>
        <div className="page-heading-actions"><button className="danger-button" disabled={loading || !result.orphan_total} title={result.orphan_total ? "Libera el almacenamiento de las imágenes y videos que no usa ningún proyecto" : "No hay recursos sin proyecto"} onClick={() => setDeletingOrphans(true)}><Trash2 size={16} /> Eliminar recursos sin proyecto</button></div>
      </div>
      <div className="resource-notice"><ShieldAlert size={18} /><p>Eliminar un proyecto conserva sus imágenes y videos aquí. Solo puedes borrar recursos que no pertenezcan a ningún proyecto.</p></div>
      {error && <div className="error-message">{error}</div>}
      {selected.size > 0 && <div className="resource-selection">
        <button className="icon-button" aria-label="Limpiar selección" title="Limpiar selección" onClick={() => setSelected(new Map())}><X size={17} /></button>
        <strong>{selected.size} {selected.size === 1 ? "seleccionado" : "seleccionados"}</strong>
        <button className="link-button" onClick={togglePage} disabled={loading || !resources.length}>{allPageSelected ? "Deseleccionar esta página" : "Seleccionar todo en esta página"}</button>
        <span className="resource-selection-spacer" />
        <button className="secondary" onClick={() => setTagging(true)}><Tag size={16} /> Tags</button>
        <button className="danger-button" disabled={!deletableSelected.length} title={deletableSelected.length ? undefined : "La selección no contiene recursos sin proyecto"} onClick={() => setToDelete(selectedResources)}><Trash2 size={16} /> Eliminar</button>
      </div>}
      <div className="resource-filters">
        <label>Tipo<select value={typeFilter} onChange={(event) => { setTypeFilter(event.target.value); setPage(1); }}><option value="all">Todos</option><option value="1">Imágenes</option><option value="2">Videos</option></select></label>
        <label>Proyecto<select value={projectFilter} onChange={(event) => { setProjectFilter(event.target.value); setPage(1); }}><option value="all">Todos</option><option value="orphans">Sin proyecto</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <TagFilter tags={tags} value={tagFilter} onChange={(value) => { setTagFilter(value); setPage(1); }} />
      </div>
      {loading ? <div className="empty-projects"><h2>Cargando recursos…</h2></div> : resources.length ? <div className="resource-grid">{resources.map((resource) => {
        const isSelected = selected.has(resource.id);
        return <article className={`resource-card ${isSelected ? "selected" : ""}`} key={resource.id}>
          <div className="resource-image"><img src={backUrl(`${resource.image_url}?thumb=true`)} alt={resource.name} onError={retryViaBackend} loading="lazy" />{resource.resource_type === "video" && <span className="video-badge" title="Video"><Play size={12} /></span>}<button className="resource-select" aria-label={`${isSelected ? "Deseleccionar" : "Seleccionar"} ${resource.name}`} aria-pressed={isSelected} onClick={() => toggleResource(resource)}>{isSelected && <Check size={16} />}</button></div>
          <div className="resource-info"><div><strong title={resource.name}>{resource.name}</strong><small>{new Date(resource.created_at).toLocaleDateString("es")}</small></div>{!resource.project_id && <button className="icon-button resource-delete" aria-label={`Eliminar ${resource.name}`} onClick={() => setToDelete([resource])}><Trash2 size={17} /></button>}</div>
          <span className={`resource-status ${resource.project_id ? "used" : "orphan"}`}>{resource.project_name || "Sin proyecto"}{resource.project_count > 1 && ` +${resource.project_count - 1}`}</span>
          <TagList tags={resource.tags} />
        </article>;
      })}</div> : <div className="empty-projects"><Images size={34} /><h2>No hay recursos</h2><p>{hasFilters ? "Prueba con otros filtros." : "Las imágenes y videos subidos a tus proyectos aparecerán aquí."}</p></div>}
      {!loading && result.total > 0 && <nav className="resource-pagination" aria-label="Paginación de recursos">
        <button className="secondary" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}><ChevronLeft size={16} /> Anterior</button>
        <span>Página {page} de {result.pages} · {PAGE_SIZE} por página</span>
        <button className="secondary" disabled={page >= result.pages} onClick={() => setPage((current) => current + 1)}>Siguiente <ChevronRight size={16} /></button>
      </nav>}
    </main>
    {tagging && <TagsModal target={{ resource_ids: [...selected.keys()] }} count={selected.size} imageTags={selectedResources.map((resource) => resource.tags)} onClose={() => setTagging(false)} onDone={() => { setSelected(new Map()); setReload((current) => current + 1); }} />}
    {toDelete && <DeleteResources count={orphansToDelete.length} attached={toDelete.length - orphansToDelete.length} remove={() => deleteResources(orphansToDelete.map((resource) => resource.id))} onClose={() => setToDelete(undefined)} onDeleted={afterDelete} />}
    {deletingOrphans && <DeleteResources count={result.orphan_total} everyOrphan remove={() => api("/api/resources/orphans", { method: "DELETE" })} onClose={() => setDeletingOrphans(false)} onDeleted={afterDelete} />}
  </div>;
}

interface DeleteResourcesProps { count: number; attached?: number; everyOrphan?: boolean; remove: () => Promise<void>; onClose: () => void; onDeleted: () => void }

function DeleteResources({ count, attached = 0, everyOrphan, remove, onClose, onDeleted }: DeleteResourcesProps) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (confirmation !== "delete" || !count) return;
    setBusy(true);
    try {
      await remove();
      onDeleted();
    } catch (reason) { setError((reason as Error).message); setBusy(false); }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><form className="modal delete-resource-modal" onSubmit={submit}><span className="danger-icon"><Trash2 size={22} /></span><h2>Eliminar {count === 1 ? "recurso" : "recursos"} permanentemente</h2><p>{everyOrphan ? "Se eliminarán todas las imágenes y videos del workspace que no usa ningún proyecto, aunque no aparezcan en el filtro actual: " : "Se eliminarán "}<strong>{count} {count === 1 ? "recurso sin proyecto" : "recursos sin proyecto"}</strong> y sus archivos de almacenamiento. Esta acción no se puede deshacer.</p>{attached > 0 && <p>{attached} {attached === 1 ? "recurso anclado se conservará" : "recursos anclados se conservarán"}.</p>}<label>Escribe <code>delete</code> para confirmar<input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" required /></label>{error && <div className="error-message">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="danger-button" disabled={busy || confirmation !== "delete" || !count}>{busy ? "Eliminando…" : `Eliminar ${count}`}</button></div></form></div>;
}
