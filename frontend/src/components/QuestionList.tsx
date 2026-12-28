import { Plus, Trash2 } from "lucide-react";
import type { ProjectQuestion, QuestionType } from "../types";

export interface QuestionRow { id: number; text: string; type: QuestionType; options: string }

const MAX_QUESTIONS = 100;
const TYPES: { id: QuestionType; name: string }[] = [
  { id: "text", name: "Texto libre" },
  { id: "single", name: "Una opción" },
  { id: "multiple", name: "Varias opciones" },
];
let nextRow = 0;
const newRow = (): QuestionRow => ({ id: nextRow++, text: "", type: "text", options: "" });
const optionsOf = (row: QuestionRow) => row.type === "text" ? [] : row.options.split("\n").map((item) => item.trim()).filter(Boolean);

export const toRow = (question: ProjectQuestion): QuestionRow => ({ ...newRow(), text: question.text, type: question.type, options: question.options.join("\n") });
export const toQuestion = (row: QuestionRow): ProjectQuestion => ({ text: row.text.trim(), type: row.type, options: optionsOf(row) });
export const isQuestionReady = (row: QuestionRow) => !!row.text.trim() && (row.type === "text" || optionsOf(row).length >= 2);

/** Editor de las preguntas base de un proyecto, con el tipo de respuesta de cada una. */
export default function QuestionList({ rows, disabled, onChange }: { rows: QuestionRow[]; disabled?: boolean; onChange: (rows: QuestionRow[]) => void }) {
  const edit = (id: number, patch: Partial<QuestionRow>) => onChange(rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  return <div className="classes-table">
    {rows.map((row, index) => <div className="classes-row question-row" key={row.id}>
      <span>{index + 1}</span>
      <input value={row.text} aria-label={`Pregunta ${index + 1}`} placeholder="Escribe la pregunta" maxLength={500} autoFocus={!row.text} onChange={(event) => edit(row.id, { text: event.target.value })} />
      <select value={row.type} aria-label={`Tipo de respuesta de la pregunta ${index + 1}`} onChange={(event) => edit(row.id, { type: event.target.value as QuestionType })}>{TYPES.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}</select>
      <button type="button" className="icon-button" aria-label={`Eliminar la pregunta ${index + 1}`} title="Eliminar pregunta" disabled={disabled} onClick={() => onChange(rows.filter((item) => item.id !== row.id))}><Trash2 size={15} /></button>
      {row.type !== "text" && <div className="question-options">
        <textarea value={row.options} aria-label={`Opciones de la pregunta ${index + 1}`} placeholder={"Sí\nNo"} rows={Math.min(8, Math.max(3, row.options.split("\n").length))} onChange={(event) => edit(row.id, { options: event.target.value })} />
        <small>Una opción por línea, al menos dos.{row.type === "multiple" && " Si puede no aplicar ninguna, añade «Ninguna»."}</small>
      </div>}
    </div>)}
    <button type="button" className="secondary classes-add" disabled={disabled || rows.length >= MAX_QUESTIONS} onClick={() => onChange([...rows, newRow()])}><Plus size={15} /> Añadir pregunta</button>
  </div>;
}
