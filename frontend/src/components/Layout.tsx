import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Bot, Boxes, ChevronDown, ChevronLeft, FolderKanban, HeartPulse, History, Images, KeySquare, LogOut, Tags, Upload, UserRound, Users, MessageCircleQuestion } from "lucide-react";
import { backUrl, retryViaBackend } from "../api";
import { isClassless } from "../types";
import type { Project, User } from "../types";

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark"><Boxes size={20} /></span>
      <span>CVLabeler</span>
    </div>
  );
}

export type ProjectSection = "annotate" | "upload";

export function ProjectSidebar({ project, navigate, active }: { project?: Project; navigate: (path: string) => void; active?: ProjectSection }) {
  return (
    <aside className="project-sidebar">
      <button className="back-link" onClick={() => navigate("/")}><ChevronLeft size={16} /> Proyectos</button>
      <div className="project-identity">
        <div className="project-cover">
          {project?.thumbnail_task_id ? <img src={backUrl(`/api/tasks/${project.thumbnail_task_id}/image?thumb=true`)} alt="" onError={retryViaBackend} /> : <Images size={28} />}
        </div>
        <div><small>{project?.project_type || "Proyecto"}</small><strong>{project?.name || "Cargando…"}</strong></div>
      </div>
      <nav className="side-nav">
        <span className="nav-label">DATOS</span>
        <button className={active === "upload" ? "" : "active"} disabled={!project} onClick={() => project && navigate(`/projects/${project.id}`)}><FolderKanban size={17} /> Annotate <span className="nav-count">{project?.image_count || 0}</span></button>
        <button className={active === "upload" ? "active" : ""} disabled={!project} onClick={() => project && navigate(`/projects/${project.id}/upload`)}><Upload size={17} /> Subir datos</button>
      </nav>
    </aside>
  );
}

export function ProjectLayout({ children, project, navigate, active }: { children: ReactNode; project?: Project; navigate: (path: string) => void; active?: ProjectSection }) {
  return <div className="app-shell"><ProjectSidebar project={project} navigate={navigate} active={active} /><main className="workspace">{children}</main></div>;
}

export function ProjectTabs({ project, projectId, navigate, active }: { project?: Project; projectId: number; navigate: (path: string) => void; active: "board" | "dataset" | "health" | "classes" | "questions" | "versions" | "models" }) {
  const tab = (key: typeof active, path: string, content: ReactNode) => <button className={active === key ? "active" : ""} onClick={() => navigate(`/projects/${projectId}${path}`)}>{content}</button>;
  return <div className="board-tabs">
    {tab("board", "", <><FolderKanban size={16} /> Board</>)}
    {tab("dataset", "/dataset", <><Images size={16} /> Dataset</>)}
    {tab("health", "/health", <><HeartPulse size={16} /> Salud</>)}
    {!isClassless(project?.project_type_id) && tab("classes", "/classes", <><Tags size={16} /> Clases</>)}
    {project?.project_type_id === 8 && tab("questions", "/questions", <><MessageCircleQuestion size={16} /> Preguntas</>)}
    {tab("versions", "/versions", <><History size={16} /> Versiones</>)}
    {tab("models", "/models", <><Bot size={16} /> Modelos</>)}
  </div>;
}

export function AccountMenu({ user, navigate, onLogout }: { user: User; navigate: (path: string) => void; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  const go = (path: string) => { setOpen(false); navigate(path); };
  return <div className="account-menu-wrap">
    <button className="user-menu account-menu-trigger" aria-label="Menú de cuenta" aria-expanded={open} onClick={(event) => { event.stopPropagation(); setOpen(!open); }}>
      <span className="avatar">{user.name[0].toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.email}</small></div><ChevronDown size={15} />
    </button>
    {open && <div className="account-dropdown" onClick={(event) => event.stopPropagation()}>
      <button onClick={() => go("/account")}><UserRound size={16} /> Mi cuenta</button>
      <button onClick={() => go("/account/api-keys")}><KeySquare size={16} /> API keys</button>
      {user.workspace_id && <button onClick={() => go("/organization")}><Users size={16} /> Organización</button>}
      <button onClick={() => { setOpen(false); void onLogout(); }}><LogOut size={16} /> Cerrar sesión</button>
    </div>}
  </div>;
}
