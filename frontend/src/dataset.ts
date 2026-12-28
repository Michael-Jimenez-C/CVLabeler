import { isImageLevel } from "./types";
import type { Point, ProjectDetail, ProjectTypeId } from "./types";
import type { DatasetFile } from "./zip";

/** Convierte datasets COCO y YOLO al formato propio de `POST /api/workspaces/{id}/projects/{id}/labels`. */

export type Split = "train" | "valid" | "test";
type Box = { x: number; y: number; width: number; height: number };
type Shape =
  | { type: "box" } & Box
  | { type: "polygon"; points: Point[] }
  | { type: "mask"; rings: Point[][] }
  | { type: "keypoints"; keypoints: Point[] } & Box
  | { type: "classification" };

export interface DatasetClass { name: string; keypoints?: string[]; skeleton?: number[][] }
export interface DatasetImage {
  source: DatasetFile;
  split?: Split;
  annotations: (Shape & { class_name: string })[];
  caption?: string;
  qa?: { question: string; answer: string | string[] }[];
  done?: boolean;
}
export interface Dataset {
  format: "COCO" | "YOLO";
  images: DatasetImage[];
  classes: DatasetClass[];
  hasContours: boolean;
  warnings: string[];
}
export interface DatasetOptions {
  /** En bounding boxes, conserva los contornos como polígonos o máscaras en lugar de su caja. */
  keepContours: boolean;
}

// Límites del servidor (`presentation/schemas.py` y `sanitize_image`).
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_ANNOTATIONS = 2000;
const MAX_POLYGON_POINTS = 1000;
const MAX_MASK_POINTS = 20_000;
const MAX_RINGS = 500;
const MAX_KEYPOINTS = 50;
const MAX_CAPTION = 2000;
const MAX_QUESTION = 500;
const MAX_QA_PAIRS = 100;
const MAX_OPTIONS = 50;

const IMAGE_RE = /\.(jpe?g|png|webp)$/i;
const ANNOTATION_RE = /\.(json|txt|ya?ml|names)$/i;
const CAPTIONING = 4;
const VISUAL_QA = 8;

export const isDatasetImage = (path: string) => IMAGE_RE.test(path);
export const isAnnotationFile = (path: string) => ANNOTATION_RE.test(path);

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const stemOf = (path: string) => path.replace(/\.[^./]+$/, "");
const clean = (value: unknown, length = 50) => Array.from(String(value ?? "").trim()).slice(0, length).join("").trim();
const clamp = (value: number, low = 0, high = 1) => Math.min(Math.max(value, low), high);
const round = (value: number) => Math.round(value * 1e6) / 1e6;

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function splitName(value: string): Split | undefined {
  const match = /^(train|val|valid|validation|test)(\d{4})?$/i.exec(value);
  if (!match) return undefined;
  const name = match[1].toLowerCase();
  return name === "train" || name === "test" ? name : "valid";
}

function splitOf(path: string): Split | undefined {
  for (const part of folderOf(path).split("/").reverse()) {
    const split = splitName(part);
    if (split) return split;
  }
  return undefined;
}

/** Busca archivos por ruta y, si no coincide ninguna, por nombre cuando no hay ambigüedad. */
class FileIndex {
  private paths = new Map<string, DatasetFile>();
  private names = new Map<string, DatasetFile[]>();
  private key: (path: string) => string;

  constructor(files: DatasetFile[], key: (path: string) => string = (path) => path) {
    this.key = key;
    for (const file of files) {
      const path = key(normalizePath(file.path));
      this.paths.set(path, file);
      const name = nameOf(path);
      const same = this.names.get(name);
      if (same) same.push(file);
      else this.names.set(name, [file]);
    }
  }

  find(candidates: string[], split?: Split): DatasetFile | undefined {
    const keys = candidates.map((path) => this.key(normalizePath(path)));
    for (const path of keys) {
      const file = this.paths.get(path);
      if (file) return file;
    }
    const same = this.names.get(nameOf(keys[0])) || [];
    if (same.length <= 1) {
      // El mismo nombre en otro split es otra imagen (por ejemplo `train/0001` y `valid/0001`).
      const other = same[0] && splitOf(same[0].path);
      return split && other && other !== split ? undefined : same[0];
    }
    const only = (files: DatasetFile[]) => files.length === 1 ? files[0] : undefined;
    const ending = keys.map((path) => only(same.filter((file) => this.key(normalizePath(file.path)).endsWith(`/${path}`)))).find(Boolean);
    return ending || (split && only(same.filter((file) => splitOf(file.path) === split)));
  }
}

