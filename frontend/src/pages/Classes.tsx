import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { Bot, FolderKanban, GitMerge, History, Network, Plus, RotateCcw, Tags, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { LabelClass, ProjectDetail } from "../types";
import { skeletonFor, skeletonPositionsFor } from "../types";
import { ProjectLayout } from "../components/Layout";

interface Row { id?: number; name: string; color: string; keypoints: string; skeleton: number[][]; skeletonPositions: number[][]; keypointColors: (string | null)[]; count: number }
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
  const [skeletonIndex, setSkeletonIndex] = useState<number>();
  const [skeletonStart, setSkeletonStart] = useState<number>();
  const skeletonDrag = useRef<{ index: number; moved: boolean } | undefined>(undefined);
  const load = () => api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => {
    setProject(data);
    setRows(data.classes.map((item: LabelClass) => ({ ...item, keypoints: (item.keypoints || []).join(", "), skeleton: skeletonFor(item), skeletonPositions: skeletonPositionsFor(item), keypointColors: (item.keypoints || []).map((_, index) => item.keypoint_colors?.[index] ?? null), count: data.class_counts[item.id] || 0 })));
  }).catch((reason) => setError(reason.message));
  useEffect(() => { void load(); }, [projectId]);

  const update = (index: number, patch: Partial<Row>) => setRows((items) => items?.map((item, i) => i === index ? { ...item, ...patch } : item));
  const updateKeypoints = (index: number, value: string) => {
    const row = rows?.[index];
    if (!row) return;
    const oldNames = row.keypoints.split(",").map((item) => item.trim());
    const names = value.split(",").map((item) => item.trim());
    const skeleton = row.skeleton.map(([from, to]) => [names.indexOf(oldNames[from - 1]) + 1, names.indexOf(oldNames[to - 1]) + 1]).filter(([from, to]) => from > 0 && to > 0 && from !== to);
    const skeletonPositions = names.map((name, index) => row.skeletonPositions[oldNames.indexOf(name)] || [50 + 40 * Math.cos(index * 2 * Math.PI / names.length - Math.PI / 2), 50 + 40 * Math.sin(index * 2 * Math.PI / names.length - Math.PI / 2)]);
    // Al renombrar sin cambiar la cantidad, cada nodo conserva su color por posición; al reordenar, añadir o quitar, por nombre.
    const renamed = names.length === oldNames.length && !oldNames.every((name) => names.includes(name));
    const keypointColors = names.map((name, position) => row.keypointColors[renamed ? position : oldNames.indexOf(name)] ?? null);
    update(index, { keypoints: value, skeleton, skeletonPositions, keypointColors });
  };
  const add = () => setRows((items) => {
    if (!items) return items;
    const keypoints = items[0]?.keypoints || "lt, rt, rb, lb";
    return [...items, { name: "", color: PALETTE[items.length % PALETTE.length], keypoints, skeleton: items[0]?.skeleton.map((edge) => [...edge]) || [[1, 2], [2, 3], [3, 4]], skeletonPositions: items[0]?.skeletonPositions.map((position) => [...position]) || [[50, 10], [90, 50], [50, 90], [10, 50]], keypointColors: items[0] ? [...items[0].keypointColors] : [null, null, null, null], count: 0 }];
  });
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
          classes: keptRows.map(({ id, name, color, keypoints, skeleton, skeletonPositions, keypointColors }) => ({ id, name, color, keypoints: project?.project_type_id === 3 ? keypoints.split(",").map((item) => item.trim()).filter(Boolean) : undefined, skeleton: project?.project_type_id === 3 ? skeleton : undefined, skeleton_positions: project?.project_type_id === 3 ? skeletonPositions : undefined, keypoint_colors: project?.project_type_id === 3 ? keypointColors : undefined })),
          merges: source && action?.mode === "merge" ? { [source.id!]: targetId } : {},
          delete_annotations: source && action?.mode === "delete" ? [source.id] : [],
        }),
      });
      setRemoval(undefined);
      await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  const startSkeletonDrag = (event: PointerEvent<HTMLButtonElement>, index: number) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    skeletonDrag.current = { index, moved: false };
  };
  const moveSkeletonNode = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = skeletonDrag.current;
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!drag || !bounds || skeletonIndex === undefined || !rows) return;
    drag.moved = true;
    const position = [Math.max(8, Math.min(92, (event.clientX - bounds.left) / bounds.width * 100)), Math.max(8, Math.min(92, (event.clientY - bounds.top) / bounds.height * 100))];
    update(skeletonIndex, { skeletonPositions: rows[skeletonIndex].skeletonPositions.map((item, index) => index === drag.index ? position : item) });
  };
  const endSkeletonDrag = () => {
    const drag = skeletonDrag.current;
    skeletonDrag.current = undefined;
    if (drag && !drag.moved) toggleSkeletonEdge(drag.index + 1);
  };
  const setKeypointColor = (position: number, color: string | null) => {
    if (skeletonIndex === undefined || !rows) return;
    update(skeletonIndex, { keypointColors: rows[skeletonIndex].keypointColors.map((item, index) => index === position ? color : item) });
  };
  const toggleSkeletonEdge = (target: number) => {
    if (skeletonIndex === undefined || !rows) return;
    if (skeletonStart === undefined) { setSkeletonStart(target); return; }
    if (skeletonStart === target) { setSkeletonStart(undefined); return; }
    const skeleton = rows[skeletonIndex].skeleton;
    const existing = skeleton.findIndex(([from, to]) => from === skeletonStart && to === target || from === target && to === skeletonStart);
    update(skeletonIndex, { skeleton: existing < 0 ? [...skeleton, [skeletonStart, target]] : skeleton.filter((_, index) => index !== existing) });
    setSkeletonStart(undefined);
  };

  const source = removal ? rows?.[removal.index] : undefined;
  const targets = rows?.filter((item) => item.id !== undefined && item.id !== source?.id) || [];
  const isKeypoints = project?.project_type_id === 3;
  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Classes</h1></div><button className="primary" disabled={busy || !rows || !rows.length || rows.some((row) => !row.name.trim() || (isKeypoints && !row.keypoints.trim()))} onClick={() => void save()}>{busy && !removal ? "Guardando…" : "Guardar clases"}</button></header>
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button><button className="active"><Tags size={16} /> Clases</button><button onClick={() => navigate(`/projects/${projectId}/versions`)}><History size={16} /> Versiones</button><button onClick={() => navigate(`/projects/${projectId}/models`)}><Bot size={16} /> Modelos</button></div>
    <div className="classes-content">
      {error && !removal && <div className="error-message board-error">{error}</div>}
      <p className="classes-note">Renombra, recolorea, fusiona o elimina clases. {isKeypoints && "Edita sus keypoints y abre Esqueleto para elegir las conexiones y el color de cada punto. En clases con anotaciones solo puedes renombrarlos o reordenarlos. "}Las versiones ya creadas conservan sus clases y anotaciones originales.</p>
      <div className={`classes-table${isKeypoints ? " keypoint-classes" : ""}`}>
        <div className="classes-head"><span>Color</span><span>Nombre</span>{isKeypoints && <span>Keypoints</span>}<span>Anotaciones</span><span /><span /></div>
        {(rows || []).map((row, index) => <div className="classes-row" key={row.id ?? `new-${index}`}>
          <input type="color" value={row.color} aria-label="Color de la clase" onChange={(event) => update(index, { color: event.target.value })} />
          <input value={row.name} placeholder="Nombre de la clase" maxLength={50} onChange={(event) => update(index, { name: event.target.value })} />
          {isKeypoints && <div className="keypoint-template"><input value={row.keypoints} aria-label={`Keypoints de ${row.name || "clase"}`} placeholder="lt, rt, rb, lb" onChange={(event) => updateKeypoints(index, event.target.value)} /><button type="button" className="secondary" onClick={() => { setSkeletonIndex(skeletonIndex === index ? undefined : index); setSkeletonStart(undefined); }}><Network size={14} /> Esqueleto</button></div>}
          <span className="count-badge">{row.count}</span>
          <button type="button" className="icon-button" aria-label={`Fusionar ${row.name || "clase"}`} title="Fusionar con otra clase" disabled={busy || row.id === undefined || targets.length === 0} onClick={() => openRemoval(index, "merge")}><GitMerge size={15} /></button>
          <button type="button" className="icon-button" aria-label={`Eliminar ${row.name || "clase"}`} title="Eliminar clase" disabled={busy || (rows?.length === 1 && row.id !== undefined)} onClick={() => openRemoval(index, "delete")}><Trash2 size={15} /></button>
        </div>)}
        <button type="button" className="secondary classes-add" disabled={!rows} onClick={add}><Plus size={15} /> Añadir clase</button>
      </div>
      {isKeypoints && skeletonIndex !== undefined && rows?.[skeletonIndex] && <section className="skeleton-panel">
        <div className="panel-heading"><span>Esqueleto de {rows[skeletonIndex].name || "clase"}</span><button type="button" className="icon-button" aria-label="Cerrar esqueleto" onClick={() => { setSkeletonIndex(undefined); setSkeletonStart(undefined); }}><X size={16} /></button></div>
        <p className="skeleton-help">Arrastra los nodos para acomodar el grafo. Pulsa dos nodos para conectarlos o desconectarlos, o pulsa una línea para quitarla. Los nodos sin color propio usan el de la clase.</p>
        <div className="skeleton-graph">
          <svg viewBox="0 0 100 100" aria-hidden="true">{rows[skeletonIndex].skeleton.map(([from, to]) => {
            const start = rows[skeletonIndex].skeletonPositions[from - 1];
            const end = rows[skeletonIndex].skeletonPositions[to - 1];
            return start && end && <g key={`${from}-${to}`}><line x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]} /><line className="skeleton-graph-hit" x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]} onClick={() => update(skeletonIndex, { skeleton: rows[skeletonIndex].skeleton.filter((edge) => edge[0] !== from || edge[1] !== to) })} /></g>;
          })}</svg>
          {rows[skeletonIndex].keypoints.split(",").map((item) => item.trim()).filter(Boolean).map((name, index) => <button type="button" key={index} className={`skeleton-node${skeletonStart === index + 1 ? " selected" : ""}`} style={{ left: `${rows[skeletonIndex].skeletonPositions[index]?.[0] ?? 50}%`, top: `${rows[skeletonIndex].skeletonPositions[index]?.[1] ?? 50}%`, borderColor: rows[skeletonIndex].keypointColors[index] || rows[skeletonIndex].color }} aria-pressed={skeletonStart === index + 1} title={`${index + 1}. ${name}`} onPointerDown={(event) => startSkeletonDrag(event, index)} onPointerMove={moveSkeletonNode} onPointerUp={endSkeletonDrag} onPointerCancel={() => { skeletonDrag.current = undefined; }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleSkeletonEdge(index + 1); } }}><span>{index + 1}</span><small>{name}</small></button>)}
        </div>
        <div className="keypoint-colors">{rows[skeletonIndex].keypoints.split(",").map((item) => item.trim()).filter(Boolean).map((name, index) => {
          const color = rows[skeletonIndex].keypointColors[index];
          return <div key={index}>
            <input type="color" value={color || rows[skeletonIndex].color} aria-label={`Color de ${name}`} onChange={(event) => setKeypointColor(index, event.target.value)} />
            <span title={name}>{index + 1}. {name}</span>
            {color && <button type="button" className="icon-button" aria-label={`Usar el color de la clase en ${name}`} title="Usar el color de la clase" onClick={() => setKeypointColor(index, null)}><RotateCcw size={13} /></button>}
          </div>;
        })}</div>
        <button type="button" className="secondary" onClick={() => { update(skeletonIndex, { skeleton: rows[skeletonIndex].keypoints.split(",").map((item) => item.trim()).filter(Boolean).slice(1).map((_, index) => [index + 1, index + 2]) }); setSkeletonStart(undefined); }}>Restaurar cadena</button>
      </section>}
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
