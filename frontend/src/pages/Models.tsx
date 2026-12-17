import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Bot, FolderKanban, History, Pencil, Plus, RefreshCw, Tags, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { Organization, PredictionModel, PredictionRequest, PredictionRequestStatus, ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";
import ConfirmModal from "../components/ConfirmModal";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }
interface Draft { id?: number; name: string; url: string; api_key: string; clear_api_key: boolean; has_api_key: boolean; token_ttl_minutes: number }

const STATUS_LABELS: Record<PredictionRequestStatus, string> = {
  pending: "Enviando",
  received: "Esperando resultados",
  completed: "Completada",
  failed: "Fallida",
  expired: "Caducada",
};

const REQUEST_EXAMPLE = `POST {url del modelo}
Authorization: Bearer {API key, si se configuró}

{
  "request_id": "uuid",
  "token": "token temporal",
  "expires_at": "2026-01-01T12:00:00+00:00",
  "results_url": "https://cvlabeler/api/prelabel/{request_id}/results",
  "project": { "id": 1, "project_type": "Bounding boxes", "project_type_id": 1, "classes": [{ "id": 0, "name": "car" }] },
  "tasks": [{ "task_id": "uuid", "name": "img.jpg", "image_url": "https://cvlabeler/api/prelabel/{request_id}/tasks/{task_id}/image" }]
}`;

const RESPONSE_EXAMPLE = `// Respuesta inmediata con resultados
{ "status": "completed", "results": [
  { "task_id": "uuid", "annotations": [{ "class_id": 0, "type": "box", "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4 }] }
] }

// O respuesta diferida: luego POST {results_url}
// con Authorization: Bearer {token} y el mismo cuerpo { "results": [...] }
{ "status": "received" }`;

const emptyDraft = (): Draft => ({ name: "", url: "", api_key: "", clear_api_key: false, has_api_key: false, token_ttl_minutes: 60 });

