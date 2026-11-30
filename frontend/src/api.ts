import type { Job, Task } from "./types";

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, { ...options, headers });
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
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(typeof body?.detail === "string" ? body.detail : "No se pudo generar la preview");
  }
  return response.blob();
}

export async function createJobWithImages(projectId: number, tag: string, files: File[]): Promise<{ job: Job; tasks: Task[] }> {
  const job = await api<Job>(`/api/projects/${projectId}/jobs`, { method: "POST", body: JSON.stringify({ tag }) });
  const tasks: Task[] = [];
  for (let i = 0; i < files.length; i += 100) {
    const data = new FormData();
    files.slice(i, i + 100).forEach((file) => data.append("files", file));
    tasks.push(...await api<Task[]>(`/api/jobs/${job.id}/tasks`, { method: "POST", body: data }));
  }
  return { job, tasks };
}
