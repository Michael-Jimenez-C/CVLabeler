import { useEffect, useState } from "react";
import { Cpu, Sparkles, Webhook } from "lucide-react";
import { api } from "../api";
import type { ModelOptions, PredictionModel } from "../types";

/** Modelos del proyecto que se pueden usar ahora: método habilitado en el servidor y, en YOLO, con pesos. */
export function usePrelabelModels(projectId?: number) {
  const [models, setModels] = useState<PredictionModel[]>([]);
  const [selected, setSelected] = useState<number>();
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    Promise.all([api<PredictionModel[]>(`/api/projects/${projectId}/models`), api<ModelOptions>("/api/model-options")]).then(([items, options]) => {
      if (!active) return;
      const usable = items.filter((model) => options.methods.includes(model.method) && (model.method !== "yolo" || model.config.has_weights));
      setModels(usable);
      setSelected(usable[0]?.id);
    }).catch(() => { if (active) setModels([]); });
    return () => { active = false; };
  }, [projectId]);
  return { models, selected, setSelected };
}

interface Props { models: PredictionModel[]; selected?: number; disabled: boolean; onSelect: (id: number) => void }

export function ModelPicker({ models, selected, disabled, onSelect }: Props) {
  return <div className="method-options prelabel-models" role="radiogroup" aria-label="Modelo">
    {models.map((model) => {
      const Icon = { api: Webhook, llm: Sparkles, yolo: Cpu }[model.method];
      const detail = model.method === "llm" ? `LLM · ${model.config.model}` : model.method === "yolo" ? `YOLO · ${model.config.weights_name}` : `API externa · ${model.url.replace(/^https?:\/\//, "")}`;
      return <button type="button" key={model.id} role="radio" aria-checked={selected === model.id} className={selected === model.id ? "selected" : ""} disabled={disabled} onClick={() => onSelect(model.id)}>
        <Icon size={18} /><span><strong>{model.name}</strong><small>{detail}</small></span>
      </button>;
    })}
  </div>;
}
