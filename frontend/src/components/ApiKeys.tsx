import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Check, Copy, KeySquare, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { ApiCapability, ApiKey, Workspace } from "../types";
import ConfirmModal from "./ConfirmModal";

const CAPABILITIES: { id: ApiCapability; label: string; detail: string }[] = [
  { id: "read", label: "Lectura", detail: "Ver proyectos, jobs e imágenes, y descargar versiones" },
  { id: "write", label: "Escritura", detail: "Crear proyectos y jobs, subir imágenes y etiquetas" },
  { id: "versions", label: "Crear versiones", detail: "Generar versiones del dataset" },
];
const label = (id: ApiCapability) => CAPABILITIES.find((item) => item.id === id)?.label || id;
const date = (value: string) => new Date(value).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
const expired = (key: ApiKey) => key.expires_at !== null && new Date(key.expires_at) <= new Date();

export default function ApiKeys({ workspaces, activeWorkspaceId }: { workspaces: Workspace[]; activeWorkspaceId?: string | null }) {
  const [keys, setKeys] = useState<ApiKey[]>();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [capabilities, setCapabilities] = useState<ApiCapability[]>(["read"]);
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<ApiKey>();
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<ApiKey[]>("/api/account/api-keys").then(setKeys).catch((reason) => setError((reason as Error).message));
  }, []);

  const openForm = () => {
    setName("");
    setWorkspaceId(activeWorkspaceId || workspaces[0]?.id || "");
    setCapabilities(["read"]);
    setDays("90");
    setError("");
    setOpen(true);
  };
  const toggle = (id: ApiCapability) => setCapabilities((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const key = await api<ApiKey>("/api/account/api-keys", { method: "POST", body: JSON.stringify({ name, workspace_id: workspaceId, capabilities, expires_in_days: days ? Number(days) : null }) });
      setKeys((current) => [{ ...key, token: undefined }, ...(current || [])]);
      setOpen(false);
      setCopied(false);
      setCreated(key);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/account/api-keys/${revoking.id}`, { method: "DELETE" });
      setKeys((current) => current?.filter((item) => item.id !== revoking.id));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); setRevoking(undefined); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(created?.token || "");
      setCopied(true);
    } catch { setError("No se pudo copiar; selecciona la key y cópiala a mano"); }
  };

  const role = workspaces.find((item) => item.id === workspaceId)?.role;
  return <section className="organization-card">
    <div className="organization-card-heading"><KeySquare size={18} /><h2>API keys</h2><span>{keys?.length ?? ""}</span></div>
    <p>Da acceso a scripts y a la línea de comandos sin usar tu contraseña. Cada key funciona en un solo workspace, con los permisos que elijas y sin superar los de tu rol.</p>
    {error && !open && !created && <div className="error-message account-error">{error}</div>}
    <div className="account-workspace-list">{keys?.map((key) => <div className="account-workspace" key={key.id}>
      <span className="account-workspace-name"><strong>{key.name}</strong><small>{key.workspace_name} · {key.token_hint}… · {key.capabilities.map(label).join(", ")}</small><small>{expired(key) ? "Caducada" : key.expires_at ? `Caduca el ${date(key.expires_at)}` : "No caduca"} · {key.last_used_at ? `Último uso: ${date(key.last_used_at)}` : "Sin usar"}</small></span>
      <button className="secondary" disabled={busy} onClick={() => setRevoking(key)}><Trash2 size={15} /> Revocar</button>
    </div>)}</div>
    {keys?.length === 0 && <p className="api-keys-empty">Todavía no tienes API keys.</p>}
    <button className="primary api-keys-create" disabled={!workspaces.length} onClick={openForm}><Plus size={16} /> Crear API key</button>

    {open && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setOpen(false); }}><form className="modal merge-modal api-key-modal" role="dialog" aria-modal="true" aria-labelledby="api-key-title" onSubmit={create}>
      <button type="button" className="modal-close icon-button" aria-label="Cerrar" onClick={() => setOpen(false)} disabled={busy}><X size={18} /></button>
      <span className="eyebrow">ACCESO POR API</span><h2 id="api-key-title">Crear API key</h2>
      <label>Nombre<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Importador de datasets" maxLength={100} required /></label>
      <label>Workspace<select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} required>{workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <fieldset className="api-capabilities"><legend>Permisos</legend>{CAPABILITIES.map((item) => <label className="checkbox-row" key={item.id}><input type="checkbox" checked={capabilities.includes(item.id)} onChange={() => toggle(item.id)} /><span>{item.label}<small>{item.detail}</small></span></label>)}</fieldset>
      {role === "member" && capabilities.includes("write") && <p>Eres miembro de este workspace: crear proyectos e importar etiquetas requiere rol admin.</p>}
      <label>Caducidad<select value={days} onChange={(event) => setDays(event.target.value)}><option value="30">30 días</option><option value="90">90 días</option><option value="365">1 año</option><option value="">Sin caducidad</option></select></label>
      {error && <div className="error-message">{error}</div>}
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setOpen(false)} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !name.trim() || !workspaceId || !capabilities.length}>{busy ? "Creando…" : "Crear API key"}</button></div>
    </form></div>}

    {created && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="api-key-created-title">
      <h2 id="api-key-created-title">Copia tu API key</h2>
      <p>No podrás volver a verla al cerrar esta ventana. Guárdala como una contraseña.</p>
      <div className="code-snippet"><code>{created.token}</code><button type="button" className="secondary" onClick={() => void copy()}>{copied ? <><Check size={14} /> Copiada</> : <><Copy size={14} /> Copiar</>}</button></div>
      {error && <div className="error-message">{error}</div>}
      <div className="modal-actions"><button type="button" className="primary" onClick={() => { setCreated(undefined); setError(""); }}>Ya la guardé</button></div>
    </section></div>}
    {revoking && <ConfirmModal title="Revocar API key" message={`«${revoking.name}» dejará de funcionar de inmediato en todo lo que la use.`} confirmLabel="Revocar" busy={busy} onConfirm={() => void revoke()} onClose={() => setRevoking(undefined)} />}
  </section>;
}
