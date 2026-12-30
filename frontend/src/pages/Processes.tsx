import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { api } from "../api";
import { AccountMenu, Brand } from "../components/Layout";
import { isOperationActive } from "../types";
import type { ProjectOperation, User } from "../types";

const STATUS_LABELS: Record<ProjectOperation["status"], string> = { queued: "En cola", running: "En curso", completed: "Completada", failed: "Falló" };

function resultText({ result }: ProjectOperation): string {
  const copied = `${result.copied} ${result.copied === 1 ? "imagen añadida" : "imágenes añadidas"}.`;
  return result.skipped ? `${copied} ${result.skipped} ${result.skipped === 1 ? "se omitió porque ya estaba" : "se omitieron porque ya estaban"} en el destino.` : copied;
}

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function Processes({ user, navigate, onLogout }: Props) {
  const [items, setItems] = useState<ProjectOperation[]>();
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    api<ProjectOperation[]>("/api/project-operations").then((data) => { if (active) { setItems(data); setError(""); } }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [tick]);
  const working = !!items?.some(isOperationActive);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 3000);
    return () => window.clearInterval(timer);
  }, [working]);

  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><AccountMenu user={user} navigate={navigate} onLogout={onLogout} /></header>
    <main className="projects-content organization-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">WORKSPACE</span><h1>Procesos en segundo plano</h1><p>Últimas fusiones de proyectos y copias de etiquetas. Puedes salir de esta página: siguen en el servidor.</p></div></div>
      {error && <div className="error-message">{error}</div>}
      {items && !items.length && <p className="merge-empty">Aún no hay procesos en este workspace.</p>}
      <div className="process-list">{items?.map((item) => <div className="import-row" key={item.id}>
    <span className="model-info">
      <strong>{item.kind === "merge" ? "Fusionar" : "Copiar etiquetas"}: {item.source_names.join(", ")} → {item.target_name}</strong>
      <small>{new Date(item.created_at).toLocaleString("es")}</small>
      {item.status === "running" && item.total > 0 && <progress className="import-progress" aria-label="Avance" max={item.total} value={item.processed} />}
      {item.status === "completed" && item.kind === "copy_labels" && <small>{resultText(item)}</small>}
      {item.error && <small className="request-error">{item.error}</small>}
    </span>
    <span className={`request-status ${item.status}`}>{STATUS_LABELS[item.status]}{item.status === "running" && item.total > 0 ? ` ${item.processed}/${item.total}` : ""}</span>
    {item.status === "completed" ? <button className="secondary" onClick={() => navigate(item.result.job_id ? `/jobs/${item.result.job_id}` : `/projects/${item.target_project_id}`)}>{item.result.job_id ? "Ver job" : "Ver proyecto"}</button> : <span />}
  </div>)}</div>
    </main>
  </div>;
}
