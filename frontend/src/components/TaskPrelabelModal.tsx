import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { PredictionModel, TaskData, TaskPrelabel } from "../types";
import { ModelPicker } from "./PrelabelModels";

interface Props {
  taskId: string;
  models: PredictionModel[];
  selected?: number;
  onSelect: (id: number) => void;
  hasContent: boolean;
  onResult: (data: TaskData) => void;
  onClose: () => void;
}

const POLL_MS = 1500;

export default function TaskPrelabelModal({ taskId, models, selected, onSelect, hasContent, onResult, onClose }: Props) {
  const [request, setRequest] = useState<TaskPrelabel>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Al cerrar el modal se descarta cualquier respuesta que siga en camino.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

  const stop = (text: string) => { setBusy(false); setRequest(undefined); setMessage(text); };
  const receive = (result: TaskPrelabel) => {
    if (!open.current) return;
    const rejected = result.summary?.rejected[0];
    if (result.prediction) {
      if (result.prediction.annotations.length || result.prediction.caption || result.prediction.qa?.length) onResult(result.prediction);
      else stop("El modelo no encontró nada en esta imagen. Las anotaciones no cambiaron.");
    } else if (rejected) stop(`El resultado del modelo no es válido: ${rejected.error}`);
    else if (result.status === "failed" || result.status === "expired" || result.status === "completed") stop(result.error || "El modelo no devolvió ningún resultado.");
    else setRequest({ ...result });
  };

  useEffect(() => {
    if (!request) return;
    const timer = setTimeout(() => {
      api<TaskPrelabel>(`/api/tasks/${taskId}/prelabel/${request.id}`).then(receive).catch((reason) => { if (open.current) stop(reason.message); });
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [request, taskId]);

  const start = async () => {
    setBusy(true);
    setMessage("");
    try { receive(await api<TaskPrelabel>(`/api/tasks/${taskId}/prelabel`, { method: "POST", body: JSON.stringify({ model_id: selected }) })); }
    catch (reason) { if (open.current) stop((reason as Error).message); }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <section className="modal task-prelabel-modal" role="dialog" aria-modal="true" aria-labelledby="task-prelabel-title">
      <button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose}><X size={18} /></button>
      <span className="eyebrow">SOLO ESTA IMAGEN</span>
      <h2 id="task-prelabel-title">Preetiquetar imagen</h2>
      <p>{hasContent ? "El resultado reemplazará lo que ya tiene la imagen. Puedes recuperarlo con Deshacer." : "El resultado queda pendiente hasta que lo edites o lo guardes."}</p>
      <ModelPicker models={models} selected={selected} disabled={busy} onSelect={onSelect} />
      {busy && <div className="operation-progress" role="progressbar" aria-label="Esperando al modelo"><i /></div>}
      {request && <div className="distribution-note">{request.status === "queued" ? "En cola: el worker la procesará en cuanto esté libre." : "El modelo está procesando la imagen."} Si cierras, el resultado solo se aplicará si la imagen sigue vacía y pendiente.</div>}
      {message && <div className="error-message" role="alert">{message}</div>}
      <div className="modal-actions"><button className="secondary" onClick={onClose}>{busy ? "Cerrar sin esperar" : "Cancelar"}</button><button className="primary" onClick={() => void start()} disabled={busy || selected === undefined}>{busy ? "Esperando al modelo…" : "Preetiquetar"}</button></div>
    </section>
  </div>;
}
