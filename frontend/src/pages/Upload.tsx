import { useEffect, useRef, useState } from "react";
import { FileImage, ImagePlus, Upload as UploadIcon, X } from "lucide-react";
import { api } from "../api";
import type { Job, ProjectDetail } from "../types";
import { ProjectLayout } from "../components/Layout";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

export default function Upload({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const defaultName = `Lote ${new Date().toLocaleDateString()}`;
  useEffect(() => { api<ProjectDetail>(`/api/projects/${projectId}`).then(setProject).catch((reason) => setError(reason.message)); }, [projectId]);

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const images = Array.from(list).filter((file) => file.type.startsWith("image/"));
    if (!images.length) { setError("Solo se admiten imágenes (PNG, JPG o WEBP)"); return; }
    if (files.length + images.length > 100) { setError("Máximo 100 imágenes por lote"); return; }
    setError("");
    setFiles([...files, ...images]);
  };
  const submit = async () => {
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      const job = await api<Job>(`/api/projects/${projectId}/jobs`, { method: "POST", body: JSON.stringify({ tag: name.trim() || defaultName }) });
      const data = new FormData();
      files.forEach((file) => data.append("files", file));
      await api(`/api/jobs/${job.id}/tasks`, { method: "POST", body: data });
      navigate(`/jobs/${job.id}`);
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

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
        <h2>Arrastra y suelta imágenes</h2>
        <p>PNG, JPG o WEBP · hasta 100 por lote</p>
        <button className="secondary" onClick={() => input.current?.click()} disabled={busy}>Seleccionar imágenes</button>
      </div>
      {files.length > 0 && <div className="upload-list">
        <div className="upload-list-header"><strong>{files.length} imágenes seleccionadas</strong><button className="back-link" onClick={() => setFiles([])} disabled={busy}>Limpiar</button></div>
        <ul>{files.map((file, index) => <li key={`${file.name}-${file.size}-${index}`}><FileImage size={14} /><span>{file.name}</span><button aria-label={`Quitar ${file.name}`} onClick={() => setFiles(files.filter((_, i) => i !== index))} disabled={busy}><X size={13} /></button></li>)}</ul>
      </div>}
      {error && <div className="error-message">{error}</div>}
      <button className="primary upload-submit" disabled={busy || !files.length} onClick={() => void submit()}><UploadIcon size={17} /> {busy ? "Subiendo…" : "Subir y crear job"}</button>
    </div>
    <input ref={input} type="file" accept="image/*" multiple hidden onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
  </ProjectLayout>;
}
