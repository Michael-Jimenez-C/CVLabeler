import type { TagCount } from "../types";

export default function TagFilter({ tags, value, onChange }: { tags: TagCount[]; value: string; onChange: (value: string) => void }) {
  // El tag filtrado puede desaparecer de la lista al quitarlo de su última imagen.
  const missing = value && !tags.some((tag) => tag.name === value);
  return <label>Tag<select value={value} onChange={(event) => onChange(event.target.value)}><option value="">Todos</option>{missing && <option value={value}>{value} (0)</option>}{tags.map((tag) => <option key={tag.name} value={tag.name}>{tag.name} ({tag.count})</option>)}</select></label>;
}
