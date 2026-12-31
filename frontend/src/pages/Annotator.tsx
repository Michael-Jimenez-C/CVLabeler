import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { ArrowLeft, Ban, Bot, Brush, Check, ChevronLeft, ChevronRight, CircleHelp, ClipboardPaste, Copy, Crosshair, Eraser, Maximize, Minus, MousePointer2, Pentagon, Plus, Redo2, Save, SkipForward, Square, Tag, Trash2, Undo2, WandSparkles, X } from "lucide-react";
import { api, backUrl } from "../api";
import { useImagePreload } from "../imagePreload";
import type { Annotation, Answer, BoxAnnotation, ClassificationAnnotation, KeypointAnnotation, MaskAnnotation, Point, PolygonAnnotation, ProjectQuestion, QaPair, TaskData, TaskDetail } from "../types";
import { answerText, answerValues, isImageLevel, keypointColor, skeletonFor } from "../types";
import { combine, gridFor, ringsBounds, ringsContain, ringsPath, ringsRegion, strokeRegion } from "../mask";
import type { Bounds } from "../mask";
import KeypointMagnifier from "../components/KeypointMagnifier";
import { usePrelabelModels } from "../components/PrelabelModels";
import VideoPlayer from "../components/VideoPlayer";
import { ToolHelpModal, ToolRail } from "../components/ToolHelp";
import type { ToolId } from "../components/ToolHelp";
import TagsModal from "../components/TagsModal";
import TaskPrelabelModal from "../components/TaskPrelabelModal";

interface Props { taskId: string; navigate: (path: string) => void }
type Corner = "nw" | "ne" | "sw" | "se";
type Edge = "n" | "e" | "s" | "w";
type ResizeHandle = Corner | Edge;
type Tool = ToolId;
type Interaction = { recorded?: boolean } & (
  | { kind: "draw"; pointerId: number; start: Point }
  | { kind: "move"; pointerId: number; start: Point; annotations: Annotation[]; clickedId: string }
  | { kind: "marquee"; pointerId: number; start: Point; base: string[]; toggleId?: string; moved?: boolean }
  | { kind: "resize"; pointerId: number; box: BoxAnnotation | KeypointAnnotation; handle: ResizeHandle }
  | { kind: "vertex"; pointerId: number; polygon: PolygonAnnotation; vertexIndex: number }
  | { kind: "paint"; pointerId: number; erase: boolean; points: Point[]; radius: number; target?: PolygonAnnotation | MaskAnnotation; bounds: Bounds }
  | { kind: "keypoint"; pointerId: number; annotationId: string; pointIndex: number });
/** Cómo se guardará la imagen: "auto" cuenta como etiquetada si tiene contenido, "null" es nula explícita y "pending" está sin confirmar. */
type Mark = "auto" | "null" | "pending";
interface AssistPoint extends Point { include: boolean }
/** Objeto del etiquetado asistido: admite más puntos mientras siga seleccionado y nada más cambie `applied`. */
interface Assist { id?: string; classId: number; base: Annotation[]; applied: Annotation[]; points: AssistPoint[] }
interface Snapshot { annotations: Annotation[]; caption: string; qa: QaPair[]; mark: Mark; polygonDraft: Point[]; assist?: Assist }
interface History { past: Snapshot[]; future: Snapshot[] }
interface Clipboard { projectId: number; annotations: Annotation[]; caption: string; qa: QaPair[] }

const EMPTY_HISTORY: History = { past: [], future: [] };
const HISTORY_LIMIT = 100;
const TYPING_GROUP_MS = 800;
// Vive fuera del componente para conservarse al cambiar de imagen o pasar por la vista del job.
let sharedClipboard: Clipboard | undefined;

