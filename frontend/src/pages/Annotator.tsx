import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Maximize, Minus, MousePointer2, Plus, Save, Square, Trash2, Undo2, X } from "lucide-react";
import { api } from "../api";
import type { Annotation, TaskDetail } from "../types";

interface Props { taskId: string; navigate: (path: string) => void }
type Point = { x: number; y: number };
type Corner = "nw" | "ne" | "sw" | "se";
type Edge = "n" | "e" | "s" | "w";
type ResizeHandle = Corner | Edge;
type Interaction =
  | { kind: "draw"; pointerId: number; start: Point }
  | { kind: "move"; pointerId: number; start: Point; box: Annotation }
  | { kind: "resize"; pointerId: number; box: Annotation; handle: ResizeHandle };

const MIN_BOX_SIZE = 0.005;
const HANDLES: ResizeHandle[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"];

export default function Annotator({ taskId, navigate }: Props) {
  const [task, setTask] = useState<TaskDetail>();
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedClass, setSelectedClass] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [labelEditorId, setLabelEditorId] = useState<string>();
  const [tool, setTool] = useState<"draw" | "select">("draw");
  const [selectModifier, setSelectModifier] = useState(false);
  const [draft, setDraft] = useState<Annotation>();
  const [zoom, setZoom] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const interaction = useRef<Interaction | undefined>(undefined);
  const draftRef = useRef<Annotation | undefined>(undefined);
  const canvas = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<TaskDetail>(`/api/tasks/${taskId}`).then((data) => {
      setTask(data);
      setAnnotations(data.annotations);
      setSelectedClass(data.classes[0]?.id || 0);
      setSelectedId(undefined);
      setLabelEditorId(undefined);
      setDirty(false);
    }).catch((reason) => setError(reason.message));
  }, [taskId]);

  const save = useCallback(async () => {
    if (!task) return;
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations, done: true }) });
      setDirty(false);
    } catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }, [annotations, task]);

  const assignClass = useCallback((classId: number) => {
    if (!labelEditorId) return;
    const box = annotations.find((item) => item.id === labelEditorId);
    if (box && box.class_id !== classId) {
      setAnnotations((items) => items.map((item) => item.id === labelEditorId ? { ...item, class_id: classId } : item));
      setDirty(true);
    }
    setSelectedClass(classId);
    setLabelEditorId(undefined);
  }, [annotations, labelEditorId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Control") setSelectModifier(true);
      if (event.key === "Escape") setLabelEditorId(undefined);
      if ((event.ctrlKey || event.metaKey) && event.key === "s") { event.preventDefault(); void save(); }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        setAnnotations((items) => items.filter((item) => item.id !== selectedId));
        setSelectedId(undefined);
        setLabelEditorId(undefined);
        setDirty(true);
      }
      if (event.key === "b") { setTool("draw"); setLabelEditorId(undefined); }
      if (event.key === "v") setTool("select");
      const classIndex = Number(event.key) - 1;
      if (task?.classes[classIndex]) {
        if (labelEditorId) assignClass(task.classes[classIndex].id);
        else {
          setSelectedClass(task.classes[classIndex].id);
          setTool("draw");
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Control") setSelectModifier(false);
    };
    const onBlur = () => setSelectModifier(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [assignClass, labelEditorId, save, selectedId, task]);

  const selectionActive = tool === "select" || selectModifier;
  const pointFromEvent = (event: { clientX: number; clientY: number }): Point => {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    setLabelEditorId(undefined);
    if (selectionActive || event.ctrlKey) {
      setSelectedId(undefined);
      return;
    }
    if (tool !== "draw") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    interaction.current = { kind: "draw", pointerId: event.pointerId, start: point };
    const box = { id: crypto.randomUUID(), class_id: selectedClass, x: point.x, y: point.y, width: 0, height: 0 };
    draftRef.current = box;
    setDraft(box);
  };
  const moveBox = (event: PointerEvent<SVGRectElement>, box: Annotation) => {
    if (event.button !== 0 || (!selectionActive && !event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(box.id);
    setLabelEditorId(box.id);
    interaction.current = { kind: "move", pointerId: event.pointerId, start: pointFromEvent(event), box: { ...box } };
  };
  const resizeBox = (event: PointerEvent<HTMLButtonElement>, box: Annotation, handle: ResizeHandle) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(box.id);
    setLabelEditorId(box.id);
    interaction.current = { kind: "resize", pointerId: event.pointerId, box: { ...box }, handle };
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = pointFromEvent(event);
    if (active.kind === "draw") {
      if (!draftRef.current) return;
      const box = { ...draftRef.current, x: Math.min(active.start.x, point.x), y: Math.min(active.start.y, point.y), width: Math.abs(point.x - active.start.x), height: Math.abs(point.y - active.start.y) };
      draftRef.current = box;
      setDraft(box);
      return;
    }
    if (active.kind === "move") {
      const { box, start } = active;
      const x = Math.max(0, Math.min(1 - box.width, box.x + point.x - start.x));
      const y = Math.max(0, Math.min(1 - box.height, box.y + point.y - start.y));
      setAnnotations((items) => items.map((item) => item.id === box.id ? { ...item, x, y } : item));
    } else {
      const { box, handle } = active;
      let left = box.x;
      let right = box.x + box.width;
      let top = box.y;
      let bottom = box.y + box.height;
      if (handle === "nw" || handle === "sw" || handle === "w") left = Math.max(0, Math.min(point.x, right - MIN_BOX_SIZE));
      else if (handle === "ne" || handle === "se" || handle === "e") right = Math.min(1, Math.max(point.x, left + MIN_BOX_SIZE));
      if (handle === "nw" || handle === "ne" || handle === "n") top = Math.max(0, Math.min(point.y, bottom - MIN_BOX_SIZE));
      else if (handle === "sw" || handle === "se" || handle === "s") bottom = Math.min(1, Math.max(point.y, top + MIN_BOX_SIZE));
      setAnnotations((items) => items.map((item) => item.id === box.id ? { ...item, x: left, y: top, width: right - left, height: bottom - top } : item));
    }
    setDirty(true);
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const box = draftRef.current;
    if (active.kind === "draw" && box && box.width > MIN_BOX_SIZE && box.height > MIN_BOX_SIZE) {
      setAnnotations((items) => [...items, box]);
      setSelectedId(box.id);
      setLabelEditorId(box.id);
      setDirty(true);
    }
    interaction.current = undefined;
    draftRef.current = undefined;
    setDraft(undefined);
  };
  const goToTask = (direction: number) => {
    if (!task) return;
    if (dirty && !window.confirm("Hay cambios sin guardar. ¿Continuar?")) return;
    const index = task.task_ids.indexOf(task.id);
    const next = task.task_ids[index + direction];
    if (next) navigate(`/tasks/${next}`);
  };
  const removeSelected = () => {
    if (!selectedId) return;
    setAnnotations((items) => items.filter((item) => item.id !== selectedId));
    setSelectedId(undefined);
    setLabelEditorId(undefined);
    setDirty(true);
  };
  const classFor = (id: number) => task?.classes.find((item) => item.id === id);
  const currentIndex = task?.task_ids.indexOf(task.id) ?? 0;
  const selectedBox = annotations.find((box) => box.id === selectedId);
  const editorAlignRight = !!selectedBox && selectedBox.x + selectedBox.width > 0.6;
  const editorAlignAbove = !!selectedBox && selectedBox.y + selectedBox.height > 0.7;

  return <div className="annotator">
    <header className="annotator-header"><div className="annotator-file"><button className="icon-button" onClick={() => navigate(`/jobs/${task?.job_id}`)}><ArrowLeft size={19} /></button><div><strong>{task?.name || "Cargando…"}</strong><span>{dirty ? "Cambios sin guardar" : "Todos los cambios guardados"}</span></div></div><div className="task-pagination"><button className="icon-button" disabled={currentIndex <= 0} onClick={() => goToTask(-1)}><ChevronLeft size={18} /></button><span>{currentIndex + 1} / {task?.task_ids.length || 1}</span><button className="icon-button" disabled={!task || currentIndex >= task.task_ids.length - 1} onClick={() => goToTask(1)}><ChevronRight size={18} /></button></div><button className="primary save-button" disabled={saving || !dirty} onClick={() => void save()}>{saving ? "Guardando…" : <><Save size={16} /> Guardar <kbd>Ctrl S</kbd></>}</button></header>
    <aside className="annotation-panel"><div className="panel-heading"><span>Anotaciones</span><span className="count-badge">{annotations.length}</span></div><div className="panel-tabs"><button className="active">Clases</button><button>Capas</button></div><div className="class-list"><span className="eyebrow">CLASE ACTIVA</span>{task?.classes.map((item, index) => <button key={item.id} className={selectedClass === item.id ? "selected" : ""} onClick={() => { setSelectedClass(item.id); setLabelEditorId(undefined); setTool("draw"); }}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd></button>)}</div><div className="annotation-list"><span className="eyebrow">OBJETOS</span>{annotations.map((box, index) => { const label = classFor(box.class_id); return <button key={box.id} className={selectedId === box.id ? "selected" : ""} onClick={() => { setSelectedId(box.id); setLabelEditorId(box.id); setTool("select"); }}><Square size={14} style={{ color: label?.color }} /><span>{label?.name || "Objeto"} {index + 1}</span>{selectedId === box.id && <Trash2 size={14} onClick={(event) => { event.stopPropagation(); removeSelected(); }} />}</button>; })}{!annotations.length && <p>Arrastra sobre la imagen para crear tu primera caja.</p>}</div><div className="shortcut-help"><span><kbd>B</kbd> Dibujar</span><span><kbd>V / Ctrl</kbd> Seleccionar</span><span><kbd>Supr</kbd> Eliminar</span></div></aside>
    <main className={`annotation-stage tool-${selectionActive ? "select" : tool}`}>
      <div className="canvas-scroll"><div className="canvas-document" ref={canvas} style={{ width: `${zoom * 100}%` }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}>
        {task && <img src={task.image_url} alt={task.name} draggable={false} onLoad={() => setError("")} onError={() => setError("No se pudo cargar la imagen")} />}
        <svg className="annotation-canvas" viewBox="0 0 1 1" preserveAspectRatio="none">{[...annotations, ...(draft ? [draft] : [])].map((box) => <rect key={box.id} className={selectedId === box.id ? "selected-box" : ""} x={box.x} y={box.y} width={box.width} height={box.height} style={{ stroke: classFor(box.class_id)?.color || "#a78bfa" }} onPointerDown={(event) => moveBox(event, box)} />)}</svg>
        {selectionActive && selectedBox && HANDLES.map((handle) => {
          const x = handle === "nw" || handle === "sw" || handle === "w" ? selectedBox.x : handle === "ne" || handle === "se" || handle === "e" ? selectedBox.x + selectedBox.width : selectedBox.x + selectedBox.width / 2;
          const y = handle === "nw" || handle === "ne" || handle === "n" ? selectedBox.y : handle === "sw" || handle === "se" || handle === "s" ? selectedBox.y + selectedBox.height : selectedBox.y + selectedBox.height / 2;
          return <button key={handle} type="button" className={`resize-handle resize-${handle}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} title="Arrastra para redimensionar" aria-label="Redimensionar caja" onPointerDown={(event) => resizeBox(event, selectedBox, handle)} />;
        })}
        {selectedBox && labelEditorId === selectedBox.id && <div className={`label-editor${editorAlignRight ? " align-right" : ""}${editorAlignAbove ? " align-above" : ""}`} style={{ left: `${(editorAlignRight ? selectedBox.x : selectedBox.x + selectedBox.width) * 100}%`, top: `${(editorAlignAbove ? selectedBox.y : selectedBox.y + selectedBox.height) * 100}%` }} role="dialog" aria-label="Etiqueta del objeto" onPointerDown={(event) => event.stopPropagation()}>
          <div className="label-editor-heading"><span>Etiqueta del objeto</span><button type="button" aria-label="Cerrar selector de etiqueta" onClick={() => setLabelEditorId(undefined)}><X size={14} /></button></div>
          <div className="label-editor-options">{task?.classes.map((item, index) => <button type="button" key={item.id} className={selectedBox.class_id === item.id ? "selected" : ""} aria-pressed={selectedBox.class_id === item.id} onClick={() => assignClass(item.id)}><kbd>{index + 1}</kbd><i style={{ background: item.color }} /><span>{item.name}</span>{selectedBox.class_id === item.id && <Check size={14} />}</button>)}</div>
        </div>}
      </div></div>
      {error && <div className="error-message annotator-error">{error}</div>}
      <div className="zoom-controls"><button onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}><Minus size={16} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(Math.min(3, zoom + 0.25))}><Plus size={16} /></button><button onClick={() => setZoom(1)}><Maximize size={16} /></button></div>
    </main>
    <aside className="tool-rail"><button className={tool === "select" ? "active" : ""} title="Seleccionar (V o Ctrl)" onClick={() => setTool("select")}><MousePointer2 size={20} /></button><button className={tool === "draw" ? "active" : ""} title="Bounding box (B)" onClick={() => { setTool("draw"); setLabelEditorId(undefined); }}><Square size={20} /></button><button title="Eliminar selección" disabled={!selectedId} onClick={removeSelected}><Trash2 size={20} /></button><span /><button title="Deshacer (elimina la última caja)" onClick={() => { setAnnotations((items) => items.slice(0, -1)); setLabelEditorId(undefined); setDirty(true); }}><Undo2 size={20} /></button><button className="tool-confirm" title="Guardar" onClick={() => void save()}><Check size={20} /></button></aside>
  </div>;
}