/** Acumula clases y avisos, y adapta cada forma a lo que admite el tipo de proyecto. */
class Converter {
  classes = new Map<string, DatasetClass>();
  hasContours = false;
  dropped = 0;
  rectangles = 0;
  hiddenKeypoints = 0;
  extraLabels = 0;
  simplified = 0;
  type: ProjectTypeId;
  private project: ProjectDetail;
  private keepContours: boolean;

  constructor(project: ProjectDetail, options: DatasetOptions) {
    this.project = project;
    this.type = project.project_type_id;
    this.keepContours = this.type !== 1 || options.keepContours;
  }

  private box(x: number, y: number, width: number, height: number): Box | undefined {
    if (![x, y, width, height].every(Number.isFinite)) return undefined;
    const left = clamp(x), top = clamp(y);
    let w = clamp(x + width) - left, h = clamp(y + height) - top;
    // El servidor compara la suma en coma flotante sin tolerancia.
    while (w > 0 && left + w > 1) w -= 1e-9;
    while (h > 0 && top + h > 1) h -= 1e-9;
    return w > 0 && h > 0 ? { x: left, y: top, width: w, height: h } : undefined;
  }

  private bounds(rings: Point[][]): Box | undefined {
    let left = 1, top = 1, right = 0, bottom = 0;
    for (const ring of rings) for (const { x, y } of ring) {
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    return this.box(left, top, right - left, bottom - top);
  }

  private contour(rings: Point[][]): Shape {
    if (rings.length === 1 && rings[0].length <= MAX_POLYGON_POINTS) return { type: "polygon", points: rings[0] };
    let kept = rings;
    if (kept.length > MAX_RINGS) kept = [...kept].sort((a, b) => b.length - a.length).slice(0, MAX_RINGS);
    const total = kept.reduce((sum, ring) => sum + ring.length, 0);
    if (total > MAX_MASK_POINTS) {
      // Los contornos cortos conservan sus vértices; el margen cubre los redondeos de cada contorno.
      const step = Math.ceil(total / (MAX_MASK_POINTS - 3 * MAX_RINGS));
      kept = kept.map((ring) => ring.length < 3 * step ? ring.slice(0, 3) : ring.filter((_, index) => index % step === 0));
    }
    if (kept !== rings) this.simplified++;
    return { type: "mask", rings: kept };
  }

  /** `raw` es la caja normalizada (esquina, ancho, alto) y `contours`, las partes del objeto normalizadas. */
  shapes(raw: number[] | undefined, contours: Point[][]): Shape[] {
    if (this.type === 2 || this.type === 7) return [{ type: "classification" }];
    const rings = contours
      .map((ring) => ring.map(({ x, y }) => ({ x: round(clamp(x)), y: round(clamp(y)) })))
      .filter((ring) => ring.length >= 3 && ring.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)) && this.bounds([ring]));
    if (rings.length) this.hasContours = true;
    if (rings.length && this.keepContours) {
      // En semántica las partes van por separado: si se solaparan, el relleno par-impar abriría un hueco.
      return this.type === 6 ? rings.map((ring) => this.contour([ring])) : [this.contour(rings)];
    }
    const box = (raw && this.box(raw[0], raw[1], raw[2], raw[3])) || (rings.length ? this.bounds(rings) : undefined);
    if (!box) return [];
    if (this.type === 1) return [{ type: "box", ...box }];
    this.rectangles++;
    const { x, y } = box, right = clamp(x + box.width), bottom = clamp(y + box.height);
    return [{ type: "polygon", points: [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }] }];
  }

  keypoints(raw: number[], points: (Point | undefined)[], count: number): Shape[] {
    const box = this.box(raw[0], raw[1], raw[2], raw[3]);
    if (!box || !points.slice(0, count).some(Boolean)) return [];
    return [{
      type: "keypoints", ...box,
      keypoints: Array.from({ length: count }, (_, index) => {
        const point = points[index];
        if (!point) this.hiddenKeypoints++;
        return {
          x: clamp(point ? point.x : box.x + box.width / 2, box.x, box.x + box.width),
          y: clamp(point ? point.y : box.y + box.height / 2, box.y, box.y + box.height),
        };
      }),
    }];
  }

  existing(name: string) {
    return this.project.classes.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
  }

  /** Registra la clase con su plantilla y devuelve el número de keypoints que deben tener sus anotaciones. */
  template(name: string, names: unknown[], skeleton: unknown, found: number): number {
    const known = this.classes.get(name.toLowerCase());
    if (known) return known.keypoints!.length;
    const existing = this.existing(name);
    const count = names.length || found;
    const expected = existing?.keypoints?.length ?? count;
    if (count !== expected) throw new Error(`La clase «${name}» tiene ${expected} keypoints en el proyecto y ${count} en el dataset`);
    if (count > MAX_KEYPOINTS) throw new Error(`La clase «${name}» tiene ${count} keypoints; el máximo es ${MAX_KEYPOINTS}`);
    if (!count) return 0;
    let labels = names.map((item) => clean(item));
    if (labels.length !== count || labels.some((item) => !item) || new Set(labels.map((item) => item.toLowerCase())).size !== count) {
      labels = Array.from({ length: count }, (_, index) => String(index + 1));
    }
    const edges = Array.isArray(skeleton) ? skeleton.filter((edge): edge is number[] => Array.isArray(edge) && edge.length === 2
      && edge[0] !== edge[1] && edge.every((index) => Number.isInteger(index) && index >= 1 && index <= count)) : [];
    this.classes.set(name.toLowerCase(), { name, keypoints: labels, ...(edges.length ? { skeleton: edges } : {}) });
    return count;
  }

  add(image: DatasetImage, name: string, shapes: Shape[]) {
    if (!shapes.length) { this.dropped++; return; }
    if (this.type === 7 && image.annotations.some((item) => item.class_name.toLowerCase() === name.toLowerCase())) return;
    const limit = this.type === 2 ? 1 : MAX_ANNOTATIONS;
    const room = Math.max(0, limit - image.annotations.length);
    this.extraLabels += Math.max(0, shapes.length - room);
    if (!room) return;
    const key = name.toLowerCase();
    if (!this.classes.has(key)) this.classes.set(key, { name });
    const className = this.classes.get(key)!.name;
    for (const shape of shapes.slice(0, room)) image.annotations.push({ ...shape, class_name: className });
  }
}

