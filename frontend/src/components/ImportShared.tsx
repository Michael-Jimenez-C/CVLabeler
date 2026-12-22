import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, CloudDownload, Copy, Globe, History, Layers, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { ImportJob, ImportMode, ImportSource, ImportStatus, Project, RoboflowProject, RoboflowProjectDetail, User } from "../types";
import { AccountMenu, Brand } from "./Layout";

const STATUS_LABELS: Record<ImportStatus, string> = {
  queued: "En cola",
  running: "Importando",
  completed: "Completada",
  failed: "Fallida",
};

const SOURCE_LABELS: Record<ImportSource, string> = { roboflow: "Roboflow", roboflow_universe: "Roboflow Universe" };

interface LayoutProps { user: User; navigate: (path: string) => void; onLogout: () => void; active: ImportSource; children: ReactNode; reloadKey: number }

export function ImportLayout({ user, navigate, onLogout, active, children, reloadKey }: LayoutProps) {
  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><AccountMenu user={user} navigate={navigate} onLogout={onLogout} /></header>
    <main className="projects-content organization-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">IMPORTAR DATOS</span><h1>{SOURCE_LABELS[active]}</h1><p>{active === "roboflow" ? "Conecta tus workspaces de Roboflow e importa un proyecto con sus anotaciones." : "Clona un proyecto público de Roboflow Universe que no pertenece a tus workspaces."}</p></div></div>
      <nav className="import-tabs" aria-label="Origen de la importación">
        <button className={active === "roboflow" ? "active" : ""} aria-current={active === "roboflow" ? "page" : undefined} onClick={() => navigate("/import/roboflow")}><CloudDownload size={16} /> Roboflow</button>
        <button className={active === "roboflow_universe" ? "active" : ""} aria-current={active === "roboflow_universe" ? "page" : undefined} onClick={() => navigate("/import/roboflow-universe")}><Globe size={16} /> Roboflow Universe</button>
      </nav>
      <div className="organization-grid import-grid">
        {children}
        <RecentImports navigate={navigate} reloadKey={reloadKey} />
      </div>
    </main>
  </div>;
}

export function RoboflowProjectRow({ project, selected, onSelect }: { project: RoboflowProject; selected: boolean; onSelect: () => void }) {
  return <button type="button" className={`import-option${selected ? " selected" : ""}`} disabled={!project.supported} aria-pressed={selected} onClick={onSelect} title={project.unsupported_reason || undefined}>
    <span className="model-info"><strong>{project.name}</strong><small>{project.type || "Tipo desconocido"} · {project.images} imágenes · {project.versions} {project.versions === 1 ? "versión" : "versiones"}</small>{!project.supported && <small className="request-error">{project.unsupported_reason}</small>}</span>
    {project.project_type && <span className="request-status">{project.project_type}</span>}
  </button>;
}

interface ImportFormProps {
  detail: RoboflowProjectDetail;
  source: ImportSource;
  credentialId: number;
  workspace: string;
  initialVersion?: number | null;
  onQueued: () => void;
}

