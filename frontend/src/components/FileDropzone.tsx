import { useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";

interface Props {
  icon: LucideIcon;
  title: string;
  hint: string;
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  buttonLabel?: string;
  /** Admite también carpetas; cada archivo conserva su ruta en `webkitRelativePath`. */
  folders?: boolean;
  onFiles: (files: File[]) => void;
}

async function entryFiles(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    // El navegador solo rellena esta ruta al usar el selector de carpetas, no al soltarlas.
    Object.defineProperty(file, "webkitRelativePath", { value: entry.fullPath.replace(/^\//, "") });
    return [file];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const files: File[] = [];
  while (true) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return files;
    for (const nested of await Promise.all(entries.map(entryFiles))) for (const file of nested) files.push(file);
  }
}

/** Zona de arrastrar y soltar común a todos los formularios que suben archivos (diseño de «Subir datos»). */
export default function FileDropzone({ icon: Icon, title, hint, accept, multiple = false, disabled = false, buttonLabel = "Seleccionar archivos", folders = false, onFiles }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const emit = (list: FileList | File[] | null) => {
    const files = Array.from(list || []);
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  const drop = async (data: DataTransfer) => {
    // Las entradas y la lista solo se pueden leer antes del primer await.
    const files = Array.from(data.files);
    const entries = folders ? Array.from(data.items).map((item) => item.webkitGetAsEntry()).filter((entry) => entry !== null) : [];
    if (!entries.some((entry) => entry.isDirectory)) { emit(files); return; }
    try {
      emit((await Promise.all(entries.map(entryFiles))).flat());
    } catch {
      emit(files);
    }
  };
  return <div className={`upload-dropzone ${dragging ? "dragging" : ""}`}
    onDragOver={(event) => { event.preventDefault(); if (!disabled) setDragging(true); }}
    onDragLeave={() => setDragging(false)}
    onDrop={(event) => { event.preventDefault(); setDragging(false); if (!disabled) void drop(event.dataTransfer); }}>
    <Icon size={38} />
    <h2>{title}</h2>
    <p>{hint}</p>
    <div className="upload-dropzone-actions">
      <button type="button" className="secondary" onClick={() => input.current?.click()} disabled={disabled}>{buttonLabel}</button>
      {folders && <button type="button" className="secondary" onClick={() => folderInput.current?.click()} disabled={disabled}>Seleccionar carpeta</button>}
    </div>
    <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={(event) => { emit(event.target.files); event.target.value = ""; }} />
    {folders && <input ref={folderInput} type="file" {...{ webkitdirectory: "" }} multiple hidden onChange={(event) => { emit(event.target.files); event.target.value = ""; }} />}
  </div>;
}
