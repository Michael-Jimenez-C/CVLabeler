import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FolderPlus, Image, Images, ListTodo, MoreVertical, Plus, Search, Trash2, ChevronsUpDown, Check, Square, Tags, Crosshair, FileText, Brush, Layers, Combine, Copy, CloudDownload, ListChecks, MessageCircleQuestion } from "lucide-react";
import QuestionList, { isQuestionReady, toQuestion, type QuestionRow } from "../components/QuestionList";
import { api, backUrl, retryViaBackend } from "../api";
import { isClassless, isOperationActive } from "../types";
import type { Project, ProjectOperation, ProjectTypeId, User, Workspace } from "../types";
import { AccountMenu, Brand } from "../components/Layout";
import ConfirmModal from "../components/ConfirmModal";
import CopyLabelsModal from "../components/CopyLabelsModal";
import ProjectMergeModal from "../components/ProjectMergeModal";

interface Props {
  user: User;
  navigate: (path: string) => void;
  onLogout: () => void;
}

export default function Projects({ user, navigate, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [menuProject, setMenuProject] = useState<number>();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");

  const load = () => api<Project[]>("/api/projects").then(setProjects).catch((reason) => setError(reason.message)).finally(() => setLoading(false));
  useEffect(() => { if (user.workspace_id) void load(); }, []);
  useEffect(() => { api<Workspace[]>("/api/workspaces").then(setWorkspaces).catch(() => undefined); }, []);
  useEffect(() => {
    const close = () => { setMenuProject(undefined); setSwitcherOpen(false); };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);
  const [operations, setOperations] = useState<ProjectOperation[]>([]);
  const [operationsTick, setOperationsTick] = useState(0);
  const activeIds = useRef<string[]>([]);
  useEffect(() => {
    if (!user.workspace_id) return;
    let active = true;
    let timer: number | undefined;
    const refresh = () => {
      api<ProjectOperation[]>("/api/project-operations").then((items) => {
        if (!active) return;
        setOperations(items);
        const pending = items.filter(isOperationActive).map((item) => item.id);
        // Al terminar una cambian los proyectos: aparecen imágenes o desaparecen los de origen.
        if (activeIds.current.some((id) => !pending.includes(id))) void load();
        const failed = items.find((item) => item.status === "failed" && activeIds.current.includes(item.id));
        if (failed) setError(`${failed.kind === "merge" ? "La fusión" : "La copia de etiquetas"} en «${failed.target_name}» falló: ${failed.error}`);
        activeIds.current = pending;
      }).catch(() => undefined).finally(() => { if (active && activeIds.current.length) timer = window.setTimeout(refresh, 3000); });
    };
    refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [operationsTick]);
  const activeOperations = operations.filter(isOperationActive).length;
  const merging = new Set(operations.filter((item) => item.kind === "merge" && isOperationActive(item)).flatMap((item) => [item.target_project_id, ...item.source_project_ids]));
  const filtered = projects.filter((project) => project.name.toLowerCase().includes(query.toLowerCase()));
  const [deleteProject, setDeleteProject] = useState<Project>();
  const [deleting, setDeleting] = useState(false);
  const [mergeProject, setMergeProject] = useState<Project>();
  const [copyProject, setCopyProject] = useState<Project>();
  const remove = async () => {
    if (!deleteProject) return;
    setDeleting(true);
    try {
      await api(`/api/projects/${deleteProject.id}`, { method: "DELETE" });
      setProjects((items) => items.filter((item) => item.id !== deleteProject.id));
      setDeleteProject(undefined);
    } catch (reason) { setError((reason as Error).message); }
    finally { setDeleting(false); }
  };

  const switchWorkspace = async (workspaceId: string) => {
    setSwitcherOpen(false);
    if (workspaceId === user.workspace_id) return;
    try {
      await api("/api/workspaces/switch", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId }) });
      window.location.assign("/");
    } catch (reason) { setError((reason as Error).message); }
  };

  const currentWorkspace = workspaces.find((workspace) => workspace.id === user.workspace_id);
  const isAdmin = currentWorkspace?.role === "admin";

  const createWorkspace = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      await api<Workspace>("/api/workspaces", { method: "POST", body: JSON.stringify({ name }) });
      window.location.assign("/");
    } catch (reason) { setError((reason as Error).message); }
  };

  return (
    <div className="projects-page">
      <header className="projects-topbar">
        <div className="topbar-left"><Brand />
        {currentWorkspace && <div className="workspace-switch-wrap">
          <button className="workspace-switch" aria-expanded={switcherOpen} onClick={(event) => { event.stopPropagation(); setSwitcherOpen(!switcherOpen); setCreating(false); }}>
            <span className="avatar">{currentWorkspace.name[0].toUpperCase()}</span>
            <span className="workspace-switch-name"><strong>{currentWorkspace.name}</strong><small>{currentWorkspace.role === "admin" ? "Admin" : "Miembro"}</small></span>
            <ChevronsUpDown size={15} />
          </button>
          {switcherOpen && <div className="workspace-menu" onClick={(event) => event.stopPropagation()}>
            <span className="nav-label">WORKSPACES · {workspaces.length}</span>
            {workspaces.map((workspace) => <button key={workspace.id} className={workspace.id === user.workspace_id ? "active" : ""} onClick={() => void switchWorkspace(workspace.id)}>
              <span className="avatar">{workspace.name[0].toUpperCase()}</span>
              <span className="workspace-switch-name"><strong>{workspace.name}</strong><small>{workspace.role === "admin" ? "Admin" : "Miembro"}</small></span>
              {workspace.id === user.workspace_id && <Check size={15} />}
            </button>)}
            {creating ? <form className="workspace-create" onSubmit={(event) => { event.preventDefault(); void createWorkspace(); }}>
              <input autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Nombre del workspace" maxLength={100} />
              <button className="primary" disabled={!newName.trim()}>Crear</button>
            </form> : <button className="workspace-new" onClick={() => setCreating(true)}><Plus size={15} /> Crear workspace</button>}
          </div>}
        </div>}
        </div>
        <AccountMenu user={user} navigate={navigate} onLogout={onLogout} />
      </header>
      <main className="projects-content">
        <div className="page-heading"><div><span className="eyebrow">WORKSPACE</span><h1>{currentWorkspace?.name || (user.workspace_id ? "Workspace" : "Crea tu workspace")}</h1><p>Todos los miembros pueden ver los proyectos del workspace.</p></div>{user.workspace_id && <div className="page-heading-actions"><button className="secondary" onClick={() => navigate("/resources")}><Images size={17} /> Recursos del espacio</button><button className="secondary" onClick={() => navigate("/processes")}><ListTodo size={17} /> Procesos{activeOperations > 0 && <span className="request-status running">{activeOperations} en curso</span>}</button>{isAdmin && <button className="secondary" onClick={() => navigate("/import/roboflow")}><CloudDownload size={17} /> Importar</button>}{isAdmin && <button className="primary" onClick={() => setShowCreate(true)}><Plus size={18} /> Nuevo proyecto</button>}</div>}</div>
        {error && <div className="error-message">{error}</div>}
        {!user.workspace_id ? <div className="empty-projects workspace-empty"><FolderPlus size={34} /><h2>Empieza con un workspace</h2><p>Tu cuenta se conserva. Crea un espacio para organizar proyectos y equipo.</p><form className="workspace-bootstrap" onSubmit={(event) => { event.preventDefault(); void createWorkspace(); }}><input autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Nombre del workspace" maxLength={100} required /><button className="primary" disabled={!newName.trim()}>Crear workspace</button></form></div> : <>
          <div className="project-toolbar"><div className="search-field"><Search size={18} /><input placeholder="Buscar proyectos…" value={query} onChange={(event) => setQuery(event.target.value)} /></div><span>{loading ? "Cargando…" : `${projects.length} ${projects.length === 1 ? "proyecto" : "proyectos"}`}</span></div>
          <div className="project-grid" aria-busy={loading}>
            {filtered.map((project) => <ProjectCard key={project.id} project={project} merging={merging.has(project.id)} menuOpen={menuProject === project.id} onMenu={() => setMenuProject(menuProject === project.id ? undefined : project.id)} onOpen={() => navigate(`/projects/${project.id}`)} onDelete={isAdmin ? () => { setMenuProject(undefined); setDeleteProject(project); } : undefined} onMerge={isAdmin ? () => { setMenuProject(undefined); setMergeProject(project); } : undefined} onCopy={isAdmin && !isClassless(project.project_type_id) ? () => { setMenuProject(undefined); setCopyProject(project); } : undefined} />)}
            {loading ? Array.from({ length: 6 }, (_, index) => <div className="project-card placeholder" key={index} />) : !filtered.length && <div className="empty-projects"><FolderPlus size={34} /><h2>{query ? "Sin resultados" : isAdmin ? "Crea tu primer proyecto" : "Aún no hay proyectos"}</h2><p>{query ? "Prueba con otro nombre." : isAdmin ? "Define las clases y empieza a etiquetar." : "Un admin puede crear el primer proyecto."}</p>{!query && isAdmin && <button className="secondary" onClick={() => setShowCreate(true)}>Crear proyecto</button>}</div>}
          </div>
        </>}
      </main>
      {showCreate && <CreateProject onClose={() => setShowCreate(false)} onCreated={(project) => navigate(`/projects/${project.id}`)} />}
      {mergeProject && <ProjectMergeModal project={mergeProject} projects={projects} onClose={() => setMergeProject(undefined)} onDone={() => { setMergeProject(undefined); setOperationsTick((value) => value + 1); }} />}
      {copyProject && <CopyLabelsModal project={copyProject} projects={projects} onClose={() => setCopyProject(undefined)} onDone={() => { setCopyProject(undefined); setOperationsTick((value) => value + 1); }} />}
      {deleteProject && <ConfirmModal title={`Eliminar “${deleteProject.name}”`} message="Se eliminarán sus jobs, tareas, anotaciones, modelos y versiones del dataset. Las imágenes se conservarán en el workspace. Esta acción no se puede deshacer." busy={deleting} onConfirm={() => void remove()} onClose={() => setDeleteProject(undefined)} />}
    </div>
  );
}

