import { useMemo, useState } from "react";
import { Combine, Search, X } from "lucide-react";
import { api } from "../api";
import type { Job } from "../types";

interface Props {
  job: Job;
  jobs: Job[];
  onClose: () => void;
  onDone: () => Promise<void>;
}

export default function MergeModal({ job, jobs, onClose, onDone }: Props) {
  const [selected, setSelected] = useState<Set<number>>(new Set([job.id]));
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = useMemo(() => jobs.filter((item) => item.tag.toLowerCase().includes(search.toLowerCase())), [jobs, search]);
  const chosen = jobs.filter((item) => selected.has(item.id));
  const survivor = chosen.length ? chosen.reduce((top, item) => item.image_count > top.image_count ? item : top) : undefined;
  const totalImages = chosen.reduce((sum, item) => sum + item.image_count, 0);
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const merge = async () => {
    if (!survivor) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/jobs/${survivor.id}/merge`, { method: "POST", body: JSON.stringify({ job_ids: chosen.filter((item) => item.id !== survivor.id).map((item) => item.id) }) });
      await onDone();
      onClose();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal merge-modal" role="dialog" aria-modal="true" aria-labelledby="merge-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">FUSIONAR · {jobs.length} JOBS EN ESTA COLUMNA</span><h2 id="merge-title">Fusionar jobs</h2><p>El job seleccionado con más imágenes se conserva y recibe todas las imágenes; los demás quedan vacíos y desaparecen del board.</p>
    <div className="merge-search"><Search size={15} /><input autoFocus placeholder="Buscar jobs…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
    <div className="merge-toolbar"><span>{selected.size} seleccionados</span><button onClick={() => setSelected(new Set(jobs.map((item) => item.id)))}>Todos</button><button onClick={() => setSelected(new Set())}>Limpiar</button></div>
    <div className="merge-list">{visible.map((item) => <label className={`merge-option ${selected.has(item.id) ? "selected" : ""}`} key={item.id}><input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(item.id)} /><span className="merge-option-name">{item.tag}</span>{survivor?.id === item.id && chosen.length > 1 && <span className="merge-survivor">se conserva</span>}<small>{item.image_count} imágenes</small></label>)}{!visible.length && <p className="merge-empty">Ningún job coincide con la búsqueda.</p>}</div>
    <div className="distribution-note"><Combine size={16} /><span>{chosen.length ? `${chosen.length} jobs con ${totalImages} imágenes en total.` : "Selecciona al menos dos jobs."}</span></div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || chosen.length < 2} onClick={() => void merge()}>{busy ? "Fusionando…" : `Fusionar ${chosen.length} jobs`}</button></div>
  </section></div>;
}
