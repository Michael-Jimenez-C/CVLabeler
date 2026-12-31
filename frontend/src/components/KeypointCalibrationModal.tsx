import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageIcon, Search, X, ZoomIn, ZoomOut } from "lucide-react";
import { api, backUrl, retryViaBackend } from "../api";
import type { CalibrationDetection, CalibrationSample, LabelClass, PredictionModel, Task, TaskPage } from "../types";

interface Props { model: PredictionModel; projectId: number; classes: LabelClass[]; onClose: () => void; onSaved: () => void }

const PAGE_SIZE = 24;
const POLL_MS = 1000;
const MAX_ZOOM = 8;
const NEW_CLASS = "new";
const MAX_NAME_LENGTH = 50;
const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** Clase propuesta para una clase del modelo: la ya calibrada, la homónima o la primera con el mismo número de puntos. */
function suggestedTarget(model: PredictionModel, classes: LabelClass[], detection: CalibrationDetection): string {
  const saved = classes.find((item) => item.id === model.config.keypoint_maps?.[detection.model_class]?.class_id);
  const fits = (item: LabelClass) => (item.keypoints?.length || 0) <= detection.points.length;
  const target = saved || classes.find((item) => same(item.name, detection.model_class) && fits(item)) || classes.find((item) => item.keypoints?.length === detection.points.length);
  return target ? String(target.id) : NEW_CLASS;
}

/** Nombre propuesto para cada punto: la calibración guardada, los nombres del modelo o, con igual cantidad, el mismo orden. */
function suggestedNames(model: PredictionModel, target: LabelClass | undefined, detection: CalibrationDetection): string[] {
  const count = detection.points.length;
  const own = detection.point_names?.map((name) => name.slice(0, MAX_NAME_LENGTH)) || Array<string>(count).fill("");
  if (!target) return own;
  const template = target.keypoints || [];
  const saved = model.config.keypoint_maps?.[detection.model_class];
  const names = Array<string>(count).fill("");
  if (saved?.class_id === target.id && saved.points.length === template.length) saved.points.forEach((point, index) => { names[point] = template[index]; });
  else {
    const matches = own.map((name) => template.find((item) => name && same(item, name)) || "");
    if (matches.some(Boolean)) return matches;
    if (count === template.length) return [...template];
  }
  return names;
}

