import type { Dataset, DatasetImage } from "./dataset";
import type { Job, Task, UploadedTask } from "./types";
import { baseName } from "./zip";

const configured = (import.meta.env.BACK_URL || "").trim().replace(/\/+$/, "");
/** Origen del backend fijado al compilar; vacío si comparte origen con el frontend. */
const BACK_URL = configured.toLowerCase() === "none" ? "" : configured;

/** URL de una ruta `/api/...` para usarla fuera de `api()`: imágenes, videos y descargas. */
export const backUrl = (path: string) => `${BACK_URL}${path}`;

/** `onError` de una imagen: si S3 no la entrega (por ejemplo, falta la miniatura), la pide una vez a través del backend. */
export const retryViaBackend = ({ currentTarget: image }: { currentTarget: HTMLImageElement }) => {
  if (image.src.includes("direct=false")) return;
  image.src += `${image.src.includes("?") ? "&" : "?"}direct=false`;
};

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(backUrl(url), { ...options, headers, credentials: "include" });
  if (!response.ok) {
    let message = "No se pudo completar la solicitud";
    try {
      const body = await response.json();
      message = typeof body.detail === "string" ? body.detail : message;
    } catch {}
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export async function apiBlob(url: string, options: RequestInit = {}): Promise<Blob> {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  const response = await fetch(backUrl(url), { ...options, headers, credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(typeof body?.detail === "string" ? body.detail : "No se pudo generar la preview");
  }
  return response.blob();
}

const MAX_BATCH_IMAGES = 100;
const MAX_BATCH_BYTES = 200 * 1024 * 1024;
const MAX_BATCH_LABELS = 40 * 1024 * 1024; // el servidor admite 50 MB de `labels`

/** `tasks` va por posición en `files`; faltan las imágenes que ya estaban en el proyecto. */
export async function createJobWithImages(projectId: number, tag: string, files: (File | (() => Promise<File>))[]): Promise<{ job: Job; tasks: Map<number, Task>; skipped: number }> {
  const job = await api<Job>(`/api/projects/${projectId}/jobs`, { method: "POST", body: JSON.stringify({ tag }) });
  const tasks = new Map<number, Task>();
  for (let i = 0, size = 0; i < files.length; i += size) {
    const data = new FormData();
    const batch: File[] = [];
    for (let bytes = 0; batch.length < MAX_BATCH_IMAGES && i + batch.length < files.length;) {
      const next = files[i + batch.length];
      const file = next instanceof File ? next : await next();
      if (batch.length && bytes + file.size > MAX_BATCH_BYTES) break;
      bytes += file.size;
      batch.push(file);
    }
    size = batch.length;
    batch.forEach((file) => data.append("files", file));
    for (const task of await api<UploadedTask[]>(`/api/jobs/${job.id}/tasks`, { method: "POST", body: data })) tasks.set(i + task.file_index, task);
  }
  return { job, tasks, skipped: files.length - tasks.size };
}

/**
 * Sube un dataset convertido desde la imagen `start`, en lotes que se acumulan en el job con ese nombre.
 * `onProgress` recibe las imágenes ya confirmadas y las que el lote omitió por estar en el proyecto: tras un error se continúa desde ahí para no duplicarlas.
 */
export async function uploadDataset(workspaceId: string, projectId: number, job: string, dataset: Dataset, start: number, onProgress: (done: number, job: Job, skipped: number) => void): Promise<void> {
  const entryOf = ({ source, ...image }: DatasetImage, index: number) => {
    const file_name = `${index}/${baseName(source.path).replace(/["\\\r\n]/g, "_")}`;
    return { source, file_name, json: JSON.stringify({ ...image, file_name }) };
  };
  for (let at = start; at < dataset.images.length;) {
    const batch: ReturnType<typeof entryOf>[] = [];
    let bytes = 0;
    let labels = 0;
    while (at + batch.length < dataset.images.length && batch.length < MAX_BATCH_IMAGES) {
      const entry = entryOf(dataset.images[at + batch.length], at + batch.length);
      if (batch.length && (bytes + entry.source.size > MAX_BATCH_BYTES || labels + entry.json.length > MAX_BATCH_LABELS)) break;
      bytes += entry.source.size;
      labels += entry.json.length;
      batch.push(entry);
    }
    const data = new FormData();
    data.append("labels", new Blob([`{"job":${JSON.stringify(job)},"classes":${JSON.stringify(dataset.classes)},"images":[${batch.map((entry) => entry.json).join(",")}]}`], { type: "application/json" }), "labels.json");
    const files = await Promise.all(batch.map((entry) => entry.source.file()));
    files.forEach((file, index) => data.append("files", file, batch[index].file_name));
    const result = await api<{ job: Job; skipped: number }>(`/api/workspaces/${workspaceId}/projects/${projectId}/labels`, { method: "POST", body: data });
    at += batch.length;
    onProgress(at, result.job, result.skipped);
  }
}
