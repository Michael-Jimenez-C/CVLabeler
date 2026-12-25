import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Plus } from "lucide-react";
import { api } from "../api";
import type { TagCount } from "../types";

const MAX_BULK = 1000;
const MAX_TAGS = 20;

export type TagTarget = { resource_ids: number[] } | { task_ids: string[] } | { job_id: number };

interface Props {
  target: TagTarget;
  count: number;
  /** Tags de cada imagen elegida; en un job se consultan al servidor. */
  imageTags?: string[][];
  onClose: () => void;
  onDone: (add: string[], remove: string[]) => void;
}

/** Peticiones de hasta 1000 imágenes; un job entero va en una sola. */
function batches(target: TagTarget): TagTarget[] {
  if ("job_id" in target) return [target];
  const result: TagTarget[] = [];
  if ("task_ids" in target) for (let at = 0; at < target.task_ids.length; at += MAX_BULK) result.push({ task_ids: target.task_ids.slice(at, at + MAX_BULK) });
  else for (let at = 0; at < target.resource_ids.length; at += MAX_BULK) result.push({ resource_ids: target.resource_ids.slice(at, at + MAX_BULK) });
  return result;
}

/** Misma normalización que `normalize_tag` en el servidor. */
const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

export default function TagsModal({ target, count, imageTags, onClose, onDone }: Props) {
  const [known, setKnown] = useState<string[]>();
  const [used, setUsed] = useState<Map<string, number>>(new Map());
  // Solo lo que cambia: true añade el tag a todas las imágenes y false lo quita.
  const [changes, setChanges] = useState<Map<string, boolean>>(new Map());
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // El modal se monta para un único destino, que no cambia mientras está abierto.
  useEffect(() => {
    const load = async () => {
      const [all, inJob] = await Promise.all([
        api<TagCount[]>("/api/tags"),
        "job_id" in target ? api<TagCount[]>(`/api/tags?job_id=${target.job_id}`) : [],
      ]);
      const counts = new Map(inJob.map((tag) => [tag.name, tag.count]));
      imageTags?.forEach((tags) => tags.forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1)));
      setUsed(counts);
      setKnown(all.map((tag) => tag.name));
    };
    load().catch((reason) => setError(reason.message));
  }, []);

  const typed = normalize(text);
  const names = known || [];
  const options = names.filter((tag) => tag.includes(typed));
  const canCreate = !!known && !!typed && !names.includes(typed);
  const stateOf = (tag: string): boolean | "mixed" => {
    const total = used.get(tag) || 0;
    return changes.get(tag) ?? (total === 0 ? false : total >= count || "mixed");
  };
  const toggle = (tag: string) => {
    const total = used.get(tag) || 0;
    const next = new Map(changes);
    if (total > 0 && total < count) {
      // En parte de las imágenes: añadir a todas, quitar de todas y dejar como estaba.
      if (!next.has(tag)) next.set(tag, true);
      else if (next.get(tag)) next.set(tag, false);
      else next.delete(tag);
    } else if (next.has(tag)) next.delete(tag);
    else next.set(tag, !total);
    setChanges(next);
  };
  const create = () => {
    setKnown([typed, ...names]);
    setChanges(new Map(changes).set(typed, true));
    setText("");
  };
  const add = [...changes].filter(([, value]) => value).map(([tag]) => tag);
  const remove = [...changes].filter(([, value]) => !value).map(([tag]) => tag);
  const tooMany = add.length > MAX_TAGS || remove.length > MAX_TAGS;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changes.size || tooMany) return;
    setBusy(true);
    setError("");
    try {
      for (const batch of batches(target)) await api("/api/resources/tags", { method: "PATCH", body: JSON.stringify({ ...batch, add, remove }) });
      onDone(add, remove);
      onClose();
    } catch (reason) { setError((reason as Error).message); setBusy(false); }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <form className="modal tags-modal" role="dialog" aria-modal="true" aria-labelledby="tags-title" onSubmit={submit} onKeyDown={(event) => { if (event.key === "Escape" && !busy) onClose(); }}>
      <span className="eyebrow">{count} {count === 1 ? "IMAGEN" : "IMÁGENES"}</span>
      <h2 id="tags-title">Tags</h2>
      <p>Pertenecen a la imagen: se ven en todos los proyectos que la usan.{"job_id" in target && " Se aplican a las imágenes que el job tiene ahora, no a las que se suban después."}</p>
      <label>Buscar o crear<input autoFocus value={text} maxLength={50} placeholder="cliente:acme" disabled={busy} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
        if (event.key !== "Enter" || !typed) return;
        event.preventDefault();
        if (canCreate) create();
      }} /></label>
      {canCreate && <button type="button" className="secondary tag-create" disabled={busy} onClick={create}><Plus size={15} /> Crear «{typed}»</button>}
      {options.length > 0 && <div className="tag-options">{options.map((tag) => {
        const state = stateOf(tag);
        const total = used.get(tag) || 0;
        return <label className="checkbox-row" key={tag}><input type="checkbox" checked={state === true} ref={(input) => { if (input) input.indeterminate = state === "mixed"; }} disabled={busy} onChange={() => toggle(tag)} /><span>{tag}</span>{state === "mixed" && <small>en {total} de {count}</small>}</label>;
      })}</div>}
      {known && !names.length && !typed && <p>Aún no hay tags en el workspace. Escribe uno para crearlo.</p>}
      {tooMany && <div className="error-message">Cambia como máximo {MAX_TAGS} tags a la vez.</div>}
      {error && <div className="error-message" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !changes.size || tooMany}>{busy ? "Guardando…" : "Guardar"}</button></div>
    </form>
  </div>;
}
