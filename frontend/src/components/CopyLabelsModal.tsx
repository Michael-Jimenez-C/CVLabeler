import { useMemo, useState } from "react";
import { Copy, X } from "lucide-react";
import { api } from "../api";
import type { Job, LabelClass, Project } from "../types";

interface Props {
  project: Project;
  projects: Project[];
  onClose: () => void;
  onDone: (job: Job) => void;
}

const NEW_CLASS = "new";

function defaultTarget(item: LabelClass, target?: Project): string {
  const match = target?.classes.find((label) => label.name.trim().toLowerCase() === item.name.trim().toLowerCase());
  return match ? String(match.id) : NEW_CLASS;
}

export default function CopyLabelsModal({ project, projects, onClose, onDone }: Props) {
  const targets = useMemo(() => projects.filter((item) => item.id !== project.id && item.project_type_id === project.project_type_id), [projects, project]);
  const [targetId, setTargetId] = useState<number | undefined>(targets[0]?.id);
  const target = targets.find((item) => item.id === targetId);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [includeUnlabeled, setIncludeUnlabeled] = useState(false);
  const [jobTag, setJobTag] = useState(`Copia de ${project.name}`.slice(0, 100));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ job: Job; copied: number; skipped: number }>();
  const targetFor = (item: LabelClass) => mapping[item.id] ?? defaultTarget(item, target);
  const compatible = (item: LabelClass, label: LabelClass) => project.project_type_id !== 3 || (item.keypoints?.length ?? 0) === (label.keypoints?.length ?? 0);
  const annotationCount = project.classes.filter((item) => selected.has(item.id)).reduce((sum, item) => sum + (project.class_counts[item.id] || 0), 0);
  const changeTarget = (id: number) => { setTargetId(id); setMapping({}); };
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const copy = async () => {
    if (!target) return;
    setBusy(true);
    setError("");
    try {
      const classes = project.classes.filter((item) => selected.has(item.id)).map((item) => {
        const value = targetFor(item);
        return { source_id: item.id, target_id: value === NEW_CLASS ? null : Number(value) };
      });
      const result = await api<{ job: Job; copied: number; skipped: number }>(`/api/projects/${project.id}/copy-labels`, { method: "POST", body: JSON.stringify({ target_project_id: target.id, classes, include_unlabeled: includeUnlabeled, job_tag: jobTag }) });
      if (result.skipped) setResult(result);
      else onDone(result.job);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  if (result) return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="copy-result-title"><h2 id="copy-result-title">Etiquetas copiadas</h2><p>{result.copied} {result.copied === 1 ? "imagen añadida" : "imágenes añadidas"}. {result.skipped} {result.skipped === 1 ? "se omitió porque ya estaba" : "se omitieron porque ya estaban"} en el proyecto destino; sus anotaciones no cambiaron.</p><div className="modal-actions"><button className="primary" autoFocus onClick={() => onDone(result.job)}>Abrir job</button></div></section></div>;

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}><section className="modal merge-modal copy-labels-modal" role="dialog" aria-modal="true" aria-labelledby="copy-labels-title"><button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={18} /></button><span className="eyebrow">COPIAR ETIQUETAS · {project.name.toUpperCase()}</span><h2 id="copy-labels-title">Copiar etiquetas</h2><p>Crea un job nuevo en el proyecto destino con las mismas imágenes y solo las anotaciones de las clases elegidas. Las imágenes que ya estén en el destino se omiten. El proyecto de origen no cambia.</p>
    {!targets.length ? <p className="merge-empty">No hay otros proyectos de tipo {project.project_type} en este workspace.</p> : <>
      <label>Proyecto destino<select value={targetId} onChange={(event) => changeTarget(Number(event.target.value))}>{targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <div className="merge-toolbar"><span>Clases a copiar · {selected.size}</span><button onClick={() => setSelected(new Set(project.classes.map((item) => item.id)))}>Todas</button><button onClick={() => setSelected(new Set())}>Limpiar</button></div>
      <div className="merge-list">{project.classes.map((item) => <div className={`merge-option copy-class-option ${selected.has(item.id) ? "selected" : ""}`} key={item.id}>
        <label><input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(item.id)} /><i className="class-swatch" style={{ background: item.color }} /><span className="merge-option-name">{item.name}</span><small>{project.class_counts[item.id] || 0}</small></label>
        <select aria-label={`Clase destino para ${item.name}`} disabled={!selected.has(item.id)} value={targetFor(item)} onChange={(event) => setMapping({ ...mapping, [item.id]: event.target.value })}>
          {!target?.classes.some((label) => label.name.trim().toLowerCase() === item.name.trim().toLowerCase()) && <option value={NEW_CLASS}>Crear «{item.name}»</option>}
          {target?.classes.map((label) => <option key={label.id} value={label.id} disabled={!compatible(item, label)}>→ {label.name}</option>)}
        </select>
      </div>)}</div>
      <label className="checkbox-row"><input type="checkbox" checked={includeUnlabeled} onChange={(event) => setIncludeUnlabeled(event.target.checked)} /> Incluir también imágenes sin anotaciones de esas clases</label>
      <label>Nombre del job<input value={jobTag} onChange={(event) => setJobTag(event.target.value)} maxLength={100} required /></label>
    </>}
    <div className="distribution-note"><Copy size={16} /><span>{selected.size ? `${annotationCount} anotaciones de ${selected.size} ${selected.size === 1 ? "clase" : "clases"}. Las imágenes se comparten, no se duplican en el almacenamiento.` : "Selecciona al menos una clase."}</span></div>
    {error && <div className="error-message">{error}</div>}
    <div className="modal-actions"><button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !target || !selected.size || !jobTag.trim()} onClick={() => void copy()}>{busy ? "Copiando…" : "Copiar etiquetas"}</button></div>
  </section></div>;
}