const MIN_BOX_SIZE = 0.005;
const MIN_BRUSH = 2;
const MAX_BRUSH = 200;
let sharedBrushSize = 28;
const ASSIST_DELAY_MS = 1000; // agrupa en una sola petición los puntos marcados seguidos
const MAX_ASSIST_POINTS = 100;
let sharedAssistShape: "box" | "mask" = "box";
const HANDLES: ResizeHandle[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"];
const pointsAttribute = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(" ");
const isArea = (annotation: Annotation): annotation is PolygonAnnotation | MaskAnnotation => annotation.type === "polygon" || annotation.type === "mask";
const ringsOf = (annotation: PolygonAnnotation | MaskAnnotation) => annotation.type === "mask" ? annotation.rings : [annotation.points];
const overlaps = (a: Bounds, b: Bounds) => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
const annotationBounds = (annotation: Annotation) => {
  if (annotation.type === "classification") return { left: 0, top: 0, right: 0, bottom: 0 };
  if (annotation.type === "mask") return ringsBounds(annotation.rings);
  if (annotation.type !== "polygon") {
    return { left: annotation.x, top: annotation.y, right: annotation.x + annotation.width, bottom: annotation.y + annotation.height };
  }
  const xs = annotation.points.map((point) => point.x);
  const ys = annotation.points.map((point) => point.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
/** Editar una predicción la convierte en anotación humana; al guardar, JSON omite estos campos. */
const HUMAN = { source: undefined, model_id: undefined, confidence: undefined };
const confidenceLabel = (annotation: Annotation) => annotation.confidence === undefined ? "Modelo" : `${Math.round(annotation.confidence * 100)} %`;
const shiftPoint = (point: Point, dx: number, dy: number): Point => ({ x: Math.max(0, Math.min(1, point.x + dx)), y: Math.max(0, Math.min(1, point.y + dy)) });
const shiftAnnotation = (annotation: Annotation, dx: number, dy: number): Annotation => {
  if (annotation.type === "classification") return annotation;
  if (annotation.type === "polygon") return { ...annotation, points: annotation.points.map((point) => shiftPoint(point, dx, dy)) };
  if (annotation.type === "mask") return { ...annotation, rings: annotation.rings.map((ring) => ring.map((point) => shiftPoint(point, dx, dy))) };
  const position = { x: Math.max(0, Math.min(1 - annotation.width, annotation.x + dx)), y: Math.max(0, Math.min(1 - annotation.height, annotation.y + dy)) };
  return annotation.type === "keypoints" ? { ...annotation, ...position, keypoints: annotation.keypoints.map((point) => shiftPoint(point, dx, dy)) } : { ...annotation, ...position };
};
const toggleId = (ids: string[], id: string) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
/** Identifica la forma sin su id: permite no pegar dos veces la misma anotación en el mismo sitio. */
const annotationSignature = (annotation: Annotation) => JSON.stringify([
  annotation.type || "box",
  annotation.class_id,
  isArea(annotation) ? ringsOf(annotation).map((ring) => ring.map((point) => [point.x, point.y])) : annotation.type === "classification" ? [] : [annotation.x, annotation.y, annotation.width, annotation.height],
  annotation.type === "keypoints" ? annotation.keypoints.map((point) => [point.x, point.y]) : [],
]);
const requestAssist = (taskId: string, points: AssistPoint[], signal: AbortSignal) => api<{ rings: Point[][] }>(`/api/tasks/${taskId}/assisted`, { method: "POST", body: JSON.stringify({ points }), signal });
const isTyping = (event: KeyboardEvent) => event.target instanceof HTMLElement && !!event.target.closest("input, textarea, select, [contenteditable]");
const sameQuestion = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const hasAnswer = (pair: QaPair) => answerValues(pair.answer).length > 0;
const isAnswered = (pair: QaPair) => !!pair.question.trim() && hasAnswer(pair);
/** Coloca primero las preguntas base del proyecto, respondidas o no, y después las propias de la imagen. */
const withBaseQuestions = (qa: QaPair[], questions: ProjectQuestion[]): QaPair[] => {
  const base = questions.map(({ text }) => qa.find((pair) => sameQuestion(pair.question, text)) || { id: crypto.randomUUID(), question: text, answer: "" });
  return [...base, ...qa.filter((pair) => !base.includes(pair))];
};
/** Lo que se guarda: sin filas vacías ni preguntas base sin responder, que se vuelven a mostrar al abrir la imagen. */
const storedQa = (qa: QaPair[], questions: ProjectQuestion[]) => qa.filter((pair) => hasAnswer(pair) || (pair.question.trim() && !questions.some(({ text }) => sameQuestion(text, pair.question))));
const countLabel = (count: number) => `${count} ${count === 1 ? "anotación" : "anotaciones"}`;

/** Opciones de una pregunta cerrada. Son botones y no `<input>` para que las flechas sigan cambiando de imagen tras elegir. */
function ChoiceAnswer({ question, answer, onChange }: { question: ProjectQuestion; answer: Answer; onChange: (answer: Answer) => void }) {
  const multiple = question.type === "multiple";
  const values = answerValues(answer);
  // Una respuesta guardada antes de cambiar las opciones se muestra hasta que se desmarque.
  const retired = values.filter((value) => !question.options.includes(value));
  const choose = (option: string) => {
    const selected = values.includes(option);
    if (!multiple) return onChange(selected ? "" : option);
    const next = selected ? values.filter((value) => value !== option) : [...values, option];
    onChange(next.length ? next : "");
  };
  return <div className="qa-options" role={multiple ? "group" : "radiogroup"} aria-label={question.text}>{[...question.options, ...retired].map((option) => {
    const selected = values.includes(option);
    return <button type="button" key={option} className={selected ? "selected" : ""} role={multiple ? "checkbox" : "radio"} aria-checked={selected} title={retired.includes(option) ? "Ya no es una opción de la pregunta" : undefined} onClick={() => choose(option)}><i className={multiple ? "" : "round"}>{selected && (multiple ? <Check size={11} /> : <b />)}</i><span>{option}</span>{retired.includes(option) && <small>Retirada</small>}</button>;
  })}</div>;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

export default function Annotator({ taskId, navigate }: Props) {
  const [task, setTask] = useState<TaskDetail>();
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [caption, setCaption] = useState("");
  const [qa, setQa] = useState<QaPair[]>([]);
  const [selectedClass, setSelectedClass] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Los tiradores, los keypoints y el selector de etiqueta solo actúan con una única forma seleccionada.
  const selectedId = selectedIds.length === 1 ? selectedIds[0] : undefined;
  const setSelectedId = (id?: string) => setSelectedIds(id ? [id] : []);
  const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number }>();
  const [labelEditorId, setLabelEditorId] = useState<string>();
  const [tool, setTool] = useState<Tool>("draw");
  const [selectModifier, setSelectModifier] = useState(false);
  const [draft, setDraft] = useState<BoxAnnotation>();
  const [polygonDraft, setPolygonDraft] = useState<Point[]>([]);
  const [polygonCursor, setPolygonCursor] = useState<Point>();
  const [draggedKeypoint, setDraggedKeypoint] = useState<number>();
  const [zoom, setZoom] = useState(1);
  const [imageSize, setImageSize] = useState<{ width: number; height: number }>();
  const [settledId, setSettledId] = useState<string>(); // task cuya imagen ya cargó o falló
  const aspect = imageSize && imageSize.width / imageSize.height;
  const [brushSize, setBrushSize] = useState(sharedBrushSize);
  const [painting, setPainting] = useState<{ id?: string; erase: boolean }>();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nullConfirm, setNullConfirm] = useState(false);
  const [error, setError] = useState("");
  const [mark, setMark] = useState<Mark>("pending");
  const [history, setHistory] = useState<History>(EMPTY_HISTORY);
  const [clipboard, setClipboard] = useState(sharedClipboard);
  const [notice, setNotice] = useState("");
  const [tagsOpen, setTagsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const [prelabelOpen, setPrelabelOpen] = useState(false);
  const { models: allModels, selected: prelabelModel, setSelected: setPrelabelModel, assisted } = usePrelabelModels(task?.project_id);
  // Los videos solo se envían a modelos por API: los LLM reciben una imagen.
  const models = task?.resource_type === "video" ? allModels.filter((model) => model.method === "api") : allModels;
  const [assist, setAssist] = useState<Assist>();
  const [assistDraft, setAssistDraft] = useState<Assist>(); // con puntos que aún no tienen respuesta
  const [assistShape, setAssistShape] = useState(sharedAssistShape);
  const [assistLoading, setAssistLoading] = useState(false); // la imagen se está preparando en el servidor
  const latest = useRef<Snapshot>({ annotations, caption, qa, mark, polygonDraft, assist });
  latest.current = { annotations, caption, qa, mark, polygonDraft, assist };
  const lastTyping = useRef(0);
  const typingField = useRef("");
  const interaction = useRef<Interaction | undefined>(undefined);
  const draftRef = useRef<BoxAnnotation | undefined>(undefined);
  const canvas = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Punto de la imagen que debe seguir en el mismo sitio de la pantalla tras cambiar el zoom.
  const zoomAnchor = useRef<{ point: Point; clientX: number; clientY: number } | undefined>(undefined);
  const strokePreview = useRef<HTMLCanvasElement>(null);
  const brushCursor = useRef<HTMLDivElement>(null);
  const liveGhost = useRef<SVGRectElement>(null);
  const reviewMode = task?.job_status === "review";
  const projectType = task?.project_type_id;
  const metadataMode = isImageLevel(projectType);
  const isVideo = task?.resource_type === "video";
  useImagePreload(task, isVideo || (!!task && settledId === task.id));
  const multiLabel = projectType === 7;
  const qaMode = projectType === 8;
  const keypointMode = projectType === 3;
  const semanticMode = projectType === 6;
  const segmentationMode = projectType === 5 || semanticMode;
  const drawTool: Tool = segmentationMode ? "brush" : "draw";
  const paintMode = tool === "brush" || tool === "eraser";
  const isComplete = (annotation: Annotation) => annotation.type !== "keypoints" || annotation.keypoints.length === (task?.classes.find((item) => item.id === annotation.class_id)?.keypoints?.length || 0);
  const incompleteKeypoints = keypointMode && !annotations.every(isComplete);
  // Las filas vacías no cuentan; las demás deben tener pregunta y respuesta.
  const qaRows = qa.filter((pair) => pair.question.trim() || hasAnswer(pair));
  const hasContent = projectType === 4 ? !!caption.trim() : qaMode ? qaRows.length > 0 && qaRows.every(isAnswered) : annotations.length > 0;
  const unconfirmed = mark === "pending" && hasContent;

  useEffect(() => {
    setPrelabelOpen(false);
    api<TaskDetail>(`/api/tasks/${taskId}`).then((data) => {
      setTask(data);
      setAnnotations(data.annotations);
      setCaption(data.caption);
      setQa(data.done ? data.qa : withBaseQuestions(data.qa, data.questions));
      setSelectedClass(data.classes[0]?.id || 0);
      setSelectedId(undefined);
      setLabelEditorId(undefined);
      setPolygonDraft([]);
      setPolygonCursor(undefined);
      setAssist(undefined);
      setAssistDraft(undefined);
      setTool((current) => current === "assist" ? current : data.project_type_id === 5 || data.project_type_id === 6 ? "brush" : "draw");
      setDirty(false);
      setMark(!data.done ? "pending" : ![2, 4, 8].includes(data.project_type_id) && !data.annotations.length ? "null" : "auto");
      setHistory(EMPTY_HISTORY);
      lastTyping.current = 0;
    }).catch((reason) => setError(reason.message));
  }, [taskId]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Guarda el estado actual en el historial; debe llamarse justo antes de cada cambio. Una edición manual confirma la imagen. */
  const remember = useCallback((manual = true) => {
    const snapshot = latest.current;
    lastTyping.current = 0;
    setHistory(({ past }) => ({ past: [...past.slice(1 - HISTORY_LIMIT), snapshot], future: [] }));
    if (manual) setMark("auto");
  }, []);
  const cancelPolygon = useCallback(() => {
    if (latest.current.polygonDraft.length) remember(false);
    setPolygonDraft([]);
    setPolygonCursor(undefined);
  }, [remember]);

  const save = useCallback(async (confirm = false) => {
    if (!task) return false;
    if (polygonDraft.length) {
      setError("Cierra o cancela el polígono antes de guardar");
      return false;
    }
    if (incompleteKeypoints) {
      setError("Coloca todos los keypoints antes de guardar");
      return false;
    }
    const nextMark = confirm && mark === "pending" ? "auto" : mark;
    const done = nextMark === "null" || (nextMark === "auto" && hasContent);
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations, caption: task.project_type_id === 4 ? caption : undefined, qa: task.project_type_id === 8 ? storedQa(qa, task.questions) : undefined, done }) });
      // Si hubo cambios mientras se guardaba, siguen pendientes para el próximo autoguardado.
      if (latest.current.annotations === annotations && latest.current.caption === caption && latest.current.qa === qa && latest.current.mark === mark) {
        setDirty(false);
        setMark(nextMark);
      }
      setTask((current) => current?.id === task.id ? { ...current, done } : current);
      return true;
    } catch (reason) { setError((reason as Error).message); return false; }
    finally { setSaving(false); }
  }, [annotations, caption, hasContent, incompleteKeypoints, mark, polygonDraft.length, qa, task]);

  useEffect(() => {
    if (!dirty || reviewMode || polygonDraft.length || incompleteKeypoints) return;
    const timer = setTimeout(() => { void save(); }, 2000);
    return () => clearTimeout(timer);
  }, [annotations, caption, dirty, incompleteKeypoints, polygonDraft.length, qa, reviewMode, save]);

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
      remember(false);
      setMark("null");
      setAnnotations([]);
      setSelectedId(undefined);
      setLabelEditorId(undefined);
      setPolygonDraft([]);
      setDirty(false);
      setTask((current) => current ? { ...current, done: true } : current);
    } catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }, [remember, task]);

  const requestNull = useCallback(() => {
    if (!task) return;
    if (annotations.length) setNullConfirm(true);
    else void markAsNull();
  }, [annotations.length, markAsNull, task]);

  const selectClassification = useCallback((classId: number) => {
    if (projectType !== 2 && !multiLabel) return;
    if (multiLabel) {
      const added: ClassificationAnnotation = { id: crypto.randomUUID(), class_id: classId, type: "classification" };
      remember();
      setAnnotations(annotations.some((item) => item.class_id === classId) ? annotations.filter((item) => item.class_id !== classId) : [...annotations, added]);
      setDirty(true);
      return;
    }
    const annotation: ClassificationAnnotation = { id: annotations[0]?.id || crypto.randomUUID(), class_id: classId, type: "classification" };
    remember();
    setAnnotations([annotation]);
    setSelectedClass(classId);
    setDirty(true);
  }, [annotations, multiLabel, projectType, remember]);

  const assignClass = useCallback((classId: number) => {
    if (!labelEditorId) return;
    const annotation = annotations.find((item) => item.id === labelEditorId);
    if (annotation && annotation.class_id !== classId && semanticMode) assignSemanticClass([annotation], classId);
    else if (annotation && annotation.class_id !== classId) {
      const sameTemplate = annotation.type !== "keypoints" || JSON.stringify(task?.classes.find((item) => item.id === annotation.class_id)?.keypoints) === JSON.stringify(task?.classes.find((item) => item.id === classId)?.keypoints);
      remember();
      setAnnotations((items) => items.map((item) => item.id === labelEditorId ? { ...item, ...HUMAN, class_id: classId, ...(item.type === "keypoints" && !sameTemplate ? { keypoints: [] } : {}) } : item));
      if (annotation.type === "keypoints" && !sameTemplate) setTool("keypoints");
      setDirty(true);
    }
    setSelectedClass(classId);
    setLabelEditorId(undefined);
  }, [annotations, labelEditorId, remember, task]);

  // Sin lista de dependencias: los atajos cierran sobre el estado de cada render.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (reviewMode || nullConfirm || prelabelOpen || tagsOpen || helpOpen) return;
      if (event.key === "Control") setSelectModifier(true);
      if (event.key === "Escape") {
        setLabelEditorId(undefined);
        cancelPolygon();
        setAssistDraft(undefined);
        if (!incompleteKeypoints) setSelectedId(undefined);
      }
      const typing = isTyping(event);
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === "s") { event.preventDefault(); if (!saving) void save(true); }
        else if (key === "z") { event.preventDefault(); restore(event.shiftKey ? "future" : "past"); }
        else if (key === "y") { event.preventDefault(); restore("future"); }
        else if (key === "a" && !typing && !metadataMode && !interaction.current) {
          event.preventDefault();
          activateTool("select");
          setSelectedIds(annotations.map((item) => item.id));
        }
        else if (key === "c" && !typing && !window.getSelection()?.toString()) { event.preventDefault(); copyAnnotations(); }
        else if (key === "v" && !typing) { event.preventDefault(); pasteAnnotations(); }
        if (/^[a-z]$/.test(key)) return;
      }
      if (event.key === "s" && !typing && !event.repeat) { void skip(); return; }
      if (metadataMode) {
        const classIndex = Number(event.key) - 1;
        if (multiLabel && event.key === "n" && !typing) void markAsNull();
        if (!typing && task?.classes[classIndex]) selectClassification(task.classes[classIndex].id);
        return;
      }
      if (event.key === "?") { setHelpOpen(true); return; }
      if (event.key === "Backspace" && polygonDraft.length) {
        event.preventDefault();
        remember(false);
        setPolygonDraft((points) => points.slice(0, -1));
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.length) {
        removeSelected();
      }
      if (event.key === "b" && !segmentationMode) { setTool("draw"); setLabelEditorId(undefined); cancelPolygon(); }
      if (event.key === "p" && !keypointMode) { setTool("polygon"); setLabelEditorId(undefined); }
      if ((event.key === "m" || event.key === "e") && !keypointMode) activateTool(event.key === "m" ? "brush" : "eraser");
      if (paintMode && !event.ctrlKey && !event.metaKey && ["+", "]", "-", "["].includes(event.key)) resizeBrush(brushSize + (event.key === "+" || event.key === "]" ? 1 : -1) * Math.max(2, Math.round(brushSize * 0.15)));
      if (event.key === "a" && canAssist && !event.repeat) activateTool("assist");
      if (event.key === "k" && keypointMode) { setTool("keypoints"); setLabelEditorId(undefined); cancelPolygon(); }
      if (event.key === "v") { setTool("select"); cancelPolygon(); }
      if (event.key === "n") requestNull();
      const classIndex = Number(event.key) - 1;
      if (task?.classes[classIndex]) {
        if (labelEditorId) assignClass(task.classes[classIndex].id);
        else if (selectedIds.length > 1) assignGroupClass(task.classes[classIndex].id);
        else {
          pickClass(task.classes[classIndex].id);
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
  });

  /** Cambia el zoom alrededor de una posición de la pantalla; por defecto, el centro de la vista. */
  const zoomBy = useCallback((change: (zoom: number) => number, at?: { clientX: number; clientY: number }) => {
    const view = scroller.current?.getBoundingClientRect();
    const bounds = canvas.current?.getBoundingClientRect();
    if (!view || !bounds?.width || !bounds.height) return;
    const { clientX, clientY } = at || { clientX: view.left + view.width / 2, clientY: view.top + view.height / 2 };
    zoomAnchor.current = { point: { x: (clientX - bounds.left) / bounds.width, y: (clientY - bounds.top) / bounds.height }, clientX, clientY };
    setZoom((current) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, change(current))));
  }, []);
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const bounds = canvas.current?.getBoundingClientRect();
    zoomAnchor.current = undefined;
    if (!anchor || !bounds) return;
    scroller.current?.scrollBy({ left: bounds.left + anchor.point.x * bounds.width - anchor.clientX, top: bounds.top + anchor.point.y * bounds.height - anchor.clientY, behavior: "instant" });
  }, [zoom]);
  useEffect(() => {
    const stage = scroller.current?.parentElement;
    if (!stage) return;
    // Los navegadores envían el gesto de pellizcar del touchpad como Ctrl + rueda.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault(); // evita el zoom de la página
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * 16;
      // Un paso de rueda llega como un salto grande y el pellizco como muchos pequeños: el tope iguala su ritmo.
      zoomBy((current) => current * Math.exp(-Math.max(-20, Math.min(20, delta)) / 100), event);
    };
    // React registra `wheel` como pasivo, y así no se podría cancelar.
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [metadataMode, zoomBy]);

  // Prepara la imagen al activar la herramienta: es la parte lenta y así la primera máscara llega antes.
  const assistTaskId = tool === "assist" && task?.id === taskId ? taskId : undefined;
  useEffect(() => {
    if (!assistTaskId) { setAssistDraft(undefined); return; }
    const controller = new AbortController();
    setAssistLoading(true);
    requestAssist(assistTaskId, [], controller.signal)
      .catch((reason) => { if (!controller.signal.aborted) setError(reason.message); })
      .finally(() => { if (!controller.signal.aborted) setAssistLoading(false); });
    return () => { controller.abort(); setAssistLoading(false); };
  }, [assistTaskId]);
  // Cada punto nuevo reinicia la espera y descarta la petición anterior.
  useEffect(() => {
    if (!assistDraft || !assistTaskId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      requestAssist(assistTaskId, assistDraft.points, controller.signal)
        .then(({ rings }) => { if (!controller.signal.aborted) applyAssist.current(assistDraft, rings); })
        .catch((reason) => {
          if (controller.signal.aborted) return;
          setAssistDraft(undefined);
          setError(reason.message);
        });
    }, ASSIST_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [assistDraft, assistTaskId]);

  const selectionActive = tool === "select" || selectModifier;
  const pointFromEvent = (event: { clientX: number; clientY: number }): Point => {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  const closePolygon = () => {
    if (polygonDraft.length < 3) return;
    const polygon: PolygonAnnotation = { id: crypto.randomUUID(), class_id: selectedClass, type: "polygon", points: polygonDraft };
    remember();
    if (semanticMode) {
      const { items, id } = addToClass(annotations, selectedClass, ringsOf(polygon));
      setAnnotations(items);
      setSelectedId(id);
    } else {
      setAnnotations((items) => [...items, polygon]);
      setSelectedId(polygon.id);
      setLabelEditorId(polygon.id);
    }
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
  /** Recuadro de selección; con Shift suma a lo ya seleccionado y, sin arrastrar, agrega o quita la forma pulsada. */
  const startMarquee = (event: PointerEvent<Element>, pressedId?: string) => {
    canvas.current?.setPointerCapture(event.pointerId);
    const base = event.shiftKey ? selectedIds : [];
    setSelectedIds(base);
    setLabelEditorId(undefined);
    interaction.current = { kind: "marquee", pointerId: event.pointerId, start: pointFromEvent(event), base, toggleId: pressedId };
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (reviewMode) return;
    if (tool === "assist" && !selectModifier && !event.ctrlKey && (event.button === 0 || event.button === 2)) {
      addAssistPoint({ ...pointFromEvent(event), include: event.button === 0 && !event.shiftKey });
      return;
    }
    if (event.button !== 0) return;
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
      remember();
      setAnnotations((items) => items.map((item) => item.id === annotation.id && item.type === "keypoints" ? { ...item, ...HUMAN, keypoints: [...item.keypoints, point] } : item));
      setError("");
      setDirty(true);
      if (annotation.keypoints.length + 1 === names.length) setTool("select");
      return;
    }
    if (selectionActive || event.ctrlKey) {
      startMarquee(event);
      return;
    }
    if (tool === "polygon") {
      if (polygonDraft.length >= 3 && nearFirstVertex(event)) closePolygon();
      else {
        const point = pointFromEvent(event);
        setSelectedId(undefined);
        remember(false);
        setPolygonDraft((points) => [...points, point]);
        setPolygonCursor(point);
      }
      return;
    }
    if (paintMode) { startPaint(event); return; }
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
    if (event.shiftKey) { startMarquee(event, annotation.id); return; }
    if (semanticMode) {
      // Mover una región la solaparía con otras clases: aquí solo se selecciona.
      setSelectedId(annotation.id);
      setLabelEditorId(annotation.id);
      return;
    }
    canvas.current?.setPointerCapture(event.pointerId);
    const group = selectedIds.length > 1 && selectedIds.includes(annotation.id);
    if (!group) setSelectedId(annotation.id);
    setLabelEditorId(group ? undefined : annotation.id);
    interaction.current = { kind: "move", pointerId: event.pointerId, start: pointFromEvent(event), annotations: group ? annotations.filter((item) => selectedIds.includes(item.id)) : [annotation], clickedId: annotation.id };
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
    setDraggedKeypoint(pointIndex);
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    moveBrushCursor(event);
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) {
      if (tool === "polygon") setPolygonCursor(pointFromEvent(event));
      return;
    }
    const point = pointFromEvent(event);
    if (active.kind === "paint") {
      active.points.push(point);
      extendBounds(active.bounds, point, active.radius);
      drawStroke(active);
      return;
    }
    if (active.kind === "draw") {
      if (!draftRef.current) return;
      const box = { ...draftRef.current, x: Math.min(active.start.x, point.x), y: Math.min(active.start.y, point.y), width: Math.abs(point.x - active.start.x), height: Math.abs(point.y - active.start.y) };
      draftRef.current = box;
      setDraft(box);
      return;
    }
    if (active.kind === "marquee") {
      const area = { x: Math.min(active.start.x, point.x), y: Math.min(active.start.y, point.y), width: Math.abs(point.x - active.start.x), height: Math.abs(point.y - active.start.y) };
      if (!active.moved && area.width < MIN_BOX_SIZE && area.height < MIN_BOX_SIZE) return;
      active.moved = true;
      setMarquee(area);
      const inside = annotations.filter((item) => {
        const bounds = annotationBounds(item);
        return bounds.left <= area.x + area.width && bounds.right >= area.x && bounds.top <= area.y + area.height && bounds.bottom >= area.y;
      }).map((item) => item.id);
      setSelectedIds([...new Set([...active.base, ...inside])]);
      return;
    }
    if (active.kind === "move" && !active.recorded && point.x === active.start.x && point.y === active.start.y) return;
    if (!active.recorded) {
      // Todo el arrastre cuenta como un único paso del historial.
      remember();
      active.recorded = true;
    }
    if (active.kind === "vertex") {
      setAnnotations((items) => items.map((item) => item.id === active.polygon.id && item.type === "polygon" ? { ...item, ...HUMAN, points: item.points.map((vertex, index) => index === active.vertexIndex ? point : vertex) } : item));
      setDirty(true);
      return;
    }
    if (active.kind === "keypoint") {
      setAnnotations((items) => items.map((item) => {
        if (item.id !== active.annotationId || item.type !== "keypoints") return item;
        const x = Math.max(item.x, Math.min(item.x + item.width, point.x));
        const y = Math.max(item.y, Math.min(item.y + item.height, point.y));
        return { ...item, ...HUMAN, keypoints: item.keypoints.map((keypoint, index) => index === active.pointIndex ? { x, y } : keypoint) };
      }));
      setDirty(true);
      return;
    }
    if (active.kind === "move") {
      const { start } = active;
      // El grupo se detiene entero en el borde para no deformar su disposición.
      const bounds = active.annotations.map(annotationBounds);
      const dx = Math.max(-Math.min(...bounds.map((item) => item.left)), Math.min(1 - Math.max(...bounds.map((item) => item.right)), point.x - start.x));
      const dy = Math.max(-Math.min(...bounds.map((item) => item.top)), Math.min(1 - Math.max(...bounds.map((item) => item.bottom)), point.y - start.y));
      const moved = new Map(active.annotations.map((item) => [item.id, { ...shiftAnnotation(item, dx, dy), ...HUMAN }]));
      setAnnotations((items) => items.map((item) => moved.get(item.id) || item));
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
        if (item.id !== box.id || isArea(item) || item.type === "classification") return item;
        const dimensions = { x: left, y: top, width: right - left, height: bottom - top };
        if (item.type === "keypoints" && box.type === "keypoints") {
          return { ...item, ...HUMAN, ...dimensions, keypoints: box.keypoints.map((keypoint) => ({
            x: left + (keypoint.x - box.x) / box.width * (right - left),
            y: top + (keypoint.y - box.y) / box.height * (bottom - top),
          })) };
        }
        return { ...item, ...HUMAN, ...dimensions };
      }));
    }
    setDirty(true);
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const active = interaction.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.kind === "paint") {
      interaction.current = undefined;
      setPainting(undefined);
      strokePreview.current?.getContext("2d")?.clearRect(0, 0, strokePreview.current.width, strokePreview.current.height);
      if (event.type !== "pointercancel") commitPaint(active);
      return;
    }
    const box = draftRef.current;
    if (active.kind === "draw" && box && box.width > MIN_BOX_SIZE && box.height > MIN_BOX_SIZE) {
      const created: Annotation = keypointMode ? { ...box, type: "keypoints", keypoints: [] } : box;
      remember();
      setAnnotations((items) => [...items, created]);
      setSelectedId(created.id);
      setLabelEditorId(keypointMode ? undefined : created.id);
      if (keypointMode) setTool("keypoints");
      setDirty(true);
    }
    if (active.kind === "marquee" && !active.moved && active.toggleId) setSelectedIds(toggleId(active.base, active.toggleId));
    // Pulsar sin arrastrar una forma del grupo la deja como única selección.
    if (active.kind === "move" && !active.recorded && active.annotations.length > 1) {
      setSelectedId(active.clickedId);
      setLabelEditorId(active.clickedId);
    }
    interaction.current = undefined;
    setDraggedKeypoint(undefined);
    setMarquee(undefined);
    draftRef.current = undefined;
    setDraft(undefined);
  };
  const goToTask = async (direction: number) => {
    if (!task) return;
    if (assistDraft) { setNotice("Espera a que termine la segmentación, o cancélala con Escape"); return; }
    if ((dirty || polygonDraft.length) && !(await save())) return;
    const index = task.task_ids.indexOf(task.id);
    const next = task.task_ids[index + direction];
    if (next) navigate(`/tasks/${next}`);
  };
  /** Deja la imagen pendiente (fuera del dataset), conserva lo dibujado y pasa a la siguiente. */
  const skip = async () => {
    if (!task || task.id !== taskId || !canSkip || saving || interaction.current) return;
    if (dirty || task.done) {
      setSaving(true);
      setError("");
      try {
        await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations: annotations.filter(isComplete), caption: projectType === 4 ? caption : undefined, qa: qaMode ? storedQa(qa, task.questions) : undefined, done: false }) });
        setDirty(false);
      } catch (reason) { setError((reason as Error).message); return; }
      finally { setSaving(false); }
    }
    const next = task.task_ids[task.task_ids.indexOf(task.id) + 1];
    navigate(next ? `/tasks/${next}` : `/jobs/${task.job_id}`);
  };
  // Sin lista de dependencias: goToTask cierra sobre el estado de cada render.
  useEffect(() => {
    const onArrow = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (isTyping(event)) return;
      // Evita saltos durante un arrastre, un guardado, el modal o la carga de la siguiente imagen.
      if (interaction.current || saving || nullConfirm || prelabelOpen || tagsOpen || helpOpen || task?.id !== taskId) return;
      event.preventDefault();
      void goToTask(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onArrow);
    return () => window.removeEventListener("keydown", onArrow);
  });
  const removeSelected = () => {
    if (!selectedIds.length || interaction.current) return;
    remember();
    setAnnotations((items) => items.filter((item) => !selectedIds.includes(item.id)));
    setSelectedId(undefined);
    setLabelEditorId(undefined);
    setDirty(true);
  };
  /** En segmentación semántica cada píxel tiene una sola clase: lo que se suma a una se resta de las demás. */
  const addToClass = (items: Annotation[], classId: number, rings: Point[][]) => {
    const own = items.filter(isArea).filter((item) => item.class_id === classId);
    const merged: MaskAnnotation = { id: own[0]?.id || crypto.randomUUID(), class_id: classId, type: "mask", rings: combine(own.map((item) => ringsRegion(ringsOf(item))), ringsRegion(rings), false, grid()) };
    const others = subtractFrom(items.filter((item) => item.class_id !== classId), rings);
    return { items: merged.rings.length ? [...others, merged] : others, id: merged.rings.length ? merged.id : undefined };
  };
  const subtractFrom = (items: Annotation[], rings: Point[][]) => {
    if (!rings.length) return items;
    const bounds = ringsBounds(rings);
    return items.flatMap((item): Annotation[] => {
      if (!isArea(item) || !overlaps(annotationBounds(item), bounds)) return [item];
      const left = combine([ringsRegion(ringsOf(item))], ringsRegion(rings), true, grid());
      return left.length ? [{ id: item.id, class_id: item.class_id, type: "mask", rings: left }] : [];
    });
  };
  const assignSemanticClass = (changed: Annotation[], classId: number) => {
    const ids = new Set(changed.map((item) => item.id));
    let result = { items: annotations.filter((item) => !ids.has(item.id)), id: undefined as string | undefined };
    for (const item of changed) if (isArea(item)) result = addToClass(result.items, classId, ringsOf(item));
    remember();
    setAnnotations(result.items);
    setSelectedId(result.id);
    setDirty(true);
  };
  const grid = () => gridFor(imageSize?.width || 1, imageSize?.height || 1);
  const pickClass = (classId: number) => {
    setSelectedClass(classId);
    setLabelEditorId(undefined);
    // Elegir una clase con el pincel empieza un objeto nuevo.
    if (paintMode || tool === "assist") setSelectedId(undefined);
    setAssistDraft(undefined);
    setTool((current) => current === "polygon" || current === "brush" || current === "assist" ? current : drawTool);
  };
  // Con el objeto sin tocar desde la última respuesta, los puntos nuevos lo refinan; si no, empiezan otro.
  const activeAssist = assistDraft || (assist && assist.applied === annotations && assist.id === selectedId ? assist : undefined);
  const addAssistPoint = (point: AssistPoint) => {
    if (!activeAssist && !point.include) { setNotice("Marca primero un punto dentro del objeto"); return; }
    if (activeAssist && activeAssist.points.length >= MAX_ASSIST_POINTS) { setNotice(`Cada objeto admite hasta ${MAX_ASSIST_POINTS} puntos`); return; }
    setError("");
    setLabelEditorId(undefined);
    if (!activeAssist) setSelectedId(undefined);
    setAssistDraft(activeAssist ? { ...activeAssist, points: [...activeAssist.points, point] } : { classId: selectedClass, base: annotations, applied: annotations, points: [point] });
  };
  const applyAssist = useRef<(draft: Assist, rings: Point[][]) => void>(() => undefined);
  applyAssist.current = (draft, rings) => {
    setAssistDraft(undefined);
    // Las anotaciones cambiaron durante la espera (deshacer, pegar, borrar…): el resultado ya no corresponde.
    if (draft.applied !== annotations) return;
    const { left, top, right, bottom } = ringsBounds(rings);
    const asBox = projectType === 1 && assistShape === "box";
    if (!rings.length || (asBox && (right - left < MIN_BOX_SIZE || bottom - top < MIN_BOX_SIZE))) { setNotice("No se encontró un objeto en esos puntos"); return; }
    let items: Annotation[];
    let id = draft.id;
    if (semanticMode) ({ items, id } = addToClass(draft.base, draft.classId, rings));
    else {
      id ??= crypto.randomUUID();
      items = [...draft.base, asBox ? { id, class_id: draft.classId, x: left, y: top, width: right - left, height: bottom - top } : { id, class_id: draft.classId, type: "mask", rings }];
    }
    remember();
    setAnnotations(items);
    setAssist({ ...draft, id, applied: items });
    setSelectedId(id);
    setDirty(true);
  };
  const changeAssistShape = (shape: "box" | "mask") => {
    sharedAssistShape = shape;
    setAssistShape(shape);
  };
  const resizeBrush = (size: number) => {
    sharedBrushSize = Math.max(MIN_BRUSH, Math.min(MAX_BRUSH, size));
    setBrushSize(sharedBrushSize);
  };
  const moveBrushCursor = (event: PointerEvent<HTMLDivElement>) => {
    const cursor = brushCursor.current;
    if (!cursor) return;
    const point = pointFromEvent(event);
    cursor.style.left = `${point.x * 100}%`;
    cursor.style.top = `${point.y * 100}%`;
    cursor.style.visibility = "visible";
  };
  const extendBounds = (bounds: Bounds, point: Point, radius: number) => {
    const vertical = radius * (aspect || 1);
    bounds.left = Math.max(0, Math.min(bounds.left, point.x - radius));
    bounds.right = Math.min(1, Math.max(bounds.right, point.x + radius));
    bounds.top = Math.max(0, Math.min(bounds.top, point.y - vertical));
    bounds.bottom = Math.min(1, Math.max(bounds.bottom, point.y + vertical));
  };
  /** Previsualiza el trazo sin pasar por React; al pintar, la caja fantasma crece con él. */
  const drawStroke = (stroke: Extract<Interaction, { kind: "paint" }>) => {
    const preview = strokePreview.current;
    const context = preview?.getContext("2d");
    if (!preview || !context) return;
    context.clearRect(0, 0, preview.width, preview.height);
    context.strokeStyle = stroke.erase ? "#0b0f14" : classFor(stroke.target?.class_id ?? selectedClass)?.color || "#a78bfa";
    strokeRegion(stroke.points, stroke.radius)(context, preview);
    if (stroke.erase || !liveGhost.current) return;
    const { left, top, right, bottom } = stroke.bounds;
    Object.entries({ x: left, y: top, width: right - left, height: bottom - top }).forEach(([name, value]) => liveGhost.current!.setAttribute(name, String(value)));
  };
  const startPaint = (event: PointerEvent<HTMLDivElement>) => {
    if (!imageSize) return;
    const erase = tool === "eraser";
    const point = pointFromEvent(event);
    const areas = annotations.filter(isArea);
    const selected = areas.find((item) => item.id === selectedId);
    // El pincel continúa el objeto seleccionado; el borrador, sin selección, actúa sobre el que está debajo.
    const target = semanticMode
      ? erase ? undefined : areas.find((item) => item.class_id === selectedClass)
      : selected || (erase ? [...areas].reverse().find((item) => ringsContain(ringsOf(item), point)) : undefined);
    if (erase && !semanticMode && !target) { setNotice("Selecciona una máscara o empieza a borrar encima de ella"); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (erase && target) setSelectedId(target.id);
    const radius = brushSize / 2 / canvas.current!.getBoundingClientRect().width;
    const bounds = target ? { ...annotationBounds(target) } : { left: 1, top: 1, right: 0, bottom: 0 };
    extendBounds(bounds, point, radius);
    const stroke = { kind: "paint" as const, pointerId: event.pointerId, erase, points: [point], radius, target, bounds };
    interaction.current = stroke;
    setPainting({ id: target?.id, erase });
    setError("");
    drawStroke(stroke);
  };
  const commitPaint = ({ erase, points, radius, target }: Extract<Interaction, { kind: "paint" }>) => {
    const region = strokeRegion(points, radius);
    if (semanticMode) {
      const rings = combine([], region, false, grid());
      if (!rings.length) return;
      const result = erase ? { items: subtractFrom(annotations, rings), id: undefined } : addToClass(annotations, selectedClass, rings);
      if (erase && result.items.every((item, index) => item === annotations[index])) return;
      remember();
      setAnnotations(result.items);
      setSelectedId(result.id);
      setDirty(true);
      return;
    }
    const rings = combine(target ? [ringsRegion(ringsOf(target))] : [], region, erase, grid());
    if (!rings.length && !target) return;
    const mask: MaskAnnotation = { id: target?.id || crypto.randomUUID(), class_id: target?.class_id ?? selectedClass, type: "mask", rings };
    remember();
    // Borrar por completo una máscara la elimina.
    setAnnotations((items) => !rings.length ? items.filter((item) => item.id !== mask.id) : target ? items.map((item) => item.id === mask.id ? mask : item) : [...items, mask]);
    setSelectedId(rings.length ? mask.id : undefined);
    setDirty(true);
  };
  const assignGroupClass = (classId: number) => {
    if (semanticMode) { assignSemanticClass(annotations.filter((item) => selectedIds.includes(item.id)), classId); return; }
    const template = (id: number) => JSON.stringify(classFor(id)?.keypoints);
    const changed = new Set(annotations.filter((item) => selectedIds.includes(item.id) && item.class_id !== classId && (item.type !== "keypoints" || template(item.class_id) === template(classId))).map((item) => item.id));
    if (!changed.size) { setNotice("Ninguna de las seleccionadas puede cambiar a esa clase"); return; }
    remember();
    setAnnotations((items) => items.map((item) => changed.has(item.id) ? { ...item, ...HUMAN, class_id: classId } : item));
    setDirty(true);
    setNotice(`${countLabel(changed.size)} → ${classFor(classId)?.name}`);
  };
  const activateTool = (next: Tool) => {
    setTool(next);
    setLabelEditorId(undefined);
    if (next !== "polygon") cancelPolygon();
  };
  const restore = (from: keyof History) => {
    const snapshot = history[from][history[from].length - 1];
    if (!snapshot || interaction.current) return;
    const present = latest.current;
    setHistory(from === "past"
      ? { past: history.past.slice(0, -1), future: [...history.future, present] }
      : { past: [...history.past, present], future: history.future.slice(0, -1) });
    lastTyping.current = 0;
    setAnnotations(snapshot.annotations);
    setCaption(snapshot.caption);
    setQa(snapshot.qa);
    setMark(snapshot.mark);
    setPolygonDraft(snapshot.polygonDraft);
    setAssist(snapshot.assist);
    setAssistDraft(undefined);
    setPolygonCursor(undefined);
    setLabelEditorId(undefined);
    setError("");
    if (snapshot.annotations !== present.annotations || snapshot.caption !== present.caption || snapshot.qa !== present.qa || snapshot.mark !== present.mark) setDirty(true);
    const incomplete = snapshot.annotations.find((item) => !isComplete(item));
    if (incomplete) {
      setSelectedId(incomplete.id);
      setTool("keypoints");
      return;
    }
    if (tool === "assist") setSelectedId(snapshot.assist?.applied === snapshot.annotations ? snapshot.assist.id : undefined);
    else setSelectedIds((ids) => ids.filter((id) => snapshot.annotations.some((item) => item.id === id)));
    if (snapshot.polygonDraft.length) setTool("polygon");
    else if (tool === "keypoints") setTool(drawTool);
  };
  const copyAnnotations = (all = false) => {
    if (!task) return;
    const selected = all ? [] : annotations.filter((item) => selectedIds.includes(item.id));
    const copied = (selected.length ? selected : annotations).filter(isComplete);
    const pairs = qa.filter(isAnswered);
    if (projectType === 4 ? !caption.trim() : qaMode ? !pairs.length : !copied.length) { setNotice("No hay nada que copiar en esta imagen"); return; }
    sharedClipboard = { projectId: task.project_id, annotations: copied, caption, qa: pairs };
    setClipboard(sharedClipboard);
    setNotice(projectType === 4 ? "Descripción copiada" : qaMode ? "Preguntas y respuestas copiadas" : projectType === 2 ? "Clase copiada" : `${countLabel(copied.length)} en el portapapeles`);
  };
  const pasteAnnotations = () => {
    if (!task || task.id !== taskId || interaction.current) return;
    if (!clipboard) { setNotice("Primero copia las anotaciones de una imagen"); return; }
    if (clipboard.projectId !== task.project_id) { setError("Lo copiado pertenece a otro proyecto"); return; }
    if (polygonDraft.length || incompleteKeypoints) { setError("Termina la forma en curso antes de pegar"); return; }
    if (projectType === 4) {
      remember();
      setCaption(clipboard.caption);
      setDirty(true);
      return;
    }
    if (qaMode) {
      remember();
      setQa(withBaseQuestions(clipboard.qa.map((pair) => ({ ...pair, id: crypto.randomUUID() })), task.questions));
      setDirty(true);
      return;
    }
    // Las clases pudieron cambiar desde que se copió.
    const valid = clipboard.annotations.filter((item) => classFor(item.class_id) && isComplete(item));
    if (!valid.length) { setError("Las clases copiadas ya no existen en el proyecto"); return; }
    if (projectType === 2) { selectClassification(valid[0].class_id); return; }
    const present = new Set(annotations.map(annotationSignature));
    const pasted = valid.filter((item) => !present.has(annotationSignature(item))).map((item) => ({ ...item, ...HUMAN, id: crypto.randomUUID() }));
    if (!pasted.length) { setNotice("Esta imagen ya tiene esas anotaciones"); return; }
    remember();
    if (semanticMode) {
      setAnnotations(pasted.reduce<Annotation[]>((items, item) => isArea(item) ? addToClass(items, item.class_id, ringsOf(item)).items : items, annotations));
      setSelectedId(undefined);
    } else {
      setAnnotations([...annotations, ...pasted]);
      setSelectedIds(pasted.map((item) => item.id));
    }
    activateTool("select");
    setDirty(true);
    setError("");
    setNotice(pasted.length === 1 ? "1 anotación pegada" : `${pasted.length} anotaciones pegadas`);
  };
  const applyPrelabel = (data: TaskData) => {
    remember(false);
    setAnnotations(data.annotations);
    setCaption(data.caption || "");
    setQa(withBaseQuestions(data.qa || [], task?.questions || []));
    setMark("pending");
    setPolygonDraft([]);
    setPolygonCursor(undefined);
    setSelectedId(undefined);
    setLabelEditorId(undefined);
    setTool("select");
    setDirty(true);
    setError("");
    setPrelabelOpen(false);
    setNotice("Resultado del modelo aplicado. Revísalo y confírmalo.");
  };
  const classFor = (id: number) => task?.classes.find((item) => item.id === id);
  const openAnnotation = (annotation: Annotation) => {
    setSelectedId(annotation.id);
    const incomplete = annotation.type === "keypoints" && annotation.keypoints.length !== (classFor(annotation.class_id)?.keypoints?.length || 0);
    setLabelEditorId(incomplete ? undefined : annotation.id);
    activateTool(incomplete ? "keypoints" : "select");
  };
  /** Una ráfaga de escritura en el mismo campo se deshace de una vez. */
  const rememberTyping = (field: string) => {
    const now = Date.now();
    if (now - lastTyping.current > TYPING_GROUP_MS || typingField.current !== field) remember();
    lastTyping.current = now;
    typingField.current = field;
  };
  const editPair = (id: string, patch: Partial<QaPair>) => {
    rememberTyping(`${id}-${Object.keys(patch)[0]}`);
    setQa((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
    setDirty(true);
  };
  const addPair = () => { remember(); setQa((items) => [...items, { id: crypto.randomUUID(), question: "", answer: "" }]); };
  const removePair = (id: string) => { remember(); setQa((items) => items.filter((item) => item.id !== id)); setDirty(true); };
  const currentIndex = task?.task_ids.indexOf(task.id) ?? 0;
  const selectedAnnotation = annotations.find((annotation) => annotation.id === selectedId);
  const isNull = mark === "null" && !annotations.length;
  const editableJob = task?.job_status === "unassigned" || task?.job_status === "in_progress";
  const canSkip = editableJob;
  const canAssist = assisted && (projectType === 1 || segmentationMode);
  const tools: ToolId[] = ["select", ...(segmentationMode ? [] : ["draw" as const]), ...(keypointMode ? ["keypoints" as const] : ["polygon" as const, "brush" as const, "eraser" as const]), ...(canAssist ? ["assist" as const] : [])];
  const isEditing = dirty || polygonDraft.length > 0;
  const selectedBox = selectedAnnotation?.type === "box" || selectedAnnotation?.type === "keypoints" || (selectedAnnotation && !selectedAnnotation.type) ? selectedAnnotation as BoxAnnotation | KeypointAnnotation : undefined;
  const selectedBounds = selectedAnnotation && selectedAnnotation.type !== "classification" ? annotationBounds(selectedAnnotation) : undefined;
  const editorAlignRight = !!selectedBounds && selectedBounds.right > 0.6;
  const editorAlignAbove = !!selectedBounds && selectedBounds.bottom > 0.7;

  const header = <header className="annotator-header"><div className="annotator-file"><button className="icon-button" onClick={() => navigate(`/jobs/${task?.job_id}`)}><ArrowLeft size={19} /></button><div><strong>{task?.name || "Cargando…"}</strong><span className={`save-status${saving ? " saving" : !dirty && !polygonDraft.length && !reviewMode && task?.done ? " saved" : ""}`}>{reviewMode ? (task?.done ? "Aprobada" : "Rechazada") : saving ? "Guardando…" : polygonDraft.length ? "Polígono sin cerrar" : incompleteKeypoints ? "Keypoints incompletos" : dirty ? "Cambios sin guardar" : isNull ? "Marcada como nula · Guardado" : unconfirmed ? "Sin confirmar" : task?.done ? "Guardado" : "Pendiente"}</span></div><button className="icon-button" title={task?.tags.length ? `Tags: ${task.tags.join(", ")}` : "Añadir tags"} aria-label="Tags de la imagen" disabled={!task} onClick={() => setTagsOpen(true)}><Tag size={16} /></button></div><div className="task-pagination"><button className="icon-button" title="Imagen anterior (←)" aria-label="Imagen anterior" disabled={currentIndex <= 0} onClick={() => void goToTask(-1)}><ChevronLeft size={18} /></button><span>{currentIndex + 1} / {task?.task_ids.length || 1}</span><button className="icon-button" title="Imagen siguiente (→)" aria-label="Imagen siguiente" disabled={!task || currentIndex >= task.task_ids.length - 1} onClick={() => void goToTask(1)}><ChevronRight size={18} /></button></div>{reviewMode ? <span /> : <div className="annotator-actions">{canSkip && <button className="secondary skip-button" title="Dejar pendiente y pasar a la siguiente (S). No se agregará al dataset." disabled={saving} onClick={() => void skip()}><SkipForward size={16} /> Omitir <kbd>S</kbd></button>}<button className="primary save-button" disabled={saving || (!dirty && !polygonDraft.length && !unconfirmed) || incompleteKeypoints} onClick={() => void save(true)}>{saving ? "Guardando…" : <><Save size={16} /> {unconfirmed ? "Confirmar" : "Guardar"} <kbd>Ctrl S</kbd></>}</button></div>}</header>;
  const tagsModal = tagsOpen && task && <TagsModal key={task.id} target={{ task_ids: [task.id] }} count={1} imageTags={[task.tags]} onClose={() => setTagsOpen(false)} onDone={(add, remove) => setTask((current) => current?.id === task.id ? { ...current, tags: [...new Set([...current.tags, ...add])].filter((tag) => !remove.includes(tag)).sort() } : current)} />;
  const classNames = annotations.map((item) => classFor(item.class_id)?.name).filter(Boolean).join(", ");
  const reviewPanel = reviewMode && task && <aside className="review-panel"><span className="eyebrow">REVISIÓN</span><h2>¿Está bien etiquetada?</h2><p>{projectType === 4 ? caption || "Sin descripción." : qaMode ? `${qa.filter(isAnswered).length} de ${qa.length} preguntas respondidas.` : multiLabel ? `Clases: ${classNames || "ninguna"}.` : projectType === 2 ? `Clase: ${classFor(annotations[0]?.class_id ?? -1)?.name || "sin seleccionar"}.` : annotations.length ? `${annotations.length} ${annotations.length === 1 ? "anotación" : "anotaciones"} en esta imagen.` : "Imagen marcada como nula, sin detecciones."}</p><div className="review-panel-actions"><button className="review-approve" disabled={saving} onClick={() => void reviewTask(true)}><Check size={17} /> Aprobar</button><button className="review-reject" disabled={saving} onClick={() => void reviewTask(false)}><X size={17} /> Rechazar</button></div><small>{task.done ? "Aprobada" : "Rechazada o pendiente"}</small></aside>;

  const editActions = <>
    <button title="Deshacer (Ctrl+Z)" aria-label="Deshacer" disabled={!history.past.length} onClick={() => restore("past")}><Undo2 size={20} /></button>
    <button title="Rehacer (Ctrl+Y o Ctrl+Shift+Z)" aria-label="Rehacer" disabled={!history.future.length} onClick={() => restore("future")}><Redo2 size={20} /></button>
    <button title={metadataMode ? "Copiar para otra imagen" : "Copiar todas las anotaciones (Ctrl+C copia la selección, o todas si no hay ninguna)"} aria-label="Copiar anotaciones" disabled={qaMode ? !qa.some(isAnswered) : !hasContent} onClick={() => copyAnnotations(true)}><Copy size={20} /></button>
    <button title="Pegar lo copiado en esta imagen (Ctrl+V)" aria-label="Pegar anotaciones" disabled={!clipboard} onClick={pasteAnnotations}><ClipboardPaste size={20} /></button>
    {editableJob && models.length > 0 && <button title="Preetiquetar esta imagen con un modelo" aria-label="Preetiquetar esta imagen" disabled={saving} onClick={() => setPrelabelOpen(true)}><Bot size={20} /></button>}
  </>;
  const overlays = <>
    {notice && <div className="annotator-notice" role="status">{notice}</div>}
    {prelabelOpen && task && <TaskPrelabelModal key={task.id} taskId={task.id} models={models} selected={prelabelModel} onSelect={setPrelabelModel} hasContent={hasContent || polygonDraft.length > 0 || (qaMode && qa.some(hasAnswer))} onResult={applyPrelabel} onClose={() => setPrelabelOpen(false)} />}
  </>;

  if (metadataMode) return <div className={`annotator metadata-mode${reviewMode ? " review-mode" : ""}`}>
    {header}{tagsModal}
    <main className={`metadata-stage ${isVideo ? "video-stage" : ""}`}>{task && isVideo ? <VideoPlayer key={task.id} url={backUrl(task.image_url)} name={task.name} onError={() => setError("El navegador no pudo reproducir el video")} /> : <div className="metadata-image">{task && <img src={backUrl(task.image_url)} alt={task.name} onLoad={() => setSettledId(task.id)} onError={() => { setSettledId(task.id); setError("No se pudo cargar la imagen"); }} />}</div>}{reviewMode && <div className="metadata-preview">{projectType === 4 ? <p>{caption || "Sin descripción"}</p> : qaMode ? <dl>{qa.map((pair) => <div key={pair.id}><dt>{pair.question}</dt><dd>{answerText(pair.answer) || "Sin respuesta"}</dd></div>)}</dl> : <strong>{classNames || (multiLabel ? "Ninguna clase" : "Sin clase")}</strong>}</div>}{reviewPanel}{error && <div className="error-message annotator-error">{error}</div>}</main>
    {!reviewMode && <aside className="metadata-editor"><div className="metadata-tools">{editActions}</div>{projectType === 2 || multiLabel ? <><span className="eyebrow">{multiLabel ? "CLASIFICACIÓN MULTIETIQUETA" : "CLASIFICACIÓN"}</span><h2>{multiLabel ? "Elige las clases" : "Elige una clase"}</h2><p>{multiLabel ? "Marca todas las que correspondan a la imagen." : "Asigna una única clase a la imagen completa."}</p><div className="classification-options">{task?.classes.map((item, index) => {
      const label = annotations.find((annotation) => annotation.class_id === item.id);
      return <button key={item.id} className={label ? "selected" : ""} aria-pressed={!!label} onClick={() => selectClassification(item.id)}><i style={{ background: item.color }} /><span>{item.name}</span>{label?.source && <small>{confidenceLabel(label)}</small>}{index < 9 && <kbd>{index + 1}</kbd>}{label && <Check size={15} />}</button>;
    })}{multiLabel && <button className={isNull ? "selected" : ""} aria-pressed={isNull} disabled={saving} title="La imagen queda etiquetada sin ninguna clase" onClick={() => void markAsNull()}><Ban size={14} /><span>Ninguna</span><kbd>N</kbd>{isNull && <Check size={15} />}</button>}</div></> : qaMode ? <><span className="eyebrow">PREGUNTAS Y RESPUESTAS</span><h2>Responde sobre {isVideo ? "el video" : "la imagen"}</h2><p>{qaRows.filter(isAnswered).length} de {qaRows.length} respondidas. {isVideo ? "El video" : "La imagen"} se completa cuando todas tienen respuesta.</p>
      <div className="qa-list">{qa.map((pair, index) => {
        const base = qa.findIndex((item) => sameQuestion(item.question, pair.question)) === index ? task?.questions.find(({ text }) => sameQuestion(text, pair.question)) : undefined;
        const isFirstPending = qa.findIndex((item) => !hasAnswer(item)) === index;
        return <div className="qa-pair" key={pair.id}>
          <div className="qa-question"><span>{index + 1}</span>{base ? <strong>{pair.question}</strong> : <input value={pair.question} aria-label={`Pregunta ${index + 1}`} placeholder="Escribe la pregunta" maxLength={500} onChange={(event) => editPair(pair.id, { question: event.target.value })} />}<button className="icon-button" aria-label={`Quitar la pregunta ${index + 1}`} title="Quitar de esta imagen" onClick={() => removePair(pair.id)}><Trash2 size={14} /></button></div>
          {base && base.type !== "text"
            ? <ChoiceAnswer question={base} answer={pair.answer} onChange={(answer) => { remember(); setQa((items) => items.map((item) => item.id === pair.id ? { ...item, answer } : item)); setDirty(true); }} />
            : <textarea value={answerText(pair.answer)} aria-label={`Respuesta ${index + 1}`} placeholder="Respuesta" maxLength={2000} rows={2} autoFocus={isFirstPending} onChange={(event) => editPair(pair.id, { answer: event.target.value })} />}
        </div>;
      })}</div>
      <button className="secondary qa-add" disabled={!task || qa.length >= 100} onClick={addPair}><Plus size={15} /> Añadir pregunta</button></> : <><span className="eyebrow">CAPTIONING</span><h2>Describe {isVideo ? "el video" : "la imagen"}</h2><label htmlFor="image-caption">Descripción</label><textarea id="image-caption" value={caption} onChange={(event) => {
      rememberTyping("caption");
      setCaption(event.target.value);
      setDirty(true);
    }} placeholder="Escribe una descripción clara del contenido…" maxLength={2000} rows={9} autoFocus /><small>{caption.length} / 2000 caracteres</small></>}</aside>}
    {overlays}
  </div>;

  return <div className={`annotator${reviewMode ? " review-mode" : ""}`}>
    {header}{tagsModal}
    {!reviewMode && <aside className="annotation-panel"><div className="panel-heading"><span>Anotaciones</span><span className="count-badge">{annotations.length}</span></div><div className="panel-tabs"><button className="active">Clases</button><button>Capas</button></div><div className="class-list"><span className="eyebrow">CLASE ACTIVA</span>{task?.classes.map((item, index) => <button key={item.id} className={selectedClass === item.id ? "selected" : ""} onClick={() => { pickClass(item.id); cancelPolygon(); }}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd></button>)}</div><div className="annotation-list"><span className="eyebrow">OBJETOS{selectedIds.length > 1 ? ` · ${selectedIds.length} SELECCIONADOS` : ""}</span>{annotations.map((annotation, index) => { const label = classFor(annotation.class_id); return <button key={annotation.id} className={selectedIds.includes(annotation.id) ? "selected" : ""} title="Shift + clic para seleccionar varias" onClick={(event) => { if (event.shiftKey) { activateTool("select"); setSelectedIds(toggleId(selectedIds, annotation.id)); } else openAnnotation(annotation); }}>{annotation.type === "polygon" ? <Pentagon size={14} style={{ color: label?.color }} /> : annotation.type === "mask" ? <Brush size={14} style={{ color: label?.color }} /> : annotation.type === "keypoints" ? <Crosshair size={14} style={{ color: label?.color }} /> : <Square size={14} style={{ color: label?.color }} />}<span>{label?.name || "Objeto"} {index + 1}</span>{selectedId === annotation.id && <Trash2 size={14} onClick={(event) => { event.stopPropagation(); removeSelected(); }} />}</button>; })}{!annotations.length && <p>{keypointMode ? "Dibuja una caja y coloca los keypoints en el orden indicado." : semanticMode ? "Elige una clase y pinta su área; cada píxel tiene una sola clase." : segmentationMode ? "Elige una clase y pinta el área de cada objeto." : "Dibuja una caja agrega vértices para crear un polígono o pinta el área del objeto."}</p>}</div><div className="shortcut-help">{!segmentationMode && <span><kbd>B</kbd> Caja</span>}{keypointMode ? <span><kbd>K</kbd> Puntos</span> : <><span><kbd>P</kbd> Polígono</span><span><kbd>M</kbd> Pincel</span><span><kbd>E</kbd> Borrador</span><span><kbd>+ / -</kbd> Grosor</span>{canAssist && <span><kbd>A</kbd> Asistido</span>}</>}<span><kbd>V / Ctrl</kbd> Seleccionar</span><span><kbd>Arrastrar / Shift</kbd> Varias</span><span><kbd>Ctrl A</kbd> Todas</span><span><kbd>Supr</kbd> Eliminar</span><span><kbd>N</kbd> Nula</span><span><kbd>Ctrl Z / Y</kbd> Deshacer / rehacer</span><span><kbd>Ctrl C / V</kbd> Copiar / pegar</span><span><kbd>Ctrl + rueda</kbd> Zoom</span><span><kbd>S</kbd> Omitir</span><span><kbd>?</kbd> Ayuda</span><span><kbd>← / →</kbd> Cambiar imagen</span></div></aside>}
    <main className={`annotation-stage tool-${selectionActive ? "select" : tool}`}>
      <div className="canvas-scroll" ref={scroller}><div className="canvas-document" ref={canvas} style={{ width: aspect ? `calc(min(100%, (100vh - 130px) * ${aspect}) * ${zoom})` : `${zoom * 100}%` }} onPointerDown={pointerDown} onContextMenu={(event) => { if (tool === "assist") event.preventDefault(); }} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onPointerLeave={() => { if (brushCursor.current) brushCursor.current.style.visibility = "hidden"; if (!interaction.current) setPolygonCursor(undefined); }}>
        {task && <img src={backUrl(task.image_url)} alt={task.name} draggable={false} onLoad={(event) => { setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); setSettledId(task.id); setError(""); }} onError={() => { setSettledId(task.id); setError("No se pudo cargar la imagen"); }} />}
        {isNull && !isEditing && <div className="null-overlay"><Ban size={28} /><span>Imagen nula</span></div>}
        <svg className="annotation-canvas" viewBox="0 0 1 1" preserveAspectRatio="none">
          {annotations.filter((annotation): annotation is Exclude<Annotation, ClassificationAnnotation> => annotation.type !== "classification").map((annotation) => {
            const style = { stroke: classFor(annotation.class_id)?.color || "#a78bfa" };
            const className = `${selectedIds.includes(annotation.id) ? "selected-annotation" : ""}${annotation.source ? " model-annotation" : ""}`;
            return annotation.type === "polygon"
              ? <polygon key={annotation.id} className={className} points={pointsAttribute(annotation.points)} style={style} onPointerDown={(event) => moveAnnotation(event, annotation)} />
              : annotation.type === "mask"
              ? <path key={annotation.id} className={`mask-shape ${className}`} d={ringsPath(annotation.rings)} style={{ ...style, fill: style.stroke }} onPointerDown={(event) => moveAnnotation(event, annotation)} />
              : <g key={annotation.id}><rect className={className} x={annotation.x} y={annotation.y} width={annotation.width} height={annotation.height} style={style} onPointerDown={(event) => moveAnnotation(event, annotation)} />{annotation.type === "keypoints" && skeletonFor(classFor(annotation.class_id) || { id: annotation.class_id, name: "", color: "" }).map(([from, to]) => {
                const start = annotation.keypoints[from - 1];
                const end = annotation.keypoints[to - 1];
                return start && end && <line key={`${from}-${to}`} className="keypoint-skeleton" x1={start.x} y1={start.y} x2={end.x} y2={end.y} style={style} />;
              })}{annotation.type === "keypoints" && annotation.keypoints.map((point, index) => <line key={`point-${index}`} className="keypoint-dot" x1={point.x} y1={point.y} x2={point.x} y2={point.y} style={{ stroke: keypointColor(classFor(annotation.class_id), index) }} />)}</g>;
          })}
          {annotations.map((annotation) => {
            // La caja fantasma se deriva de la máscara y no se guarda; en semántica solo tiene sentido para la región activa.
            if (annotation.type !== "mask" || (painting?.id === annotation.id && !painting.erase) || (semanticMode && !selectedIds.includes(annotation.id))) return null;
            const { left, top, right, bottom } = ringsBounds(annotation.rings);
            return <rect key={`ghost-${annotation.id}`} className="ghost-box" x={left} y={top} width={right - left} height={bottom - top} style={{ stroke: classFor(annotation.class_id)?.color || "#a78bfa" }} />;
          })}
          {paintMode && <rect ref={liveGhost} className="ghost-box" visibility={painting && !painting.erase ? "visible" : "hidden"} style={{ stroke: classFor(annotations.find((item) => item.id === painting?.id)?.class_id ?? selectedClass)?.color || "#a78bfa" }} />}
          {draft && <rect x={draft.x} y={draft.y} width={draft.width} height={draft.height} style={{ stroke: classFor(draft.class_id)?.color || "#a78bfa" }} />}
          {marquee && <rect className="selection-marquee" {...marquee} />}
          {polygonDraft.length > 0 && <polyline className="polygon-draft" points={pointsAttribute([...polygonDraft, ...(polygonCursor ? [polygonCursor] : [])])} style={{ stroke: classFor(selectedClass)?.color || "#a78bfa" }} />}
        </svg>
        {annotations.map((annotation) => {
          if (!annotation.source || annotation.type === "classification") return null;
          const { left, top } = annotationBounds(annotation);
          return <span key={annotation.id} className="confidence-tag" style={{ left: `${left * 100}%`, top: `${top * 100}%`, borderColor: classFor(annotation.class_id)?.color || "#a78bfa" }}>{confidenceLabel(annotation)}</span>;
        })}
        {paintMode && imageSize && <canvas ref={strokePreview} className="stroke-preview" {...gridFor(imageSize.width, imageSize.height)} />}
        {paintMode && !selectionActive && !reviewMode && <div ref={brushCursor} className="brush-cursor" style={{ width: brushSize, height: brushSize, visibility: "hidden" }} />}
        {tool === "polygon" && polygonDraft.map((point, index) => index === 0
          ? <button key={index} type="button" className="polygon-vertex first-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title={polygonDraft.length >= 3 ? "Cerrar polígono" : "Primer vértice"} aria-label="Cerrar polígono" onPointerDown={(event) => { event.stopPropagation(); closePolygon(); }} />
          : <span key={index} className="polygon-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />)}
        {tool === "assist" && activeAssist?.points.map((point, index) => <span key={index} className={`assist-point${point.include ? "" : " exclude"}`} style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />)}
        {selectionActive && selectedBox && HANDLES.map((handle) => {
          const x = handle === "nw" || handle === "sw" || handle === "w" ? selectedBox.x : handle === "ne" || handle === "se" || handle === "e" ? selectedBox.x + selectedBox.width : selectedBox.x + selectedBox.width / 2;
          const y = handle === "nw" || handle === "ne" || handle === "n" ? selectedBox.y : handle === "sw" || handle === "se" || handle === "s" ? selectedBox.y + selectedBox.height : selectedBox.y + selectedBox.height / 2;
          return <button key={handle} type="button" className={`resize-handle resize-${handle}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} title="Arrastra para redimensionar" aria-label="Redimensionar caja" onPointerDown={(event) => resizeBox(event, selectedBox, handle)} />;
        })}
        {selectionActive && selectedAnnotation?.type === "polygon" && selectedAnnotation.points.map((point, index) => <button key={index} type="button" className="resize-handle polygon-edit-handle" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title="Arrastra para mover el vértice" aria-label={`Mover vértice ${index + 1}`} onPointerDown={(event) => moveVertex(event, selectedAnnotation, index)} />)}
        {(selectionActive || tool === "keypoints") && selectedAnnotation?.type === "keypoints" && selectedAnnotation.keypoints.map((point, index) => <button key={index} type="button" className="keypoint-handle" data-label={classFor(selectedAnnotation.class_id)?.keypoints?.[index]} style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, borderColor: keypointColor(classFor(selectedAnnotation.class_id), index) }} title={`Mover ${classFor(selectedAnnotation.class_id)?.keypoints?.[index] || `punto ${index + 1}`}`} aria-label={`Mover keypoint ${index + 1}`} onPointerDown={(event) => moveKeypoint(event, selectedAnnotation, index)} />)}
        {selectedAnnotation && selectedBounds && labelEditorId === selectedAnnotation.id && <div className={`label-editor${editorAlignRight ? " align-right" : ""}${editorAlignAbove ? " align-above" : ""}`} style={{ left: `${(editorAlignRight ? selectedBounds.left : selectedBounds.right) * 100}%`, top: `${(editorAlignAbove ? selectedBounds.top : selectedBounds.bottom) * 100}%` }} role="dialog" aria-label="Etiqueta del objeto" onPointerDown={(event) => event.stopPropagation()}>
          <div className="label-editor-heading"><span>Etiqueta del objeto</span><button type="button" aria-label="Cerrar selector de etiqueta" onClick={() => setLabelEditorId(undefined)}><X size={14} /></button></div>
          <div className="label-editor-options">{task?.classes.map((item, index) => <button type="button" key={item.id} className={selectedAnnotation.class_id === item.id ? "selected" : ""} aria-pressed={selectedAnnotation.class_id === item.id} onClick={() => assignClass(item.id)}><kbd>{index + 1}</kbd><i style={{ background: item.color }} /><span>{item.name}</span>{selectedAnnotation.class_id === item.id && <Check size={14} />}</button>)}</div>
        </div>}
      </div></div>
      {selectedAnnotation?.type === "keypoints" && !reviewMode && (draggedKeypoint !== undefined || (tool === "keypoints" && !selectionActive && !isComplete(selectedAnnotation))) && <KeypointMagnifier target={canvas} annotation={selectedAnnotation} label={classFor(selectedAnnotation.class_id)} dragged={draggedKeypoint} />}
      {tool === "polygon" && <div className="polygon-hint">{polygonDraft.length >= 3 ? "Pulsa el primer vértice para cerrar el polígono" : "Haz clic en la imagen para agregar vértices"}</div>}
      {paintMode && !reviewMode && <div className="brush-panel">
        <label>Grosor <input type="range" min={MIN_BRUSH} max={MAX_BRUSH} value={brushSize} onChange={(event) => resizeBrush(Number(event.target.value))} onPointerUp={(event) => event.currentTarget.blur()} /><output>{brushSize} px</output></label>
        <span>{semanticMode
          ? tool === "eraser" ? "Borra cualquier clase" : `Pintando ${classFor(selectedClass)?.name || "la clase activa"}`
          : selectedAnnotation && isArea(selectedAnnotation) ? `${tool === "eraser" ? "Borrando de" : "Continuando"} ${classFor(selectedAnnotation.class_id)?.name || "Objeto"} ${annotations.indexOf(selectedAnnotation) + 1}`
          : tool === "eraser" ? "Empieza a borrar encima de una máscara" : `Pinta un objeto nuevo: ${classFor(selectedClass)?.name || "clase activa"}`}</span>
        {!semanticMode && tool === "brush" && selectedAnnotation && isArea(selectedAnnotation) && <button type="button" title="Empezar otro objeto (Escape)" onClick={() => setSelectedId(undefined)}>Nuevo objeto</button>}
      </div>}
      {tool === "assist" && !reviewMode && <div className="brush-panel">
        {projectType === 1 && <div className="assist-shape" role="group" aria-label="Forma del resultado"><button type="button" className={assistShape === "box" ? "active" : ""} aria-pressed={assistShape === "box"} onClick={() => changeAssistShape("box")}>Caja</button><button type="button" className={assistShape === "mask" ? "active" : ""} aria-pressed={assistShape === "mask"} onClick={() => changeAssistShape("mask")}>Máscara</button></div>}
        <span role="status">{assistDraft ? "Segmentando…" : assistLoading ? "Preparando la imagen…" : activeAssist ? "Clic para sumar zonas; clic derecho o Shift para excluirlas" : `Haz clic en un objeto: ${classFor(selectedClass)?.name || "clase activa"}`}</span>
        {activeAssist && <button type="button" title="Empezar otro objeto (Escape)" onClick={() => { setAssistDraft(undefined); setSelectedId(undefined); }}>Nuevo objeto</button>}
      </div>}
      {tool === "keypoints" && <div className="polygon-hint">{selectedAnnotation?.type === "keypoints" && selectedAnnotation.keypoints.length < (classFor(selectedAnnotation.class_id)?.keypoints?.length || 0) && <i className="keypoint-swatch" style={{ background: keypointColor(classFor(selectedAnnotation.class_id), selectedAnnotation.keypoints.length) }} />}{selectedAnnotation?.type === "keypoints" ? `Siguiente: ${classFor(selectedAnnotation.class_id)?.keypoints?.[selectedAnnotation.keypoints.length] || "completo"} · ${selectedAnnotation.keypoints.length}/${classFor(selectedAnnotation.class_id)?.keypoints?.length || 0}. Haz clic dentro de la caja.` : "Selecciona una caja de keypoints o dibuja una nueva"}</div>}
      {error && <div className="error-message annotator-error">{error}</div>}
      {reviewPanel}
      <div className="zoom-controls"><button title="Alejar (Ctrl + rueda)" aria-label="Alejar" onClick={() => zoomBy((current) => current - 0.25)}><Minus size={16} /></button><span>{Math.round(zoom * 100)}%</span><button title="Acercar (Ctrl + rueda)" aria-label="Acercar" onClick={() => zoomBy((current) => current + 0.25)}><Plus size={16} /></button><button title="Ajustar a la ventana" aria-label="Ajustar a la ventana" onClick={() => setZoom(1)}><Maximize size={16} /></button></div>
    </main>
    {!reviewMode && <ToolRail semantic={semanticMode}><button className={tool === "select" ? "active" : ""} data-tool="select" aria-label="Seleccionar" onClick={() => activateTool("select")}><MousePointer2 size={20} /></button>{!segmentationMode && <button className={tool === "draw" ? "active" : ""} data-tool="draw" aria-label="Caja" onClick={() => activateTool("draw")}><Square size={20} /></button>}{keypointMode ? <button className={tool === "keypoints" ? "active" : ""} data-tool="keypoints" aria-label="Colocar keypoints" onClick={() => activateTool("keypoints")}><Crosshair size={20} /></button> : <><button className={tool === "polygon" ? "active" : ""} data-tool="polygon" aria-label="Polígono" onClick={() => activateTool("polygon")}><Pentagon size={20} /></button><button className={tool === "brush" ? "active" : ""} data-tool="brush" aria-label="Pincel de segmentación" onClick={() => activateTool("brush")}><Brush size={20} /></button><button className={tool === "eraser" ? "active" : ""} data-tool="eraser" aria-label="Borrador de segmentación" onClick={() => activateTool("eraser")}><Eraser size={20} /></button>{canAssist && <button className={tool === "assist" ? "active" : ""} data-tool="assist" aria-label="Etiquetado asistido" onClick={() => activateTool("assist")}><WandSparkles size={20} /></button>}</>}<button title="Eliminar selección" disabled={!selectedIds.length} onClick={removeSelected}><Trash2 size={20} /></button><button className={isNull ? "active" : ""} title="Marcar como nula, sin detecciones (N)" disabled={saving} onClick={requestNull}><Ban size={20} /></button><button title="Ayuda de las herramientas (?)" aria-label="Ayuda de las herramientas" onClick={() => setHelpOpen(true)}><CircleHelp size={20} /></button><span />{editActions}<button className="tool-confirm" title="Guardar y confirmar" disabled={saving || incompleteKeypoints} onClick={() => void save(true)}><Check size={20} /></button></ToolRail>}
    {helpOpen && <ToolHelpModal tools={tools} semantic={semanticMode} onClose={closeHelp} />}
    {overlays}
    {nullConfirm && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setNullConfirm(false); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="null-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={() => setNullConfirm(false)}><X size={18} /></button><span className="eyebrow">SIN DETECCIONES</span><h2 id="null-title">Marcar como nula</h2><p>Esta imagen tiene {annotations.length} {annotations.length === 1 ? "anotación" : "anotaciones"}. Marcarla como nula las borrará y la contará como etiquetada sin detecciones relevantes.</p><div className="modal-actions"><button className="secondary" onClick={() => setNullConfirm(false)}>Cancelar</button><button className="primary" disabled={saving} onClick={() => void markAsNull()}>{saving ? "Guardando…" : "Borrar y marcar nula"}</button></div></section></div>}
  </div>;
}
