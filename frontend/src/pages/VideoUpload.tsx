import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronsLeft, ChevronsRight, Download, MoreVertical, MousePointer2, Pause, Pentagon, Play, Scissors, Square, StepBack, StepForward, Tags, Trash2, X } from "lucide-react";
import { api, createJobWithImages } from "../api";
import type { Annotation, LabelClass, Point } from "../types";

type Step = "choose" | "sample" | "label";
type Tool = "select" | "draw" | "polygon";
type SampleMode = "seconds" | "frames";
type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "e" | "s" | "w";
interface Keyframe { t: number; x: number; y: number; w: number; h: number; points?: Point[]; off?: boolean }
interface Track { id: string; classId: number; shape: "box" | "polygon"; keyframes: Keyframe[] }
interface Rect { x: number; y: number; w: number; h: number }
type Shape = Rect & { points?: Point[] };
interface KeyframeMenu { trackId: string; t: number; x: number; y: number; time: string; error: string }

const MIN_BOX = 0.005;
const JUMP_SECONDS = 5;
const HAS_FRAME_CALLBACK = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
const HANDLES: ResizeHandle[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"];

function sampleTimes(duration: number, mode: SampleMode, n: number, fps: number): number[] {
  const interval = mode === "seconds" ? n : n / fps;
  if (!Number.isFinite(interval) || interval <= 0 || duration <= 0) return [];
  const count = Math.floor(duration / interval) + 1;
  return Array.from({ length: count }, (_, i) => Math.min(i * interval, Math.max(duration - 0.05, 0)));
}

// Estima los fps con los intervalos entre frames consecutivos de una reproducción real;
// ignora seeks y frames perdidos para que saltar por el video no altere el resultado.
function watchFps(video: HTMLVideoElement, onEstimate: (fps: number) => void): () => void {
  if (!HAS_FRAME_CALLBACK) return () => undefined;
  let alive = true;
  let last = -1;
  const deltas: number[] = [];
  const callback: VideoFrameRequestCallback = (_now, meta) => {
    if (!alive) return;
    const delta = meta.mediaTime - last;
    if (video.paused || video.seeking) last = -1;
    else {
      if (last >= 0 && delta > 0 && delta < 0.2) deltas.push(delta);
      last = meta.mediaTime;
      if (deltas.length > 60) deltas.shift();
      if (deltas.length >= 10) {
        const median = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)];
        const regular = deltas.filter((item) => Math.abs(item - median) < median * 0.25);
        onEstimate(Math.max(1, Math.round(regular.length / regular.reduce((sum, item) => sum + item, 0))));
      }
    }
    video.requestVideoFrameCallback(callback);
  };
  video.requestVideoFrameCallback(callback);
  return () => { alive = false; };
}

const bboxOf = (points: Point[]): Rect => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};
const pointsAttr = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(" ");
const withBounds = (keyframe: Keyframe): Keyframe => keyframe.points ? { ...keyframe, ...bboxOf(keyframe.points) } : keyframe;

// La forma vive desde su primer keyframe "on"; un keyframe "off" la elimina desde ese instante
// y guarda su posición final. Desde un keyframe "on" se interpola hasta el siguiente, sea "on" u "off"
// (polígonos solo si tienen el mismo número de vértices; si no, la forma persiste hasta el siguiente keyframe). Tras el último persiste la última posición.
function shapeAt(track: Track, t: number): Shape | null {
  const kfs = track.keyframes;
  let i = -1;
  while (i + 1 < kfs.length && kfs[i + 1].t <= t) i++;
  if (i < 0 || kfs[i].off) return null;
  const a = kfs[i];
  const b = kfs[i + 1];
  if (!b) return { x: a.x, y: a.y, w: a.w, h: a.h, points: a.points };
  const f = (t - a.t) / (b.t - a.t);
  const ap = a.points;
  const bp = b.points;
  if (ap && bp && ap.length === bp.length) {
    const points = ap.map((point, j) => ({ x: point.x + (bp[j].x - point.x) * f, y: point.y + (bp[j].y - point.y) * f }));
    return { ...bboxOf(points), points };
  }
  if (!ap && !bp) {
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, w: a.w + (b.w - a.w) * f, h: a.h + (b.h - a.h) * f };
  }
  return { x: a.x, y: a.y, w: a.w, h: a.h, points: a.points };
}

function annotationsAt(tracks: Track[], t: number): Annotation[] {
  return tracks.flatMap((track): Annotation[] => {
    const shape = shapeAt(track, t);
    if (!shape) return [];
    if (shape.points) return [{ id: crypto.randomUUID(), class_id: track.classId, type: "polygon" as const, points: shape.points }];
    return [{ id: crypto.randomUUID(), class_id: track.classId, type: "box" as const, x: shape.x, y: shape.y, width: Math.min(shape.w, 1 - shape.x), height: Math.min(shape.h, 1 - shape.y) }];
  });
}

