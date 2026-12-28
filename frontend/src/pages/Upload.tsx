import { useEffect, useMemo, useRef, useState } from "react";
import { FileImage, FileText, Film, ImagePlus, Upload as UploadIcon, X } from "lucide-react";
import { api, createJobWithImages, uploadDataset } from "../api";
import { isAnnotationFile, isDatasetImage, parseDataset, type Dataset } from "../dataset";
import { isClassless } from "../types";
import type { Job, Organization, ProjectDetail } from "../types";
import { baseName, readZip, type DatasetFile } from "../zip";
import { ProjectLayout } from "../components/Layout";
import FileDropzone from "../components/FileDropzone";
import VideoStep from "./VideoUpload";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const VIDEO_RE = /\.(mp4|webm|mov|m4v|mkv)$/i;
const ZIP_RE = /\.zip$/i;
const IGNORED_RE = /(^|\/)(__MACOSX\/|\.|readme[^/]*$)/i; // metadatos de macOS, archivos ocultos y README de los exports
const MAX_LISTED = 200;

const plural = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const jobPath = (id: number, skipped: number) => `/jobs/${id}${skipped ? `?omitted=${skipped}` : ""}`;
const fromFile = (file: File): DatasetFile => ({ path: file.webkitRelativePath || file.name, size: file.size, file: async () => file });

