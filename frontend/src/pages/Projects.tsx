import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowUpRight, FolderPlus, Image, LogOut, Plus, Search } from "lucide-react";
import { api } from "../api";
import type { Project, User } from "../types";
import { Brand } from "../components/Layout";

interface Props {
  user: User;
  navigate: (path: string) => void;
  onLogout: () => void;
}

export default function Projects({ user, navigate, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState("");

  const load = () => api<Project[]>("/api/projects").then(setProjects).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, []);
  const filtered = projects.filter((project) => project.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="projects-page">
      <header className="projects-topbar">
        <Brand />
        <div className="user-menu"><span className="avatar">{user.name[0].toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.email}</small></div><button className="icon-button" title="Cerrar sesión" onClick={onLogout}><LogOut size={17} /></button></div>
      </header>
      <main className="projects-content">
        <div className="page-heading"><div><span className="eyebrow">WORKSPACE</span><h1>Mi espacio</h1><p>Convierte tus imágenes en conocimiento.</p></div><button className="primary" onClick={() => setShowCreate(true)}><Plus size={18} /> Nuevo proyecto</button></div>
        <div className="project-toolbar"><div className="search-field"><Search size={18} /><input placeholder="Buscar proyectos…" value={query} onChange={(event) => setQuery(event.target.value)} /></div><span>{projects.length} {projects.length === 1 ? "proyecto" : "proyectos"}</span></div>
        {error && <div className="error-message">{error}</div>}
        <div className="project-grid">
          {filtered.map((project) => <button className="project-card" key={project.id} onClick={() => navigate(`/projects/${project.id}`)}>
            <div className="project-card-image">{project.thumbnail_task_id ? <img src={`/api/tasks/${project.thumbnail_task_id}/image`} alt="" /> : <Image size={34} />}</div>
            <div className="project-card-body"><span className="project-type">{project.project_type}</span><h2>{project.name}</h2><p>{project.image_count} imágenes · {project.annotated_count} etiquetadas</p><div className="class-dots">{project.classes.slice(0, 4).map((item) => <i key={item.id} style={{ background: item.color }} />)}</div></div>
            <ArrowUpRight className="card-arrow" size={20} />
          </button>)}
          {!filtered.length && <div className="empty-projects"><FolderPlus size={34} /><h2>{query ? "Sin resultados" : "Crea tu primer proyecto"}</h2><p>{query ? "Prueba con otro nombre." : "Define las clases y empieza a etiquetar."}</p>{!query && <button className="secondary" onClick={() => setShowCreate(true)}>Crear proyecto</button>}</div>}
        </div>
      </main>
      {showCreate && <CreateProject onClose={() => setShowCreate(false)} onCreated={(project) => navigate(`/projects/${project.id}`)} />}
    </div>
  );
}

function CreateProject({ onClose, onCreated }: { onClose: () => void; onCreated: (project: Project) => void }) {
  const [name, setName] = useState("");
  const [classes, setClasses] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const project = await api<Project>("/api/projects", { method: "POST", body: JSON.stringify({ name, project_type: 1, classes: classes.split(",").map((item) => item.trim()).filter(Boolean) }) });
      onCreated(project);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><form className="modal" onSubmit={submit}><span className="eyebrow">NUEVO PROYECTO</span><h2>¿Qué quieres detectar?</h2><p>Crea un proyecto de detección con bounding boxes.</p><label>Nombre del proyecto<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ej. Control de calidad" required maxLength={100} /></label><label>Clases<input value={classes} onChange={(event) => setClasses(event.target.value)} placeholder="Grieta, Corrosión, Deformación" required /><small>Separa las clases con comas.</small></label>{error && <div className="error-message">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={busy}>{busy ? "Creando…" : "Crear proyecto"}</button></div></form></div>;
}
