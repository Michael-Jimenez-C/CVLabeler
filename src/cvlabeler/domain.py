from enum import IntEnum


class ProjectType(IntEnum):
    BOUNDING_BOXES = 1
    CLASSIFICATION = 2
    KEYPOINTS = 3
    IMAGE_CAPTIONING = 4
    INSTANCE_SEGMENTATION = 5
    SEMANTIC_SEGMENTATION = 6
    MULTILABEL_CLASSIFICATION = 7
    VISUAL_QA = 8


class JobStatus(IntEnum):
    UNASSIGNED = 0
    IN_PROGRESS = 1
    REVIEW = 2
    DATASET = 3


class ResourceType(IntEnum):
    IMAGE = 1
    VIDEO = 2


ALLOWED_JOB_TRANSITIONS = {
    JobStatus.UNASSIGNED: {JobStatus.IN_PROGRESS},
    JobStatus.IN_PROGRESS: {JobStatus.UNASSIGNED, JobStatus.REVIEW, JobStatus.DATASET},
    JobStatus.REVIEW: {JobStatus.IN_PROGRESS, JobStatus.DATASET},
    JobStatus.DATASET: {JobStatus.UNASSIGNED, JobStatus.REVIEW},
}


PROJECT_TYPE_NAMES = {
    ProjectType.BOUNDING_BOXES: "Bounding boxes",
    ProjectType.CLASSIFICATION: "Classification",
    ProjectType.KEYPOINTS: "Keypoints",
    ProjectType.IMAGE_CAPTIONING: "Captioning",
    ProjectType.INSTANCE_SEGMENTATION: "Instance segmentation",
    ProjectType.SEMANTIC_SEGMENTATION: "Semantic segmentation",
    ProjectType.MULTILABEL_CLASSIFICATION: "Multi-label classification",
    ProjectType.VISUAL_QA: "Visual question answering",
}

SEGMENTATION_PROJECT_TYPES = frozenset({ProjectType.INSTANCE_SEGMENTATION, ProjectType.SEMANTIC_SEGMENTATION})
# Sin clases ni anotaciones: la etiqueta es un texto o una lista de preguntas y respuestas.
CLASSLESS_PROJECT_TYPES = frozenset({ProjectType.IMAGE_CAPTIONING, ProjectType.VISUAL_QA})
# La etiqueta describe la imagen completa, sin coordenadas.
IMAGE_LEVEL_PROJECT_TYPES = CLASSLESS_PROJECT_TYPES | {ProjectType.CLASSIFICATION, ProjectType.MULTILABEL_CLASSIFICATION}

JOB_STATUS_NAMES = {
    JobStatus.UNASSIGNED: "unassigned",
    JobStatus.IN_PROGRESS: "in_progress",
    JobStatus.REVIEW: "review",
    JobStatus.DATASET: "dataset",
}

RESOURCE_TYPE_NAMES = {ResourceType.IMAGE: "image", ResourceType.VIDEO: "video"}
# Proyectos que admiten videos completos como recurso; en los demás se dividen en imágenes.
VIDEO_PROJECT_TYPES = CLASSLESS_PROJECT_TYPES

MODEL_METHODS = ("api", "llm", "yolo")

# Tipos de proyecto que cada método sabe preetiquetar.
MODEL_METHOD_PROJECT_TYPES = {
    "api": frozenset(ProjectType),
    "llm": frozenset({ProjectType.BOUNDING_BOXES, ProjectType.IMAGE_CAPTIONING}),
    "yolo": frozenset({ProjectType.BOUNDING_BOXES, ProjectType.CLASSIFICATION, ProjectType.KEYPOINTS}) | SEGMENTATION_PROJECT_TYPES,
}

# pending/received: flujo API con token. queued/running: cola del worker (LLM y YOLO).
PREDICTION_REQUEST_STATUSES = ("pending", "received", "queued", "running", "completed", "failed")

# Permisos de las API keys: consultar y descargar, crear/subir/etiquetar y crear versiones del dataset.
API_KEY_CAPABILITIES = ("read", "write", "versions")

# Importación desde otras apps. `roboflow` usa los workspaces de las API keys conectadas;
# `roboflow_universe` clona proyectos públicos ajenos con cualquiera de esas keys.
IMPORT_SOURCES = ("roboflow", "roboflow_universe")
# `clone` copia el tablero actual (batches, jobs y dataset); `version` importa el export de una versión generada.
IMPORT_MODES = ("clone", "version")
IMPORT_STATUSES = ("queued", "running", "completed", "failed")

# Tipo de proyecto de Roboflow -> (tipo de CVLabeler, formato de export que se descarga).
ROBOFLOW_PROJECT_TYPES = {
    "object-detection": (ProjectType.BOUNDING_BOXES, "coco"),
    "instance-segmentation": (ProjectType.INSTANCE_SEGMENTATION, "coco-segmentation"),
    "classification": (ProjectType.CLASSIFICATION, "folder"),
    "keypoint-detection": (ProjectType.KEYPOINTS, "coco"),
}