function ProjectCard({ project, merging, menuOpen, onMenu, onOpen, onDelete, onMerge, onCopy }: { project: Project; merging: boolean; menuOpen: boolean; onMenu: () => void; onOpen: () => void; onDelete?: () => void; onMerge?: () => void; onCopy?: () => void }) {
  return <article className="project-card">
    {merging && <span className="request-status running">Fusionando…</span>}
    <button className="project-card-open" onClick={onOpen}>
      <div className="project-card-image">{project.thumbnail_task_id ? <img src={backUrl(`/api/tasks/${project.thumbnail_task_id}/image?thumb=true`)} alt="" onError={retryViaBackend} /> : <Image size={34} />}</div>
      <div className="project-card-body"><span className="project-type">{project.project_type}</span><h2>{project.name}</h2><p>{project.image_count} imágenes · {project.annotated_count} etiquetadas</p><div className="class-dots">{project.classes.slice(0, 4).map((item) => <i key={item.id} style={{ background: item.color }} />)}</div></div>
    </button>
    {onDelete && !merging && <div className="project-menu-wrap"><button className="job-menu-button" aria-label={`Opciones de ${project.name}`} aria-expanded={menuOpen} onClick={(event) => { event.stopPropagation(); onMenu(); }}><MoreVertical size={18} /></button>{menuOpen && <div className="context-menu" onClick={(event) => event.stopPropagation()}>{onMerge && <button onClick={onMerge}><Combine size={15} /> Fusionar proyectos…</button>}{onCopy && <button onClick={onCopy}><Copy size={15} /> Copiar etiquetas…</button>}<button className="danger" onClick={onDelete}><Trash2 size={15} /> Eliminar proyecto</button></div>}</div>}
  </article>;
}