// --- COCO ---------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
interface CocoDocument { path: string; images: Json[]; annotations: Json[]; categories: Json[] }
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isObject) : [];
const numbers = (value: unknown): number[] => Array.isArray(value) ? value.map(Number) : [];

async function readCoco(files: DatasetFile[]): Promise<CocoDocument[]> {
  const documents: CocoDocument[] = [];
  for (const source of files) {
    if (!/\.json$/i.test(source.path)) continue;
    let content: unknown;
    try {
      content = JSON.parse(await (await source.file()).text());
    } catch {
      throw new Error(`No se pudo leer «${nameOf(source.path)}»: no es un JSON válido o es demasiado grande`);
    }
    if (!isObject(content) || !Array.isArray(content.images) || !Array.isArray(content.annotations)) continue;
    if (isObject(content.info) && content.info.format === "raw") {
      throw new Error(`«${nameOf(source.path)}» está en el formato Raw de CVLabeler: descarga la versión como COCO o YOLO`);
    }
    documents.push({ path: normalizePath(source.path), images: objects(content.images), annotations: objects(content.annotations), categories: objects(content.categories) });
  }
  return documents;
}

async function imageSize(image: Json, source: DatasetFile): Promise<{ width: number; height: number }> {
  const width = Number(image.width), height = Number(image.height);
  if (width > 0 && height > 0) return { width, height };
  try {
    const bitmap = await createImageBitmap(await source.file());
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    throw new Error(`No se pudo leer el tamaño de «${nameOf(source.path)}»`);
  }
}

