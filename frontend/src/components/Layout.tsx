import type { ReactNode } from "react";
import { Boxes, ChevronLeft, FolderKanban, Images, Upload } from "lucide-react";
import type { Project } from "../types";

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
          {project?.thumbnail_task_id ? <img src={`/api/tasks/${project.thumbnail_task_id}/image`} alt="" /> : <Images size={28} />}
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
