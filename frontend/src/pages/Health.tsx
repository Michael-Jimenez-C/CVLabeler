import { useEffect, useState } from "react";
import { AlertTriangle, HeartPulse } from "lucide-react";
import { api } from "../api";
import { isClassless, isImageLevel } from "../types";
import type { DatasetHealth, HealthIssueType, HealthWarning, ProjectDetail } from "../types";
import { ProjectLayout, ProjectTabs } from "../components/Layout";
import TaskCard from "../components/TaskCard";

interface Props { projectId: number; navigate: (path: string) => void; onLogout: () => void }

const WARNINGS: Record<HealthWarning, string> = { empty: "Sin anotaciones", scarce: "Poco representada", missing_train: "Falta en train", missing_valid: "Falta en valid", missing_test: "Falta en test" };
const ISSUES: Record<HealthIssueType, [string, string]> = {
  tiny: ["Diminutas", "Miden menos de 4 píxeles de ancho o de alto; suelen ser trazos accidentales."],
  full_image: ["Cubren toda la imagen", "Ocupan al menos el 95 % de la imagen."],
  duplicate: ["Repetidas", "Coinciden casi por completo con otra de la misma clase."],
  class_conflict: ["Clases en conflicto", "Dos anotaciones casi idénticas tienen clases distintas."],
};
const OBJECT_SIZES = [["small", "Pequeños", "menos de 32² px"], ["medium", "Medianos", "de 32² a 96² px"], ["large", "Grandes", "96² px o más"]] as const;
const SPLITS = ["train", "valid", "test"] as const;

const format = (value: number) => value.toLocaleString("es");
const percent = (value: number, total: number) => total ? `${(100 * value / total).toLocaleString("es", { maximumFractionDigits: 1 })} %` : "0 %";

function Bar({ value, max }: { value: number; max: number }) {
  return <span className="health-bar"><i style={{ width: `${max ? 100 * value / max : 0}%` }} /></span>;
}

function Heatmap({ cells, size }: { cells: number[]; size: number }) {
  const max = Math.max(...cells);
  const total = cells.reduce((sum, value) => sum + value, 0);
  return <>
    <div className="health-heatmap" role="img" aria-label={`Mapa de calor de ${format(total)} anotaciones`} style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }}>
      {cells.map((value, index) => <span key={index} title={`${format(value)} anotaciones (${percent(value, total)})`}><i style={{ opacity: max ? value / max : 0 }} /></span>)}
    </div>
    <div className="health-scale"><span>0</span><i /><span>{format(max)} por celda</span></div>
  </>;
}