export function ImportForm({ detail, source, credentialId, workspace, initialVersion, onQueued }: ImportFormProps) {
  const { project, versions } = detail;
  const ready = versions.filter((version) => !version.generating);
  const [version, setVersion] = useState<number | undefined>(ready.find((item) => item.number === initialVersion)?.number ?? ready[0]?.number);
  const [mode, setMode] = useState<ImportMode>(ready.length && (source === "roboflow_universe" || initialVersion) ? "version" : "clone");
  const [projects, setProjects] = useState<Project[]>([]);
  const [target, setTarget] = useState("new");
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [queued, setQueued] = useState(false);

  useEffect(() => { api<Project[]>("/api/projects").then(setProjects).catch(() => undefined); }, []);
  const compatible = projects.filter((item) => item.project_type_id === project.project_type_id);

  const submit = async () => {
    if (mode === "version" && !version) return;
    setBusy(true);
    setError("");
    try {
      await api<ImportJob>("/api/imports", { method: "POST", body: JSON.stringify({
        source,
        mode,
        credential_id: credentialId,
        workspace,
        project: project.id,
        version: mode === "version" ? version : null,
        target_project_id: target === "new" ? null : Number(target),
        project_name: target === "new" ? name : null,
      }) });
      setQueued(true);
      onQueued();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!project.supported) return <div className="error-message">{project.unsupported_reason}</div>;
  return <div className="import-form">
    <span className="nav-label">QUÉ IMPORTAR</span>
    <div className="import-modes">
      <button type="button" className={`import-option${mode === "clone" ? " selected" : ""}`} aria-pressed={mode === "clone"} disabled={queued} onClick={() => setMode("clone")}><Copy size={17} /><span className="model-info"><strong>Clonar proyecto</strong><small>Imágenes originales, con sus jobs, batches y posición en el dataset</small></span></button>
      <button type="button" className={`import-option${mode === "version" ? " selected" : ""}`} aria-pressed={mode === "version"} disabled={queued || !ready.length} onClick={() => setMode("version")}><Layers size={17} /><span className="model-info"><strong>Desde una versión</strong><small>{ready.length ? "Dataset ya generado, con su preprocesado y aumentos" : "Este proyecto no tiene versiones listas en Roboflow"}</small></span></button>
    </div>
    {mode === "version" && <><span className="nav-label">VERSIÓN</span>
    <div className="model-list">{ready.map((item) => <button type="button" key={item.number} className={`import-option${version === item.number ? " selected" : ""}`} aria-pressed={version === item.number} onClick={() => setVersion(item.number)}>
      <span className="model-info"><strong>v{item.number}{item.name ? ` · ${item.name}` : ""}</strong><small>{item.images} imágenes{item.splits.train !== undefined ? ` · ${item.splits.train ?? 0} train / ${item.splits.valid ?? 0} valid / ${item.splits.test ?? 0} test` : ""}</small></span>
    </button>)}</div></>}
    <span className="nav-label">DESTINO</span>
    <label className="organization-field">Proyecto de CVLabeler
      <select className="import-select" value={target} onChange={(event) => setTarget(event.target.value)}>
        <option value="new">Crear un proyecto nuevo ({project.project_type})</option>
        {compatible.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <small>Solo se ofrecen proyectos del mismo tipo. En uno existente, las clases se emparejan por nombre y se añaden las que falten.</small>
    </label>
    {target === "new" && <label className="organization-field">Nombre del proyecto nuevo<input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></label>}
    <p className="import-note">{mode === "version" ? "Se descarga el export de la versión (con su preprocesado y aumentos de Roboflow) y se crea un job en etiquetado con las imágenes, las anotaciones y los splits train/valid/test."
      : source === "roboflow" ? "Los batches quedan sin asignar, los jobs en etiquetado o revisión y las imágenes del dataset, en el dataset con su split. Se lee imagen por imagen, así que tarda más que una versión."
      : "Roboflow no muestra los jobs ni batches de proyectos ajenos: normalmente se importa su dataset actual con las imágenes originales. Se lee imagen por imagen, así que tarda más que una versión."}</p>
    {error && <div className="error-message">{error}</div>}
    {queued ? <div className="resource-notice"><RefreshCw size={18} /><p>Importación en cola. Puedes seguir su avance en «Importaciones recientes».</p></div>
      : <button className="primary" disabled={busy || (mode === "version" && !version) || (target === "new" && !name.trim())} onClick={() => void submit()}><CloudDownload size={17} />{busy ? "Preparando…" : "Importar"}</button>}
  </div>;
}

function RecentImports({ navigate, reloadKey }: { navigate: (path: string) => void; reloadKey: number }) {
  const [imports, setImports] = useState<ImportJob[]>([]);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    api<ImportJob[]>("/api/imports").then((data) => { if (active) { setImports(data); setError(""); } }).catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [reloadKey, tick]);

  const working = imports.some((item) => item.status === "queued" || item.status === "running");
  useEffect(() => {
    if (!working) return;
    const timer = window.setTimeout(() => setTick((value) => value + 1), 3000);
    return () => window.clearTimeout(timer);
  }, [working, imports]);

  return <section className="organization-card organization-wide">
    <div className="organization-card-heading"><History size={18} /><h2>Importaciones recientes</h2><span>{imports.length}</span></div>
    {error && <div className="error-message">{error}</div>}
    {!imports.length ? <p>Aún no hay importaciones en este workspace.</p> : <div className="model-list">{imports.map((item) => <div className="import-row" key={item.id}>
      <span className="model-info">
        <strong>{item.external_name}{item.mode === "version" ? ` v${item.version}` : ""} → {item.project_name}</strong>
        <small>{SOURCE_LABELS[item.source]} · {item.mode === "clone" ? "Clonado" : "Versión"} · {item.workspace}/{item.project} · {new Date(item.created_at).toLocaleString("es")}</small>
        {item.status === "running" && item.total > 0 && <progress className="import-progress" max={item.total} value={item.processed + item.skipped} />}
        {item.message && <small>{item.message}</small>}
        {item.error && <small className="request-error">{item.error}</small>}
      </span>
      <span className={`request-status ${item.status}`}>{STATUS_LABELS[item.status]}{item.status === "running" && item.total > 0 ? ` ${item.processed}/${item.total}` : ""}</span>
      {item.labeling_job_id && item.status !== "queued" ? <button className="secondary" onClick={() => navigate(`/jobs/${item.labeling_job_id}`)}>Ver job</button>
        : item.mode === "clone" && item.target_project_id && item.status !== "queued" ? <button className="secondary" onClick={() => navigate(`/projects/${item.target_project_id}`)}>Ver proyecto</button> : <span />}
    </div>)}</div>}
  </section>;
}