export default function KeypointCalibrationModal({ model, projectId, classes, onClose, onSaved }: Props) {
  const [images, setImages] = useState<TaskPage>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [task, setTask] = useState<Task>();
  const [sample, setSample] = useState<CalibrationSample>();
  const [selected, setSelected] = useState(0);
  const [target, setTarget] = useState(NEW_CLASS);
  const [className, setClassName] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const fields = useRef<(HTMLInputElement | HTMLSelectElement | null)[]>([]);
  // Clase del modelo a la que pertenecen los nombres escritos: se conservan al probar otra imagen.
  const named = useRef("");
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
      if (search.trim()) params.set("name", search.trim());
      api<TaskPage>(`/api/projects/${projectId}/tasks?${params}`).then((data) => { if (current) setImages(data); }).catch((reason) => { if (current) setError(reason.message); });
    }, search ? 300 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [projectId, page, search]);

  const detections = sample?.detections || [];
  const detection = detections[selected];
  const targetClass = classes.find((item) => String(item.id) === target);

  const chooseTarget = (value: string, current: CalibrationDetection) => {
    const chosen = classes.find((item) => String(item.id) === value);
    setTarget(value);
    if (!chosen) setClassName(classes.some((item) => same(item.name, current.model_class)) ? "" : current.model_class.slice(0, MAX_NAME_LENGTH));
    setNames(suggestedNames(model, chosen, current));
  };
  const choose = (index: number, list: CalibrationDetection[]) => {
    const current = list[index];
    setSelected(index);
    setZoom(1);
    if (!current || named.current === current.model_class) return;
    named.current = current.model_class;
    setActive(0);
    chooseTarget(suggestedTarget(model, classes, current), current);
  };

  const fail = (message: string) => { setTask(undefined); setSample(undefined); setError(message); };
  const receive = (result: CalibrationSample) => {
    if (!open.current) return;
    if (result.status === "failed") fail(result.error || "El modelo no pudo procesar la imagen");
    else if (result.detections && !result.detections.length) fail("El modelo no encontró ningún objeto en esa imagen. Prueba con otra o baja la confianza mínima del modelo.");
    else {
      setSample(result);
      if (result.detections) choose(0, result.detections);
    }
  };
  const run = async (chosen: Task) => {
    setError("");
    setSample(undefined);
    setTask(chosen);
    try { receive(await api<CalibrationSample>(`/api/models/${model.id}/calibration-samples`, { method: "POST", body: JSON.stringify({ task_id: chosen.id }) })); }
    catch (reason) { if (open.current) fail((reason as Error).message); }
  };
  useEffect(() => {
    if (!sample || sample.detections) return;
    const timer = setTimeout(() => {
      api<CalibrationSample>(`/api/models/${model.id}/calibration-samples/${sample.id}`).then(receive).catch((reason) => { if (open.current) fail(reason.message); });
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [sample, model.id]);

  const focusPoint = (index: number) => { setActive(index); fields.current[index]?.focus(); };
  // Un keypoint de la clase solo puede ser un punto: elegirlo en otro lo quita del anterior.
  const rename = (index: number, value: string) => setNames((current) => current.map((name, position) => position === index ? value : targetClass && value && name === value ? "" : name));

  const used = names.map((name) => name.trim()).filter(Boolean);
  const missing = (targetClass?.keypoints || []).filter((name) => !used.includes(name));
  const repeated = new Set(used.map((name) => name.toLowerCase())).size !== used.length;
  const ready = Boolean(detection) && used.length > 0 && !missing.length && !repeated && (Boolean(targetClass) || Boolean(className.trim()));

  const save = async () => {
    if (!sample || !detection) return;
    setSaving(true);
    setError("");
    try {
      await api(`/api/models/${model.id}/calibration`, {
        method: "PUT",
        body: JSON.stringify({ request_id: sample.id, model_class: detection.model_class, class_id: targetClass?.id ?? null, class_name: targetClass ? null : className, points: names.map((name) => name.trim() || null) }),
      });
      onSaved();
    } catch (reason) {
      setError((reason as Error).message);
      setSaving(false);
    }
  };

  const pictures = images?.tasks.filter((item) => item.resource_type === "image") || [];

  return <div className="modal-backdrop" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) onClose(); }}><section className={`modal calibration-modal ${detection ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby="calibration-title">
    <button className="modal-close icon-button" aria-label="Cerrar" onClick={onClose} disabled={saving}><X size={18} /></button>
    <span className="eyebrow">{model.name.toUpperCase()}</span>
    <h2 id="calibration-title">Calibrar puntos</h2>

    {!task && <>
      <p>Elige una imagen donde el objeto se vea completo. El modelo la procesará y podrás indicar qué es cada punto.</p>
      <div className="merge-search"><Search size={15} /><input value={search} aria-label="Buscar imagen" placeholder="Buscar imagen" onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></div>
      {images && !pictures.length && <p className="merge-empty">{search ? "Ninguna imagen coincide con la búsqueda." : "El proyecto no tiene imágenes. Sube alguna para calibrar el modelo."}</p>}
      <div className="calibration-images">{pictures.map((item) => <button type="button" key={item.id} title={item.name} onClick={() => void run(item)}><img src={backUrl(`${item.image_url}?thumb=true`)} alt={item.name} loading="lazy" onError={retryViaBackend} /></button>)}</div>
      {images && images.pages > 1 && <div className="calibration-pages">
        <button type="button" className="icon-button" aria-label="Página anterior" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
        <span>{page} / {images.pages}</span>
        <button type="button" className="icon-button" aria-label="Página siguiente" disabled={page >= images.pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
      </div>}
    </>}

    {task && !detection && <>
      <p>{sample?.status === "running" ? "El modelo está procesando la imagen." : "En cola: el worker la procesará en cuanto esté libre."}</p>
      <div className="operation-progress" role="progressbar" aria-label="Esperando al modelo"><i /></div>
    </>}

    {task && detection && <>
      <p>Pulsa un punto en la imagen y elige qué es; acerca la vista si están muy juntos. Los que dejes vacíos se descartan.</p>
      <div className="calibration-layout">
        <div>
          <DetectionView key={task.id} task={task} detection={detection} names={names} active={active} zoom={zoom} onPick={focusPoint} />
          <div className="calibration-tools">
            {detections.length > 1 && <>
              <button type="button" className="icon-button" aria-label="Objeto anterior" disabled={!selected} onClick={() => choose(selected - 1, detections)}><ChevronLeft size={16} /></button>
              <span>Objeto {selected + 1} de {detections.length}</span>
              <button type="button" className="icon-button" aria-label="Objeto siguiente" disabled={selected === detections.length - 1} onClick={() => choose(selected + 1, detections)}><ChevronRight size={16} /></button>
            </>}
            <small>{detection.model_class} · {Math.round(detection.confidence * 100)} %</small>
            <button type="button" className="icon-button" aria-label="Alejar" title="Alejar" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><ZoomOut size={16} /></button>
            <button type="button" className="icon-button" aria-label="Acercar al punto seleccionado" title="Acercar al punto seleccionado" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(zoom * 2)}><ZoomIn size={16} /></button>
            <button type="button" className="link-button" disabled={saving} onClick={() => { setTask(undefined); setSample(undefined); }}><ImageIcon size={13} /> Probar otra imagen</button>
          </div>
        </div>
        <div className="calibration-form">
          <label>Clase del proyecto para «{detection.model_class}»<select value={target} disabled={saving} onChange={(event) => chooseTarget(event.target.value, detection)}>
            {classes.map((item) => <option key={item.id} value={item.id} disabled={(item.keypoints?.length || 0) > detection.points.length}>{item.name} ({item.keypoints?.length || 0} puntos)</option>)}
            <option value={NEW_CLASS}>Crear una clase nueva</option>
          </select></label>
          {!targetClass && <label>Nombre de la clase<input value={className} maxLength={MAX_NAME_LENGTH} disabled={saving} onChange={(event) => setClassName(event.target.value)} /></label>}
          <div className="calibration-points">{detection.points.map((point, index) => <div key={index} className={active === index ? "active" : ""}>
            <span title={point ? undefined : "El modelo no ubicó este punto en la muestra"}>{index + 1}{!point && "?"}</span>
            {targetClass
              ? <select ref={(element) => { fields.current[index] = element; }} aria-label={`Punto ${index + 1}`} value={names[index] || ""} disabled={saving} onFocus={() => setActive(index)} onChange={(event) => rename(index, event.target.value)}>
                <option value="">Sin usar</option>
                {targetClass.keypoints?.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              : <input ref={(element) => { fields.current[index] = element; }} aria-label={`Punto ${index + 1}`} placeholder="Sin usar" maxLength={MAX_NAME_LENGTH} value={names[index] || ""} disabled={saving} onFocus={() => setActive(index)} onChange={(event) => rename(index, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && index + 1 < names.length) focusPoint(index + 1); }} />}
          </div>)}</div>
          {missing.length > 0 && <small>Falta indicar: {missing.join(", ")}</small>}
          {repeated && <small>Hay nombres repetidos.</small>}
          {!targetClass && <small>Podrás ajustar las conexiones del esqueleto en Clases.</small>}
        </div>
      </div>
    </>}

    {error && <div className="error-message" role="alert">{error}</div>}
    <div className="modal-actions"><button type="button" className="secondary" onClick={onClose} disabled={saving}>{detection ? "Cancelar" : "Ahora no"}</button>{detection && <button type="button" className="primary" disabled={saving || !ready} onClick={() => void save()}>{saving ? "Guardando…" : "Guardar calibración"}</button>}</div>
  </section></div>;
}

function DetectionView({ task, detection, names, active, zoom, onPick }: { task: Task; detection: CalibrationDetection; names: string[]; active: number; zoom: number; onPick: (index: number) => void }) {
  const [image, setImage] = useState<{ url: string; width: number; height: number }>();
  if (!image) return <div className="calibration-view"><img src={backUrl(task.image_url)} alt={task.name} onError={retryViaBackend} onLoad={({ currentTarget }) => setImage({ url: currentTarget.src, width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })} /></div>;

  // Encuadra el objeto con un margen, para distinguir los puntos aunque sea pequeño en la imagen.
  const points = detection.points.map((point) => point && { x: point.x * image.width, y: point.y * image.height });
  const visible = points.filter((point) => point !== null);
  const xs = [detection.box[0] * image.width, detection.box[2] * image.width, ...visible.map((point) => point.x)];
  const ys = [detection.box[1] * image.height, detection.box[3] * image.height, ...visible.map((point) => point.y)];
  const margin = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.12;
  const width = (Math.max(...xs) - Math.min(...xs) + margin * 2) / zoom;
  const height = (Math.max(...ys) - Math.min(...ys) + margin * 2) / zoom;
  const middle = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const center = (zoom > 1 && points[active]) || middle;
  const left = center.x - width / 2;
  const top = center.y - height / 2;
  const unit = Math.max(width, height) / 100;
  // El punto activo va al final para que ningún otro lo tape.
  const order = points.map((_, index) => index).sort((first, second) => Number(first === active) - Number(second === active));

  return <div className="calibration-view"><svg viewBox={`${left} ${top} ${width} ${height}`} role="group" aria-label={`Puntos detectados en ${task.name}`}>
    <image href={image.url} width={image.width} height={image.height} />
    {order.map((index) => {
      const point = points[index];
      return point && <g key={index} className={`calibration-point ${active === index ? "active" : ""} ${names[index]?.trim() ? "named" : ""}`} role="button" aria-label={`Punto ${index + 1}${names[index] ? `: ${names[index]}` : ""}`} onClick={() => onPick(index)}>
      <circle cx={point.x} cy={point.y} r={unit * 1.7} strokeWidth={unit * 0.35} />
      <text x={point.x} y={point.y} fontSize={unit * 2} textAnchor="middle" dominantBaseline="central">{index + 1}</text>
      {active === index && names[index]?.trim() && <text className="calibration-label" x={point.x} y={point.y - unit * 3.6} fontSize={unit * 3.2} strokeWidth={unit * 0.8} textAnchor="middle">{names[index]}</text>}
    </g>;
    })}
  </svg></div>;
}
