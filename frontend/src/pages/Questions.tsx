import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import type { ProjectDetail } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }
interface Row { id: number; text: string }

const MAX_QUESTIONS = 100;
let nextRow = 0;
const toRow = (text: string): Row => ({ id: nextRow++, text });

export default function Questions({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [rows, setRows] = useState<Row[]>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => { setProject(data); setRows(data.questions.map(toRow)); }).catch((reason) => setError(reason.message));
  }, [projectId]);
  const change = (next: Row[]) => { setRows(next); setSaved(false); };
  const save = async () => {
    if (!rows) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ questions: string[] }>(`/api/projects/${projectId}/questions`, { method: "PATCH", body: JSON.stringify({ questions: rows.map((row) => row.text) }) });
      setRows(result.questions.map(toRow));
      setSaved(true);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Preguntas</h1></div><button className="primary" disabled={busy || !rows || rows.some((row) => !row.text.trim())} onClick={() => void save()}>{busy ? "Guardando…" : saved ? "Guardado" : "Guardar preguntas"}</button></header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="questions" />
    <div className="classes-content">
      {error && <div className="error-message board-error" role="alert">{error}</div>}
      <p className="classes-note">Estas preguntas aparecen en todas las imágenes pendientes. Al cambiarlas, las respuestas ya guardadas conservan el texto de su pregunta, y las imágenes etiquetadas no vuelven a pendientes.</p>
      <div className="classes-table">
        {(rows || []).map((row, index) => <div className="classes-row question-row" key={row.id}>
          <span>{index + 1}</span>
          <input value={row.text} aria-label={`Pregunta ${index + 1}`} placeholder="Escribe la pregunta" maxLength={500} autoFocus={!row.text} onChange={(event) => change(rows!.map((item) => item.id === row.id ? { ...item, text: event.target.value } : item))} />
          <button type="button" className="icon-button" aria-label={`Eliminar la pregunta ${index + 1}`} title="Eliminar pregunta" disabled={busy} onClick={() => change(rows!.filter((item) => item.id !== row.id))}><Trash2 size={15} /></button>
        </div>)}
        <button type="button" className="secondary classes-add" disabled={!rows || rows.length >= MAX_QUESTIONS} onClick={() => change([...rows!, toRow("")])}><Plus size={15} /> Añadir pregunta</button>
      </div>
    </div>
  </ProjectLayout>;
}
