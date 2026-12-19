import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { ArrowLeft, Ban, Check, ChevronLeft, ChevronRight, Crosshair, Maximize, Minus, MousePointer2, Pentagon, Plus, Save, Square, Trash2, Undo2, X } from "lucide-react";
import { api } from "../api";
import type { Annotation, BoxAnnotation, ClassificationAnnotation, KeypointAnnotation, Point, PolygonAnnotation, TaskDetail } from "../types";
import { skeletonFor } from "../types";

interface Props { taskId: string; navigate: (path: string) => void }
type Corner = "nw" | "ne" | "sw" | "se";
type Edge = "n" | "e" | "s" | "w";
type ResizeHandle = Corner | Edge;
type Tool = "draw" | "select" | "polygon" | "keypoints";
type Interaction =
  | { kind: "draw"; pointerId: number; start: Point }
  | { kind: "move"; pointerId: number; start: Point; annotation: Annotation }
  | { kind: "resize"; pointerId: number; box: BoxAnnotation | KeypointAnnotation; handle: ResizeHandle }
  | { kind: "vertex"; pointerId: number; polygon: PolygonAnnotation; vertexIndex: number }
  | { kind: "keypoint"; pointerId: number; annotationId: string; pointIndex: number };

const MIN_BOX_SIZE = 0.005;
const HANDLES: ResizeHandle[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"];
const pointsAttribute = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(" ");
const annotationBounds = (annotation: Annotation) => {
  if (annotation.type === "classification") return { left: 0, top: 0, right: 0, bottom: 0 };
  if (annotation.type !== "polygon") {
    return { left: annotation.x, top: annotation.y, right: annotation.x + annotation.width, bottom: annotation.y + annotation.height };
  }
  const xs = annotation.points.map((point) => point.x);
  const ys = annotation.points.map((point) => point.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};

export default function Annotator({ taskId, navigate }: Props) {
  const [task, setTask] = useState<TaskDetail>();
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [caption, setCaption] = useState("");
  const [selectedClass, setSelectedClass] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [labelEditorId, setLabelEditorId] = useState<string>();
  const [tool, setTool] = useState<Tool>("draw");
  const [selectModifier, setSelectModifier] = useState(false);
  const [draft, setDraft] = useState<BoxAnnotation>();
  const [polygonDraft, setPolygonDraft] = useState<Point[]>([]);
  const [polygonCursor, setPolygonCursor] = useState<Point>();
  const [zoom, setZoom] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nullConfirm, setNullConfirm] = useState(false);
  const [error, setError] = useState("");
  const interaction = useRef<Interaction | undefined>(undefined);
  const draftRef = useRef<BoxAnnotation | undefined>(undefined);
  const canvas = useRef<HTMLDivElement>(null);
  const reviewMode = task?.job_status === "review";
  const projectType = task?.project_type_id;
  const metadataMode = projectType === 2 || projectType === 4;
  const keypointMode = projectType === 3;
  const incompleteKeypoints = keypointMode && annotations.some((annotation) => annotation.type === "keypoints" && annotation.keypoints.length !== task?.classes.find((item) => item.id === annotation.class_id)?.keypoints?.length);

  useEffect(() => {
    api<TaskDetail>(`/api/tasks/${taskId}`).then((data) => {
      setTask(data);
      setAnnotations(data.annotations);
      setCaption(data.caption);
      setSelectedClass(data.classes[0]?.id || 0);
      setSelectedId(undefined);
      setLabelEditorId(undefined);
      setPolygonDraft([]);
      setPolygonCursor(undefined);
      setTool("draw");
      setDirty(false);
    }).catch((reason) => setError(reason.message));
  }, [taskId]);

  const save = useCallback(async () => {
    if (!task) return false;
    if (polygonDraft.length) {
      setError("Cierra o cancela el polígono antes de guardar");
      return false;
    }
    if (incompleteKeypoints) {
      setError("Coloca todos los keypoints antes de guardar");
      return false;
    }
    if (task.project_type_id === 2 && annotations.length !== 1) {
      setError("Selecciona una clase antes de guardar");
      return false;
    }
    if (task.project_type_id === 4 && !caption.trim()) {
      setError("Escribe una descripción antes de guardar");
      return false;
    }
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations, caption: task.project_type_id === 4 ? caption : undefined, done: true }) });
      setDirty(false);
      setTask((current) => current ? { ...current, done: true } : current);
      return true;
    } catch (reason) { setError((reason as Error).message); return false; }
    finally { setSaving(false); }
  }, [annotations, caption, incompleteKeypoints, polygonDraft.length, task]);

  useEffect(() => {
    if (!dirty || reviewMode || polygonDraft.length || incompleteKeypoints) return;
    const timer = setTimeout(() => { void save(); }, 2000);
    return () => clearTimeout(timer);
  }, [annotations, caption, dirty, incompleteKeypoints, polygonDraft.length, reviewMode, save]);

  const reviewTask = useCallback(async (approved: boolean) => {
    if (!task) return;
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${task.id}/review`, { method: "POST", body: JSON.stringify({ approved }) });
      const next = task.task_ids[task.task_ids.indexOf(task.id) + 1];
      if (next) navigate(`/tasks/${next}`);
      else setTask((current) => current ? { ...current, done: approved } : current);
    } catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }, [navigate, task]);

  const markAsNull = useCallback(async () => {
    if (!task) return;
    setNullConfirm(false);
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations: [], done: true }) });
      setAnnotations([]);
      setSelectedId(undefined);
      setLabelEditorId(undefined);
      setPolygonDraft([]);
      setDirty(false);
      setTask((current) => current ? { ...current, done: true } : current);
    } catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }, [task]);

  const requestNull = useCallback(() => {
    if (!task) return;
    if (annotations.length) setNullConfirm(true);
    else void markAsNull();
  }, [annotations.length, markAsNull, task]);

  const selectClassification = useCallback((classId: number) => {
    if (projectType !== 2) return;
    const annotation: ClassificationAnnotation = { id: annotations[0]?.id || crypto.randomUUID(), class_id: classId, type: "classification" };
    setAnnotations([annotation]);
    setSelectedClass(classId);
    setDirty(true);
  }, [annotations, projectType]);

  const assignClass = useCallback((classId: number) => {
    if (!labelEditorId) return;
    const annotation = annotations.find((item) => item.id === labelEditorId);
    if (annotation && annotation.class_id !== classId) {
      const sameTemplate = annotation.type !== "keypoints" || JSON.stringify(task?.classes.find((item) => item.id === annotation.class_id)?.keypoints) === JSON.stringify(task?.classes.find((item) => item.id === classId)?.keypoints);
      setAnnotations((items) => items.map((item) => item.id === labelEditorId ? { ...item, class_id: classId, ...(item.type === "keypoints" && !sameTemplate ? { keypoints: [] } : {}) } : item));
      if (annotation.type === "keypoints" && !sameTemplate) setTool("keypoints");
      setDirty(true);
    }
    setSelectedClass(classId);
    setLabelEditorId(undefined);
  }, [annotations, labelEditorId, task]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (reviewMode) return;
      if (event.key === "Control") setSelectModifier(true);
      if (event.key === "Escape") {
        setLabelEditorId(undefined);
        setPolygonDraft([]);
        setPolygonCursor(undefined);
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "s") { event.preventDefault(); void save(); }
      if (metadataMode) {
        const classIndex = Number(event.key) - 1;
        if (projectType === 2 && task?.classes[classIndex]) selectClassification(task.classes[classIndex].id);
        return;
      }
      if (event.key === "Backspace" && polygonDraft.length) {
        event.preventDefault();
        setPolygonDraft((points) => points.slice(0, -1));
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        setAnnotations((items) => items.filter((item) => item.id !== selectedId));
        setSelectedId(undefined);
        setLabelEditorId(undefined);
        setDirty(true);
      }
      if (event.key === "b") { setTool("draw"); setLabelEditorId(undefined); setPolygonDraft([]); }
      if (event.key === "p" && !keypointMode) { setTool("polygon"); setLabelEditorId(undefined); }
      if (event.key === "k" && keypointMode) { setTool("keypoints"); setLabelEditorId(undefined); setPolygonDraft([]); }
      if (event.key === "v") { setTool("select"); setPolygonDraft([]); setPolygonCursor(undefined); }
      if (event.key === "n") requestNull();
      const classIndex = Number(event.key) - 1;
      if (task?.classes[classIndex]) {
        if (labelEditorId) assignClass(task.classes[classIndex].id);
        else {
          setSelectedClass(task.classes[classIndex].id);
          setTool((current) => current === "polygon" ? "polygon" : "draw");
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
  }, [assignClass, keypointMode, labelEditorId, metadataMode, polygonDraft.length, projectType, requestNull, reviewMode, save, selectClassification, selectedId, task]);

  const selectionActive = tool === "select" || selectModifier;
  const pointFromEvent = (event: { clientX: number; clientY: number }): Point => {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  const closePolygon = () => {
    if (polygonDraft.length < 3) return;
    const polygon: PolygonAnnotation = { id: crypto.randomUUID(), class_id: selectedClass, type: "polygon", points: polygonDraft };
    setAnnotations((items) => [...items, polygon]);
    setSelectedId(polygon.id);
    setLabelEditorId(polygon.id);
    setPolygonDraft([]);
    setPolygonCursor(undefined);
    setDirty(true);
  };
  const nearFirstVertex = (event: { clientX: number; clientY: number }) => {
    const bounds = canvas.current?.getBoundingClientRect();
    const first = polygonDraft[0];
    if (!bounds || !first) return false;
    const x = bounds.left + first.x * bounds.width;
    const y = bounds.top + first.y * bounds.height;
    return Math.hypot(event.clientX - x, event.clientY - y) <= 12;
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || reviewMode) return;
    setLabelEditorId(undefined);
    if (tool === "keypoints") {
      const annotation = annotations.find((item) => item.id === selectedId && item.type === "keypoints");
      if (!annotation || annotation.type !== "keypoints") {
        setError("Selecciona una caja de keypoints o dibuja una nueva");
        return;
      }
      const names = task?.classes.find((item) => item.id === annotation.class_id)?.keypoints || [];
      if (annotation.keypoints.length >= names.length) { setTool("select"); return; }
      const point = pointFromEvent(event);
      const bounds = annotationBounds(annotation);
      if (point.x < bounds.left || point.x > bounds.right || point.y < bounds.top || point.y > bounds.bottom) {
        setError(`«${names[annotation.keypoints.length]}» debe quedar dentro de la caja`);
        return;
      }
      setAnnotations((items) => items.map((item) => item.id === annotation.id && item.type === "keypoints" ? { ...item, keypoints: [...item.keypoints, point] } : item));
      setError("");
      setDirty(true);
      if (annotation.keypoints.length + 1 === names.length) setTool("select");
      return;
    }
    if (selectionActive || event.ctrlKey) {
      setSelectedId(undefined);
      return;
    }
    if (tool === "polygon") {
      if (polygonDraft.length >= 3 && nearFirstVertex(event)) closePolygon();
      else {
        const point = pointFromEvent(event);
        setSelectedId(undefined);
        setPolygonDraft((points) => [...points, point]);
        setPolygonCursor(point);
      }
      return;
    }
    if (tool !== "draw") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    interaction.current = { kind: "draw", pointerId: event.pointerId, start: point };
    const box: BoxAnnotation = { id: crypto.randomUUID(), class_id: selectedClass, x: point.x, y: point.y, width: 0, height: 0 };
    draftRef.current = box;
    setDraft(box);
  };
  const moveAnnotation = (event: PointerEvent<SVGElement>, annotation: Annotation) => {
    if (event.button !== 0 || (!selectionActive && !event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(annotation.id);
    setLabelEditorId(annotation.id);
    interaction.current = { kind: "move", pointerId: event.pointerId, start: pointFromEvent(event), annotation: { ...annotation } };
  };
  const resizeBox = (event: PointerEvent<HTMLButtonElement>, box: BoxAnnotation | KeypointAnnotation, handle: ResizeHandle) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(box.id);
    setLabelEditorId(box.id);
    interaction.current = { kind: "resize", pointerId: event.pointerId, box: { ...box }, handle };
  };
  const moveVertex = (event: PointerEvent<HTMLButtonElement>, polygon: PolygonAnnotation, vertexIndex: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(polygon.id);
    setLabelEditorId(polygon.id);
    interaction.current = { kind: "vertex", pointerId: event.pointerId, polygon, vertexIndex };
  };
  const moveKeypoint = (event: PointerEvent<HTMLButtonElement>, annotation: KeypointAnnotation, pointIndex: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.setPointerCapture(event.pointerId);
    setSelectedId(annotation.id);
    setLabelEditorId(undefined);
    interaction.current = { kind: "keypoint", pointerId: event.pointerId, annotationId: annotation.id, pointIndex };
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) {
      if (tool === "polygon") setPolygonCursor(pointFromEvent(event));
      return;
    }
    const point = pointFromEvent(event);
    if (active.kind === "draw") {
      if (!draftRef.current) return;
      const box = { ...draftRef.current, x: Math.min(active.start.x, point.x), y: Math.min(active.start.y, point.y), width: Math.abs(point.x - active.start.x), height: Math.abs(point.y - active.start.y) };
      draftRef.current = box;
      setDraft(box);
      return;
    }
    if (active.kind === "vertex") {
      setAnnotations((items) => items.map((item) => item.id === active.polygon.id && item.type === "polygon" ? { ...item, points: item.points.map((vertex, index) => index === active.vertexIndex ? point : vertex) } : item));
      setDirty(true);
      return;
    }
    if (active.kind === "keypoint") {
      setAnnotations((items) => items.map((item) => {
        if (item.id !== active.annotationId || item.type !== "keypoints") return item;
        const x = Math.max(item.x, Math.min(item.x + item.width, point.x));
        const y = Math.max(item.y, Math.min(item.y + item.height, point.y));
        return { ...item, keypoints: item.keypoints.map((keypoint, index) => index === active.pointIndex ? { x, y } : keypoint) };
      }));
      setDirty(true);
      return;
    }
    if (active.kind === "move") {
      const { annotation, start } = active;
      if (annotation.type === "classification") return;
      if (annotation.type === "polygon") {
        const bounds = annotationBounds(annotation);
        const dx = Math.max(-bounds.left, Math.min(1 - bounds.right, point.x - start.x));
        const dy = Math.max(-bounds.top, Math.min(1 - bounds.bottom, point.y - start.y));
        setAnnotations((items) => items.map((item) => item.id === annotation.id && item.type === "polygon" ? { ...item, points: annotation.points.map((vertex) => ({ x: vertex.x + dx, y: vertex.y + dy })) } : item));
      } else {
        const x = Math.max(0, Math.min(1 - annotation.width, annotation.x + point.x - start.x));
        const y = Math.max(0, Math.min(1 - annotation.height, annotation.y + point.y - start.y));
        const dx = x - annotation.x;
        const dy = y - annotation.y;
        setAnnotations((items) => items.map((item) => {
          if (item.id !== annotation.id) return item;
          if (item.type === "keypoints" && annotation.type === "keypoints") return { ...item, x, y, keypoints: annotation.keypoints.map((keypoint) => ({ x: keypoint.x + dx, y: keypoint.y + dy })) };
          return { ...item, x, y };
        }));
      }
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
      setAnnotations((items) => items.map((item) => {
        if (item.id !== box.id || item.type === "polygon" || item.type === "classification") return item;
        const dimensions = { x: left, y: top, width: right - left, height: bottom - top };
        if (item.type === "keypoints" && box.type === "keypoints") {
          return { ...item, ...dimensions, keypoints: box.keypoints.map((keypoint) => ({
            x: left + (keypoint.x - box.x) / box.width * (right - left),
            y: top + (keypoint.y - box.y) / box.height * (bottom - top),
          })) };
        }
        return { ...item, ...dimensions };
      }));
    }
    setDirty(true);
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const box = draftRef.current;
    if (active.kind === "draw" && box && box.width > MIN_BOX_SIZE && box.height > MIN_BOX_SIZE) {
      const created: Annotation = keypointMode ? { ...box, type: "keypoints", keypoints: [] } : box;
      setAnnotations((items) => [...items, created]);
      setSelectedId(created.id);
      setLabelEditorId(keypointMode ? undefined : created.id);
      if (keypointMode) setTool("keypoints");
      setDirty(true);
    }
    interaction.current = undefined;
    draftRef.current = undefined;
    setDraft(undefined);
  };
  const goToTask = async (direction: number) => {
    if (!task) return;
    if ((dirty || polygonDraft.length) && !(await save())) return;
    const index = task.task_ids.indexOf(task.id);
    const next = task.task_ids[index + direction];
    if (next) navigate(`/tasks/${next}`);
  };
  // Sin lista de dependencias: goToTask cierra sobre el estado de cada render.
  useEffect(() => {
    const onArrow = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
      // Evita saltos durante un arrastre, un guardado, el modal o la carga de la siguiente imagen.
      if (interaction.current || saving || nullConfirm || task?.id !== taskId) return;
      event.preventDefault();
      void goToTask(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onArrow);
    return () => window.removeEventListener("keydown", onArrow);
  });
  const removeSelected = () => {
    if (!selectedId) return;
    setAnnotations((items) => items.filter((item) => item.id !== selectedId));
    setSelectedId(undefined);
    setLabelEditorId(undefined);
    setDirty(true);
  };
  const activateTool = (next: Tool) => {
    setTool(next);
    setLabelEditorId(undefined);
    if (next !== "polygon") {
      setPolygonDraft([]);
      setPolygonCursor(undefined);
    }
  };
  const undo = () => {
    if (polygonDraft.length) {
      setPolygonDraft((points) => points.slice(0, -1));
      setPolygonCursor(polygonDraft[polygonDraft.length - 2]);
      return;
    }
    const selected = annotations.find((item) => item.id === selectedId);
    if (selected?.type === "keypoints" && selected.keypoints.length) {
      setAnnotations((items) => items.map((item) => item.id === selected.id && item.type === "keypoints" ? { ...item, keypoints: item.keypoints.slice(0, -1) } : item));
      setTool("keypoints");
      setDirty(true);
      return;
    }
    if (!annotations.length) return;
    setAnnotations((items) => items.slice(0, -1));
    setSelectedId(undefined);
    setLabelEditorId(undefined);
    setDirty(true);
  };
  const classFor = (id: number) => task?.classes.find((item) => item.id === id);
  const openAnnotation = (annotation: Annotation) => {
    setSelectedId(annotation.id);
    const incomplete = annotation.type === "keypoints" && annotation.keypoints.length !== (classFor(annotation.class_id)?.keypoints?.length || 0);
    setLabelEditorId(incomplete ? undefined : annotation.id);
    activateTool(incomplete ? "keypoints" : "select");
  };
  const currentIndex = task?.task_ids.indexOf(task.id) ?? 0;
  const selectedAnnotation = annotations.find((annotation) => annotation.id === selectedId);
  const isNull = (projectType === 1 || projectType === 3) && !!task?.done && !annotations.length;
  const isEditing = dirty || polygonDraft.length > 0;
  const selectedBox = selectedAnnotation?.type === "box" || selectedAnnotation?.type === "keypoints" || (selectedAnnotation && !selectedAnnotation.type) ? selectedAnnotation as BoxAnnotation | KeypointAnnotation : undefined;
  const selectedBounds = selectedAnnotation && selectedAnnotation.type !== "classification" ? annotationBounds(selectedAnnotation) : undefined;
  const editorAlignRight = !!selectedBounds && selectedBounds.right > 0.6;
  const editorAlignAbove = !!selectedBounds && selectedBounds.bottom > 0.7;

  const header = <header className="annotator-header"><div className="annotator-file"><button className="icon-button" onClick={() => navigate(`/jobs/${task?.job_id}`)}><ArrowLeft size={19} /></button><div><strong>{task?.name || "Cargando…"}</strong><span className={`save-status${saving ? " saving" : !dirty && !polygonDraft.length && !reviewMode ? " saved" : ""}`}>{reviewMode ? (task?.done ? "Aprobada" : "Rechazada") : saving ? "Guardando…" : polygonDraft.length ? "Polígono sin cerrar" : incompleteKeypoints ? "Keypoints incompletos" : dirty ? "Cambios sin guardar" : isNull ? "Marcada como nula · Guardado" : "Guardado"}</span></div></div><div className="task-pagination"><button className="icon-button" title="Imagen anterior (←)" aria-label="Imagen anterior" disabled={currentIndex <= 0} onClick={() => void goToTask(-1)}><ChevronLeft size={18} /></button><span>{currentIndex + 1} / {task?.task_ids.length || 1}</span><button className="icon-button" title="Imagen siguiente (→)" aria-label="Imagen siguiente" disabled={!task || currentIndex >= task.task_ids.length - 1} onClick={() => void goToTask(1)}><ChevronRight size={18} /></button></div>{reviewMode ? <span /> : <button className="primary save-button" disabled={saving || (!dirty && !polygonDraft.length) || incompleteKeypoints || (projectType === 2 && annotations.length !== 1) || (projectType === 4 && !caption.trim())} onClick={() => void save()}>{saving ? "Guardando…" : <><Save size={16} /> Guardar <kbd>Ctrl S</kbd></>}</button>}</header>;
  const reviewPanel = reviewMode && task && <aside className="review-panel"><span className="eyebrow">REVISIÓN</span><h2>¿Está bien etiquetada?</h2><p>{projectType === 4 ? caption || "Sin descripción." : projectType === 2 ? `Clase: ${classFor(annotations[0]?.class_id ?? -1)?.name || "sin seleccionar"}.` : annotations.length ? `${annotations.length} ${annotations.length === 1 ? "anotación" : "anotaciones"} en esta imagen.` : "Imagen marcada como nula, sin detecciones."}</p><div className="review-panel-actions"><button className="review-approve" disabled={saving} onClick={() => void reviewTask(true)}><Check size={17} /> Aprobar</button><button className="review-reject" disabled={saving} onClick={() => void reviewTask(false)}><X size={17} /> Rechazar</button></div><small>{task.done ? "Aprobada" : "Rechazada o pendiente"}</small></aside>;

  if (metadataMode) return <div className={`annotator metadata-mode${reviewMode ? " review-mode" : ""}`}>
    {header}
    <main className="metadata-stage"><div className="metadata-image">{task && <img src={task.image_url} alt={task.name} onError={() => setError("No se pudo cargar la imagen")} />}</div>{reviewMode && <div className="metadata-preview">{projectType === 4 ? <p>{caption || "Sin descripción"}</p> : <strong>{classFor(annotations[0]?.class_id ?? -1)?.name || "Sin clase"}</strong>}</div>}{reviewPanel}{error && <div className="error-message annotator-error">{error}</div>}</main>
    {!reviewMode && <aside className="metadata-editor">{projectType === 2 ? <><span className="eyebrow">CLASIFICACIÓN</span><h2>Elige una clase</h2><p>Asigna una única clase a la imagen completa.</p><div className="classification-options">{task?.classes.map((item, index) => <button key={item.id} className={annotations[0]?.class_id === item.id ? "selected" : ""} aria-pressed={annotations[0]?.class_id === item.id} onClick={() => selectClassification(item.id)}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd>{annotations[0]?.class_id === item.id && <Check size={15} />}</button>)}</div></> : <><span className="eyebrow">IMAGE CAPTIONING</span><h2>Describe la imagen</h2><label htmlFor="image-caption">Descripción</label><textarea id="image-caption" value={caption} onChange={(event) => { setCaption(event.target.value); setDirty(true); }} placeholder="Escribe una descripción clara del contenido…" maxLength={2000} rows={9} autoFocus /><small>{caption.length} / 2000 caracteres</small></>}</aside>}
  </div>;

  return <div className={`annotator${reviewMode ? " review-mode" : ""}`}>
    {header}
    {!reviewMode && <aside className="annotation-panel"><div className="panel-heading"><span>Anotaciones</span><span className="count-badge">{annotations.length}</span></div><div className="panel-tabs"><button className="active">Clases</button><button>Capas</button></div><div className="class-list"><span className="eyebrow">CLASE ACTIVA</span>{task?.classes.map((item, index) => <button key={item.id} className={selectedClass === item.id ? "selected" : ""} onClick={() => { setSelectedClass(item.id); setLabelEditorId(undefined); setTool("draw"); setPolygonDraft([]); }}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd></button>)}</div><div className="annotation-list"><span className="eyebrow">OBJETOS</span>{annotations.map((annotation, index) => { const label = classFor(annotation.class_id); return <button key={annotation.id} className={selectedId === annotation.id ? "selected" : ""} onClick={() => openAnnotation(annotation)}>{annotation.type === "polygon" ? <Pentagon size={14} style={{ color: label?.color }} /> : annotation.type === "keypoints" ? <Crosshair size={14} style={{ color: label?.color }} /> : <Square size={14} style={{ color: label?.color }} />}<span>{label?.name || "Objeto"} {index + 1}</span>{selectedId === annotation.id && <Trash2 size={14} onClick={(event) => { event.stopPropagation(); removeSelected(); }} />}</button>; })}{!annotations.length && <p>{keypointMode ? "Dibuja una caja y coloca los keypoints en el orden indicado." : "Dibuja una caja o agrega vértices para crear un polígono."}</p>}</div><div className="shortcut-help"><span><kbd>B</kbd> Caja</span>{keypointMode ? <span><kbd>K</kbd> Puntos</span> : <span><kbd>P</kbd> Polígono</span>}<span><kbd>V / Ctrl</kbd> Seleccionar</span><span><kbd>Supr</kbd> Eliminar</span><span><kbd>N</kbd> Nula</span><span><kbd>← / →</kbd> Cambiar imagen</span></div></aside>}
    <main className={`annotation-stage tool-${selectionActive ? "select" : tool}`}>
      <div className="canvas-scroll"><div className="canvas-document" ref={canvas} style={{ width: `${zoom * 100}%` }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onPointerLeave={() => { if (!interaction.current) setPolygonCursor(undefined); }}>
        {task && <img src={task.image_url} alt={task.name} draggable={false} onLoad={() => setError("")} onError={() => setError("No se pudo cargar la imagen")} />}
        {isNull && !isEditing && <div className="null-overlay"><Ban size={28} /><span>Imagen nula</span></div>}
        <svg className="annotation-canvas" viewBox="0 0 1 1" preserveAspectRatio="none">
          {annotations.filter((annotation): annotation is Exclude<Annotation, ClassificationAnnotation> => annotation.type !== "classification").map((annotation) => {
            const style = { stroke: classFor(annotation.class_id)?.color || "#a78bfa" };
            const className = selectedId === annotation.id ? "selected-annotation" : "";
            return annotation.type === "polygon"
              ? <polygon key={annotation.id} className={className} points={pointsAttribute(annotation.points)} style={style} onPointerDown={(event) => moveAnnotation(event, annotation)} />
              : <g key={annotation.id}><rect className={className} x={annotation.x} y={annotation.y} width={annotation.width} height={annotation.height} style={style} onPointerDown={(event) => moveAnnotation(event, annotation)} />{annotation.type === "keypoints" && skeletonFor(classFor(annotation.class_id) || { id: annotation.class_id, name: "", color: "" }).map(([from, to]) => {
                const start = annotation.keypoints[from - 1];
                const end = annotation.keypoints[to - 1];
                return start && end && <line key={`${from}-${to}`} className="keypoint-skeleton" x1={start.x} y1={start.y} x2={end.x} y2={end.y} style={style} />;
              })}</g>;
          })}
          {draft && <rect x={draft.x} y={draft.y} width={draft.width} height={draft.height} style={{ stroke: classFor(draft.class_id)?.color || "#a78bfa" }} />}
          {polygonDraft.length > 0 && <polyline className="polygon-draft" points={pointsAttribute([...polygonDraft, ...(polygonCursor ? [polygonCursor] : [])])} style={{ stroke: classFor(selectedClass)?.color || "#a78bfa" }} />}
        </svg>
        {tool === "polygon" && polygonDraft.map((point, index) => index === 0
          ? <button key={index} type="button" className="polygon-vertex first-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title={polygonDraft.length >= 3 ? "Cerrar polígono" : "Primer vértice"} aria-label="Cerrar polígono" onPointerDown={(event) => { event.stopPropagation(); closePolygon(); }} />
          : <span key={index} className="polygon-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />)}
        {selectionActive && selectedBox && HANDLES.map((handle) => {
          const x = handle === "nw" || handle === "sw" || handle === "w" ? selectedBox.x : handle === "ne" || handle === "se" || handle === "e" ? selectedBox.x + selectedBox.width : selectedBox.x + selectedBox.width / 2;
          const y = handle === "nw" || handle === "ne" || handle === "n" ? selectedBox.y : handle === "sw" || handle === "se" || handle === "s" ? selectedBox.y + selectedBox.height : selectedBox.y + selectedBox.height / 2;
          return <button key={handle} type="button" className={`resize-handle resize-${handle}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} title="Arrastra para redimensionar" aria-label="Redimensionar caja" onPointerDown={(event) => resizeBox(event, selectedBox, handle)} />;
        })}
        {selectionActive && selectedAnnotation?.type === "polygon" && selectedAnnotation.points.map((point, index) => <button key={index} type="button" className="resize-handle polygon-edit-handle" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title="Arrastra para mover el vértice" aria-label={`Mover vértice ${index + 1}`} onPointerDown={(event) => moveVertex(event, selectedAnnotation, index)} />)}
        {(selectionActive || tool === "keypoints") && selectedAnnotation?.type === "keypoints" && selectedAnnotation.keypoints.map((point, index) => <button key={index} type="button" className="keypoint-handle" data-label={classFor(selectedAnnotation.class_id)?.keypoints?.[index]} style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, borderColor: classFor(selectedAnnotation.class_id)?.color }} title={`Mover ${classFor(selectedAnnotation.class_id)?.keypoints?.[index] || `punto ${index + 1}`}`} aria-label={`Mover keypoint ${index + 1}`} onPointerDown={(event) => moveKeypoint(event, selectedAnnotation, index)} />)}
        {selectedAnnotation && selectedBounds && labelEditorId === selectedAnnotation.id && <div className={`label-editor${editorAlignRight ? " align-right" : ""}${editorAlignAbove ? " align-above" : ""}`} style={{ left: `${(editorAlignRight ? selectedBounds.left : selectedBounds.right) * 100}%`, top: `${(editorAlignAbove ? selectedBounds.top : selectedBounds.bottom) * 100}%` }} role="dialog" aria-label="Etiqueta del objeto" onPointerDown={(event) => event.stopPropagation()}>
          <div className="label-editor-heading"><span>Etiqueta del objeto</span><button type="button" aria-label="Cerrar selector de etiqueta" onClick={() => setLabelEditorId(undefined)}><X size={14} /></button></div>
          <div className="label-editor-options">{task?.classes.map((item, index) => <button type="button" key={item.id} className={selectedAnnotation.class_id === item.id ? "selected" : ""} aria-pressed={selectedAnnotation.class_id === item.id} onClick={() => assignClass(item.id)}><kbd>{index + 1}</kbd><i style={{ background: item.color }} /><span>{item.name}</span>{selectedAnnotation.class_id === item.id && <Check size={14} />}</button>)}</div>
        </div>}
      </div></div>
      {tool === "polygon" && <div className="polygon-hint">{polygonDraft.length >= 3 ? "Pulsa el primer vértice para cerrar el polígono" : "Haz clic en la imagen para agregar vértices"}</div>}
      {tool === "keypoints" && <div className="polygon-hint">{selectedAnnotation?.type === "keypoints" ? `Siguiente: ${classFor(selectedAnnotation.class_id)?.keypoints?.[selectedAnnotation.keypoints.length] || "completo"} · ${selectedAnnotation.keypoints.length}/${classFor(selectedAnnotation.class_id)?.keypoints?.length || 0}. Haz clic dentro de la caja.` : "Selecciona una caja de keypoints o dibuja una nueva"}</div>}
      {error && <div className="error-message annotator-error">{error}</div>}
      {reviewPanel}
      <div className="zoom-controls"><button onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}><Minus size={16} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(Math.min(3, zoom + 0.25))}><Plus size={16} /></button><button onClick={() => setZoom(1)}><Maximize size={16} /></button></div>
    </main>
    {!reviewMode && <aside className="tool-rail"><button className={tool === "select" ? "active" : ""} title="Seleccionar (V o Ctrl)" onClick={() => activateTool("select")}><MousePointer2 size={20} /></button><button className={tool === "draw" ? "active" : ""} title="Bounding box (B)" onClick={() => activateTool("draw")}><Square size={20} /></button>{keypointMode ? <button className={tool === "keypoints" ? "active" : ""} title="Colocar keypoints (K)" onClick={() => activateTool("keypoints")}><Crosshair size={20} /></button> : <button className={tool === "polygon" ? "active" : ""} title="Polígono (P)" onClick={() => activateTool("polygon")}><Pentagon size={20} /></button>}<button title="Eliminar selección" disabled={!selectedId} onClick={removeSelected}><Trash2 size={20} /></button><button className={isNull ? "active" : ""} title="Marcar como nula, sin detecciones (N)" disabled={saving} onClick={requestNull}><Ban size={20} /></button><span /><button title="Deshacer último vértice o anotación" disabled={!polygonDraft.length && !annotations.length} onClick={undo}><Undo2 size={20} /></button><button className="tool-confirm" title="Guardar" disabled={incompleteKeypoints} onClick={() => void save()}><Check size={20} /></button></aside>}
    {nullConfirm && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setNullConfirm(false); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="null-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={() => setNullConfirm(false)}><X size={18} /></button><span className="eyebrow">SIN DETECCIONES</span><h2 id="null-title">Marcar como nula</h2><p>Esta imagen tiene {annotations.length} {annotations.length === 1 ? "anotación" : "anotaciones"}. Marcarla como nula las borrará y la contará como etiquetada sin detecciones relevantes.</p><div className="modal-actions"><button className="secondary" onClick={() => setNullConfirm(false)}>Cancelar</button><button className="primary" disabled={saving} onClick={() => void markAsNull()}>{saving ? "Guardando…" : "Borrar y marcar nula"}</button></div></section></div>}
  </div>;
}