async function parseCoco(documents: CocoDocument[], images: Map<DatasetFile, DatasetImage>, converter: Converter): Promise<number> {
  const index = new FileIndex([...images.keys()]);
  let missing = 0;
  for (const { path, images: entries, annotations, categories } of documents) {
    const folder = folderOf(path);
    const fileSplit = splitOf(path) || nameOf(stemOf(path)).split(/[_\-.\s]+/).map(splitName).find(Boolean);
    const byImage = new Map<unknown, Json[]>();
    const pointCounts = new Map<unknown, number>();
    for (const item of annotations) {
      const same = byImage.get(item.image_id);
      if (same) same.push(item);
      else byImage.set(item.image_id, [item]);
      if (Array.isArray(item.keypoints)) pointCounts.set(item.category_id, Math.max(pointCounts.get(item.category_id) || 0, Math.floor(item.keypoints.length / 3)));
    }
    const byId = new Map(categories.map((item) => [item.id, item]));
    for (const entry of entries) {
      const fileName = String(entry.file_name || "");
      const source = fileName ? index.find([`${folder}/${fileName}`, fileName], splitOf(fileName) || fileSplit) : undefined;
      if (!source) { missing++; continue; }
      const image = images.get(source)!;
      image.split ??= splitOf(fileName) || fileSplit;
      const items = byImage.get(entry.id) || [];
      if (converter.type === CAPTIONING) {
        for (const item of items) {
          const caption = clean(item.caption, MAX_CAPTION);
          if (!caption) converter.dropped++;
          else if (image.caption) converter.extraLabels++;
          else image.caption = caption;
        }
        continue;
      }
      if (converter.type === VISUAL_QA) {
        const pairs = items.map((item) => ({ question: clean(item.question, MAX_QUESTION), answer: Array.isArray(item.answer) ? item.answer.map((value) => clean(value, MAX_CAPTION)).filter(Boolean).slice(0, MAX_OPTIONS) : clean(item.answer, MAX_CAPTION) }));
        const valid = pairs.filter((pair) => pair.question);
        converter.dropped += pairs.length - valid.length;
        const previous = image.qa || [];
        image.qa = [...previous, ...valid].slice(0, MAX_QA_PAIRS);
        converter.extraLabels += previous.length + valid.length - image.qa.length;
        continue;
      }
      if (!items.length) continue;
      const { width, height } = await imageSize(entry, source);
      for (const item of items) {
        const category = byId.get(item.category_id);
        const name = clean(category?.name);
        if (!category || !name) { converter.dropped++; continue; }
        const bbox = numbers(item.bbox);
        const raw = bbox.length === 4 ? [bbox[0] / width, bbox[1] / height, bbox[2] / width, bbox[3] / height] : undefined;
        if (converter.type === 3) {
          const found = pointCounts.get(item.category_id) || 0;
          const values = numbers(item.keypoints);
          if (!raw || !values.length) { converter.dropped++; continue; }
          const count = converter.template(name, Array.isArray(category.keypoints) ? category.keypoints : [], category.skeleton, found);
          const points = Array.from({ length: count }, (_, at) => {
            const [x, y, visibility] = values.slice(at * 3, at * 3 + 3);
            return visibility > 0 && Number.isFinite(x) && Number.isFinite(y) ? { x: x / width, y: y / height } : undefined;
          });
          converter.add(image, name, converter.keypoints(raw, points, count));
          continue;
        }
        const contours = Array.isArray(item.segmentation) ? item.segmentation.filter(Array.isArray).map((part) => {
          const values = numbers(part);
          return Array.from({ length: Math.floor(values.length / 2) }, (_, at) => ({ x: values[at * 2] / width, y: values[at * 2 + 1] / height }));
        }) : [];
        converter.add(image, name, converter.shapes(raw, contours));
      }
    }
  }
  return missing;
}

// --- YOLO ---------------------------------------------------------------------------------------

