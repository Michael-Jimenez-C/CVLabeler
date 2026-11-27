import { useState } from "react";
import type { FormEvent } from "react";

interface Props {
  title: string;
  label: string;
  defaultValue?: string;
  busy?: boolean;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

export default function PromptModal({ title, label, defaultValue = "", busy, onSubmit, onClose }: Props) {
  const [value, setValue] = useState(defaultValue);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <form className="modal" role="dialog" aria-modal="true" aria-labelledby="prompt-title" onSubmit={submit}>
      <h2 id="prompt-title">{title}</h2>
      <label>{label}<input autoFocus value={value} onChange={(event) => setValue(event.target.value)} onFocus={(event) => event.target.select()} required maxLength={100} disabled={busy} /></label>
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="primary" disabled={busy || !value.trim()}>{busy ? "Guardando…" : "Aceptar"}</button>
      </div>
    </form>
  </div>;
}
