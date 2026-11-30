import type { SplitProportions } from "../types";

export const SPLIT_META = [
  { key: "train", label: "Train", color: "#8b5cf6" },
  { key: "valid", label: "Valid", color: "#38bdf8" },
  { key: "test", label: "Test", color: "#f59e0b" },
] as const;

export function applyBoundary(current: SplitProportions, handle: 1 | 2, value: number): SplitProportions {
  const trainEnd = handle === 1 ? Math.min(value, current.train + current.valid) : current.train;
  const validEnd = handle === 2 ? Math.max(value, trainEnd) : current.train + current.valid;
  const train = Math.max(0, Math.min(100, trainEnd));
  const valid = Math.max(0, Math.min(100, validEnd)) - train;
  return { train, valid, test: 100 - train - valid };
}

export function SplitModeSelector({ keep, disabled, onChange }: { keep: boolean; disabled: boolean; onChange: (keep: boolean) => void }) {
  return <div className="split-mode-selector" role="group" aria-label="Modo de reparto">
    <button type="button" className={keep ? "selected" : ""} aria-pressed={keep} disabled={disabled} onClick={() => onChange(true)}><strong>Dejar splits actuales</strong><small>Conserva el reparto existente.</small></button>
    <button type="button" className={!keep ? "selected" : ""} aria-pressed={!keep} disabled={disabled} onClick={() => onChange(false)}><strong>Seleccionar splits</strong><small>Define un nuevo reparto.</small></button>
  </div>;
}

export function SplitLabels({ proportions, imageCount }: { proportions: SplitProportions; imageCount: number }) {
  return <div className="split-slider-labels">{SPLIT_META.map(({ key, label, color }) => <div className="split-slider-label" key={key}><strong style={{ color }}>{proportions[key]}%</strong><span className="split-slider-tag" style={{ color, borderColor: color }}>{label}</span><small>≈ {Math.round(imageCount * proportions[key] / 100)} imágenes</small></div>)}</div>;
}

export default function SplitSlider({ proportions, disabled, onBoundary }: { proportions: SplitProportions; disabled: boolean; onBoundary: (handle: 1 | 2, value: number) => void }) {
  const boundaries: Array<{ handle: 1 | 2; value: number; label: string }> = [
    { handle: 1, value: proportions.train, label: "Límite train/valid" },
    { handle: 2, value: proportions.train + proportions.valid, label: "Límite valid/test" },
  ];
  const startDrag = (handle: 1 | 2) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    event.preventDefault();
    const track = event.currentTarget.parentElement as HTMLDivElement;
    const move = (pointer: PointerEvent) => {
      const rect = track?.getBoundingClientRect();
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
  return <div className="split-slider"><div className="split-slider-track">
    <div className="split-slider-seg split-slider-seg-train" style={{ width: `${proportions.train}%` }} />
    <div className="split-slider-seg split-slider-seg-valid" style={{ width: `${proportions.valid}%` }} />
    <div className="split-slider-seg split-slider-seg-test" style={{ width: `${proportions.test}%` }} />
    {boundaries.map(({ handle, value, label }) => <button key={handle} type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="split-slider-handle" style={{ left: `${value}%` }} disabled={disabled} onPointerDown={startDrag(handle)} onKeyDown={onKeyDown(handle)} />)}
  </div></div>;
}
