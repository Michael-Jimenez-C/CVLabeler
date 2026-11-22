import { useState } from "react";
import { Shuffle, X } from "lucide-react";
import { api } from "../api";
import type { Job, SplitProportions } from "../types";

interface Props {
  jobs: Job[];
  target: "review" | "dataset";
  onClose: () => void;
  onDone: () => Promise<void>;
}

export default function SplitModal({ jobs, target, onClose, onDone }: Props) {
  const [proportions, setProportions] = useState<SplitProportions>({ train: 70, valid: 20, test: 10 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const total = proportions.train + proportions.valid + proportions.test;
  const imageCount = jobs.reduce((sum, job) => sum + job.image_count, 0);
  const update = (split: keyof SplitProportions, value: number) => {
    setProportions((current) => ({ ...current, [split]: value }));
  };
  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      for (const job of jobs) {
        await api(`/api/jobs/${job.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: target === "review" ? 2 : 3, split_proportions: proportions }),
        });
      }
      await onDone();
      onClose();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="split-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">DISTRIBUCIÓN · {imageCount} IMÁGENES</span><h2 id="split-title">Divide el dataset</h2><p>{target === "review" ? "Al enviar a revisión" : "Al aprobar para dataset"}, las imágenes se repartirán aleatoriamente entre train, valid y test.{jobs.length > 1 ? ` Se aplicará la misma proporción a los ${jobs.length} jobs.` : ""}</p>
    <div className="split-fields">{(["train", "valid", "test"] as const).map((split) => <label key={split}><span>{split} (%)</span><input type="number" min={0} max={100} step={1} value={proportions[split]} onChange={(event) => update(split, Number(event.target.value))} disabled={busy} /><small>{split === "train" ? "Entrenamiento" : split === "valid" ? "Validación" : "Prueba"}</small></label>)}</div>
    <div className="distribution-note"><Shuffle size={16} /><span>El programa elige las imágenes aleatoriamente. Las proporciones deben sumar <strong className={total === 100 ? "split-total-valid" : "split-total-invalid"}>{total}%</strong>.</span></div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || total !== 100 || !jobs.length} onClick={() => void confirm()}>{busy ? "Distribuyendo…" : "Repartir y continuar"}</button></div>
  </section></div>;
}
