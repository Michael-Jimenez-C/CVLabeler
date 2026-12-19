import { useState } from "react";
import { Search, Tags, X } from "lucide-react";
import { api } from "../api";
import type { LabelClass, PredictionModel } from "../types";

interface Props { model: PredictionModel; classes: LabelClass[]; onClose: () => void; onAdded: () => void }

const MAX_PROJECT_CLASSES = 30;
const MAX_NAME_LENGTH = 50;
const normalize = (name: string) => name.trim().toLowerCase();

export default function ModelClassesModal({ model, classes, onClose, onAdded }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const names = model.config.class_names || [];
  const projectNames = new Set(classes.map((item) => normalize(item.name)));
  const linked = (name: string) => projectNames.has(normalize(name)) || model.config.class_map?.[name] !== undefined;
  const selectable = (name: string) => !linked(name) && name.length <= MAX_NAME_LENGTH;
  const visible = names.filter((name) => normalize(name).includes(normalize(search)));
  const free = Math.max(0, MAX_PROJECT_CLASSES - classes.length);

  const toggle = (name: string) => setSelected((current) => {
    const next = new Set(current);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  const selectVisible = () => setSelected((current) => {
    const next = new Set(current);
    for (const name of visible.filter(selectable)) {
      if (next.size >= free) break;
      next.add(name);
    }
    return next;
  });
  const add = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/models/${model.id}/classes`, { method: "POST", body: JSON.stringify({ names: names.filter((name) => selected.has(name)) }) });
      onAdded();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal merge-modal model-classes-modal" role="dialog" aria-modal="true" aria-labelledby="model-classes-title">
    <button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button>
    <span className="eyebrow">CLASES DE {model.name.toUpperCase()}</span>
    <h2 id="model-classes-title">Agregar clases al proyecto</h2>
    <p>El modelo reconoce {names.length} {names.length === 1 ? "clase" : "clases"}. Las que selecciones se crearán en el proyecto; las predicciones de clases sin pareja se descartan.</p>
    {names.length > 10 && <div className="merge-search"><Search size={15} /><input value={search} aria-label="Buscar clase" placeholder="Buscar clase" onChange={(event) => setSearch(event.target.value)} /></div>}
    <div className="merge-toolbar"><span>Seleccionadas · {selected.size} de {free} disponibles</span><button type="button" disabled={busy} onClick={selectVisible}>Todas</button><button type="button" disabled={busy} onClick={() => setSelected(new Set())}>Limpiar</button></div>
    <div className="merge-list">{visible.map((name) => <label className={`merge-option ${selected.has(name) ? "selected" : ""}`} key={name}>
      <input type="checkbox" checked={linked(name) || selected.has(name)} disabled={busy || !selectable(name) || (!selected.has(name) && selected.size >= free)} onChange={() => toggle(name)} />
      <span className="merge-option-name" title={name}>{name}</span>
      {linked(name) ? <small>Ya en el proyecto</small> : name.length > MAX_NAME_LENGTH && <small>Nombre demasiado largo</small>}
    </label>)}</div>
    {!visible.length && <p className="merge-empty">Ninguna clase coincide con la búsqueda.</p>}
    <div className="distribution-note"><Tags size={16} /><span>Un proyecto admite hasta {MAX_PROJECT_CLASSES} clases y ya tiene {classes.length}.</span></div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button type="button" className="secondary" onClick={onClose} disabled={busy}>Ahora no</button><button type="button" className="primary" disabled={busy || !selected.size} onClick={() => void add()}>{busy ? "Agregando…" : "Agregar clases"}</button></div>
  </section></div>;
}