export default function Models({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [models, setModels] = useState<PredictionModel[]>([]);
  const [requests, setRequests] = useState<PredictionRequest[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<PredictionModel>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");

  const loadModels = () => api<PredictionModel[]>(`/api/projects/${projectId}/models`).then(setModels).catch((reason) => setError(reason.message));
  const loadRequests = () => api<PredictionRequest[]>(`/api/projects/${projectId}/prediction-requests`).then(setRequests).catch((reason) => setError(reason.message));
  useEffect(() => {
    api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
    api<Organization>("/api/organization").then((organization) => setIsAdmin(organization.role === "admin")).catch(() => setIsAdmin(false));
    void loadModels();
    void loadRequests();
  }, [projectId]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setFormError("");
    const apiKey = draft.clear_api_key ? "" : draft.api_key.trim() || (draft.id ? undefined : null);
    try {
      await api(draft.id ? `/api/models/${draft.id}` : `/api/projects/${projectId}/models`, {
        method: draft.id ? "PATCH" : "POST",
        body: JSON.stringify({ name: draft.name, method: "api", url: draft.url, api_key: apiKey, token_ttl_minutes: draft.token_ttl_minutes }),
      });
      setDraft(undefined);
      await loadModels();
    } catch (reason) { setFormError((reason as Error).message); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/models/${deleting.id}`, { method: "DELETE" });
      setDeleting(undefined);
      await Promise.all([loadModels(), loadRequests()]);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Modelos</h1></div>{isAdmin && <button className="primary" onClick={() => { setFormError(""); setDraft(emptyDraft()); }}><Plus size={17} /> Agregar modelo</button>}</header>
    <div className="board-tabs"><button onClick={() => navigate(`/projects/${projectId}`)}><FolderKanban size={16} /> Board</button>{project?.project_type_id !== 4 && <button onClick={() => navigate(`/projects/${projectId}/classes`)}><Tags size={16} /> Clases</button>}<button onClick={() => navigate(`/projects/${projectId}/versions`)}><History size={16} /> Versiones</button><button className="active"><Bot size={16} /> Modelos</button></div>
    {error && <div className="error-message board-error">{error}</div>}
    <div className="classes-content models-content">
      <p className="classes-note">Configura modelos para preetiquetar las imágenes pendientes de un job desde su vista. Las predicciones solo se aplican a imágenes sin anotaciones y sin terminar; el resto se conserva tal cual.</p>
      {!models.length ? <div className="empty-column versions-empty"><Bot size={28} /><p>{isAdmin ? "Todavía no hay modelos. Agrega uno para preetiquetar." : "Todavía no hay modelos. Un admin del workspace puede configurarlos."}</p></div> : <div className="model-list">
        {models.map((model) => <div className="model-row" key={model.id}>
          <Bot size={18} />
          <div className="model-info"><strong>{model.name}</strong><small title={model.url}>{model.url}</small></div>
          <span className="split-badge">{model.method}</span>
          <small className="model-meta">{model.has_api_key ? "Con API key" : "Sin API key"} · token {model.token_ttl_minutes} min</small>
          {isAdmin && <>
            <button className="icon-button" aria-label={`Editar ${model.name}`} title="Editar" onClick={() => { setFormError(""); setDraft({ id: model.id, name: model.name, url: model.url, api_key: "", clear_api_key: false, has_api_key: model.has_api_key, token_ttl_minutes: model.token_ttl_minutes }); }}><Pencil size={15} /></button>
            <button className="icon-button" aria-label={`Eliminar ${model.name}`} title="Eliminar" onClick={() => setDeleting(model)}><Trash2 size={15} /></button>
          </>}
        </div>)}
      </div>}

      <section className="model-requests">
        <div className="panel-heading"><span>Solicitudes recientes</span><button className="icon-button" aria-label="Actualizar solicitudes" title="Actualizar" onClick={() => void loadRequests()}><RefreshCw size={15} /></button></div>
        {!requests.length ? <p className="classes-note">Aún no se ha preetiquetado ningún job.</p> : <div className="request-table">
          <div className="request-head"><span>Fecha</span><span>Modelo</span><span>Job</span><span>Estado</span><span>Resultados</span></div>
          {requests.map((request) => <div className="request-row" key={request.id}>
            <span>{new Date(request.created_at).toLocaleString()}</span>
            <span>{request.model_name}</span>
            <span>{request.job_id ? <button className="link-button" onClick={() => navigate(`/jobs/${request.job_id}`)}>#{request.job_id}</button> : "—"}</span>
            <span><span className={`request-status ${request.status}`}>{STATUS_LABELS[request.status]}</span>{request.error && <small className="request-error">{request.error}</small>}</span>
            <span>{request.result_count} / {request.task_count}</span>
          </div>)}
        </div>}
      </section>

      <details className="model-contract">
        <summary>Contrato de integración (método API)</summary>
        <p>CVLabeler envía las imágenes pendientes del job con un token temporal. El modelo descarga cada <code>image_url</code> con <code>Authorization: Bearer {"{token}"}</code> (o <code>?token=</code>) mientras el token esté vigente. Las coordenadas van normalizadas entre 0 y 1, con el mismo formato que usa el editor.</p>
        <pre>{REQUEST_EXAMPLE}</pre>
        <pre>{RESPONSE_EXAMPLE}</pre>
      </details>
    </div>

    {draft && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setDraft(undefined); }}>
      <form className="modal" onSubmit={(event) => void save(event)} aria-labelledby="model-form-title">
        <button type="button" className="modal-close icon-button" aria-label="Cerrar" onClick={() => setDraft(undefined)}><X size={18} /></button>
        <span className="eyebrow">MODELO</span>
        <h2 id="model-form-title">{draft.id ? "Editar modelo" : "Agregar modelo"}</h2>
        <label>Nombre<input value={draft.name} maxLength={100} required onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>Método<select value="api" disabled><option value="api">API externa</option></select><small>CVLabeler llama al endpoint con la lista de tareas y un token temporal para descargar las imágenes.</small></label>
        <label>URL del endpoint<input type="url" value={draft.url} maxLength={255} required placeholder="https://modelo.example/predict" onChange={(event) => setDraft({ ...draft, url: event.target.value })} /></label>
        <label>API key del modelo (opcional)<input type="password" value={draft.api_key} maxLength={255} autoComplete="off" disabled={draft.clear_api_key} placeholder={draft.has_api_key ? "Sin cambios" : "Se envía como Authorization: Bearer"} onChange={(event) => setDraft({ ...draft, api_key: event.target.value })} />{draft.has_api_key && <small><input type="checkbox" checked={draft.clear_api_key} onChange={(event) => setDraft({ ...draft, clear_api_key: event.target.checked })} /> Quitar la API key guardada</small>}</label>
        <label>Vigencia del token (minutos)<input type="number" min={5} max={1440} value={draft.token_ttl_minutes} required onChange={(event) => setDraft({ ...draft, token_ttl_minutes: Number(event.target.value) })} /><small>Tiempo durante el que el modelo puede descargar imágenes y enviar resultados (5–1440).</small></label>
        {formError && <div className="error-message">{formError}</div>}
        <div className="modal-actions"><button type="button" className="secondary" onClick={() => setDraft(undefined)} disabled={busy}>Cancelar</button><button className="primary" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button></div>
      </form>
    </div>}
    {deleting && <ConfirmModal title={`Eliminar ${deleting.name}`} message="Se eliminarán el modelo, sus solicitudes (los tokens pendientes dejan de funcionar) y las predicciones guardadas. Las anotaciones ya aplicadas a las imágenes se conservan." busy={busy} onConfirm={() => void remove()} onClose={() => setDeleting(undefined)} />}
  </ProjectLayout>;
}
