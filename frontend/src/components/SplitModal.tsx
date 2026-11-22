import { useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { Job, SplitProportions } from "../types";

interface Props {
  jobs: Job[];
  target: "review" | "dataset";
  onClose: () => void;
  onDone: () => Promise<void>;
}

const SPLIT_META = [
  { key: "train", label: "Train", color: "#8b5cf6" },
  { key: "valid", label: "Valid", color: "#38bdf8" },
  { key: "test", label: "Test", color: "#f59e0b" },
] as const;

export default function SplitModal({ jobs, target, onClose, onDone }: Props) {
  const canKeep = jobs.some((job) => job.has_splits);
  const [keep, setKeep] = useState(canKeep);
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const imageCount = jobs.reduce((sum, job) => sum + job.image_count, 0);
  const setBoundary = (handle: 1 | 2, value: number) => {
    setProportions((current) => {
      const trainEnd = handle === 1 ? Math.min(value, current.train + current.valid) : current.train;
      const validEnd = handle === 2 ? Math.max(value, trainEnd) : current.train + current.valid;
      const train = Math.max(0, Math.min(100, trainEnd));
      const valid = Math.max(0, Math.min(100, validEnd)) - train;
      return { train, valid, test: 100 - train - valid };
    });
  };
  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      for (const job of jobs) {
        await api(`/api/jobs/${job.id}`, {
          method: "PATCH",
          body: JSON.stringify(keep
            ? { status: target === "review" ? 2 : 3, keep_splits: true }
            : { status: target === "review" ? 2 : 3, split_proportions: proportions }),
        });
      }
      await onDone();
      onClose();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="split-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">DISTRIBUCIÓN · {imageCount} IMÁGENES</span><h2 id="split-title">Divide el dataset</h2><p>{keep ? "Se conservará el reparto train/valid/test actual de estas imágenes." : <>{target === "review" ? "Al enviar a revisión" : "Al aprobar para dataset"}, arrastra los controles para ajustar el reparto entre train, valid y test.{jobs.length > 1 ? ` Se aplicará la misma proporción a los ${jobs.length} jobs.` : ""}</>}</p>
    {canKeep && <label className="keep-splits-option"><input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} disabled={busy} /><span><strong>Dejar splits actuales</strong><small>Conserva el reparto train/valid/test ya asignado a estas imágenes.</small></span></label>}
    {!keep && <>
      <div className="split-slider-labels">{SPLIT_META.map(({ key, label, color }) => <div className="split-slider-label" key={key}><strong style={{ color }}>{proportions[key]}%</strong><span className="split-slider-tag" style={{ color, borderColor: color }}>{label}</span><small>≈ {Math.round(imageCount * proportions[key] / 100)} imágenes</small></div>)}</div>
      <SplitSlider proportions={proportions} disabled={busy} onBoundary={setBoundary} />
      <div className="distribution-note"><span>El reparto siempre suma 100%. Las imágenes se eligen aleatoriamente dentro de cada split.</span></div>
    </>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !jobs.length} onClick={() => void confirm()}>{busy ? "Distribuyendo…" : keep ? "Continuar" : "Repartir y continuar"}</button></div>
  </section></div>;
}

function SplitSlider({ proportions, disabled, onBoundary }: { proportions: SplitProportions; disabled: boolean; onBoundary: (handle: 1 | 2, value: number) => void }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const boundaries: Array<{ handle: 1 | 2; value: number; label: string }> = [
    { handle: 1, value: proportions.train, label: "Límite train/valid" },
    { handle: 2, value: proportions.train + proportions.valid, label: "Límite valid/test" },
  ];
  const startDrag = (handle: 1 | 2) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    event.preventDefault();
    const move = (pointer: PointerEvent) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect?.width) return;
      onBoundary(handle, Math.round(((pointer.clientX - rect.left) / rect.width) * 100));
    };
    const stop = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };
  const onKeyDown = (handle: 1 | 2) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const delta = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const current = handle === 1 ? proportions.train : proportions.train + proportions.valid;
    onBoundary(handle, current + delta);
  };
  return <div className="split-slider"><div className="split-slider-track" ref={trackRef}>
    <div className="split-slider-seg split-slider-seg-train" style={{ width: `${proportions.train}%` }} />
    <div className="split-slider-seg split-slider-seg-valid" style={{ width: `${proportions.valid}%` }} />
    <div className="split-slider-seg split-slider-seg-test" style={{ width: `${proportions.test}%` }} />
    {boundaries.map(({ handle, value, label }) => <button key={handle} type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="split-slider-handle" style={{ left: `${value}%` }} disabled={disabled} onPointerDown={startDrag(handle)} onKeyDown={onKeyDown(handle)} />)}
  </div></div>;
}
