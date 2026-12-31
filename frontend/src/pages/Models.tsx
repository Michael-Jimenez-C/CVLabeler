import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Bot, Cpu, Crosshair, FileBox, FileUp, Pencil, Plus, RefreshCw, Sparkles, Tags, Trash2, Webhook, X } from "lucide-react";
import { api } from "../api";
import { isLocalUrl, LOCAL_URL_MESSAGE } from "../modelUrl";
import type { LlmEffort, LlmPresetId, ModelMethod, ModelOptions, Organization, PredictionModel, PredictionRequest, PredictionRequestStatus, ProjectDetail } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import { ApiTimingNote } from "../components/PrelabelModels";
import ConfirmModal from "../components/ConfirmModal";
import FileDropzone from "../components/FileDropzone";
import KeypointCalibrationModal from "../components/KeypointCalibrationModal";
import ModelClassesModal from "../components/ModelClassesModal";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

interface Draft {
  id?: number;
  method: ModelMethod;
  name: string;
  url: string;
  saved_url?: string;
  api_key: string;
  clear_api_key: boolean;
  has_api_key: boolean;
  token_ttl_minutes: number;
  body: string;
  preset: LlmPresetId;
  model: string;
  effort: LlmEffort;
  instructions: string;
  confidence: number;
  class_map: string;
  weights_name?: string;
  weights_file?: File;
}

const STATUS_LABELS: Record<PredictionRequestStatus, string> = {
  pending: "Enviando",
  received: "Esperando resultados",
  queued: "En cola",
  running: "Procesando",
  completed: "Completada",
  failed: "Fallida",
  expired: "Caducada",
};

const METHODS: Record<ModelMethod, { label: string; description: string; icon: typeof Bot }> = {
  api: { label: "API externa", description: "Tu endpoint recibe las tareas con un token temporal y devuelve las anotaciones. Máximo control.", icon: Webhook },
  llm: { label: "LLM de visión", description: "Un LLM etiqueta cada imagen con un prompt y salida JSON estructurada.", icon: Sparkles },
  yolo: { label: "Pesos YOLO (.pt)", description: "Un worker en background ejecuta tu modelo de Ultralytics sobre cada imagen.", icon: Cpu },
};

const EFFORT_LABELS: Record<LlmEffort, string> = { default: "Predeterminado del modelo", low: "Bajo", medium: "Medio", high: "Alto" };

const REQUEST_EXAMPLE = `POST {url del modelo}
Authorization: Bearer {API key, si se configuró}

{
  ...{body JSON personalizado},
  "request_id": "uuid",
  "token": "token temporal",
  "expires_at": "2026-01-01T12:00:00+00:00",
  "results_url": "https://cvlabeler/api/prelabel/{request_id}/results",
  "accepted_labels": { "annotation_types": ["box", "polygon", "mask"], "caption": false, "coordinates": "normalized_0_1" },
  "project": { "id": 1, "project_type": "Bounding boxes", "project_type_id": 1, "classes": [{ "id": 0, "name": "car" }] },
  "tasks": [{ "task_id": "uuid", "name": "img.jpg", "resource_type": "image", "image_url": "https://cvlabeler/api/prelabel/{request_id}/tasks/{task_id}/image" }]
}`;

const RESPONSE_EXAMPLE = `// Respuesta inmediata con resultados
{ "status": "completed", "results": [
  { "task_id": "uuid", "annotations": [{ "class_id": 0, "type": "box", "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4 }] }
] }

// O respuesta diferida: luego POST {results_url}
// con Authorization: Bearer {token} y el mismo cuerpo { "results": [...] }
{ "status": "received" }`;

