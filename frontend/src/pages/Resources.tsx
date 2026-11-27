import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Images, LogOut, ShieldAlert, Trash2, Users } from "lucide-react";
import { api } from "../api";
import type { User, WorkspaceResource } from "../types";
import { Brand } from "../components/Layout";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function Resources({ user, navigate, onLogout }: Props) {
  const [resources, setResources] = useState<WorkspaceResource[]>([]);
  const [selected, setSelected] = useState<WorkspaceResource>();
  const [error, setError] = useState("");
  const load = () => api<WorkspaceResource[]>("/api/resources").then(setResources).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, []);
  const orphans = resources.filter((resource) => !resource.project_id).length;

  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><div className="user-menu"><span className="avatar">{user.name[0].toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.email}</small></div><button className="icon-button" title="Organización" onClick={() => navigate("/organization")}><Users size={17} /></button><button className="icon-button" title="Cerrar sesión" onClick={onLogout}><LogOut size={17} /></button></div></header>
    <main className="projects-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">ALMACENAMIENTO DEL WORKSPACE</span><h1>Imágenes</h1><p>{resources.length} en total · {orphans} sin proyecto</p></div></div>
      <div className="resource-notice"><ShieldAlert size={18} /><p>Eliminar un proyecto conserva sus imágenes aquí. Solo puedes borrar imágenes que no pertenezcan a ningún proyecto.</p></div>
      {error && <div className="error-message">{error}</div>}
      {resources.length ? <div className="resource-grid">{resources.map((resource) => <article className="resource-card" key={resource.id}>
        <div className="resource-image"><img src={resource.image_url} alt={resource.name} loading="lazy" /></div>
        <div className="resource-info"><div><strong title={resource.name}>{resource.name}</strong><small>{new Date(resource.created_at).toLocaleDateString("es")}</small></div>{!resource.project_id && <button className="icon-button resource-delete" aria-label={`Eliminar ${resource.name}`} onClick={() => setSelected(resource)}><Trash2 size={17} /></button>}</div>
        <span className={`resource-status ${resource.project_id ? "used" : "orphan"}`}>{resource.project_name || "Sin proyecto"}</span>
      </article>)}</div> : <div className="empty-projects"><Images size={34} /><h2>No hay imágenes</h2><p>Las imágenes subidas a tus proyectos aparecerán aquí.</p></div>}
    </main>
    {selected && <DeleteResource resource={selected} onClose={() => setSelected(undefined)} onDeleted={async () => { setSelected(undefined); await load(); }} />}
  </div>;
}

function DeleteResource({ resource, onClose, onDeleted }: { resource: WorkspaceResource; onClose: () => void; onDeleted: () => Promise<void> }) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (confirmation !== "delete") return;
    setBusy(true);
    try { await api(`/api/resources/${resource.id}`, { method: "DELETE" }); await onDeleted(); }
    catch (reason) { setError((reason as Error).message); setBusy(false); }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><form className="modal delete-resource-modal" onSubmit={submit}><span className="danger-icon"><Trash2 size={22} /></span><h2>Eliminar imagen permanentemente</h2><p>Se eliminarán <strong>{resource.name}</strong> y su archivo de almacenamiento. Esta acción no se puede deshacer.</p><label>Escribe <code>delete</code> para confirmar<input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" required /></label>{error && <div className="error-message">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="danger-button" disabled={busy || confirmation !== "delete"}>{busy ? "Eliminando…" : "Eliminar imagen"}</button></div></form></div>;
}
