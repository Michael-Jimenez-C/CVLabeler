import { useEffect, useRef } from "react";
import { backUrl } from "./api";
import type { TaskDetail } from "./types";

const AHEAD = 10;
const PARALLEL = 2;

const cancel = (image: HTMLImageElement) => {
  image.onload = image.onerror = null;
  if (!image.complete) image.removeAttribute("src");
};

/**
 * Descarga en segundo plano las imágenes siguientes del job y la anterior, en orden de cercanía, para que al navegar salgan de la caché del navegador.
 * `ready` indica que la imagen actual ya cargó: hasta entonces no se inician descargas que compitan con ella.
 */
export function useImagePreload(task: TaskDetail | undefined, ready: boolean) {
  const images = useRef(new Map<string, HTMLImageElement>());

  useEffect(() => {
    if (!task || !ready) return;
    const loaded = images.current;
    const index = task.task_ids.indexOf(task.id);
    const [next, ...later] = task.task_ids.slice(index + 1, index + 1 + AHEAD);
    const videos = new Set(task.video_ids);
    // Los videos se piden por rangos al reproducirlos; precargarlos bajaría el archivo entero.
    const queue = [next, task.task_ids[index - 1], ...later].filter((id) => id && !videos.has(id));
    let stopped = false;

    const pump = () => {
      if (stopped) return;
      let active = [...loaded.values()].filter((image) => !image.complete).length;
      while (active < PARALLEL && queue.length) {
        const id = queue.shift()!;
        if (loaded.has(id)) continue;
        const image = new Image();
        image.fetchPriority = "low";
        loaded.set(id, image);
        listen(id, image);
        image.src = backUrl(`/api/tasks/${id}/image`);
        active++;
      }
    };
    const listen = (id: string, image: HTMLImageElement) => {
      image.onload = pump;
      image.onerror = () => { loaded.delete(id); pump(); };
    };

    for (const [id, image] of loaded) {
      if (id !== task.id && !queue.includes(id)) {
        cancel(image);
        loaded.delete(id);
      } else if (!image.complete) listen(id, image);
    }
    pump();
    return () => { stopped = true; };
  }, [task, ready]);

  useEffect(() => {
    const loaded = images.current;
    return () => {
      loaded.forEach(cancel);
      loaded.clear();
    };
  }, []);
}
