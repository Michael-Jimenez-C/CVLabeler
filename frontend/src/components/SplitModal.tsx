import { useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { Job, SplitProportions } from "../types";
import SplitSlider, { applyBoundary, SplitLabels, SplitModeSelector } from "./SplitSlider";

interface Props {
  jobs: Job[];
  target: "review" | "dataset";
  onClose: () => void;
  onDone: () => Promise<void>;
}

export default function SplitModal({ jobs, target, onClose, onDone }: Props) {
  const canKeep = jobs.some((job) => job.has_splits);
  const [keep, setKeep] = useState(canKeep);
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const totalCount = jobs.reduce((sum, job) => sum + job.image_count, 0);
  const annotatedCount = jobs.reduce((sum, job) => sum + job.annotated_count, 0);
  const imageCount = target === "dataset" ? annotatedCount : totalCount;
  const pendingCount = totalCount - imageCount;
  const nothingToAdd = target === "dataset" && !annotatedCount;
  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      for (const job of jobs) {
        if (target === "dataset" && !job.annotated_count) continue;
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
    {canKeep && <SplitModeSelector keep={keep} disabled={busy} onChange={setKeep} />}
    {!keep && <>
      <SplitLabels proportions={proportions} imageCount={imageCount} />
      <SplitSlider proportions={proportions} disabled={busy} onBoundary={(handle, value) => setProportions((current) => applyBoundary(current, handle, value))} />
      <div className="distribution-note"><span>El reparto siempre suma 100%. Las imágenes se eligen aleatoriamente dentro de cada split.</span></div>
    </>}
    {nothingToAdd ? <div className="distribution-note"><span>No hay imágenes etiquetadas que agregar al dataset.</span></div> : pendingCount > 0 && <div className="distribution-note"><span>Solo se {imageCount === 1 ? "agregará la imagen etiquetada" : `agregarán las ${imageCount} etiquetadas`}. {pendingCount === 1 ? "La que queda sin etiquetar pasará" : `Las ${pendingCount} sin etiquetar pasarán`} a un job aparte en etiquetado.</span></div>}
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !jobs.length || nothingToAdd} onClick={() => void confirm()}>{busy ? "Distribuyendo…" : keep ? "Continuar" : "Repartir y continuar"}</button></div>
  </section></div>;
}