export default function Models({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [options, setOptions] = useState<ModelOptions>();
  const [models, setModels] = useState<PredictionModel[]>([]);
  const [requests, setRequests] = useState<PredictionRequest[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<PredictionModel>();
  const [choosing, setChoosing] = useState<PredictionModel>();
  const [calibrating, setCalibrating] = useState<PredictionModel>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");

  const loadProject = () => api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
  const loadModels = () => api<PredictionModel[]>(`/api/projects/${projectId}/models`).then(setModels).catch((reason) => setError(reason.message));
  const loadRequests = () => api<PredictionRequest[]>(`/api/projects/${projectId}/prediction-requests`).then(setRequests).catch((reason) => setError(reason.message));
  useEffect(() => {
    void loadProject();
    api<ModelOptions>("/api/model-options").then(setOptions).catch((reason) => setError(reason.message));
    api<Organization>("/api/organization").then((organization) => setIsAdmin(organization.role === "admin")).catch(() => setIsAdmin(false));
    void loadModels();
    void loadRequests();
  }, [projectId]);

  const working = requests.some((request) => request.status === "queued" || request.status === "running");
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void loadRequests(), 3000);
    return () => window.clearInterval(timer);
  }, [working, projectId]);

  const classes = project?.classes || [];
  const isKeypoints = project?.project_type_id === 3;
  const supports = (method: ModelMethod) => Boolean(project && options?.project_types[method]?.includes(project.project_type_id));
  const preset = (id: LlmPresetId) => options?.llm_presets.find((item) => item.id === id);

  const newDraft = () => {
    const method = options?.methods.find(supports) || "api";
    const claude = preset("claude");
    setFormError("");
    setDraft({ method, name: "", url: method === "llm" ? claude?.base_url || "" : "", api_key: "", clear_api_key: false, has_api_key: false, token_ttl_minutes: 60, body: "{}", preset: "claude", model: claude?.model || "", effort: "medium", instructions: "", confidence: 0.25, class_map: "" });
  };
  const editDraft = (model: PredictionModel) => {
    setFormError("");
    setDraft({
      id: model.id,
      method: model.method,
      name: model.name,
      url: model.url,
      saved_url: model.url,
      api_key: "",
      clear_api_key: false,
      has_api_key: model.has_api_key,
      token_ttl_minutes: model.token_ttl_minutes,
      body: JSON.stringify(model.config.body || {}, null, 2),
      preset: model.config.preset || "claude",
      model: model.config.model || "",
      effort: model.config.effort || "medium",
      instructions: model.config.instructions || "",
      confidence: model.config.confidence ?? 0.25,
      class_map: Object.entries(model.config.class_map || {}).map(([name, id]) => `${name} = ${classes.find((item) => item.id === id)?.name ?? id}`).join("\n"),
      weights_name: model.config.weights_name,
    });
  };
  const changeMethod = (method: ModelMethod) => {
    if (!draft) return;
    setDraft({ ...draft, method, url: method === "llm" ? preset(draft.preset)?.base_url || "" : "" });
  };
  const changePreset = (id: LlmPresetId) => {
    if (!draft) return;
    const selected = preset(id);
    setDraft({ ...draft, preset: id, url: selected?.base_url || "", model: selected?.model || "" });
  };

  const buildConfig = (current: Draft): Record<string, unknown> => {
    if (current.method === "api") {
      let body: unknown;
      try { body = JSON.parse(current.body.trim() || "{}"); }
      catch { throw new Error("El body personalizado no es JSON válido"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("El body personalizado debe ser un objeto JSON");
      return { body };
    }
    if (current.method === "llm") return { preset: current.preset, model: current.model.trim(), effort: current.effort, instructions: current.instructions };
    const classMap: Record<string, number> = {};
    for (const line of current.class_map.split("\n").map((item) => item.trim()).filter(Boolean)) {
      const [yoloName, className] = line.split("=").map((item) => item.trim());
      const target = classes.find((item) => item.name.toLowerCase() === (className || "").toLowerCase());
      if (!yoloName || !target) throw new Error(`Mapeo no válido: «${line}». Usa nombre_yolo = clase del proyecto`);
      classMap[yoloName] = target.id;
    }
    return { confidence: current.confidence, class_map: classMap };
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setFormError("");
    setNotice("");
    if (draft.method === "yolo" && !draft.id && !draft.weights_file) { setFormError("Sube los pesos .pt del modelo"); return; }
    if (draft.method !== "yolo" && !options?.allow_local_urls && isLocalUrl(draft.url)) { setFormError(LOCAL_URL_MESSAGE); return; }
    let config: Record<string, unknown>;
    try { config = buildConfig(draft); }
    catch (reason) { setFormError((reason as Error).message); return; }
    setBusy("Guardando…");
    const apiKey = draft.clear_api_key ? "" : draft.api_key.trim() || (draft.id ? undefined : null);
    try {
      const saved = await api<PredictionModel>(draft.id ? `/api/models/${draft.id}` : `/api/projects/${projectId}/models`, {
        method: draft.id ? "PATCH" : "POST",
        body: JSON.stringify({ name: draft.name, method: draft.method, url: draft.url, api_key: draft.method === "yolo" ? undefined : apiKey, token_ttl_minutes: draft.token_ttl_minutes, config }),
      });
      if (draft.method === "yolo" && draft.weights_file) {
        setBusy("Subiendo pesos…");
        const data = new FormData();
        data.append("file", draft.weights_file);
        const uploaded = await api<PredictionModel>(`/api/models/${saved.id}/weights`, { method: "PUT", body: data });
        if (isKeypoints) setCalibrating(uploaded);
        else if (uploaded.config.class_names?.length) setChoosing(uploaded);
        else setNotice("Los pesos se guardaron, pero no se pudieron leer sus clases. Agrégalas desde la pestaña Clases o usa el mapeo del modelo.");
      }
      setDraft(undefined);
      await loadModels();
    } catch (reason) {
      setFormError((reason as Error).message);
      await loadModels();
    } finally { setBusy(""); }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy("Eliminando…");
    setError("");
    try {
      await api(`/api/models/${deleting.id}`, { method: "DELETE" });
      setDeleting(undefined);
      await Promise.all([loadModels(), loadRequests()]);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(""); }
  };

  const describe = (model: PredictionModel) => {
    if (model.method === "llm") return `${preset(model.config.preset || "claude")?.label || model.config.preset} · ${model.config.model}`;
    if (model.method === "yolo") {
      if (!model.config.has_weights) return "Sin pesos cargados";
      const calibrated = Object.keys(model.config.keypoint_maps || {}).length > 0;
      return `${model.config.weights_name} · confianza ${model.config.confidence}${isKeypoints ? calibrated ? " · calibrado" : " · sin calibrar" : ""}`;
    }
    return model.url;
  };
  const meta = (model: PredictionModel) => {
    if (model.method === "yolo") return options?.methods.includes("yolo") ? `YOLO en ${options.yolo_device}` : "YOLO deshabilitado en el servidor";
    if (model.method === "llm") return model.has_api_key ? "Con token" : "Sin token";
    return `${model.has_api_key ? "Con API key" : "Sin API key"} · token ${model.token_ttl_minutes} min`;
  };

  const unsupportedNote = draft && !supports(draft.method) ? "Este método no admite el tipo de proyecto actual." : "";

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Modelos</h1></div>{isAdmin && <button className="primary" disabled={!options} onClick={newDraft}><Plus size={17} /> Agregar modelo</button>}</header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="models" />
    {error && <div className="error-message board-error">{error}</div>}
    {notice && <div className="distribution-note" role="status">{notice}</div>}
    <div className="classes-content models-content">
      <p className="classes-note">Configura modelos para preetiquetar las imágenes pendientes de un job desde su vista. Las predicciones solo se aplican a imágenes sin anotaciones y sin terminar; el resto se conserva tal cual.</p>
      {!models.length ? <div className="empty-column versions-empty"><Bot size={28} /><p>{isAdmin ? "Todavía no hay modelos. Agrega uno para preetiquetar." : "Todavía no hay modelos. Un admin del workspace puede configurarlos."}</p></div> : <div className="model-list">
        {models.map((model) => {
          const Icon = METHODS[model.method].icon;
          return <div className="model-row" key={model.id}>
            <Icon size={18} />
            <div className="model-info"><strong>{model.name}</strong><small title={describe(model)}>{describe(model)}</small></div>
            <span className="split-badge">{model.method}</span>
            <small className="model-meta">{meta(model)}</small>
            {isAdmin && <>
              {isKeypoints && model.config.has_weights && options?.methods.includes("yolo") && <button className="icon-button" aria-label={`Calibrar ${model.name}`} title="Indicar qué es cada punto del modelo" onClick={() => setCalibrating(model)}><Crosshair size={15} /></button>}
              {!isKeypoints && !!model.config.class_names?.length && <button className="icon-button" aria-label={`Clases de ${model.name}`} title="Agregar clases del modelo al proyecto" onClick={() => setChoosing(model)}><Tags size={15} /></button>}
              <button className="icon-button" aria-label={`Editar ${model.name}`} title="Editar" onClick={() => editDraft(model)}><Pencil size={15} /></button>
              <button className="icon-button" aria-label={`Eliminar ${model.name}`} title="Eliminar" onClick={() => setDeleting(model)}><Trash2 size={15} /></button>
            </>}
          </div>;
        })}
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
        <p>CVLabeler envía las imágenes pendientes del job con un token temporal y las etiquetas que acepta en <code>accepted_labels</code>. El body JSON personalizado del modelo se combina con el payload; los campos propios de CVLabeler tienen prioridad. El modelo descarga cada <code>image_url</code> con <code>Authorization: Bearer {"{token}"}</code> (o <code>?token=</code>) mientras el token esté vigente. Las coordenadas van normalizadas entre 0 y 1, con el mismo formato que usa el editor.</p>
        <pre>{REQUEST_EXAMPLE}</pre>
        <pre>{RESPONSE_EXAMPLE}</pre>
      </details>
    </div>

    {draft && options && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setDraft(undefined); }}>
      <form className="modal model-modal" onSubmit={(event) => void save(event)} aria-labelledby="model-form-title">
        <button type="button" className="modal-close icon-button" aria-label="Cerrar" onClick={() => setDraft(undefined)} disabled={Boolean(busy)}><X size={18} /></button>
        <span className="eyebrow">MODELO</span>
        <h2 id="model-form-title">{draft.id ? "Editar modelo" : "Agregar modelo"}</h2>
        <div className="method-options" role="radiogroup" aria-label="Método">
          {options.methods.map((method) => {
            const Icon = METHODS[method].icon;
            const available = supports(method);
            return <button type="button" key={method} role="radio" aria-checked={draft.method === method} className={draft.method === method ? "selected" : ""} disabled={Boolean(draft.id) || !available} title={available ? "" : "No disponible para este tipo de proyecto"} onClick={() => changeMethod(method)}>
              <Icon size={18} /><span><strong>{METHODS[method].label}</strong><small>{METHODS[method].description}</small></span>
            </button>;
          })}
        </div>
        {unsupportedNote && <div className="distribution-note">{unsupportedNote}</div>}
        <label>Nombre<input value={draft.name} maxLength={100} required onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>

        {draft.method === "api" && <>
          <ApiTimingNote />
          <label>URL del endpoint<input type="url" value={draft.url} maxLength={255} required placeholder="https://modelo.example/predict" onChange={(event) => setDraft({ ...draft, url: event.target.value })} /></label>
          <ApiKeyField draft={draft} setDraft={setDraft} label="API key del modelo (opcional)" placeholder="Se envía como Authorization: Bearer" />
          <label>Vigencia del token (minutos)<input type="number" min={5} max={1440} value={draft.token_ttl_minutes} required onChange={(event) => setDraft({ ...draft, token_ttl_minutes: Number(event.target.value) })} /><small>Tiempo durante el que el modelo puede descargar imágenes y enviar resultados (5–1440).</small></label>
          <label>Body JSON personalizado<textarea className="code-input" rows={5} value={draft.body} spellCheck={false} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /><small>Se combina con cada solicitud (por ejemplo umbrales o parámetros del modelo). Lo ven los miembros del proyecto: guarda los secretos en la API key.</small></label>
        </>}

        {draft.method === "llm" && <>
          <label>Proveedor<select value={draft.preset} onChange={(event) => changePreset(event.target.value as LlmPresetId)}>{options.llm_presets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select><small>Claude usa el SDK oficial de Anthropic. Gemini usa el endpoint compatible con OpenAI de Google y su formato de cajas nativo. «Compatible con OpenAI» sirve para OpenAI, vLLM, Ollama, LM Studio y similares. Las API de cada proveedor se facturan aparte de sus suscripciones de chat.</small></label>
          <label>URL base<input type="url" value={draft.url} maxLength={255} required onChange={(event) => setDraft({ ...draft, url: event.target.value })} /></label>
          <label>Modelo<input value={draft.model} maxLength={100} required placeholder={preset(draft.preset)?.model || "Nombre del modelo de visión"} onChange={(event) => setDraft({ ...draft, model: event.target.value })} /></label>
          <ApiKeyField draft={draft} setDraft={setDraft} label="Token / API key" placeholder="Obligatorio" required={!draft.has_api_key || keyInvalidated(draft)} />
          {draft.preset === "claude" && <label>Esfuerzo<select value={draft.effort} onChange={(event) => setDraft({ ...draft, effort: event.target.value as LlmEffort })}>{(Object.keys(EFFORT_LABELS) as LlmEffort[]).map((item) => <option key={item} value={item}>{EFFORT_LABELS[item]}</option>)}</select><small>Más esfuerzo mejora la precisión con más tiempo y coste. Usa «Predeterminado» con modelos que no admiten este ajuste.</small></label>}
          <label>Instrucciones adicionales (opcional)<textarea rows={3} maxLength={2000} value={draft.instructions} placeholder={project?.project_type_id === 4 ? "Ej.: describe en una frase en español" : "Ej.: incluye objetos parcialmente ocultos"} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} /><small>Se añaden al prompt de la estrategia del proyecto ({project?.project_type_id === 4 ? "captions" : "cajas en píxeles normalizadas por CVLabeler"}); el formato de respuesta lo fija CVLabeler.</small></label>
        </>}

        {draft.method === "yolo" && <>
          <div className="distribution-note">Para controlar de forma personalizada el etiquetado (umbrales por clase, postprocesado, ensambles o modelos propios) es preferible exponer el modelo con el método <strong>API externa</strong>.</div>
          <div className="model-weights">
            <span className="field-label">Pesos .pt</span>
            <FileDropzone icon={FileUp} title={draft.weights_name ? "Arrastra unos pesos .pt para reemplazar los actuales" : "Arrastra y suelta los pesos .pt"} hint={isKeypoints ? `Modelo pose de Ultralytics (-pose), hasta ${options.max_weights_mb} MB. Al guardar indicarás sobre una imagen qué es cada punto` : `Modelo de Ultralytics de detección, segmentación o clasificación, hasta ${options.max_weights_mb} MB. Al guardar podrás elegir qué clases agregar al proyecto`} accept=".pt" disabled={Boolean(busy)} buttonLabel="Seleccionar archivo" onFiles={([file]) => {
              if (!file.name.toLowerCase().endsWith(".pt")) { setFormError("Selecciona un archivo de pesos .pt"); return; }
              if (file.size > options.max_weights_mb * 1024 * 1024) { setFormError(`Los pesos superan ${options.max_weights_mb} MB`); return; }
              setFormError("");
              setDraft({ ...draft, weights_file: file });
            }} />
            {(draft.weights_file || draft.weights_name) && <div className="upload-list"><ul><li>
              <FileBox size={14} />
              <span>{draft.weights_file ? `${draft.weights_file.name} · ${(draft.weights_file.size / 1024 / 1024).toFixed(1)} MB` : `${draft.weights_name} (actuales)`}</span>
              {draft.weights_file && <button type="button" aria-label={`Quitar ${draft.weights_file.name}`} onClick={() => setDraft({ ...draft, weights_file: undefined })} disabled={Boolean(busy)}><X size={13} /></button>}
            </li></ul></div>}
            <small>Solo modelos estándar de Ultralytics: los que incluyen código o capas propias se rechazan. Usa pesos de confianza.</small>
          </div>
          <label>Confianza mínima<input type="number" min={0.01} max={1} step={0.01} value={draft.confidence} required onChange={(event) => setDraft({ ...draft, confidence: Number(event.target.value) })} /></label>
          {!isKeypoints && <label>Mapeo de clases (opcional)<textarea className="code-input" rows={3} value={draft.class_map} spellCheck={false} placeholder={"car = Vehículo\nperson = Persona"} onChange={(event) => setDraft({ ...draft, class_map: event.target.value })} /><small>Una línea por clase: nombre en YOLO = clase del proyecto. Sin mapeo se emparejan por nombre igual y se descartan las clases sin pareja.</small></label>}
        </>}

        {formError && <div className="error-message">{formError}</div>}
        <div className="modal-actions"><button type="button" className="secondary" onClick={() => setDraft(undefined)} disabled={Boolean(busy)}>Cancelar</button><button className="primary" disabled={Boolean(busy) || Boolean(unsupportedNote)}>{busy || "Guardar"}</button></div>
      </form>
    </div>}
    {choosing && <ModelClassesModal model={choosing} classes={classes} onClose={() => setChoosing(undefined)} onAdded={() => { setChoosing(undefined); void loadProject(); }} />}
    {calibrating && <KeypointCalibrationModal model={calibrating} projectId={projectId} classes={classes} onClose={() => setCalibrating(undefined)} onSaved={() => { setCalibrating(undefined); setNotice("Calibración guardada. El modelo ya puede preetiquetar los jobs del proyecto."); void loadProject(); void loadModels(); }} />}
    {deleting && <ConfirmModal title={`Eliminar ${deleting.name}`} message="Se eliminarán el modelo, sus pesos, sus solicitudes (los tokens pendientes dejan de funcionar) y las predicciones guardadas. Las anotaciones ya aplicadas a las imágenes se conservan." busy={Boolean(busy)} onConfirm={() => void remove()} onClose={() => setDeleting(undefined)} />}
  </ProjectLayout>;
}

// El backend descarta la API key guardada si cambia la URL y no se envía una nueva.
const keyInvalidated = (draft: Draft) => draft.has_api_key && draft.url.trim() !== draft.saved_url;

function ApiKeyField({ draft, setDraft, label, placeholder, required = false }: { draft: Draft; setDraft: (draft: Draft) => void; label: string; placeholder: string; required?: boolean }) {
  const invalidated = keyInvalidated(draft);
  return <label>{label}<input type="password" value={draft.api_key} maxLength={255} autoComplete="off" required={required} disabled={draft.clear_api_key} placeholder={invalidated ? "Vuelve a escribir la API key" : draft.has_api_key ? "Sin cambios" : placeholder} onChange={(event) => setDraft({ ...draft, api_key: event.target.value })} />{draft.has_api_key && draft.method === "api" && <small><input type="checkbox" checked={draft.clear_api_key} onChange={(event) => setDraft({ ...draft, clear_api_key: event.target.checked })} /> Quitar la API key guardada</small>}{invalidated && <small role="status">Cambiaste la URL: la API key guardada no se reutiliza. {draft.method === "llm" ? "Escríbela de nuevo para guardar." : "Escríbela de nuevo; si guardas sin ella, se borrará."}</small>}</label>;
}