export default function Health({ projectId, navigate }: Props) {
  const [project, setProject] = useState<ProjectDetail>();
  const [health, setHealth] = useState<DatasetHealth>();
  const [heatmapClass, setHeatmapClass] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const fail = (reason: Error) => { if (active) setError(reason.message); };
    api<ProjectDetail>(`/api/projects/${projectId}`).then((data) => { if (active) setProject(data); }).catch(fail);
    api<DatasetHealth>(`/api/projects/${projectId}/health`).then((data) => { if (active) setHealth(data); }).catch(fail);
    return () => { active = false; };
  }, [projectId]);

  const content = project && health && (() => {
    const typeId = project.project_type_id;
    const spatial = !isImageLevel(typeId);
    const names = new Map(project.classes.map((item) => [item.id, item]));
    const classes = [...health.classes].sort((a, b) => b.annotations - a.annotations);
    const mostAnnotations = classes[0]?.annotations || 0;
    const shown = heatmapClass ? classes.filter((item) => String(item.id) === heatmapClass) : classes;
    const cells = Array.from({ length: health.heatmap_size ** 2 }, (_, index) => shown.reduce((sum, item) => sum + item.heatmap[index], 0));
    const measuredObjects = OBJECT_SIZES.reduce((sum, [key]) => sum + health.object_sizes[key], 0);
    const { measured, width, height, common, distinct } = health.image_sizes;
    const issues = health.issues.filter((issue) => issue.annotations);
    const tiles: [string, string, string][] = [
      ["Imágenes etiquetadas", format(health.labeled), `${percent(health.labeled, health.images)} de ${format(health.images)}`],
      ...(health.null_images === null ? [] : [["Imágenes nulas", format(health.null_images), `${percent(health.null_images, health.labeled)} de las etiquetadas`] as [string, string, string]]),
      ...(spatial ? [["Anotaciones", format(health.annotations), `${(health.annotations / health.labeled).toLocaleString("es", { maximumFractionDigits: 1 })} por imagen`] as [string, string, string]] : []),
      ["Splits", SPLITS.map((split) => format(health.splits[split])).join(" / "), `train / valid / test${health.splits.none ? ` · ${format(health.splits.none)} sin split` : ""}`],
    ];
    if (!health.labeled) return <div className="empty-images"><HeartPulse size={38} /><h2>Aún no hay imágenes etiquetadas</h2><p>Las estadísticas aparecen al terminar la primera imagen.</p></div>;
    return <div className="health-content">
      <p className="classes-note">Se analizan las imágenes etiquetadas de todos los jobs, estén o no en el dataset.</p>
      <div className="health-tiles">{tiles.map(([label, value, detail]) => <div className="health-card" key={label}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>)}</div>

      {!isClassless(typeId) && <section className="health-card">
        <h2>Balance de clases</h2>
        <div className="health-table-wrap"><table className="health-table">
          <thead><tr><th>Clase</th><th className="health-bar-column">Anotaciones</th><th /><th>Imágenes</th>{SPLITS.map((split) => <th key={split}>{split}</th>)}<th className="health-warnings">Avisos</th></tr></thead>
          <tbody>{classes.map((item) => <tr key={item.id}>
            <th scope="row"><i style={{ background: names.get(item.id)?.color }} />{names.get(item.id)?.name ?? item.id}</th>
            <td><Bar value={item.annotations} max={mostAnnotations} /></td>
            <td>{format(item.annotations)}</td><td>{format(item.images)}</td>
            {SPLITS.map((split) => <td key={split}>{format(item.splits[split])}</td>)}
            <td className="health-warnings">{item.warnings.map((warning) => <span key={warning}><AlertTriangle size={11} /> {WARNINGS[warning]}</span>)}</td>
          </tr>)}</tbody>
        </table></div>
        <small>Las columnas train, valid y test cuentan imágenes. «Poco representada» indica menos del 10 % de las anotaciones de la clase más frecuente.</small>
      </section>}

      <div className="health-columns">
        {spatial && <section className="health-card">
          <div className="health-heading"><h2>Posición de las anotaciones</h2><select aria-label="Clase del mapa de calor" value={heatmapClass} onChange={(event) => setHeatmapClass(event.target.value)}><option value="">Todas las clases</option>{project.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
          <Heatmap cells={cells} size={health.heatmap_size} />
          <small>Centro de cada anotación sobre una imagen normalizada: arriba a la izquierda es la esquina superior izquierda.</small>
        </section>}
        <section className="health-card">
          <h2>Tamaños</h2>
          {spatial && <><h3>Objetos</h3><table className="health-table"><tbody>{OBJECT_SIZES.map(([key, label, range]) => <tr key={key}><th scope="row">{label} <small>{range}</small></th><td className="health-bar-column"><Bar value={health.object_sizes[key]} max={measuredObjects} /></td><td>{format(health.object_sizes[key])}</td><td>{percent(health.object_sizes[key], measuredObjects)}</td></tr>)}</tbody></table></>}
          <h3>Imágenes</h3>
          {width && height ? <>
            <table className="health-table"><thead><tr><th>Píxeles</th><th>Mínimo</th><th>Mediana</th><th>Máximo</th></tr></thead><tbody>{([["Ancho", width], ["Alto", height]] as const).map(([label, stats]) => <tr key={label}><th scope="row">{label}</th><td>{format(stats.min)}</td><td>{format(stats.median)}</td><td>{format(stats.max)}</td></tr>)}</tbody></table>
            <h3>Resoluciones{distinct > common.length ? ` más frecuentes (${common.length} de ${format(distinct)})` : ""}</h3>
            <table className="health-table"><tbody>{common.map((item) => <tr key={`${item.width}x${item.height}`}><th scope="row">{item.width} × {item.height}</th><td className="health-bar-column"><Bar value={item.images} max={common[0].images} /></td><td>{format(item.images)}</td></tr>)}</tbody></table>
          </> : <small>Todavía no hay imágenes medidas.</small>}
          {measured < health.labeled && <small>Faltan {format(health.labeled - measured)} imágenes por medir o ilegibles; no cuentan en los tamaños ni en las anotaciones diminutas. El worker mide las pendientes en segundo plano.</small>}
        </section>
      </div>

      {spatial && <section className="health-card">
        <h2>Anotaciones sospechosas</h2>
        {issues.length ? <><small>Son indicios, no errores seguros. Cada miniatura muestra solo las anotaciones señaladas; ábrela para corregirlas.</small>{issues.map((issue) => <details key={issue.type}>
          <summary><strong>{ISSUES[issue.type][0]}</strong><span>{format(issue.annotations)} en {format(issue.images)} {issue.images === 1 ? "imagen" : "imágenes"}</span><small>{ISSUES[issue.type][1]}</small></summary>
          <div className="image-grid">{issue.tasks.map((task) => <TaskCard key={task.id} task={task} project={project} onOpen={() => navigate(`/tasks/${task.id}`)} />)}</div>
          {issue.images > issue.tasks.length && <small>Se muestran las primeras {issue.tasks.length} imágenes.</small>}
        </details>)}</> : <small>No se encontraron anotaciones sospechosas.</small>}
      </section>}
    </div>;
  })();

  return <ProjectLayout project={project} navigate={navigate} active="annotate">
    <header className="workspace-header"><div><span className="eyebrow">PROYECTO</span><h1>Salud del dataset</h1></div></header>
    <ProjectTabs project={project} projectId={projectId} navigate={navigate} active="health" />
    {error && <div className="error-message board-error" role="alert">{error}</div>}
    {content || (!error && <div className="empty-images" role="status"><HeartPulse size={38} /><h2>Analizando el dataset…</h2></div>)}
  </ProjectLayout>;
}
