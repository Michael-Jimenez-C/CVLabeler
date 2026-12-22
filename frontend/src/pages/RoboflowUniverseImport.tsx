import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Globe, KeyRound, Search } from "lucide-react";
import { api } from "../api";
import type { RoboflowConnection, UniverseProjectDetail, User } from "../types";
import { ImportForm, ImportLayout, RoboflowProjectRow } from "../components/ImportShared";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function RoboflowUniverseImport({ user, navigate, onLogout }: Props) {
  const [connections, setConnections] = useState<RoboflowConnection[]>();
  const [connectionId, setConnectionId] = useState<number>();
  const [reference, setReference] = useState("");
  const [detail, setDetail] = useState<UniverseProjectDetail>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    api<RoboflowConnection[]>("/api/integrations/roboflow")
      .then((data) => { setConnections(data); setConnectionId(data[0]?.id); })
      .catch((reason) => { setConnections([]); setError(reason.message); });
  }, []);

  const resolve = async (event: FormEvent) => {
    event.preventDefault();
    if (!connectionId) return;
    setBusy(true);
    setError("");
    setDetail(undefined);
    try {
      setDetail(await api<UniverseProjectDetail>("/api/integrations/roboflow/universe/resolve", { method: "POST", body: JSON.stringify({ credential_id: connectionId, reference: reference.trim() }) }));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return <ImportLayout user={user} navigate={navigate} onLogout={onLogout} active="roboflow_universe" reloadKey={reloadKey}>
    <section className="organization-card organization-wide">
      <div className="organization-card-heading"><Globe size={18} /><h2>Proyecto de Universe</h2></div>
      <p>Pega la URL del proyecto en universe.roboflow.com (por ejemplo <code>https://universe.roboflow.com/workspace/proyecto/dataset/3</code>) o escribe <code>workspace/proyecto</code>. Roboflow exige una API key para descargar, incluso los proyectos públicos, así que se usa la de uno de tus workspaces conectados.</p>
      {connections && !connections.length ? <div className="resource-notice"><KeyRound size={18} /><p>Primero conecta un workspace de Roboflow con su API key. <button className="link-button" onClick={() => navigate("/import/roboflow")}>Ir a Roboflow</button></p></div>
        : <form className="import-search" onSubmit={(event) => void resolve(event)}>
          {connections && connections.length > 1 && <label className="organization-field">API key de
            <select className="import-select" value={connectionId} onChange={(event) => setConnectionId(Number(event.target.value))}>{connections.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.workspace})</option>)}</select>
          </label>}
          <label className="organization-field">Proyecto
            <input value={reference} onChange={(event) => setReference(event.target.value)} placeholder="https://universe.roboflow.com/workspace/proyecto" maxLength={500} required />
          </label>
          <button className="primary" disabled={busy || !connectionId || reference.trim().length < 3}><Search size={17} />{busy ? "Buscando…" : "Buscar proyecto"}</button>
        </form>}
      {error && <div className="error-message">{error}</div>}
      {detail && connectionId && <div className="import-columns">
        <div className="model-list"><RoboflowProjectRow project={detail.project} selected onSelect={() => undefined} /></div>
        <ImportForm key={`${detail.workspace}/${detail.project.id}`} detail={detail} source="roboflow_universe" credentialId={connectionId} workspace={detail.workspace} initialVersion={detail.requested_version} onQueued={() => setReloadKey((value) => value + 1)} />
      </div>}
    </section>
  </ImportLayout>;
}
