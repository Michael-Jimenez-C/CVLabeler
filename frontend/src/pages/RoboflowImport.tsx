import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Eye, EyeOff, FolderKanban, KeyRound, Link2, Trash2 } from "lucide-react";
import { api } from "../api";
import type { RoboflowConnection, RoboflowProject, RoboflowProjectDetail, User } from "../types";
import ConfirmModal from "../components/ConfirmModal";
import { ImportForm, ImportLayout, RoboflowProjectRow } from "../components/ImportShared";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function RoboflowImport({ user, navigate, onLogout }: Props) {
  const [connections, setConnections] = useState<RoboflowConnection[]>([]);
  const [connectionId, setConnectionId] = useState<number>();
  const [projects, setProjects] = useState<RoboflowProject[]>([]);
  const [projectId, setProjectId] = useState<string>();
  const [detail, setDetail] = useState<RoboflowProjectDetail>();
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [removing, setRemoving] = useState<RoboflowConnection>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const loadConnections = async (select?: number) => {
    try {
      const data = await api<RoboflowConnection[]>("/api/integrations/roboflow");
      setConnections(data);
      setConnectionId((current) => select ?? (data.some((item) => item.id === current) ? current : data[0]?.id));
    } catch (reason) {
      setError((reason as Error).message);
    }
  };
  useEffect(() => { void loadConnections(); }, []);

  useEffect(() => {
    setProjects([]);
    setProjectId(undefined);
    setDetail(undefined);
    if (!connectionId) return;
    let active = true;
    setLoading(true);
    setError("");
    api<RoboflowProject[]>(`/api/integrations/roboflow/${connectionId}/projects`)
      .then((data) => { if (active) setProjects(data); })
      .catch((reason) => { if (active) setError(reason.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connectionId]);

  useEffect(() => {
    setDetail(undefined);
    if (!connectionId || !projectId) return;
    let active = true;
    setError("");
    api<RoboflowProjectDetail>(`/api/integrations/roboflow/${connectionId}/projects/${encodeURIComponent(projectId)}`)
      .then((data) => { if (active) setDetail(data); })
      .catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [connectionId, projectId]);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const connection = await api<RoboflowConnection>("/api/integrations/roboflow", { method: "POST", body: JSON.stringify({ api_key: apiKey.trim() }) });
      setApiKey("");
      await loadConnections(connection.id);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await api(`/api/integrations/roboflow/${removing.id}`, { method: "DELETE" });
      setRemoving(undefined);
      await loadConnections();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const connection = connections.find((item) => item.id === connectionId);

  return <ImportLayout user={user} navigate={navigate} onLogout={onLogout} active="roboflow" reloadKey={reloadKey}>
    <section className="organization-card">
      <div className="organization-card-heading"><KeyRound size={18} /><h2>Conectar Roboflow</h2></div>
      <p>Cada API key de Roboflow pertenece a un solo workspace. Añade una por workspace; se guardan cifradas y nunca se vuelven a mostrar. La encuentras en Roboflow, en Settings → API Keys.</p>
      <form onSubmit={(event) => void connect(event)}>
        <label className="organization-field">API key privada
          <div className="password-field"><input type={showKey ? "text" : "password"} value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" spellCheck={false} maxLength={255} required /><button type="button" aria-label={showKey ? "Ocultar API key" : "Mostrar API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>
        </label>
        <button className="primary" disabled={busy || apiKey.trim().length < 8}><Link2 size={17} />{busy ? "Conectando…" : "Conectar"}</button>
      </form>
    </section>
    <section className="organization-card">
      <div className="organization-card-heading"><Link2 size={18} /><h2>Workspaces conectados</h2><span>{connections.length}</span></div>
      {!connections.length ? <p>Aún no hay workspaces de Roboflow conectados.</p> : <div className="model-list">{connections.map((item) => <div key={item.id} className={`import-option${item.id === connectionId ? " selected" : ""}`}>
        <button type="button" className="import-option-main" aria-pressed={item.id === connectionId} onClick={() => setConnectionId(item.id)}><span className="model-info"><strong>{item.name}</strong><small>{item.workspace}</small></span></button>
        <button type="button" className="icon-button" title={`Desconectar ${item.name}`} onClick={() => setRemoving(item)}><Trash2 size={16} /></button>
      </div>)}</div>}
    </section>
    {connection && <section className="organization-card organization-wide">
      <div className="organization-card-heading"><FolderKanban size={18} /><h2>Proyectos de {connection.name}</h2><span>{projects.length}</span></div>
      {error && <div className="error-message">{error}</div>}
      {loading ? <p>Cargando proyectos…</p> : !projects.length ? <p>Este workspace no tiene proyectos visibles con esta API key.</p> : <div className="import-columns">
        <div className="model-list import-project-list">{projects.map((item) => <RoboflowProjectRow key={item.id} project={item} selected={item.id === projectId} onSelect={() => setProjectId(item.id)} />)}</div>
        <div>{detail ? <ImportForm key={`${connection.id}-${detail.project.id}`} detail={detail} source="roboflow" credentialId={connection.id} workspace={connection.workspace} onQueued={() => setReloadKey((value) => value + 1)} /> : <p className="import-note">{projectId ? "Cargando versiones…" : "Elige un proyecto para ver sus versiones."}</p>}</div>
      </div>}
    </section>}
    {!connection && error && <div className="error-message organization-wide">{error}</div>}
    {removing && <ConfirmModal title={`Desconectar ${removing.name}`} message="Se borrará la API key guardada. Las importaciones en cola que la usen fallarán; los proyectos ya importados se conservan." confirmLabel="Desconectar" busy={busy} onConfirm={() => void disconnect()} onClose={() => setRemoving(undefined)} />}
  </ImportLayout>;
}