interface Props {
  file: File;
  classes: LabelClass[];
  projectId: number;
  allowLabeling: boolean;
  jobName: string;
  onFrames: (frames: File[]) => void;
  onJobCreated: (jobId: number, skipped: number) => void;
  onCancel: () => void;
}

export default function VideoStep({ file, classes, projectId, allowLabeling, jobName, onFrames, onJobCreated, onCancel }: Props) {
  const [step, setStep] = useState<Step>("choose");
  const [tool, setTool] = useState<Tool>("draw");
  const [duration, setDuration] = useState(0);
  const [aspect, setAspect] = useState(16 / 9);
  const [mode, setMode] = useState<SampleMode>("seconds");
  const [amount, setAmount] = useState(1);
  const [fps, setFps] = useState(30);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [defaultClassId, setDefaultClassId] = useState(classes[0]?.id ?? 0);
  const [draft, setDraft] = useState<Rect>();
  const [polyDraft, setPolyDraft] = useState<Point[]>([]);
  const [polyCursor, setPolyCursor] = useState<Point>();
  const [keyframeMenu, setKeyframeMenu] = useState<KeyframeMenu>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawStart = useRef({ x: 0, y: 0 });
  const moving = useRef<{ id: string; startX: number; startY: number; orig: Shape } | undefined>(undefined);
  const resizing = useRef<{ id: string; handle: ResizeHandle; orig: Rect } | undefined>(undefined);
  const vertexEdit = useRef<{ id: string; index: number; origPoints: Point[] } | undefined>(undefined);
  const editingOff = useRef<number | undefined>(undefined); // tiempo del keyframe "off" que se está arrastrando
  const frameTime = useRef(0); // inicio del frame visible
  const stepped = useRef(false); // el último desplazamiento fue con los botones: `t` se alinea al inicio del frame
  const videoUrl = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(videoUrl), [videoUrl]);
  useEffect(() => { if (!classes.some((item) => item.id === defaultClassId)) setDefaultClassId(classes[0]?.id ?? 0); }, [classes]);

  // Reproduce unos frames en un video aparte y silenciado para conocer los fps antes de avanzar por frame.
  useEffect(() => {
    const probe = document.createElement("video");
    probe.muted = true;
    probe.src = videoUrl;
    let samples = 0;
    const stop = watchFps(probe, (estimate) => { setFps(estimate); if (++samples >= 20) probe.pause(); });
    void probe.play().catch(() => undefined);
    return () => { stop(); probe.pause(); probe.removeAttribute("src"); probe.load(); };
  }, [videoUrl]);

  // Afina los fps mientras suena el preview (rVFC) y mantiene `t` sincronizado.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !HAS_FRAME_CALLBACK) return;
    let alive = true;
    const callback: VideoFrameRequestCallback = (_now, meta) => {
      if (!alive) return;
      if (!video.seeking) {
        frameTime.current = meta.mediaTime;
        if (!video.paused || stepped.current) setT(meta.mediaTime);
      }
      video.requestVideoFrameCallback(callback);
    };
    video.requestVideoFrameCallback(callback);
    const stop = watchFps(video, setFps);
    return () => { alive = false; stop(); };
  }, [step]);

  const times = useMemo(() => sampleTimes(duration, mode, amount, fps), [duration, mode, amount, fps]);
  // Menor que un frame, para que frames contiguos puedan tener keyframes distintos.
  const sameInstant = (a: number, b: number) => Math.abs(a - b) <= Math.min(0.05, 0.4 / fps);
  // En el frame del borrado la posición final sigue visible y editable, pero no genera anotación.
  const deletedAt = (track: Track): Keyframe | undefined => {
    if (shapeAt(track, t)) return undefined;
    const last = track.keyframes.filter((kf) => kf.t <= t).pop();
    return last?.off && t - last.t < 0.9 / fps ? last : undefined;
  };
  const deletedNow = tracks.flatMap((track) => { const shape = deletedAt(track); return shape ? [{ track, shape }] : []; });
  const selected = tracks.find((track) => track.id === selectedId);
  const selectedShape = selected ? shapeAt(selected, t) : null;
  const editableShape: Shape | undefined = selectedShape ?? (selected && deletedAt(selected));
  const currentKeyframe = selected?.keyframes.find((kf) => sameInstant(kf.t, t));
  const editingKeyframe = Boolean(currentKeyframe);
  const keyframeCount = tracks.reduce((sum, track) => sum + track.keyframes.filter((kf) => !kf.off).length, 0);
  const classFor = (id: number) => classes.find((item) => item.id === id);

  const extractFrames = async (): Promise<File[]> => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) throw new Error("sin video");
    video.pause();
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("sin canvas");
    const base = file.name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_") || "video";
    const frames: File[] = [];
    for (let i = 0; i < times.length; i++) {
      setProgress(`Extrayendo frame ${i + 1}/${times.length}…`);
      await new Promise<void>((resolve) => {
        const onSeeked = () => { video.removeEventListener("seeked", onSeeked); resolve(); };
        video.addEventListener("seeked", onSeeked);
        video.currentTime = times[i];
      });
      ctx.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (blob) frames.push(new File([blob], `${base}-f${String(i + 1).padStart(4, "0")}.jpg`, { type: "image/jpeg" }));
    }
    return frames;
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error && reason.message ? reason.message : "No se pudo procesar el video"); setBusy(false); setProgress(""); }
  };
  const confirmSample = () => run(async () => onFrames(await extractFrames()));
  const finishLabeling = () => run(async () => {
    const frames = await extractFrames();
    setProgress("Creando job…");
    const { job, tasks, skipped } = await createJobWithImages(projectId, jobName, frames);
    for (let i = 0; i < times.length; i++) {
      const annotations = annotationsAt(tracks, times[i]);
      if (!annotations.length) continue;
      const task = tasks.get(i);
      if (!task) continue; // frame que ya estaba en el proyecto
      setProgress(`Guardando anotaciones ${i + 1}/${times.length}…`);
      await api(`/api/tasks/${task.id}/annotations`, { method: "PUT", body: JSON.stringify({ annotations, done: true }) });
    }
    onJobCreated(job.id, skipped);
  });
  const exportTimeline = () => {
    const content = {
      version: 1,
      video: { name: file.name, duration, fps },
      coordinate_system: "normalized_0_1",
      sampling: { mode, interval: amount, times },
      classes,
      tracks: tracks.map((track) => ({
        id: track.id,
        class_id: track.classId,
        shape: track.shape,
        keyframes: track.keyframes.map((kf) => ({ time: kf.t, visible: !kf.off, x: kf.x, y: kf.y, width: kf.w, height: kf.h, points: kf.points })),
      })),
      frames: times.map((time, index) => ({ index, time, annotations: annotationsAt(tracks, time) })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${file.name.replace(/\.[^.]+$/, "")}-timeline.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play(); else video.pause();
  };
  const seek = (value: number) => {
    stepped.current = false;
    frameTime.current = value;
    if (videoRef.current) videoRef.current.currentTime = value;
    setT(value);
  };
  // Desplaza desde el inicio del frame visible para que `t` siga alineado a los frames.
  const shiftTime = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.min(Math.max(frameTime.current + seconds, 0), duration);
    stepped.current = video.paused;
    frameTime.current = target;
    // El margen evita caer en el frame anterior por redondeo; rVFC corrige después al inicio exacto.
    video.currentTime = Math.min(target + 0.002, duration);
    setT(target);
  };
  const stepFrame = (direction: 1 | -1) => {
    videoRef.current?.pause();
    shiftTime(direction / fps);
  };
  const syncTime = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget;
    if (!stepped.current && !HAS_FRAME_CALLBACK) frameTime.current = video.currentTime;
    setT(stepped.current ? frameTime.current : video.currentTime);
  };
  const selectKeyframe = (track: Track, keyframe: Keyframe) => {
    videoRef.current?.pause();
    setKeyframeMenu(undefined);
    setSelectedId(track.id);
    switchTool("select");
    seek(keyframe.t);
  };
  const openKeyframeMenu = (track: Track, keyframe: Keyframe, x: number, y: number) => {
    selectKeyframe(track, keyframe);
    setKeyframeMenu({ trackId: track.id, t: keyframe.t, x: Math.min(Math.max(x, 120), window.innerWidth - 120), y, time: keyframe.t.toFixed(2), error: "" });
  };
  const assignClass = (classId: number) => {
    setDefaultClassId(classId);
    if (selected) setTracks(tracks.map((track) => track.id === selected.id ? { ...track, classId } : track));
  };
  const switchTool = (next: Tool) => {
    setTool(next);
    if (next !== "polygon") { setPolyDraft([]); setPolyCursor(undefined); }
  };
  const upsertKeyframe = (trackId: string, keyframe: Keyframe) => {
    const kf = withBounds(keyframe);
    setTracks((current) => current.map((track) => track.id === trackId
      ? { ...track, keyframes: [...track.keyframes.filter((item) => !sameInstant(item.t, kf.t)), kf].sort((a, b) => a.t - b.t) }
      : track));
  };
  // Eliminar es un keyframe más: el objeto deja de existir desde el tiempo actual
  // y la forma visible en ese momento queda como su posición final.
  const markDeleted = () => {
    if (!selected || !selectedShape) return;
    const rest = selected.keyframes.filter((kf) => !sameInstant(kf.t, t));
    const next = [...rest, { t, off: true, x: selectedShape.x, y: selectedShape.y, w: selectedShape.w, h: selectedShape.h, points: selectedShape.points }].sort((a, b) => a.t - b.t);
    if (!next.some((kf) => !kf.off)) { removeTrack(selected.id); return; }
    setTracks(tracks.map((track) => track.id === selected.id ? { ...track, keyframes: next } : track));
  };
  const removeTrack = (id: string) => {
    setTracks(tracks.filter((track) => track.id !== id));
    if (selectedId === id) setSelectedId(undefined);
  };
  const retimeKeyframe = () => {
    if (!keyframeMenu) return;
    const track = tracks.find((item) => item.id === keyframeMenu.trackId);
    const source = track?.keyframes.find((item) => item.t === keyframeMenu.t);
    const value = Number(keyframeMenu.time);
    if (!track || !source) { setKeyframeMenu(undefined); return; }
    if (!keyframeMenu.time.trim() || !Number.isFinite(value)) { setKeyframeMenu({ ...keyframeMenu, error: "Escribe un tiempo válido" }); return; }
    const nextTime = Math.min(Math.max(value, 0), duration);
    if (track.keyframes.some((item) => item !== source && sameInstant(item.t, nextTime))) { setKeyframeMenu({ ...keyframeMenu, error: "Ya existe otro keyframe en ese instante" }); return; }
    setTracks(tracks.map((item) => item.id === track.id ? { ...item, keyframes: [...item.keyframes.filter((kf) => kf !== source), { ...source, t: nextTime }].sort((a, b) => a.t - b.t) } : item));
    seek(nextTime);
    setKeyframeMenu(undefined);
  };
  const deleteKeyframe = () => {
    if (!keyframeMenu) return;
    const track = tracks.find((item) => item.id === keyframeMenu.trackId);
    if (!track) { setKeyframeMenu(undefined); return; }
    const remaining = track.keyframes.filter((item) => item.t !== keyframeMenu.t);
    if (!remaining.some((item) => !item.off)) removeTrack(track.id);
    else setTracks(tracks.map((item) => item.id === track.id ? { ...item, keyframes: remaining } : item));
    setKeyframeMenu(undefined);
  };

  // Atajos al estilo del etiquetador; se resuscribe en cada render para tener closures frescos.
  useEffect(() => {
    if (step !== "label") return;
    const onKey = (event: KeyboardEvent) => {
      if (busy || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if (event.code === "Space") { event.preventDefault(); togglePlay(); }
      else if (event.key === "Escape") { setPolyDraft([]); setPolyCursor(undefined); setKeyframeMenu(undefined); }
      else if (event.key === "b" || event.key === "B") switchTool("draw");
      else if (event.key === "p" || event.key === "P") switchTool("polygon");
      else if (event.key === "v" || event.key === "V") switchTool("select");
      else if (event.key === "Backspace" && polyDraft.length) setPolyDraft(polyDraft.slice(0, -1));
      else if (event.key === "Delete" || event.key === "Backspace") markDeleted();
      else if (/^[1-9]$/.test(event.key)) { const cls = classes[Number(event.key) - 1]; if (cls) assignClass(cls.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!keyframeMenu) return;
    const close = () => setKeyframeMenu(undefined);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [keyframeMenu]);

  const norm = (clientX: number, clientY: number): Point => {
    const rect = stageRef.current!.getBoundingClientRect();
    return { x: Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1), y: Math.min(Math.max((clientY - rect.top) / rect.height, 0), 1) };
  };
  const closePolygon = () => {
    if (polyDraft.length < 3) return;
    if (selected?.shape === "polygon") upsertKeyframe(selected.id, { t, x: 0, y: 0, w: 0, h: 0, points: polyDraft });
    else {
      const id = crypto.randomUUID();
      setTracks([...tracks, { id, classId: defaultClassId, shape: "polygon", keyframes: [withBounds({ t, x: 0, y: 0, w: 0, h: 0, points: polyDraft })] }]);
      setSelectedId(id);
    }
    setPolyDraft([]);
    setPolyCursor(undefined);
  };
  const onStageDown = (event: React.PointerEvent) => {
    if (busy || event.button !== 0) return;
    const point = norm(event.clientX, event.clientY);
    if (tool === "select") { setSelectedId(undefined); return; }
    if (tool === "polygon") { setPolyDraft([...polyDraft, point]); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    drawStart.current = point;
    setDraft({ x: point.x, y: point.y, w: 0, h: 0 });
  };
  // Prepara un arrastre; si la forma está borrada en este frame, se edita su keyframe "off" sin revivirla.
  const beginEdit = (track: Track): Shape | undefined => {
    const live = shapeAt(track, t);
    const deleted = live ? undefined : deletedAt(track);
    editingOff.current = deleted?.t;
    return live ?? deleted;
  };
  const onStageMove = (event: React.PointerEvent) => {
    const point = norm(event.clientX, event.clientY);
    const at = editingOff.current === undefined ? { t } : { t: editingOff.current, off: true };
    if (vertexEdit.current) {
      const { id, index, origPoints } = vertexEdit.current;
      upsertKeyframe(id, { ...at, x: 0, y: 0, w: 0, h: 0, points: origPoints.map((vertex, j) => j === index ? point : vertex) });
      return;
    }
    if (moving.current) {
      const { id, startX, startY, orig } = moving.current;
      if (orig.points) {
        const dx = Math.max(-orig.x, Math.min(1 - orig.x - orig.w, point.x - startX));
        const dy = Math.max(-orig.y, Math.min(1 - orig.y - orig.h, point.y - startY));
        upsertKeyframe(id, { ...at, x: 0, y: 0, w: 0, h: 0, points: orig.points.map((vertex) => ({ x: vertex.x + dx, y: vertex.y + dy })) });
      } else {
        const x = Math.min(Math.max(orig.x + point.x - startX, 0), 1 - orig.w);
        const y = Math.min(Math.max(orig.y + point.y - startY, 0), 1 - orig.h);
        upsertKeyframe(id, { ...at, x, y, w: orig.w, h: orig.h });
      }
      return;
    }
    if (resizing.current) {
      const { id, handle, orig } = resizing.current;
      let left = orig.x;
      let right = orig.x + orig.w;
      let top = orig.y;
      let bottom = orig.y + orig.h;
      if (handle === "nw" || handle === "sw" || handle === "w") left = Math.max(0, Math.min(point.x, right - MIN_BOX));
      else if (handle === "ne" || handle === "se" || handle === "e") right = Math.min(1, Math.max(point.x, left + MIN_BOX));
      if (handle === "nw" || handle === "ne" || handle === "n") top = Math.max(0, Math.min(point.y, bottom - MIN_BOX));
      else if (handle === "sw" || handle === "se" || handle === "s") bottom = Math.min(1, Math.max(point.y, top + MIN_BOX));
      upsertKeyframe(id, { ...at, x: left, y: top, w: right - left, h: bottom - top });
      return;
    }
    if (tool === "polygon") { if (polyDraft.length) setPolyCursor(point); return; }
    if (!draft) return;
    const start = drawStart.current;
    setDraft({ x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), w: Math.abs(point.x - start.x), h: Math.abs(point.y - start.y) });
  };
  const onStageUp = () => {
    if (moving.current || resizing.current || vertexEdit.current) { moving.current = undefined; resizing.current = undefined; vertexEdit.current = undefined; return; }
    if (!draft) return;
    if (draft.w >= MIN_BOX && draft.h >= MIN_BOX) {
      if (selected?.shape === "box") upsertKeyframe(selected.id, { t, ...draft });
      else {
        const id = crypto.randomUUID();
        setTracks([...tracks, { id, classId: defaultClassId, shape: "box", keyframes: [{ t, ...draft }] }]);
        setSelectedId(id);
      }
    }
    setDraft(undefined);
  };
  const onShapeDown = (event: React.PointerEvent, track: Track) => {
    if (tool !== "select" || busy) return;
    event.stopPropagation();
    setSelectedId(track.id);
    const shape = beginEdit(track);
    if (!shape) return;
    const point = norm(event.clientX, event.clientY);
    stageRef.current?.setPointerCapture(event.pointerId);
    moving.current = { id: track.id, startX: point.x, startY: point.y, orig: shape };
  };
  const onHandleDown = (event: React.PointerEvent, track: Track, handle: ResizeHandle) => {
    if (busy || event.button !== 0) return;
    const shape = beginEdit(track);
    if (!shape) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedId(track.id);
    stageRef.current?.setPointerCapture(event.pointerId);
    resizing.current = { id: track.id, handle, orig: shape };
  };
  const onVertexDown = (event: React.PointerEvent, track: Track, index: number) => {
    if (busy || event.button !== 0) return;
    const shape = beginEdit(track);
    if (!shape?.points) return;
    event.preventDefault();
    event.stopPropagation();
    stageRef.current?.setPointerCapture(event.pointerId);
    vertexEdit.current = { id: track.id, index, origPoints: shape.points };
  };

  const videoProps = {
    ref: videoRef,
    src: videoUrl,
    onLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => {
      setDuration(event.currentTarget.duration);
      if (event.currentTarget.videoHeight) setAspect(event.currentTarget.videoWidth / event.currentTarget.videoHeight);
    },
    onTimeUpdate: syncTime,
    onSeeked: syncTime,
    onPlay: () => { stepped.current = false; setPlaying(true); },
    onPause: () => setPlaying(false),
    onError: () => setError("El navegador no puede decodificar este video (prueba MP4/H.264 o WebM)"),
  };
  const sampling = (compact: boolean) => (
    <div className="sampling-controls">
      <select value={mode} onChange={(event) => setMode(event.target.value as SampleMode)} disabled={busy}>
        <option value="seconds">Cada N segundos</option>
        <option value="frames">Cada N frames</option>
      </select>
      <input type="number" min={mode === "seconds" ? 0.2 : 1} step={mode === "seconds" ? 0.1 : 1} value={amount} onChange={(event) => setAmount(Number(event.target.value))} disabled={busy} />
      <span className="sampling-count">≈ {times.length} imágenes{mode === "frames" ? ` · ${fps} fps${compact ? "" : " estimados (reproduce para afinar)"}` : ""}</span>
    </div>
  );

  if (step === "label") return <div className="annotator video-annotator">
    <header className="annotator-header">
      <div className="annotator-file"><button className="icon-button" onClick={() => setStep("choose")} disabled={busy}><ArrowLeft size={19} /></button><div><strong>{file.name}</strong><span>{busy && progress ? progress : `${tracks.length} objetos · ${keyframeCount} keyframes`}</span></div></div>
      <span />
      <div className="video-export-actions"><button className="secondary" disabled={busy || !tracks.length} onClick={exportTimeline}><Download size={15} /> Exportar timeline</button><button className="primary save-button" disabled={busy || !times.length} onClick={() => void finishLabeling()}>{busy ? "Procesando…" : <><Check size={16} /> Finalizar y crear job</>}</button></div>
    </header>
    <aside className="annotation-panel">
      <div className="panel-heading"><span>Objetos</span><span className="count-badge">{tracks.length}</span></div>
      <div className="class-list"><span className="eyebrow">CLASE ACTIVA</span>
        {classes.map((item, index) => <button key={item.id} className={(selected ? selected.classId : defaultClassId) === item.id ? "selected" : ""} onClick={() => assignClass(item.id)}><i style={{ background: item.color }} /><span>{item.name}</span><kbd>{index + 1}</kbd></button>)}
      </div>
      <div className="annotation-list"><span className="eyebrow">OBJETOS</span>
        {tracks.map((track, index) => { const cls = classFor(track.classId); const alive = track.keyframes.filter((kf) => !kf.off).length; return <button key={track.id} className={selectedId === track.id ? "selected" : ""} onClick={() => { setSelectedId(track.id); switchTool("select"); }}>{track.shape === "polygon" ? <Pentagon size={14} style={{ color: cls?.color }} /> : <Square size={14} style={{ color: cls?.color }} />}<span>{cls?.name || "Objeto"} {index + 1} · {alive} kf</span>{selectedId === track.id && <Trash2 size={14} onClick={(event) => { event.stopPropagation(); removeTrack(track.id); }} />}</button>; })}
        {!tracks.length && <p>Dibuja una caja o un polígono sobre el video para crear un objeto; selecciona sus keyframes en la pista para corregirlos.</p>}
      </div>
      <div className="shortcut-help"><span><kbd>B</kbd> Caja</span><span><kbd>P</kbd> Polígono</span><span><kbd>V</kbd> Seleccionar</span><span><kbd>Espacio</kbd> Play/Pausa</span><span><kbd>Supr</kbd> Eliminar desde aquí</span></div>
    </aside>
    <main className={`annotation-stage tool-${tool}`}>
      <div className="canvas-scroll"><div className="canvas-document video-document" ref={stageRef} style={{ width: `min(100%, calc((100vh - 280px) * ${aspect}))` }} onPointerDown={onStageDown} onPointerMove={onStageMove} onPointerUp={onStageUp} onPointerCancel={onStageUp} onPointerLeave={() => { if (!moving.current && !resizing.current && !vertexEdit.current) setPolyCursor(undefined); }}>
        <video {...videoProps} />
        <svg className="annotation-canvas" viewBox="0 0 1 1" preserveAspectRatio="none">
          {tracks.map((track) => {
            const shape = shapeAt(track, t);
            if (!shape) return null;
            const style = { stroke: classFor(track.classId)?.color || "#a78bfa" };
            const className = track.id === selectedId ? "selected-annotation" : "";
            return shape.points
              ? <polygon key={track.id} className={className} points={pointsAttr(shape.points)} style={style} onPointerDown={(event) => onShapeDown(event, track)} />
              : <rect key={track.id} className={className} x={shape.x} y={shape.y} width={shape.w} height={shape.h} style={style} onPointerDown={(event) => onShapeDown(event, track)} />;
          })}
          {deletedNow.map(({ track, shape }) => shape.points
            ? <polygon key={track.id} className="deleted-annotation" points={pointsAttr(shape.points)} onPointerDown={(event) => onShapeDown(event, track)} />
            : <rect key={track.id} className="deleted-annotation" x={shape.x} y={shape.y} width={shape.w} height={shape.h} onPointerDown={(event) => onShapeDown(event, track)} />)}
          {draft && <rect x={draft.x} y={draft.y} width={draft.w} height={draft.h} style={{ stroke: classFor(selected?.shape === "box" ? selected.classId : defaultClassId)?.color || "#a78bfa" }} />}
          {polyDraft.length > 0 && <polyline className="polygon-draft" points={pointsAttr([...polyDraft, ...(polyCursor ? [polyCursor] : [])])} style={{ stroke: classFor(selected?.shape === "polygon" ? selected.classId : defaultClassId)?.color || "#a78bfa" }} />}
        </svg>
        {deletedNow.map(({ track, shape }) => <span key={track.id} className="selection-tag deleted-tag" style={{ left: `${shape.x * 100}%`, top: `${shape.y * 100}%` }}>Borrado</span>)}
        {selected && selectedShape && <span className="selection-tag" style={{ left: `${selectedShape.x * 100}%`, top: `${selectedShape.y * 100}%`, borderColor: classFor(selected.classId)?.color }}>{classFor(selected.classId)?.name || "Objeto"} · seleccionado</span>}
        {tool === "polygon" && polyDraft.map((point, index) => index === 0
          ? <button key={index} type="button" className="polygon-vertex first-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title={polyDraft.length >= 3 ? "Cerrar polígono" : "Primer vértice"} aria-label="Cerrar polígono" onPointerDown={(event) => { event.stopPropagation(); closePolygon(); }} />
          : <span key={index} className="polygon-vertex" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />)}
        {tool === "select" && selected?.shape === "box" && editableShape && HANDLES.map((handle) => {
          const x = handle === "nw" || handle === "sw" || handle === "w" ? editableShape.x : handle === "ne" || handle === "se" || handle === "e" ? editableShape.x + editableShape.w : editableShape.x + editableShape.w / 2;
          const y = handle === "nw" || handle === "ne" || handle === "n" ? editableShape.y : handle === "sw" || handle === "se" || handle === "s" ? editableShape.y + editableShape.h : editableShape.y + editableShape.h / 2;
          return <button key={handle} type="button" className={`resize-handle resize-${handle}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} title="Arrastra para redimensionar" aria-label="Redimensionar caja" onPointerDown={(event) => onHandleDown(event, selected, handle)} />;
        })}
        {tool === "select" && selected?.shape === "polygon" && editableShape?.points && editableShape.points.map((point, index) => <button key={index} type="button" className="resize-handle polygon-edit-handle" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} title="Arrastra para mover el vértice" aria-label={`Mover vértice ${index + 1}`} onPointerDown={(event) => onVertexDown(event, selected, index)} />)}
      </div></div>
      {tool === "polygon" && <div className="polygon-hint">{polyDraft.length >= 3 ? "Pulsa el primer vértice para cerrar el polígono" : "Haz clic en el video para agregar vértices"}</div>}
      {error && <div className="error-message annotator-error">{error}</div>}
      <div className="video-timeline">
        <div className="timeline-toolbar">
          <div className="timeline-transport">
            <button type="button" className="icon-button" onClick={() => shiftTime(-JUMP_SECONDS)} disabled={busy} title="Retroceder 5 segundos" aria-label="Retroceder 5 segundos"><ChevronsLeft size={16} /></button>
            <button type="button" className="icon-button" onClick={() => stepFrame(-1)} disabled={busy} title="Retroceder 1 frame" aria-label="Retroceder 1 frame"><StepBack size={16} /></button>
            <button className="icon-button" onClick={togglePlay} disabled={busy} title="Reproducir / pausar (Espacio)" aria-label={playing ? "Pausar" : "Reproducir"}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <button type="button" className="icon-button" onClick={() => stepFrame(1)} disabled={busy} title="Avanzar 1 frame" aria-label="Avanzar 1 frame"><StepForward size={16} /></button>
            <button type="button" className="icon-button" onClick={() => shiftTime(JUMP_SECONDS)} disabled={busy} title="Avanzar 5 segundos" aria-label="Avanzar 5 segundos"><ChevronsRight size={16} /></button>
          </div>
          <span className="sampling-count">{t.toFixed(2)}s / {duration.toFixed(2)}s</span>
          {selected && <span className={`keyframe-mode ${editingKeyframe ? "editing" : ""}`}>{editingKeyframe ? "Editando keyframe" : "Al editar se creará un keyframe"}</span>}
          {selected && currentKeyframe && <button type="button" className="icon-button" title="Gestionar keyframe" aria-label="Gestionar keyframe" disabled={busy} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); openKeyframeMenu(selected, currentKeyframe, rect.left + rect.width / 2, rect.top - 8); }}><MoreVertical size={16} /></button>}
          {sampling(true)}
        </div>
        <div className="timeline-editor">
          <div className="timeline-scrubber"><span>Keyframes</span><div className="timeline-wrap"><input aria-label="Posición del video" type="range" min={0} max={duration} step={0.01} value={t} onChange={(event) => seek(Number(event.target.value))} disabled={busy} /></div></div>
          <div className="timeline-tracks">
            {tracks.map((track, index) => <div className={`timeline-track ${selectedId === track.id ? "selected" : ""}`} key={track.id}>
              <button type="button" className="timeline-track-name" onClick={() => { setSelectedId(track.id); switchTool("select"); }}><i style={{ background: classFor(track.classId)?.color }} /><span>{classFor(track.classId)?.name || "Objeto"} {index + 1}</span></button>
              <div className="timeline-lane">
                {track.keyframes.map((kf) => <button type="button" key={kf.t} className={`timeline-keyframe ${kf.off ? "off" : ""} ${sameInstant(kf.t, t) && selectedId === track.id ? "active" : ""}`} style={{ left: `${kf.t / (duration || 1) * 100}%` }} title={`${kf.off ? "Fin de visibilidad" : "Editar keyframe"} · ${kf.t.toFixed(2)} s`} aria-label={`${kf.off ? "Seleccionar fin de visibilidad" : "Editar keyframe"} de ${classFor(track.classId)?.name || "objeto"} en ${kf.t.toFixed(2)} segundos`} onClick={() => selectKeyframe(track, kf)} onContextMenu={(event) => { event.preventDefault(); openKeyframeMenu(track, kf, event.clientX, event.clientY - 8); }} disabled={busy} />)}
              </div>
            </div>)}
            {!tracks.length && <p className="timeline-empty">Dibuja sobre el video para crear la primera pista.</p>}
          </div>
        </div>
      </div>
    </main>
    <aside className="tool-rail">
      <button className={tool === "select" ? "active" : ""} title="Seleccionar y mover (V)" onClick={() => switchTool("select")}><MousePointer2 size={20} /></button>
      <button className={tool === "draw" ? "active" : ""} title="Caja / keyframe (B)" onClick={() => switchTool("draw")}><Square size={20} /></button>
      <button className={tool === "polygon" ? "active" : ""} title="Polígono / keyframe (P)" onClick={() => switchTool("polygon")}><Pentagon size={20} /></button>
      <button title="Eliminar desde este instante (Supr)" disabled={!selectedShape} onClick={markDeleted}><Trash2 size={20} /></button>
      <span />
      <button className="tool-confirm" title="Finalizar y crear job" disabled={busy || !times.length} onClick={() => void finishLabeling()}><Check size={20} /></button>
    </aside>
    {keyframeMenu && <section className="keyframe-menu" role="dialog" aria-label="Gestionar keyframe" style={{ left: keyframeMenu.x, top: keyframeMenu.y }} onClick={(event) => event.stopPropagation()}>
      <button type="button" className="icon-button keyframe-menu-close" aria-label="Cerrar" onClick={() => setKeyframeMenu(undefined)}><X size={14} /></button>
      <strong>Gestionar keyframe</strong>
      <label>Tiempo en segundos<input autoFocus type="number" min={0} max={duration} step={0.01} value={keyframeMenu.time} onChange={(event) => setKeyframeMenu({ ...keyframeMenu, time: event.target.value, error: "" })} onKeyDown={(event) => { if (event.key === "Enter") retimeKeyframe(); if (event.key === "Escape") setKeyframeMenu(undefined); }} /></label>
      {keyframeMenu.error && <p className="keyframe-menu-error">{keyframeMenu.error}</p>}
      <div><button type="button" className="primary" onClick={retimeKeyframe}>Guardar tiempo</button><button type="button" className="danger-button" onClick={deleteKeyframe}><Trash2 size={14} /> Eliminar</button></div>
    </section>}
    <canvas ref={canvasRef} hidden />
  </div>;

  return <div className="video-step-page"><div className="video-step">
    <div className="video-step-header">
      <h2><Scissors size={18} /> {file.name}</h2>
      <button className="back-link" onClick={onCancel} disabled={busy}><X size={15} /> Cancelar</button>
    </div>
    {step === "choose" && <div className="video-choose">
      <button className="video-option" onClick={() => setStep("sample")}>
        <Scissors size={22} /><strong>Dividir en frames</strong>
        <small>Extrae imágenes cada N segundos o frames; pasan a la lista y se etiquetan como siempre.</small>
      </button>
      {allowLabeling && <button className="video-option" onClick={() => setStep("label")}>
        <Tags size={22} /><strong>Etiquetar video y dividir</strong>
        <small>Dibuja cajas o polígonos sobre el video con keyframes interpolados; cada frame queda anotado al crear el job.</small>
      </button>}
    </div>}
    {step === "sample" && <>
      <video {...videoProps} controls className="video-preview" />
      {sampling(false)}
      {error && <div className="error-message">{error}</div>}
      {progress && <div className="sampling-count">{progress}</div>}
      <div className="video-actions">
        <button className="secondary" onClick={() => setStep("choose")} disabled={busy}>Volver</button>
        <button className="primary" onClick={() => void confirmSample()} disabled={busy || !times.length}>{busy ? "Extrayendo…" : `Extraer ${times.length} imágenes`}</button>
      </div>
    </>}
    <canvas ref={canvasRef} hidden />
  </div></div>;
}
