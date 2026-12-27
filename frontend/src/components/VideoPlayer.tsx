import { useEffect, useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { ChevronsLeft, ChevronsRight, Maximize, Pause, Play, StepBack, StepForward, Volume2, VolumeX } from "lucide-react";

const JUMP_SECONDS = 5;
const HAS_FRAME_CALLBACK = "requestVideoFrameCallback" in HTMLVideoElement.prototype;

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

/** Reproducción por frames de un `<video>` que recibe `videoProps`. `mount` cambia cuando el elemento se vuelve a crear. */
export function useVideoPlayback(url: string, mount?: unknown) {
  const [duration, setDuration] = useState(0);
  const [fps, setFps] = useState(30);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [unplayable, setUnplayable] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameTime = useRef(0); // inicio del frame visible
  const stepped = useRef(false); // el último desplazamiento fue con los botones: `t` se alinea al inicio del frame
  const measuring = useRef(false); // buscando la duración de un video que no la declara

  // Reproduce unos frames en un video aparte y silenciado para conocer los fps antes de avanzar por frame.
  useEffect(() => {
    const probe = document.createElement("video");
    probe.muted = true;
    probe.onerror = () => setUnplayable(true);
    probe.onloadedmetadata = () => setUnplayable(!probe.videoWidth);
    probe.src = url;
    let samples = 0;
    const stop = watchFps(probe, (estimate) => { setFps(estimate); if (++samples >= 20) probe.pause(); });
    void probe.play().catch(() => undefined);
    return () => { probe.onerror = null; stop(); probe.pause(); probe.removeAttribute("src"); probe.load(); };
  }, [url]);

  // Afina los fps mientras suena el video (rVFC) y mantiene `t` sincronizado.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !HAS_FRAME_CALLBACK) return;
    let alive = true;
    const callback: VideoFrameRequestCallback = (_now, meta) => {
      if (!alive) return;
      if (!video.seeking && !measuring.current) {
        frameTime.current = meta.mediaTime;
        if (!video.paused || stepped.current) setT(meta.mediaTime);
      }
      video.requestVideoFrameCallback(callback);
    };
    video.requestVideoFrameCallback(callback);
    const stop = watchFps(video, setFps);
    return () => { alive = false; stop(); };
  }, [url, mount]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined); else video.pause();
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
  const syncTime = (event: SyntheticEvent<HTMLVideoElement>) => {
    if (measuring.current) return;
    const video = event.currentTarget;
    if (!stepped.current && !HAS_FRAME_CALLBACK) frameTime.current = video.currentTime;
    setT(stepped.current ? frameTime.current : video.currentTime);
  };
  const syncDuration = (event: SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget;
    if (Number.isFinite(video.duration)) {
      setDuration(video.duration);
      if (measuring.current) { measuring.current = false; seek(0); }
    } else if (!measuring.current) {
      // Los WebM grabados en el navegador no declaran su duración: se conoce al saltar al final.
      measuring.current = true;
      video.currentTime = Number.MAX_SAFE_INTEGER;
    }
  };
  const videoProps = {
    ref: videoRef,
    src: url,
    onLoadedMetadata: syncDuration,
    onDurationChange: syncDuration,
    onTimeUpdate: syncTime,
    onSeeked: syncTime,
    onPlay: () => { stepped.current = false; setPlaying(true); },
    onPause: () => setPlaying(false),
  };
  return { videoRef, videoProps, duration, fps, t, playing, unplayable, togglePlay, seek, shiftTime, stepFrame };
}

interface ControlProps { playback: ReturnType<typeof useVideoPlayback>; disabled?: boolean }

export function VideoTransport({ playback: { playing, t, duration, togglePlay, shiftTime, stepFrame }, disabled }: ControlProps) {
  return <>
    <div className="timeline-transport">
      <button type="button" className="icon-button" onClick={() => shiftTime(-JUMP_SECONDS)} disabled={disabled} title="Retroceder 5 segundos" aria-label="Retroceder 5 segundos"><ChevronsLeft size={16} /></button>
      <button type="button" className="icon-button" onClick={() => stepFrame(-1)} disabled={disabled} title="Retroceder 1 frame" aria-label="Retroceder 1 frame"><StepBack size={16} /></button>
      <button type="button" className="icon-button" onClick={togglePlay} disabled={disabled} title="Reproducir / pausar (Espacio)" aria-label={playing ? "Pausar" : "Reproducir"}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
      <button type="button" className="icon-button" onClick={() => stepFrame(1)} disabled={disabled} title="Avanzar 1 frame" aria-label="Avanzar 1 frame"><StepForward size={16} /></button>
      <button type="button" className="icon-button" onClick={() => shiftTime(JUMP_SECONDS)} disabled={disabled} title="Avanzar 5 segundos" aria-label="Avanzar 5 segundos"><ChevronsRight size={16} /></button>
    </div>
    <span className="sampling-count">{t.toFixed(2)}s / {duration.toFixed(2)}s</span>
  </>;
}

export function VideoScrubber({ playback: { t, duration, seek }, disabled }: ControlProps) {
  return <input aria-label="Posición del video" type="range" min={0} max={duration} step={0.01} value={t} onChange={(event) => seek(Number(event.target.value))} disabled={disabled} />;
}

/** Video completo con los mismos controles que el etiquetado de video. */
export default function VideoPlayer({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const playback = useVideoPlayback(url);
  const [muted, setMuted] = useState(false);
  const player = useRef<HTMLDivElement>(null);
  const disabled = !playback.duration;

  // Se resuscribe en cada render para tener closures frescos. Fuera del reproductor no roba el espacio a los botones.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey || document.querySelector(".modal-backdrop")) return;
      const target = event.target instanceof HTMLElement ? event.target : undefined;
      if (target?.closest("button, input, textarea, select") && !player.current?.contains(target)) return;
      event.preventDefault();
      if (!event.repeat && !disabled) playback.togglePlay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void player.current?.requestFullscreen?.().catch(() => undefined);
  };
  return <div className="video-player" ref={player}>
    <div className="video-player-frame"><video {...playback.videoProps} poster={`${url}?thumb=true`} preload="metadata" muted={muted} playsInline aria-label={name} onClick={playback.togglePlay} onError={onError} /></div>
    <div className="timeline-toolbar">
      <VideoTransport playback={playback} disabled={disabled} />
      <div className="timeline-wrap"><VideoScrubber playback={playback} disabled={disabled} /></div>
      <button type="button" className="icon-button" onClick={() => setMuted(!muted)} title={muted ? "Activar sonido" : "Silenciar"} aria-label={muted ? "Activar sonido" : "Silenciar"}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
      {document.fullscreenEnabled && <button type="button" className="icon-button" onClick={toggleFullscreen} title="Pantalla completa" aria-label="Pantalla completa"><Maximize size={16} /></button>}
    </div>
  </div>;
}
