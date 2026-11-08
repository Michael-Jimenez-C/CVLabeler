import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Maximize, Minus, MousePointer2, Plus, Save, Square, Trash2, Undo2 } from "lucide-react";
import { api } from "../api";
import type { Annotation, TaskDetail } from "../types";

interface Props { taskId: string; navigate: (path: string) => void }
type Point = { x: number; y: number };

export default function Annotator({ taskId, navigate }: Props) {
  const [task, setTask] = useState<TaskDetail>();
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedClass, setSelectedClass] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [tool, setTool] = useState<"draw" | "select">("draw");
  const [draft, setDraft] = useState<Annotation>();
  const [zoom, setZoom] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const start = useRef<Point | undefined>(undefined);
  const draftRef = useRef<Annotation | undefined>(undefined);
  const canvas = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<TaskDetail>(`/api/tasks/${taskId}`).then((data) => {
      setTask(data);
      setAnnotations(data.annotations);
      setSelectedClass(data.classes[0]?.id || 0);
      setSelectedId(undefined);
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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "s") { event.preventDefault(); void save(); }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        setAnnotations((items) => items.filter((item) => item.id !== selectedId));
        setSelectedId(undefined);
        setDirty(true);
      }
      if (event.key === "b") setTool("draw");
      if (event.key === "v") setTool("select");
      const classIndex = Number(event.key) - 1;
      if (task?.classes[classIndex]) {
        setSelectedClass(task.classes[classIndex].id);
        setTool("draw");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, selectedId, task]);

  const pointFromEvent = (event: PointerEvent<HTMLDivElement>): Point => {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (tool !== "draw" || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    start.current = point;
    const box = { id: crypto.randomUUID(), class_id: selectedClass, x: point.x, y: point.y, width: 0, height: 0 };
    draftRef.current = box;
    setDraft(box);
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current || !draftRef.current) return;
    const point = pointFromEvent(event);
    const box = { ...draftRef.current, x: Math.min(start.current.x, point.x), y: Math.min(start.current.y, point.y), width: Math.abs(point.x - start.current.x), height: Math.abs(point.y - start.current.y) };
    draftRef.current = box;
    setDraft(box);
  };
  const pointerUp = () => {
    const box = draftRef.current;
    if (box && box.width > 0.005 && box.height > 0.005) {
      setAnnotations((items) => [...items, box]);
      setSelectedId(box.id);
      setDirty(true);
    }
    start.current = undefined;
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
    setDirty(true);
  };
  const classFor = (id: number) => task?.classes.find((item) => item.id === id);
  const currentIndex = task?.task_ids.indexOf(task.id) ?? 0;

  return <div className="annotator">
    <header className="annotator-header"><div className="annotator-file"><button className="icon-button" onClick={() => navigate(`/jobs/${task?.job_id}`)}><ArrowLeft size={19} /></button><div><strong>{task?.name || "Cargando…"}</strong><span>{dirty ? "Cambios sin guardar" : "Todos los cambios guardados"}</span></div></div><div className="task-pagination"><button className="icon-button" disabled={currentIndex <= 0} onClick={() => goToTask(-1)}><ChevronLeft size={18} /></button><span>{currentIndex + 1} / {task?.task_ids.length || 1}</span><button className="icon-button" disabled={!task || currentIndex >= task.task_ids.length - 1} onClick={() => goToTask(1)}><ChevronRight size={18} /></button></div><button className="primary save-button" disabled={saving || !dirty} onClick={() => void save()}>{saving ? "Guardando…" : <><Save size={16} /> Guardar <kbd>Ctrl S</kbd></>}</button></header>
    <aside className="annotation-panel"><div className="panel-heading"><span>Anotaciones</span><span className="count-badge">{annotations.length}</span></div><div className="panel-tabs"><button className="active">Clases</button><button>Capas</button></div><div className="class-list"><span className="eyebrow">CLASE ACTIVA</span>{task?.classes.map((item, index) => <button key={item.id} className={selectedClass === item.id ? "selected" : ""} onClick={() => { setSelectedClass(item.id); setTool("draw"); }}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd></button>)}</div><div className="annotation-list"><span className="eyebrow">OBJETOS</span>{annotations.map((box, index) => { const label = classFor(box.class_id); return <button key={box.id} className={selectedId === box.id ? "selected" : ""} onClick={() => { setSelectedId(box.id); setTool("select"); }}><Square size={14} style={{ color: label?.color }} /><span>{label?.name || "Objeto"} {index + 1}</span>{selectedId === box.id && <Trash2 size={14} onClick={(event) => { event.stopPropagation(); removeSelected(); }} />}</button>; })}{!annotations.length && <p>Arrastra sobre la imagen para crear tu primera caja.</p>}</div><div className="shortcut-help"><span><kbd>B</kbd> Dibujar</span><span><kbd>V</kbd> Seleccionar</span><span><kbd>Supr</kbd> Eliminar</span></div></aside>
    <main className={`annotation-stage tool-${tool}`}><div className="canvas-scroll"><div className="canvas-document" ref={canvas} style={{ width: `${zoom * 100}%` }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}>{task && <img src={task.image_url} alt={task.name} draggable={false} onLoad={() => setError("")} onError={() => setError("No se pudo cargar la imagen")} />}<svg className="annotation-canvas" viewBox="0 0 1 1" preserveAspectRatio="none">{[...annotations, ...(draft ? [draft] : [])].map((box) => <rect key={box.id} className={selectedId === box.id ? "selected-box" : ""} x={box.x} y={box.y} width={box.width} height={box.height} style={{ stroke: classFor(box.class_id)?.color || "#a78bfa" }} onPointerDown={(event) => { if (tool === "select") { event.stopPropagation(); setSelectedId(box.id); } }} />)}</svg></div></div>{error && <div className="error-message annotator-error">{error}</div>}<div className="zoom-controls"><button onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}><Minus size={16} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(Math.min(3, zoom + 0.25))}><Plus size={16} /></button><button onClick={() => setZoom(1)}><Maximize size={16} /></button></div></main>
    <aside className="tool-rail"><button className={tool === "select" ? "active" : ""} title="Seleccionar (V)" onClick={() => setTool("select")}><MousePointer2 size={20} /></button><button className={tool === "draw" ? "active" : ""} title="Bounding box (B)" onClick={() => setTool("draw")}><Square size={20} /></button><button title="Eliminar selección" disabled={!selectedId} onClick={removeSelected}><Trash2 size={20} /></button><span /><button title="Deshacer (elimina la última caja)" onClick={() => { setAnnotations((items) => items.slice(0, -1)); setDirty(true); }}><Undo2 size={20} /></button><button className="tool-confirm" title="Guardar" onClick={() => void save()}><Check size={20} /></button></aside>
  </div>;
}