export default function Upload({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [organization, setOrganization] = useState<Organization>();
  const [name, setName] = useState("");
  const [files, setFiles] = useState<DatasetFile[]>([]);
  const [videoFile, setVideoFile] = useState<File>();
  const [dataset, setDataset] = useState<Dataset>();
  const [datasetError, setDatasetError] = useState("");
  const [keepContours, setKeepContours] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const skipped = useRef(0);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const defaultName = `Lote ${new Date().toLocaleDateString()}`;
  const hasAnnotations = useMemo(() => files.some((file) => isAnnotationFile(file.path)), [files]);
  const hasOtherFiles = hasAnnotations || files.some((file) => VIDEO_RE.test(file.path));
  const mixed = hasAnnotations && files.some((file) => VIDEO_RE.test(file.path));
  // Una importación a medias solo puede continuarse tal cual: cambiar algo repetiría u omitiría imágenes.
  const locked = busy || uploaded > 0;
  const canImport = organization?.role === "admin";
  useEffect(() => {
    api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message));
    api<Organization>("/api/organization").then(setOrganization).catch((reason) => setError(reason.message));
  }, [projectId]);
  useEffect(() => {
    setDataset(undefined);
    setDatasetError("");
    if (!project || !hasAnnotations) return;
    let current = true;
    parseDataset(files, project, { keepContours })
      .then((result) => { if (current) setDataset(result); })
      .catch((reason) => { if (current) setDatasetError((reason as Error).message); });
    return () => { current = false; };
  }, [files, project, hasAnnotations, keepContours]);

  const addFiles = async (list: File[]) => {
    const videos = list.filter((file) => file.type.startsWith("video/") || VIDEO_RE.test(file.name));
    if (videos.length > 1) { setError("Sube un video a la vez"); return; }
    setError("");
    setReading(true);
    try {
      const added: DatasetFile[] = [];
      for (const file of list) {
        if (ZIP_RE.test(file.name)) for (const entry of await readZip(file)) added.push(entry);
        else if (file.type.startsWith("image/") || isDatasetImage(file.name) || isAnnotationFile(file.name)) added.push(fromFile(file));
      }
      const usable = added.filter((file) => !IGNORED_RE.test(file.path) && (isAnnotationFile(file.path) || /\.(jpe?g|png|webp|gif|bmp|tiff?|avif)$/i.test(file.path)));
      if (!videos.length && !usable.length) { setError("Solo se admiten imágenes (PNG, JPG, WEBP), video (MP4, WebM) o datasets COCO y YOLO (también en ZIP)"); return; }
      if (added.some((file) => VIDEO_RE.test(file.path) && !IGNORED_RE.test(file.path))) setError("Los videos dentro de un ZIP no se importan: suéltalos sueltos, uno a la vez.");
      if (usable.length) setFiles((current) => [...current, ...usable]);
      if (videos.length) setVideoFile(videos[0]);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setReading(false);
    }
  };
  const importDataset = async (ready: Dataset, workspaceId: string) => {
    let done = uploaded;
    let job: Job | undefined;
    try {
      await uploadDataset(workspaceId, projectId, name.trim() || defaultName, ready, uploaded, (count, target, omitted) => { done = count; job = target; skipped.current += omitted; setUploaded(count); });
      if (job) navigate(jobPath(job.id, skipped.current));
    } catch (reason) {
      const detail = (reason as Error).message;
      // `fetch` rechaza con TypeError si se corta la red: no se sabe si el último lote llegó a guardarse.
      const uncertain = reason instanceof TypeError ? " Se perdió la conexión: comprueba en el job si el último lote llegó a guardarse antes de continuar." : "";
      setError(`${detail.replace(/\.$/, "")}.${uncertain}${done ? ` Se importaron ${done} de ${ready.images.length} imágenes; al continuar se suben solo las restantes.` : ""}`);
      setBusy(false);
    }
  };
  const submit = async () => {
    if (!files.length) return;
    setBusy(true);
    setError("");
    if (hasAnnotations) {
      if (dataset && organization) await importDataset(dataset, organization.id);
      return;
    }
    try {
      const { job, skipped } = await createJobWithImages(projectId, name.trim() || defaultName, files.map((item) => item.file));
      navigate(jobPath(job.id, skipped));
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  if (videoFile) return <VideoStep file={videoFile} classes={project?.classes || []} projectId={projectId} allowLabeling={project?.project_type_id === 1} jobName={name.trim() || defaultName}
    onVideo={isClassless(project?.project_type_id) ? () => { setFiles([...files, fromFile(videoFile)]); setVideoFile(undefined); } : undefined}
    onFrames={(frames) => { setFiles([...files, ...frames.map(fromFile)]); setVideoFile(undefined); }}
    onJobCreated={(id, skipped) => navigate(jobPath(id, skipped))}
    onCancel={() => setVideoFile(undefined)} />;

  return <ProjectLayout project={project} navigate={navigate} active="upload">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Subir datos</h1></div></header>
    <div className="upload-page">
      <label className="upload-name">Nombre del job
        <input type="text" value={name} onChange={(event) => setName(event.target.value)} placeholder={defaultName} maxLength={100} disabled={locked} />
      </label>
      <FileDropzone icon={ImagePlus} title="Arrastra y suelta imágenes, video o un dataset" hint="PNG, JPG, WEBP o video (MP4, WebM), que se divide en frames. Para importar anotaciones COCO o YOLO, suelta la carpeta o el ZIP con las imágenes y sus etiquetas" accept="image/*,video/*,.json,.txt,.yaml,.yml,.names,.zip" multiple folders disabled={locked || reading} onFiles={(list) => void addFiles(list)} />
      {files.length > 0 && <div className="upload-list">
        <div className="upload-list-header"><strong>{plural(files.length, hasOtherFiles ? "archivo seleccionado" : "imagen seleccionada", hasOtherFiles ? "archivos seleccionados" : "imágenes seleccionadas")}</strong><button className="back-link" onClick={() => { setFiles([]); setUploaded(0); skipped.current = 0; setError(""); }} disabled={busy}>Limpiar</button></div>
        <ul>{files.slice(0, MAX_LISTED).map((file, index) => {
          const Icon = isAnnotationFile(file.path) ? FileText : VIDEO_RE.test(file.path) ? Film : FileImage;
          return <li key={`${file.path}-${file.size}-${index}`}><Icon size={14} /><span title={file.path}>{baseName(file.path)}</span><button aria-label={`Quitar ${baseName(file.path)}`} onClick={() => setFiles(files.filter((_, i) => i !== index))} disabled={locked}><X size={13} /></button></li>;
        })}{files.length > MAX_LISTED && <li><span>y {(files.length - MAX_LISTED).toLocaleString()} más</span></li>}</ul>
      </div>}
      {(reading || (hasAnnotations && !dataset && !datasetError)) && <div className="distribution-note" role="status">Leyendo el dataset…</div>}
      {dataset && project && <DatasetSummary dataset={dataset} project={project} keepContours={keepContours} disabled={locked} onKeepContours={setKeepContours} />}
      {hasAnnotations && organization && !canImport && <div className="error-message">Solo los administradores del workspace pueden importar anotaciones.</div>}
      {mixed && <div className="error-message">Los videos completos no se pueden importar junto con anotaciones: súbelos en otro lote.</div>}
      {(error || datasetError) && <div className="error-message" role="alert">{error || datasetError}</div>}
      <button className="primary upload-submit" disabled={busy || reading || mixed || !files.length || (hasAnnotations && (!dataset || !canImport))} onClick={() => void submit()}><UploadIcon size={17} /> {hasAnnotations ? busy ? `Importando ${uploaded} de ${dataset?.images.length}…` : uploaded ? "Continuar importación" : "Importar dataset" : busy ? "Subiendo…" : "Subir y crear job"}</button>
    </div>
  </ProjectLayout>;
}

interface SummaryProps { dataset: Dataset; project: ProjectDetail; keepContours: boolean; disabled: boolean; onKeepContours: (value: boolean) => void }

function DatasetSummary({ dataset, project, keepContours, disabled, onKeepContours }: SummaryProps) {
  const { format, images, classes, warnings } = dataset;
  const captioning = project.project_type_id === 4;
  const classless = isClassless(project.project_type_id);
  const labels = images.reduce((sum, image) => sum + (captioning ? Number(Boolean(image.caption)) : image.annotations.length + (image.qa?.length || 0)), 0);
  const pending = images.filter((image) => !image.done && !image.annotations.length && !image.caption && !image.qa?.some((pair) => pair.answer.length)).length;
  const splits = (["train", "valid", "test"] as const).map((split) => ({ split, count: images.filter((image) => image.split === split).length })).filter((item) => item.count);
  const known = new Set(project.classes.map((item) => item.name.trim().toLowerCase()));
  const added = classes.filter((item) => !known.has(item.name.toLowerCase()));
  return <section className="dataset-summary" aria-label="Resumen del dataset">
    <p><strong>Dataset {format}</strong> · {plural(images.length, "imagen", "imágenes")} · {captioning ? plural(labels, "descripción", "descripciones") : classless ? plural(labels, "pregunta", "preguntas") : plural(labels, "anotación", "anotaciones")}{pending > 0 && ` · ${pending.toLocaleString()} sin etiquetar`}</p>
    {splits.length > 0 && <p>Reparto: {splits.map(({ split, count }) => `${split} ${count.toLocaleString()}`).join(" · ")}</p>}
    {!classless && <p>{plural(classes.length, "clase", "clases")}{added.length > 0 && <>; se {added.length === 1 ? "creará" : "crearán"}: <strong>{added.slice(0, 20).map((item) => item.name).join(", ")}{added.length > 20 && ` y ${added.length - 20} más`}</strong></>}</p>}
    {project.project_type_id === 1 && dataset.hasContours && <label><input type="checkbox" checked={keepContours} disabled={disabled} onChange={(event) => onKeepContours(event.target.checked)} /> Conservar los polígonos en lugar de convertirlos en cajas</label>}
    {warnings.length > 0 && <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
    <p>Si ya hay un job sin asignar o en etiquetado con ese nombre, las imágenes se añaden a él.</p>
  </section>;
}