const PROJECT_TYPES: { id: ProjectTypeId; name: string; description: string; icon: typeof Square }[] = [
  { id: 1, name: "Bounding boxes", description: "Cajas, polígonos y máscaras", icon: Square },
  { id: 2, name: "Clasificación", description: "Una clase por imagen", icon: Tags },
  { id: 7, name: "Clasificación multietiqueta", description: "Varias clases por imagen", icon: ListChecks },
  { id: 3, name: "Keypoints", description: "Cajas con puntos clave", icon: Crosshair },
  { id: 4, name: "Captioning", description: "Descripción de la imagen o el video", icon: FileText },
  { id: 8, name: "Preguntas y respuestas", description: "Preguntas sobre la imagen", icon: MessageCircleQuestion },
  { id: 5, name: "Instance segmentation", description: "Una máscara por objeto", icon: Brush },
  { id: 6, name: "Semantic segmentation", description: "Una clase por píxel", icon: Layers },
];

function CreateProject({ onClose, onCreated }: { onClose: () => void; onCreated: (project: Project) => void }) {
  const [name, setName] = useState("");
  const [projectType, setProjectType] = useState<ProjectTypeId>(1);
  const [classes, setClasses] = useState("");
  const [keypoints, setKeypoints] = useState("lt, rt, rb, lb");
  const [questions, setQuestions] = useState<QuestionRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const project = await api<Project>("/api/projects", { method: "POST", body: JSON.stringify({
        name,
        project_type: projectType,
        classes: isClassless(projectType) ? [] : classes.split(",").map((item) => item.trim()).filter(Boolean),
        keypoints: projectType === 3 ? keypoints.split(",").map((item) => item.trim()).filter(Boolean) : undefined,
        questions: projectType === 8 ? questions.map(toQuestion) : undefined,
      }) });
      onCreated(project);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><form className="modal create-project-modal" onSubmit={submit}><span className="eyebrow">NUEVO PROYECTO</span><h2>¿Qué quieres etiquetar?</h2><p>Elige el tipo de anotación. No podrás cambiarlo después.</p><div className="project-type-options">{PROJECT_TYPES.map(({ id, name: typeName, description, icon: Icon }) => <button type="button" key={id} className={projectType === id ? "selected" : ""} aria-pressed={projectType === id} onClick={() => setProjectType(id)}><Icon size={20} /><span><strong>{typeName}</strong><small>{description}</small></span></button>)}</div><label>Nombre del proyecto<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ej. Control de calidad" required maxLength={100} /></label>{projectType === 8 && <div className="create-project-questions"><strong>Preguntas para todas las imágenes (opcional)</strong><QuestionList rows={questions} disabled={busy} onChange={setQuestions} /><small>Podrás cambiarlas después. En cada imagen también puedes añadir preguntas propias.</small></div>}{!isClassless(projectType) && <label>Clases<input value={classes} onChange={(event) => setClasses(event.target.value)} placeholder="Grieta, Corrosión, Deformación" required /><small>Separa las clases con comas.</small></label>}{projectType === 3 && <label>Plantilla inicial de keypoints<input value={keypoints} onChange={(event) => setKeypoints(event.target.value)} placeholder="lt, rt, rb, lb" required /><small>Se aplicará a todas las clases iniciales. Podrás editarla por clase.</small></label>}{error && <div className="error-message">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={busy || (projectType === 8 && !questions.every(isQuestionReady))}>{busy ? "Creando…" : "Crear proyecto"}</button></div></form></div>;
}
