export interface User {
  id: string;
  email: string;
  name: string;
  workspace_id?: string | null;
}

export type WorkspaceRole = "admin" | "member";

export interface Workspace {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface Organization {
  id: string;
  name: string;
  role: WorkspaceRole;
  members: (User & { role: WorkspaceRole })[];
}

export interface Invitation {
  token: string;
  expires_at: string;
}

export type ApiCapability = "read" | "write" | "versions";

export interface ApiKey {
  id: number;
  name: string;
  workspace_id: string;
  workspace_name: string;
  token_hint: string;
  capabilities: ApiCapability[];
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  token?: string; // solo en la respuesta de creación
}

export interface LabelClass {
  id: number;
  name: string;
  color: string;
  keypoints?: string[];
  skeleton?: number[][];
  skeleton_positions?: number[][];
  keypoint_colors?: (string | null)[]; // null: hereda el color de la clase
}

export function keypointColor(item: LabelClass | undefined, index: number): string {
  return item?.keypoint_colors?.[index] || item?.color || "#a78bfa";
}

export function skeletonFor(item: LabelClass): number[][] {
  return item.skeleton ?? (item.keypoints || []).slice(1).map((_, index) => [index + 1, index + 2]);
}

export function skeletonPositionsFor(item: LabelClass): number[][] {
  const count = item.keypoints?.length || 0;
  return item.skeleton_positions ?? Array.from({ length: count }, (_, index) => [50 + 40 * Math.cos(index * 2 * Math.PI / count - Math.PI / 2), 50 + 40 * Math.sin(index * 2 * Math.PI / count - Math.PI / 2)]);
}

export interface Point {
  x: number;
  y: number;
}

interface AnnotationBase {
  id: string;
  class_id: number;
  source?: "model"; // predicción sin editar; ausente en las anotaciones humanas
  model_id?: number;
  confidence?: number; // 0–1; no todos los modelos la informan
}

export interface BoxAnnotation extends AnnotationBase {
  type?: "box";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PolygonAnnotation extends AnnotationBase {
  type: "polygon";
  points: Point[];
}

/** Contornos cerrados con relleno par-impar: un contorno dentro de otro es un hueco. */
export interface MaskAnnotation extends AnnotationBase {
  type: "mask";
  rings: Point[][];
}

export interface KeypointAnnotation extends Omit<BoxAnnotation, "type"> {
  type: "keypoints";
  keypoints: Point[];
}

export interface ClassificationAnnotation extends AnnotationBase {
  type: "classification";
}

export type Annotation = BoxAnnotation | PolygonAnnotation | MaskAnnotation | KeypointAnnotation | ClassificationAnnotation;

export type ProjectTypeId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
/** Captioning y preguntas y respuestas no usan clases ni anotaciones. */
export const isClassless = (type?: ProjectTypeId) => type === 4 || type === 8;
/** Archivos que se pueden subir directamente a un job del proyecto. */
export const uploadAccept = (type?: ProjectTypeId) => isClassless(type) ? "image/*,video/mp4,video/webm" : "image/*";
/** La etiqueta describe la imagen completa, sin coordenadas. */
export const isImageLevel = (type?: ProjectTypeId) => type === 2 || type === 7 || isClassless(type);

export type ResourceKind = "image" | "video";

export type QuestionType = "text" | "single" | "multiple";

/** Pregunta base del proyecto; `options` está vacío en las de texto libre. */
export interface ProjectQuestion {
  text: string;
  type: QuestionType;
  options: string[];
}

/** Lista en las preguntas de varias opciones; sin responder es siempre "". */
export type Answer = string | string[];
export const answerValues = (answer: Answer) => (Array.isArray(answer) ? answer : [answer]).filter((value) => value.trim());
export const answerText = (answer: Answer) => Array.isArray(answer) ? answer.join(", ") : answer;

export interface QaPair {
  id: string;
  question: string;
  answer: Answer;
}

export interface Project {
  id: number;
  name: string;
  project_type: string;
  project_type_id: ProjectTypeId;
  classes: LabelClass[];
  questions: ProjectQuestion[]; // preguntas base; solo en preguntas y respuestas
  class_counts: Record<string, number>;
  image_count: number;
  annotated_count: number;
  thumbnail_task_id: string | null;
}

export type JobStatus = "unassigned" | "in_progress" | "review" | "dataset";

export const JOB_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  unassigned: ["in_progress"],
  in_progress: ["unassigned", "review", "dataset"],
  review: ["in_progress", "dataset"],
  dataset: ["unassigned", "review"],
};

export interface Job {
  id: number;
  tag: string;
  status: JobStatus;
  status_id: number;
  assigned_id: string | null;
  assigned_name: string | null;
  image_count: number;
  annotated_count: number;
  has_splits: boolean;
}

export interface ProjectDetail extends Project {
  jobs: Job[];
}

export type DatasetSplit = "train" | "valid" | "test";

export interface SplitProportions {
  train: number;
  valid: number;
  test: number;
}

export type Augmentation =
  | { type: "crop"; min_zoom: number; max_zoom: number; probability: number }
  | { type: "rotate"; limit: number; probability: number }
  | { type: "shear"; horizontal: number; vertical: number; probability: number }
  | { type: "hue"; limit: number; probability: number }
  | { type: "horizontal_flip" | "vertical_flip" | "grayscale"; probability: number }
  | { type: "brightness_contrast"; brightness: number; contrast: number; probability: number }
  | { type: "blur"; limit: number; probability: number }
  | { type: "noise"; std: number; probability: number };

export interface ImagePreprocessing {
  tile?: { columns: number; rows: number };
  resize?: { mode: "stretch" | "letterbox"; width: number; height: number; color: string };
}

/** Una clave por tipo de recurso; `classes` se aplica a todos (id -> nombre nuevo, o `null` para omitir la clase). */
export interface Preprocessing {
  classes?: Record<string, string | null>;
  image?: ImagePreprocessing;
}

export type VersionStatus = "queued" | "running" | "completed" | "failed";

export interface DatasetVersion {
  id: number;
  number: number;
  name: string;
  status: VersionStatus;
  processed: number;
  message: string | null;
  error: string | null;
  export_format: string;
  download_formats: string[];
  compression: string;
  created_at: string;
  created_by: string;
  image_count: number;
  splits: Record<DatasetSplit, number>;
  /** Archivos generados: incluyen teselas y copias aumentadas. */
  file_count: number;
  file_splits: Record<DatasetSplit, number>;
}

/** Archivo de descarga de una versión; `id` es nulo en las versiones antiguas, que ya guardan el suyo. */
export interface VersionExport {
  id: number | null;
  status: VersionStatus;
  export_format: string;
  compression: string;
  processed: number;
  total: number;
  error: string | null;
  expires_at: string | null;
}

export interface VersionItem {
  task_id: string | null;
  split: DatasetSplit;
  annotated: boolean;
  thumb_url: string | null;
  augmented_thumb_url: string | null;
}

export interface VersionDetail extends DatasetVersion {
  token: string;
  token_expires_at: string | null;
  items: VersionItem[];
}

export interface Task {
  id: string;
  name: string;
  done: boolean;
  split: DatasetSplit | null;
  tags: string[];
  annotations: Annotation[];
  caption: string;
  qa: QaPair[];
  resource_type: ResourceKind;
  image_url: string;
}

export interface UploadedTask extends Task {
  file_index: number;
}

export interface JobDetail extends Job {
  project: Project;
  project_id: number;
  tasks: Task[];
  total: number;
  page: number;
  page_size: number;
  pages: number;
}

export interface TaskPage {
  tasks: Task[];
  total: number;
  page: number;
  page_size: number;
  pages: number;
}

export type HealthWarning = "empty" | "scarce" | "missing_train" | "missing_valid" | "missing_test";
export type HealthIssueType = "tiny" | "full_image" | "duplicate" | "class_conflict";

interface PixelStats { min: number; median: number; max: number }

export interface DatasetHealth {
  images: number;
  labeled: number;
  null_images: number | null; // null: el tipo de proyecto no admite imágenes nulas
  annotations: number;
  splits: Record<DatasetSplit | "none", number>;
  classes: { id: number; annotations: number; images: number; splits: Record<DatasetSplit, number>; heatmap: number[]; warnings: HealthWarning[] }[];
  heatmap_size: number;
  object_sizes: Record<"small" | "medium" | "large", number>;
  image_sizes: { measured: number; width: PixelStats | null; height: PixelStats | null; distinct: number; common: { width: number; height: number; images: number }[] };
  issues: { type: HealthIssueType; annotations: number; images: number; tasks: Task[] }[]; // tasks: solo con las anotaciones señaladas
}

export interface TaskDetail extends Task {
  job_id: number;
  job_status: JobStatus;
  project_id: number;
  project_type_id: ProjectTypeId;
  classes: LabelClass[];
  questions: ProjectQuestion[];
  task_ids: string[];
  video_ids: string[]; // las de `task_ids` cuyo recurso es un video
}

export interface TagCount {
  name: string;
  count: number;
}

export interface WorkspaceResource {
  id: number;
  name: string;
  created_at: string;
  project_id: number | null;
  project_name: string | null;
  project_count: number;
  tags: string[];
  resource_type: ResourceKind;
  image_url: string;
}

export interface WorkspaceResourcePage {
  items: WorkspaceResource[];
  total: number;
  orphan_total: number;
  page: number;
  page_size: number;
  pages: number;
}

export type ModelMethod = "api" | "llm" | "yolo";
export type LlmPresetId = "claude" | "gemini" | "openai";
export type LlmEffort = "default" | "low" | "medium" | "high";

export interface ModelConfig {
  body?: Record<string, unknown>;
  preset?: LlmPresetId;
  model?: string;
  effort?: LlmEffort;
  instructions?: string;
  confidence?: number;
  class_map?: Record<string, number>;
  weights_name?: string;
  has_weights?: boolean;
  class_names?: string[];
  /** Por clase del modelo: clase del proyecto y, para cada keypoint de su plantilla, el índice del punto del modelo. */
  keypoint_maps?: Record<string, { class_id: number; points: number[] }>;
}

export interface PredictionModel {
  id: number;
  name: string;
  method: ModelMethod;
  url: string;
  has_api_key: boolean;
  token_ttl_minutes: number;
  config: ModelConfig;
}

export interface LlmPreset {
  id: LlmPresetId;
  label: string;
  base_url: string;
  model: string;
}

export interface ModelOptions {
  methods: ModelMethod[];
  project_types: Partial<Record<ModelMethod, number[]>>;
  llm_presets: LlmPreset[];
  yolo_device: "none" | "cpu" | "cuda";
  allow_local_urls: boolean;
  max_weights_mb: number;
  assisted: boolean; // etiquetado asistido con SAM en el editor
}

export type PredictionRequestStatus = "pending" | "received" | "queued" | "running" | "completed" | "failed" | "expired";

export interface PredictionRequest {
  id: string;
  model_id: number;
  model_name: string;
  method: ModelMethod;
  job_id: number | null;
  status: PredictionRequestStatus;
  error: string | null;
  task_count: number;
  result_count: number;
  created_at: string;
  expires_at: string;
}

export interface PrelabelSummary {
  accepted: number;
  applied: number;
  rejected: { task_id: string; error: string }[];
}

export interface PrelabelResponse extends PredictionRequest {
  summary: PrelabelSummary | null;
}

export interface TaskData {
  annotations: Annotation[];
  caption?: string;
  qa?: QaPair[];
}

export interface TaskPrelabel extends PredictionRequest {
  summary?: PrelabelSummary | null;
  prediction: TaskData | null;
}

export interface CalibrationDetection {
  model_class: string;
  confidence: number;
  box: number[]; // x1, y1, x2, y2 normalizados
  points: ({ x: number; y: number } | null)[]; // null: el modelo no lo ubicó
  point_names: string[] | null;
}

export interface CalibrationSample {
  id: string;
  status: PredictionRequestStatus;
  error: string | null;
  detections: CalibrationDetection[] | null;
}

export interface RoboflowConnection {
  id: number;
  provider: "roboflow";
  workspace: string;
  name: string;
  created_at: string;
}

export interface RoboflowProject {
  id: string;
  workspace: string | null;
  name: string;
  type: string;
  project_type_id: ProjectTypeId | null;
  project_type: string | null;
  supported: boolean;
  unsupported_reason: string | null;
  images: number;
  versions: number;
  classes: number;
  public: boolean;
}

export interface RoboflowVersion {
  number: number;
  name: string;
  images: number;
  splits: Partial<Record<DatasetSplit, number>>;
  created: number | null;
  generating: boolean;
}

export interface RoboflowProjectDetail {
  project: RoboflowProject;
  versions: RoboflowVersion[];
}

export interface UniverseProjectDetail extends RoboflowProjectDetail {
  workspace: string;
  requested_version: number | null;
}

export interface ProjectOperation {
  id: string;
  kind: "merge" | "copy_labels";
  status: "queued" | "running" | "completed" | "failed";
  target_project_id: number;
  source_project_ids: number[];
  target_name: string;
  source_names: string[];
  total: number;
  processed: number;
  result: { job_id?: number; copied?: number; skipped?: number };
  error: string | null;
  created_at: string;
}

export const isOperationActive = (item: ProjectOperation) => item.status === "queued" || item.status === "running";

export type ImportSource = "roboflow" | "roboflow_universe";
export type ImportMode = "clone" | "version";
export type ImportStatus = "queued" | "running" | "completed" | "failed";

export interface ImportJob {
  id: string;
  source: ImportSource;
  mode: ImportMode;
  status: ImportStatus;
  workspace: string;
  project: string;
  version: number | null;
  external_name: string;
  project_type: string | null;
  project_name: string;
  target_project_id: number | null;
  labeling_job_id: number | null;
  total: number;
  processed: number;
  skipped: number;
  message: string | null;
  error: string | null;
  created_at: string;
}
