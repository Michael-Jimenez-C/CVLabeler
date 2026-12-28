import { useEffect, useState } from "react";
import { api } from "../api";
import type { ProjectDetail, ProjectQuestion } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import QuestionList, { isQuestionReady, toQuestion, toRow, type QuestionRow } from "../components/QuestionList";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

export default function Questions({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [rows, setRows] = useState<QuestionRow[]>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => { setProject(data); setRows(data.questions.map(toRow)); }).catch((reason) => setError(reason.message));
  }, [projectId]);
  const change = (next: QuestionRow[]) => { setRows(next); setSaved(false); };
  const save = async () => {
    if (!rows) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ questions: ProjectQuestion[] }>(`/api/projects/${projectId}/questions`, { method: "PATCH", body: JSON.stringify({ questions: rows.map(toQuestion) }) });
      setRows(result.questions.map(toRow));
      setSaved(true);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Preguntas</h1></div><button className="primary" disabled={busy || !rows || !rows.every(isQuestionReady)} onClick={() => void save()}>{busy ? "Guardando…" : saved ? "Guardado" : "Guardar preguntas"}</button></header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="questions" />
    <div className="classes-content">
      {error && <div className="error-message board-error" role="alert">{error}</div>}
      <p className="classes-note">Estas preguntas aparecen en todas las imágenes pendientes. Con opciones cerradas, todas las respuestas usan los mismos valores. Al cambiarlas, las respuestas ya guardadas conservan su pregunta y su valor, y las imágenes etiquetadas no vuelven a pendientes.</p>
      {rows && <QuestionList rows={rows} disabled={busy} onChange={change} />}
    </div>
  </ProjectLayout>;
}
