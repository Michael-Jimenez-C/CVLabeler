import { useEffect, useRef, useState } from "react";
import { FileImage, ImagePlus, Upload as UploadIcon, X } from "lucide-react";
import { api, createJobWithImages } from "../api";
import type { ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";
import VideoStep from "./VideoUpload";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const VIDEO_RE = /\.(mp4|webm|mov|m4v|mkv)$/i;

export default function Upload({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [videoFile, setVideoFile] = useState<File>();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const defaultName = `Lote ${new Date().toLocaleDateString()}`;
  useEffect(() => { api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message)); }, [projectId]);

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const all = Array.from(list);
    const videos = all.filter((file) => file.type.startsWith("video/") || VIDEO_RE.test(file.name));
    const images = all.filter((file) => file.type.startsWith("image/"));
    if (videos.length > 1) { setError("Sube un video a la vez"); return; }
    if (!videos.length && !images.length) { setError("Solo se admiten imágenes (PNG, JPG, WEBP) o video (MP4, WebM)"); return; }
    setError("");
    if (images.length) setFiles([...files, ...images]);
    if (videos.length) setVideoFile(videos[0]);
  };
  const submit = async () => {
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      const { job } = await createJobWithImages(projectId, name.trim() || defaultName, files);
      navigate(`/jobs/${job.id}`);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  if (videoFile) return <VideoStep file={videoFile} classes={project?.classes || []} projectId={projectId} allowLabeling={project?.project_type_id === 1} jobName={name.trim() || defaultName}
    onFrames={(frames) => { setFiles([...files, ...frames]); setVideoFile(undefined); }}
    onJobCreated={(id) => navigate(`/jobs/${id}`)}
    onCancel={() => setVideoFile(undefined)} />;

  return <ProjectLayout project={project} navigate={navigate} active="upload">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Subir datos</h1></div></header>
    <div className="upload-page">
      <label className="upload-name">Nombre del job
        <input type="text" value={name} onChange={(event) => setName(event.target.value)} placeholder={defaultName} disabled={busy} />
      </label>
      <div className={`upload-dropzone ${dragging ? "dragging" : ""}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files); }}>
        <ImagePlus size={38} />
        <h2>Arrastra y suelta imágenes o video</h2>
        <p>PNG, JPG, WEBP o video (MP4, WebM); los videos se dividen en frames</p>
        <button className="secondary" onClick={() => input.current?.click()} disabled={busy}>Seleccionar archivos</button>
      </div>
      {files.length > 0 && <div className="upload-list">
        <div className="upload-list-header"><strong>{files.length} imágenes seleccionadas</strong><button className="back-link" onClick={() => setFiles([])} disabled={busy}>Limpiar</button></div>
        <ul>{files.map((file, index) => <li key={`${file.name}-${file.size}-${index}`}><FileImage size={14} /><span>{file.name}</span><button aria-label={`Quitar ${file.name}`} onClick={() => setFiles(files.filter((_, i) => i !== index))} disabled={busy}><X size={13} /></button></li>)}</ul>
      </div>}
      {error && <div className="error-message">{error}</div>}
      <button className="primary upload-submit" disabled={busy || !files.length} onClick={() => void submit()}><UploadIcon size={17} /> {busy ? "Subiendo…" : "Subir y crear job"}</button>
    </div>
    <input ref={input} type="file" accept="image/*,video/*" multiple hidden onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
  </ProjectLayout>;
}