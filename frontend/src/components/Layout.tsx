import type { ReactNode } from "react";
import { Boxes, ChevronLeft, FolderKanban, Images } from "lucide-react";
import type { Project } from "../types";

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark"><Boxes size={20} /></span>
      <span>CVLabeler</span>
    </div>
  );
}

export function ProjectSidebar({ project, onProjects }: { project?: Project; onProjects: () => void }) {
  return (
    <aside className="project-sidebar">
      <button className="back-link" onClick={onProjects}><ChevronLeft size={16} /> Proyectos</button>
      <div className="project-identity">
        <div className="project-cover">
          {project?.thumbnail_task_id ? <img src={`/api/tasks/${project.thumbnail_task_id}/image`} alt="" /> : <Images size={28} />}
        </div>
        <div><small>{project?.project_type || "Proyecto"}</small><strong>{project?.name || "Cargando…"}</strong></div>
      </div>
      <nav className="side-nav">
        <span className="nav-label">DATOS</span>
        <button className="active"><FolderKanban size={17} /> Annotate <span className="nav-count">{project?.image_count || 0}</span></button>
      </nav>
    </aside>
  );
}

export function ProjectLayout({ children, project, onProjects }: { children: ReactNode; project?: Project; onProjects: () => void }) {
  return <div className="app-shell"><ProjectSidebar project={project} onProjects={onProjects} /><main className="workspace">{children}</main></div>;
}
