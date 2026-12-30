import { useMemo, useState } from "react";
import { Combine, Search, X } from "lucide-react";
import { api } from "../api";
import type { Project, ProjectOperation } from "../types";

interface Props {
  project: Project;
  projects: Project[];
  onClose: () => void;
  onDone: () => void;
}

export default function ProjectMergeModal({ project, projects, onClose, onDone }: Props) {
  const candidates = useMemo(() => projects.filter((item) => item.id !== project.id && item.project_type_id === project.project_type_id), [projects, project]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = candidates.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()));
  const chosen = candidates.filter((item) => selected.has(item.id));
  const targetNames = new Set(project.classes.map((item) => item.name.trim().toLowerCase()));
  const newClasses = [...new Set(chosen.flatMap((item) => item.classes.map((label) => label.name.trim())).filter((name) => !targetNames.has(name.toLowerCase())))];
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const merge = async () => {
    setBusy(true);
    setError("");
    try {
      await api<ProjectOperation>(`/api/projects/${project.id}/merge`, { method: "POST", body: JSON.stringify({ project_ids: chosen.map((item) => item.id) }) });
      onDone();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal merge-modal" role="dialog" aria-modal="true" aria-labelledby="project-merge-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">FUSIONAR · {project.project_type.toUpperCase()}</span><h2 id="project-merge-title">Fusionar en “{project.name}”</h2><p>Los jobs, imágenes, anotaciones, versiones y modelos de los proyectos seleccionados pasan a este proyecto. Las clases se emparejan por nombre y las que no existan se crean. Una imagen presente en varios de ellos queda una sola vez, con las anotaciones de todos. Los proyectos de origen se eliminan al terminar. Se hace en segundo plano y, mientras tanto, estos proyectos no se pueden modificar.</p>
    {candidates.length ? <>
      <div className="merge-search"><Search size={15} /><input autoFocus placeholder="Buscar proyectos…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      <div className="merge-toolbar"><span>{selected.size} seleccionados</span><button onClick={() => setSelected(new Set(candidates.map((item) => item.id)))}>Todos</button><button onClick={() => setSelected(new Set())}>Limpiar</button></div>
      <div className="merge-list">{visible.map((item) => <label className={`merge-option ${selected.has(item.id) ? "selected" : ""}`} key={item.id}><input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(item.id)} /><span className="merge-option-name">{item.name}</span><small>{item.image_count} imágenes · {item.classes.length} clases</small></label>)}{!visible.length && <p className="merge-empty">Ningún proyecto coincide con la búsqueda.</p>}</div>
    </> : <p className="merge-empty">No hay otros proyectos de tipo {project.project_type} en este workspace.</p>}
    <div className="distribution-note"><Combine size={16} /><span>{chosen.length ? `${chosen.reduce((sum, item) => sum + item.image_count, 0)} imágenes de ${chosen.length} ${chosen.length === 1 ? "proyecto" : "proyectos"}.${newClasses.length ? ` Clases nuevas: ${newClasses.join(", ")}.` : ""}` : "Selecciona al menos un proyecto."}</span></div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="danger-button" disabled={busy || !chosen.length} onClick={() => void merge()}>{busy ? "Enviando…" : `Fusionar ${chosen.length || ""} y eliminar origen`}</button></div>
  </section></div>;
}
