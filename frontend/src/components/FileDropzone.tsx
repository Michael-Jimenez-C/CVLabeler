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
  onFiles: (files: File[]) => void;
}

/** Zona de arrastrar y soltar común a todos los formularios que suben archivos (diseño de «Subir datos»). */
export default function FileDropzone({ icon: Icon, title, hint, accept, multiple = false, disabled = false, buttonLabel = "Seleccionar archivos", onFiles }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const emit = (list: FileList | null) => {
    const files = Array.from(list || []);
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  return <div className={`upload-dropzone ${dragging ? "dragging" : ""}`}
    onDragOver={(event) => { event.preventDefault(); if (!disabled) setDragging(true); }}
    onDragLeave={() => setDragging(false)}
    onDrop={(event) => { event.preventDefault(); setDragging(false); if (!disabled) emit(event.dataTransfer.files); }}>
    <Icon size={38} />
    <h2>{title}</h2>
    <p>{hint}</p>
    <button type="button" className="secondary" onClick={() => input.current?.click()} disabled={disabled}>{buttonLabel}</button>
    <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={(event) => { emit(event.target.files); event.target.value = ""; }} />
  </div>;
}