function yamlScalar(value: string): string {
  const text = value.trim();
  if (text.startsWith("'")) return text.slice(1, text.lastIndexOf("'")).replaceAll("''", "'");
  if (text.startsWith('"')) {
    const quoted = text.slice(0, text.lastIndexOf('"') + 1);
    try { return String(JSON.parse(quoted)); } catch { return quoted.slice(1, -1); }
  }
  return text.replace(/(^|\s)#.*$/, "").trim();
}

/** Elementos de una colección en línea (`[a, b]` o `{0: a}`) que empieza en `text`; respeta las comillas. */
function yamlFlow(text: string): string[] {
  const items: string[] = [];
  let quote = "", current = "";
  for (const char of text.slice(1)) {
    if (quote) { if (char === quote) quote = ""; }
    else if ((char === "'" || char === '"') && /(^|:)\s*$/.test(current)) quote = char;
    else if (char === "," || char === "]" || char === "}") {
      if (current.trim()) items.push(current);
      current = "";
      if (char !== ",") return items;
      continue;
    }
    current += char;
  }
  return items;
}

/** Lee del `data.yaml` una lista o un mapa de índices de primer nivel, sin un intérprete YAML completo. */
export function yamlCollection(text: string, key: string): Map<number, string> {
  const result = new Map<number, string>();
  const pair = (item: string) => {
    const match = /^\s*["']?(\d+)["']?\s*:\s*(.*)$/s.exec(item);
    if (match) result.set(Number(match[1]), yamlScalar(match[2]));
  };
  // JSON también es YAML: así escribe CVLabeler su `data.yaml`.
  try {
    const value = (JSON.parse(text) as Json)[key];
    if (Array.isArray(value)) value.forEach((item, index) => result.set(index, String(item)));
    else if (isObject(value)) for (const [index, item] of Object.entries(value)) result.set(Number(index), String(item));
    return result;
  } catch {}
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^["']?${key}["']?\\s*:`).test(line));
  if (start < 0) return result;
  const rest = lines[start].slice(lines[start].indexOf(":") + 1).trim();
  if (rest.startsWith("[") || rest.startsWith("{")) {
    const items = yamlFlow([rest, ...lines.slice(start + 1)].join("\n"));
    if (rest.startsWith("[")) items.forEach((item, index) => result.set(index, yamlScalar(item)));
    else items.forEach(pair);
    return result;
  }
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) result.set(result.size, yamlScalar(item[1]));
    else if (/^\s/.test(line)) pair(line);
    else break;
  }
  return result;
}

async function yoloNames(files: DatasetFile[]): Promise<{ names: Map<number, string>; pointSize: number }> {
  const sorted = [...files].sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  for (const source of sorted.filter((file) => /\.ya?ml$/i.test(file.path))) {
    const text = await (await source.file()).text();
    const names = yamlCollection(text, "names");
    if (names.size) return { names, pointSize: Number(yamlCollection(text, "kpt_shape").get(1)) || 0 };
  }
  const list = sorted.find((file) => /^(classes\.txt|.*\.names)$/i.test(nameOf(file.path)));
  if (!list) return { names: new Map(), pointSize: 0 };
  const lines = (await (await list.file()).text()).replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  return { names: new Map(lines.map((line, index) => [index, line.trim()])), pointSize: 0 };
}

/** Ruta de las etiquetas de una imagen según Ultralytics: la última carpeta `images` pasa a ser `labels`. */
function labelPath(path: string): string {
  const parts = path.split("/");
  const at = parts.lastIndexOf("images", parts.length - 2);
  if (at >= 0) parts[at] = "labels";
  return parts.join("/");
}

function yoloLabels(files: DatasetFile[], images: Map<DatasetFile, DatasetImage>): Map<DatasetImage, DatasetFile> {
  const texts = files.filter((file) => /\.txt$/i.test(file.path) && !/^(classes|readme.*)\.txt$/i.test(nameOf(file.path)));
  const index = new FileIndex(texts, stemOf);
  const labels = new Map<DatasetImage, DatasetFile>();
  if (texts.length) for (const [source, image] of images) {
    const path = normalizePath(source.path);
    const label = index.find([labelPath(path), path], splitOf(path));
    if (label) labels.set(image, label);
  }
  return labels;
}

async function parseYolo(files: DatasetFile[], labels: Map<DatasetImage, DatasetFile>, converter: Converter) {
  if (isImageLevel(converter.type)) throw new Error("Las etiquetas YOLO (.txt) no se pueden importar en este tipo de proyecto; usa COCO");
  const { names, pointSize } = await yoloNames(files);
  if (!names.size) throw new Error("Falta el archivo con los nombres de las clases YOLO: añade el data.yaml (o classes.txt) del dataset");
  for (const [image, source] of labels) {
    image.split ??= splitOf(source.path);
    const lines = (await (await source.file()).text()).replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
    // Un .txt vacío es la forma de YOLO de decir que la imagen es solo fondo.
    if (!lines.length) image.done = true;
    for (const line of lines) {
      const [classIndex, ...values] = line.trim().split(/\s+/).map(Number);
      const name = clean(names.get(classIndex));
      if (!name || values.length < 4 || !values.every(Number.isFinite)) { converter.dropped++; continue; }
      const [cx, cy, width, height] = values;
      const raw = [cx - width / 2, cy - height / 2, width, height];
      if (converter.type === 3) {
        const rest = values.slice(4);
        const known = converter.existing(name)?.keypoints?.length;
        const size = pointSize || (known && rest.length === known * 2 ? 2 : rest.length % 3 === 0 ? 3 : 2);
        const found = Math.floor(rest.length / size);
        if (!found) { converter.dropped++; continue; }
        const count = converter.template(name, [], undefined, found);
        const points = Array.from({ length: found }, (_, at) => {
          const [x, y, visibility] = rest.slice(at * size, at * size + size);
          // Sin visibilidad, Ultralytics marca los puntos ausentes con 0 0.
          return (size === 3 ? visibility > 0 : x > 0 || y > 0) ? { x, y } : undefined;
        });
        converter.add(image, name, converter.keypoints(raw, points, count));
      } else if (values.length < 6 || pointSize) {
        converter.add(image, name, converter.shapes(raw, []));
      } else {
        const contour = Array.from({ length: Math.floor(values.length / 2) }, (_, at) => ({ x: values[at * 2], y: values[at * 2 + 1] }));
        converter.add(image, name, converter.shapes(undefined, [contour]));
      }
    }
  }
}

// --- Entrada ------------------------------------------------------------------------------------

export async function parseDataset(files: DatasetFile[], project: ProjectDetail, options: DatasetOptions): Promise<Dataset> {
  const pictures = files.filter((file) => !isAnnotationFile(file.path));
  const usable = pictures.filter((file) => isDatasetImage(file.path) && file.size <= MAX_IMAGE_BYTES);
  if (!usable.length) throw new Error("Añade también las imágenes del dataset: las anotaciones se importan junto con ellas");
  const images = new Map<DatasetFile, DatasetImage>(usable.map((source) => [source, { source, split: splitOf(source.path), annotations: [] }]));
  const converter = new Converter(project, options);
  const annotationFiles = files.filter((file) => isAnnotationFile(file.path));
  const documents = await readCoco(annotationFiles);
  const labels = yoloLabels(annotationFiles, images);
  const warnings: string[] = [];
  let missing = 0;
  if (documents.length) {
    missing = await parseCoco(documents, images, converter);
    if (missing === documents.reduce((sum, item) => sum + item.images.length, 0)) throw new Error("Ninguna imagen coincide con las del archivo COCO: revisa que los nombres sean los mismos");
    if (labels.size) warnings.push("Hay anotaciones COCO y YOLO; se usan solo las COCO.");
  } else if (labels.size) {
    await parseYolo(annotationFiles, labels, converter);
  } else {
    throw new Error("No se reconocieron anotaciones: añade el JSON de COCO, o los .txt de YOLO con el mismo nombre que sus imágenes");
  }
  const warn = (count: number, one: string, many: string) => { if (count) warnings.push(count === 1 ? `1 ${one}` : `${count} ${many}`); };
  warn(pictures.length - usable.length, "imagen se omite por formato no admitido o superar 25 MB.", "imágenes se omiten por formato no admitido o superar 25 MB.");
  warn(missing, "imagen del JSON no está entre los archivos.", "imágenes del JSON no están entre los archivos.");
  warn(converter.dropped, "anotación se descarta por incompleta, sin área o incompatible con el proyecto.", "anotaciones se descartan por incompletas, sin área o incompatibles con el proyecto.");
  warn(converter.extraLabels, "anotación se omite por superar las que admite una imagen.", "anotaciones se omiten por superar las que admite una imagen.");
  warn(converter.rectangles, "objeto sin polígono se importa como rectángulo.", "objetos sin polígono se importan como rectángulos.");
  warn(converter.hiddenKeypoints, "keypoint sin etiquetar queda en el centro de su caja.", "keypoints sin etiquetar quedan en el centro de su caja.");
  warn(converter.simplified, "máscara se simplifica por exceso de vértices o partes.", "máscaras se simplifican por exceso de vértices o partes.");
  return {
    format: documents.length ? "COCO" : "YOLO",
    images: [...images.values()],
    classes: [...converter.classes.values()],
    hasContours: converter.hasContours,
    warnings,
  };
}
