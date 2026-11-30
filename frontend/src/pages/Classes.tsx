import { useEffect, useState } from "react";
import { FolderKanban, History, Plus, Tags, Trash2 } from "lucide-react";
import { api } from "../api";
import type { LabelClass, ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";

interface Row { id?: number; name: string; color: string; count: number }
interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const PALETTE = ["#a78bfa", "#38bdf8", "#fb7185", "#fbbf24", "#34d399", "#f97316"];

export default function Classes({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [rows, setRows] = useState<Row[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => {
    setProject(data);
    setRows(data.classes.map((item: LabelClass) => ({ ...item, count: data.class_counts[item.id] || 0 })));
  }).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [projectId]);

  const update = (index: number, patch: Partial<Row>) => setRows((items) => items?.map((item, i) => i === index ? { ...item, ...patch } : item));
  const add = () => setRows((items) => items && [...items, { name: "", color: PALETTE[items.length % PALETTE.length], count: 0 }]);
  const remove = (index: number) => setRows((items) => items?.filter((_, i) => i !== index));
  const save = async () => {
    if (!rows) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${projectId}/classes`, { method: "PATCH", body: JSON.stringify({ classes: rows.map(({ id, name, color }) => ({ id, name, color })) }) });
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Classes</h1></div><button className="primary" disabled={busy || !rows || !rows.length || rows.some((row) => !row.name.trim())} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar clases"}</button></header>
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button><button className="active"><Tags size={16} /> Clases</button><button onClick={() => navigate(`/projects/${projectId}/versions`)}><History size={16} /> Versiones</button></div>
    <div className="classes-content">
    {error && <div className="error-message board-error">{error}</div>}
    <p className="classes-note">Renombra o cambia el color sin afectar las anotaciones. Solo se pueden eliminar clases sin uso.</p>
    <div className="classes-table">
      <div className="classes-head"><span>Color</span><span>Nombre</span><span>Anotaciones</span><span /></div>
      {(rows || []).map((row, index) => <div className="classes-row" key={row.id ?? `new-${index}`}>
        <input type="color" value={row.color} aria-label="Color de la clase" onChange={(event) => update(index, { color: event.target.value })} />
        <input value={row.name} placeholder="Nombre de la clase" maxLength={50} onChange={(event) => update(index, { name: event.target.value })} />
        <span className="count-badge">{row.count}</span>
        <button type="button" className="icon-button" aria-label={`Eliminar ${row.name || "clase"}`} disabled={row.count > 0} title={row.count > 0 ? "No se puede eliminar una clase con anotaciones" : "Eliminar clase"} onClick={() => remove(index)}><Trash2 size={15} /></button>
      </div>)}
      <button type="button" className="secondary classes-add" disabled={!rows || rows.length >= 30} onClick={add}><Plus size={15} /> Añadir clase</button>
    </div>
    </div>
  </ProjectLayout>;
}
