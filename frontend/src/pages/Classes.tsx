import { useEffect, useState } from "react";
import { FolderKanban, GitMerge, History, Plus, Tags, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { LabelClass, ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";

interface Row { id?: number; name: string; color: string; keypoints: string; count: number }
interface Removal { index: number; mode: "delete" | "merge" }
interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const PALETTE = ["#a78bfa", "#38bdf8", "#fb7185", "#fbbf24", "#34d399", "#f97316"];

export default function Classes({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [rows, setRows] = useState<Row[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removal, setRemoval] = useState<Removal>();
  const [targetId, setTargetId] = useState<number>();
  const load = () => api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => {
    setProject(data);
    setRows(data.classes.map((item: LabelClass) => ({ ...item, keypoints: (item.keypoints || []).join(", "), count: data.class_counts[item.id] || 0 })));
  }).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [projectId]);

  const update = (index: number, patch: Partial<Row>) => setRows((items) => items?.map((item, i) => i === index ? { ...item, ...patch } : item));
  const add = () => setRows((items) => items && [...items, { name: "", color: PALETTE[items.length % PALETTE.length], keypoints: items[0]?.keypoints || "lt, rt, rb, lb", count: 0 }]);
  const openRemoval = (index: number, mode: Removal["mode"]) => {
    const row = rows?.[index];
    if (!row) return;
    if (row.id === undefined) { setRows(rows.filter((_, i) => i !== index)); return; }
    setError("");
    setRemoval({ index, mode });
    setTargetId(rows.find((item, i) => i !== index && item.id !== undefined)?.id);
  };
  const save = async (action?: Removal) => {
    if (!rows) return;
    const source = action ? rows[action.index] : undefined;
    if (action && source?.id === undefined) return;
    setBusy(true);
    setError("");
    try {
      const keptRows = source ? rows.filter((_, index) => index !== action?.index) : rows;
      await api(`/api/projects/${projectId}/classes`, {
        method: "PATCH",
        body: JSON.stringify({
          classes: keptRows.map(({ id, name, color, keypoints }) => ({ id, name, color, keypoints: project?.project_type_id === 3 ? keypoints.split(",").map((item) => item.trim()).filter(Boolean) : undefined })),
          merges: source && action?.mode === "merge" ? { [source.id!]: targetId } : {},
          delete_annotations: source && action?.mode === "delete" ? [source.id] : [],
        }),
      });
      setRemoval(undefined);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  const source = removal ? rows?.[removal.index] : undefined;
  const targets = rows?.filter((item) => item.id !== undefined && item.id !== source?.id) || [];
  const isKeypoints = project?.project_type_id === 3;
  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Classes</h1></div><button className="primary" disabled={busy || !rows || !rows.length || rows.some((row) => !row.name.trim() || (isKeypoints && !row.keypoints.trim()))} onClick={() => void save()}>{busy && !removal ? "Guardando…" : "Guardar clases"}</button></header>
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button><button className="active"><Tags size={16} /> Clases</button><button onClick={() => navigate(`/projects/${projectId}/versions`)}><History size={16} /> Versiones</button></div>
    <div className="classes-content">
      {error && !removal && <div className="error-message board-error">{error}</div>}
      <p className="classes-note">Renombra, recolorea, fusiona o elimina clases. {isKeypoints && "Edita sus keypoints separados por comas; se conectan en ese orden. En clases con anotaciones solo puedes renombrarlos o reordenarlos. "}Las versiones ya creadas conservan sus clases y anotaciones originales.</p>
      <div className={`classes-table${isKeypoints ? " keypoint-classes" : ""}`}>
        <div className="classes-head"><span>Color</span><span>Nombre</span>{isKeypoints && <span>Keypoints</span>}<span>Anotaciones</span><span /><span /></div>
        {(rows || []).map((row, index) => <div className="classes-row" key={row.id ?? `new-${index}`}>
          <input type="color" value={row.color} aria-label="Color de la clase" onChange={(event) => update(index, { color: event.target.value })} />
          <input value={row.name} placeholder="Nombre de la clase" maxLength={50} onChange={(event) => update(index, { name: event.target.value })} />
          {isKeypoints && <input value={row.keypoints} aria-label={`Keypoints de ${row.name || "clase"}`} placeholder="lt, rt, rb, lb" onChange={(event) => update(index, { keypoints: event.target.value })} />}
          <span className="count-badge">{row.count}</span>
          <button type="button" className="icon-button" aria-label={`Fusionar ${row.name || "clase"}`} title="Fusionar con otra clase" disabled={busy || row.id === undefined || targets.length === 0} onClick={() => openRemoval(index, "merge")}><GitMerge size={15} /></button>
          <button type="button" className="icon-button" aria-label={`Eliminar ${row.name || "clase"}`} title="Eliminar clase" disabled={busy || (rows?.length === 1 && row.id !== undefined)} onClick={() => openRemoval(index, "delete")}><Trash2 size={15} /></button>
        </div>)}
        <button type="button" className="secondary classes-add" disabled={!rows || rows.length >= 30} onClick={add}><Plus size={15} /> Añadir clase</button>
      </div>
    </div>
    {removal && source && <div className="modal-backdrop"><section className="modal split-modal" role="alertdialog" aria-modal="true" aria-labelledby="class-action-title">
      {!busy && <button className="modal-close icon-button" aria-label="Cerrar" onClick={() => setRemoval(undefined)}><X size={18} /></button>}
      <span className="eyebrow">{source.count} ANOTACIONES</span>
      <h2 id="class-action-title">{removal.mode === "merge" ? `Fusionar ${source.name}` : `Eliminar ${source.name}`}</h2>
      {busy ? <>
        <p>{removal.mode === "merge" ? "Reasignando anotaciones y actualizando las clases…" : "Eliminando la clase y sus anotaciones…"}</p>
        <div className="operation-progress" role="progressbar" aria-label="Actualizando clases"><i /></div>
      </> : <>
        <div className="class-action-options">
          <button type="button" className={removal.mode === "merge" ? "selected" : ""} aria-pressed={removal.mode === "merge"} disabled={!targets.length} onClick={() => setRemoval({ ...removal, mode: "merge" })}><GitMerge size={18} /><span><strong>Fusionar con otra clase</strong><small>Conserva las anotaciones y cambia su clase.</small></span></button>
          <button type="button" className={removal.mode === "delete" ? "selected" : ""} aria-pressed={removal.mode === "delete"} onClick={() => setRemoval({ ...removal, mode: "delete" })}><Trash2 size={18} /><span><strong>Eliminar clase</strong><small>Borra también sus {source.count} anotaciones.</small></span></button>
        </div>
        {removal.mode === "merge" && <label><span>Clase destino</span><select value={targetId} onChange={(event) => setTargetId(Number(event.target.value))}>{targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {removal.mode === "delete" && source.count > 0 && <div className="distribution-note">Las imágenes que queden sin anotaciones volverán al estado pendiente. Esta acción no altera las versiones existentes.</div>}
        {error && <div className="error-message">{error}</div>}
        <div className="modal-actions"><button className="secondary" onClick={() => setRemoval(undefined)}>Cancelar</button><button className={removal.mode === "delete" ? "danger-button" : "primary"} disabled={removal.mode === "merge" && targetId === undefined} onClick={() => void save(removal)}>{removal.mode === "merge" ? "Fusionar" : "Eliminar"}</button></div>
      </>}
    </section></div>}
  </ProjectLayout>;
}
