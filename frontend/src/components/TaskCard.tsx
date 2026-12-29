import { CheckCircle2, Play } from "lucide-react";
import { backUrl, retryViaBackend } from "../api";
import { ringsPath } from "../mask";
import type { Annotation, LabelClass, Project, Task } from "../types";
import { skeletonFor } from "../types";
import TagList from "./TagList";

function AnnotationOverlay({ annotations, classes }: { annotations: Annotation[]; classes: LabelClass[] }) {
  return <svg viewBox="0 0 1 1" preserveAspectRatio="none">{annotations.filter((annotation) => annotation.type !== "classification").map((annotation) => annotation.type === "polygon"
    ? <polygon key={annotation.id} points={annotation.points.map((point) => `${point.x},${point.y}`).join(" ")} />
    : annotation.type === "mask" ? <path key={annotation.id} d={ringsPath(annotation.rings)} style={{ fill: classes.find((item) => item.id === annotation.class_id)?.color }} />
    : <g key={annotation.id}><rect x={annotation.x} y={annotation.y} width={annotation.width} height={annotation.height} />{annotation.type === "keypoints" && <>{skeletonFor(classes.find((item) => item.id === annotation.class_id) || { id: annotation.class_id, name: "", color: "" }).map(([from, to]) => {
      const start = annotation.keypoints[from - 1];
      const end = annotation.keypoints[to - 1];
      return start && end && <line key={`${from}-${to}`} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />;
    })}{annotation.keypoints.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={0.008} style={{ fill: classes.find((item) => item.id === annotation.class_id)?.keypoint_colors?.[index] ?? undefined }} />)}</>}</g>)}
  </svg>;
}

function summary(task: Task, project?: Project) {
  const type = project?.project_type_id;
  if (type === 4) return task.caption || "Sin descripción";
  if (type === 8) {
    const answered = task.qa.filter((pair) => pair.question && pair.answer).length;
    return answered ? `${answered} ${answered === 1 ? "respuesta" : "respuestas"}` : "Sin respuestas";
  }
  if (type === 2 || type === 7) {
    const names = task.annotations.map((annotation) => project?.classes.find((item) => item.id === annotation.class_id)?.name).filter(Boolean);
    return names.join(", ") || (type === 7 && task.done ? "Ninguna clase" : "Sin clase");
  }
  return task.done && !task.annotations.length ? "Nula" : `${task.annotations.length} anotaciones`;
}

export default function TaskCard({ task, project, onOpen }: { task: Task; project?: Project; onOpen: () => void }) {
  return <button className="image-card" onClick={onOpen}><div className="image-thumb"><img src={backUrl(`${task.image_url}?thumb=true`)} alt={task.name} onError={retryViaBackend} loading="lazy" /><AnnotationOverlay annotations={task.annotations} classes={project?.classes || []} />{task.resource_type === "video" && <span className="video-badge" title="Video"><Play size={12} /></span>}{task.done && <span className="done-badge"><CheckCircle2 size={14} /></span>}</div><span title={task.name}>{task.name}</span><div className="image-card-footer"><small>{summary(task, project)}</small>{task.split && <span className="split-badge">{task.split}</span>}</div><TagList tags={task.tags} /></button>;
}
