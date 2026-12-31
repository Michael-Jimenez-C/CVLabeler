import re
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from cvlabeler.domain import JobStatus, ProjectType


def normalize_email(value: str) -> str:
    value = value.lower().strip()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise ValueError("Correo electrónico no válido")
    return value


def normalize_name(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("El nombre no puede estar vacío")
    return value


def normalize_tag(value: str) -> str:
    """En minúsculas y con espacios simples, para que «ACME» y « acme » sean el mismo tag."""
    value = " ".join(value.replace("\x00", "").split()).lower()
    if not 1 <= len(value) <= 50:
        raise ValueError("Cada tag debe tener entre 1 y 50 caracteres")
    return value


# Identificadores UUID manejados como strings en su forma canónica; los mal formados responden 422.
UuidStr = Annotated[str, AfterValidator(lambda value: str(UUID(value)))]
TagStr = Annotated[str, AfterValidator(normalize_tag)]
# JSONB no admite el carácter nulo.
StorableText = Annotated[str, AfterValidator(lambda value: value.replace("\x00", ""))]


class LoginInput(BaseModel):
    email: str = Field(max_length=100)
    password: str = Field(min_length=8, max_length=128)


class RegisterInput(LoginInput):
    name: str = Field(min_length=1, max_length=100)
    invite_token: str | None = Field(default=None, max_length=128)

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        return normalize_name(value)


class AccountUpdateInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: str = Field(max_length=100)

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        return normalize_name(value)


class PasswordUpdateInput(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class ApiKeyInput(BaseModel):
    name: Annotated[StorableText, AfterValidator(normalize_name), Field(max_length=100)]
    workspace_id: UuidStr
    capabilities: list[Literal["read", "write", "versions"]] = Field(min_length=1, max_length=3)  # domain.API_KEY_CAPABILITIES
    expires_in_days: int | None = Field(default=90, ge=1, le=3650)  # None: no caduca


class AccountDeleteInput(BaseModel):
    confirmation: str = Field(min_length=1, max_length=20)


MAX_QA_PAIRS = 100
MAX_QUESTION_OPTIONS = 50
QuestionText = Annotated[StorableText, AfterValidator(str.strip), Field(max_length=500)]
OptionText = Annotated[StorableText, AfterValidator(str.strip), Field(max_length=200)]


class QuestionInput(BaseModel):
    text: QuestionText
    type: Literal["text", "single", "multiple"] = "text"
    options: list[OptionText] = Field(default_factory=list, max_length=MAX_QUESTION_OPTIONS)

    @model_validator(mode="before")
    @classmethod
    def plain_text(cls, value):
        """Un texto suelto equivale a una pregunta de respuesta libre."""
        return {"text": value} if isinstance(value, str) else value


def clean_answer(value: str | list[str]) -> str | list[str]:
    """Sin espacios sobrantes; una lista sin nada marcado equivale a no responder."""
    if isinstance(value, str):
        return value.strip()
    return list(dict.fromkeys(item.strip() for item in value if item.strip())) or ""


AnswerText = Annotated[StorableText, Field(max_length=2000)]


HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class ProjectInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    project_type: ProjectType = ProjectType.BOUNDING_BOXES
    classes: list[str] = Field(default_factory=list)
    keypoints: list[str] | None = Field(default=None, max_length=50)
    questions: list[QuestionInput] = Field(default_factory=list, max_length=MAX_QA_PAIRS)


class QuestionsUpdateInput(BaseModel):
    questions: list[QuestionInput] = Field(max_length=MAX_QA_PAIRS)


class ClassInput(BaseModel):
    id: int | None = None
    name: str = Field(min_length=1, max_length=50)
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    keypoints: list[str] | None = Field(default=None, max_length=50)
    skeleton: list[list[int]] | None = Field(default=None, max_length=1225)
    skeleton_positions: list[list[float]] | None = Field(default=None, max_length=50)
    keypoint_colors: list[HexColor | None] | None = Field(default=None, max_length=50)


class ClassesUpdateInput(BaseModel):
    classes: list[ClassInput]
    merges: dict[int, int] = Field(default_factory=dict)
    delete_annotations: list[int] = Field(default_factory=list)


class ProjectMergeInput(BaseModel):
    project_ids: list[int] = Field(min_length=1, max_length=50)


class LabelCopyClassInput(BaseModel):
    source_id: int
    target_id: int | None = None  # None: usa la clase homónima del destino o la crea


class LabelCopyInput(BaseModel):
    target_project_id: int
    classes: list[LabelCopyClassInput] = Field(min_length=1)
    include_unlabeled: bool = False
    job_tag: str = Field(min_length=1, max_length=100)


class JobInput(BaseModel):
    tag: str = Field(min_length=1, max_length=100)


class SplitProportionsInput(BaseModel):
    train: int = Field(default=70, ge=0, le=100)
    valid: int = Field(default=20, ge=0, le=100)
    test: int = Field(default=10, ge=0, le=100)

    @model_validator(mode="after")
    def valid_total(self):
        if self.train + self.valid + self.test != 100:
            raise ValueError("Las proporciones train, valid y test deben sumar 100")
        return self


class JobStatusInput(BaseModel):
    status: JobStatus | None = None
    tag: str | None = Field(default=None, min_length=1, max_length=100)
    split_proportions: SplitProportionsInput = Field(default_factory=SplitProportionsInput)
    keep_splits: bool = False


class JobMergeInput(BaseModel):
    job_ids: list[int] = Field(min_length=1)


class TaskReviewInput(BaseModel):
    approved: bool


class TaskSelectionInput(BaseModel):
    task_ids: list[UuidStr] = Field(min_length=1, max_length=1000)


class TasksUpdateInput(TaskSelectionInput):
    split: Literal["train", "valid", "test"] | None = None
    job_id: int | None = None


class CropAugmentationInput(BaseModel):
    type: Literal["crop"]
    min_zoom: float = Field(default=0, ge=0, le=90)
    max_zoom: float = Field(default=25, ge=0, le=90)
    probability: float = Field(default=1, ge=0, le=1)

    @model_validator(mode="after")
    def valid_zoom(self):
        if self.max_zoom < self.min_zoom:
            raise ValueError("El zoom máximo debe ser mayor o igual al mínimo")
        return self


class RotationAugmentationInput(BaseModel):
    type: Literal["rotate"]
    limit: float = Field(default=14, gt=0, le=180)
    probability: float = Field(default=1, ge=0, le=1)


class ShearAugmentationInput(BaseModel):
    type: Literal["shear"]
    horizontal: float = Field(default=12, ge=0, le=80)
    vertical: float = Field(default=13, ge=0, le=80)
    probability: float = Field(default=1, ge=0, le=1)


class HueAugmentationInput(BaseModel):
    type: Literal["hue"]
    limit: float = Field(default=35, gt=0, le=179)
    probability: float = Field(default=1, ge=0, le=1)


class HorizontalFlipAugmentationInput(BaseModel):
    type: Literal["horizontal_flip"]
    probability: float = Field(default=1, ge=0, le=1)


class VerticalFlipAugmentationInput(BaseModel):
    type: Literal["vertical_flip"]
    probability: float = Field(default=1, ge=0, le=1)


class BrightnessContrastAugmentationInput(BaseModel):
    type: Literal["brightness_contrast"]
    brightness: float = Field(default=0.2, ge=0, le=1)
    contrast: float = Field(default=0.2, ge=0, le=1)
    probability: float = Field(default=1, ge=0, le=1)


class BlurAugmentationInput(BaseModel):
    type: Literal["blur"]
    limit: int = Field(default=5, ge=3, le=21)
    probability: float = Field(default=1, ge=0, le=1)

    @field_validator("limit")
    @classmethod
    def odd_limit(cls, value: int) -> int:
        if value % 2 == 0:
            raise ValueError("El tamaño del desenfoque debe ser impar")
        return value


class NoiseAugmentationInput(BaseModel):
    type: Literal["noise"]
    std: float = Field(default=0.05, gt=0, le=0.5)
    probability: float = Field(default=1, ge=0, le=1)


class GrayscaleAugmentationInput(BaseModel):
    type: Literal["grayscale"]
    probability: float = Field(default=1, ge=0, le=1)


AugmentationInput = Annotated[
    CropAugmentationInput
    | RotationAugmentationInput
    | ShearAugmentationInput
    | HueAugmentationInput
    | HorizontalFlipAugmentationInput
    | VerticalFlipAugmentationInput
    | BrightnessContrastAugmentationInput
    | BlurAugmentationInput
    | NoiseAugmentationInput
    | GrayscaleAugmentationInput,
    Field(discriminator="type"),
]


class ResizeInput(BaseModel):
    mode: Literal["stretch", "letterbox"]
    width: int = Field(default=640, ge=32, le=4096)
    height: int = Field(default=640, ge=32, le=4096)
    color: HexColor = "#000000"  # Relleno de letterbox


class TileInput(BaseModel):
    columns: int = Field(default=2, ge=1, le=10)
    rows: int = Field(default=2, ge=1, le=10)

    @model_validator(mode="after")
    def valid_grid(self):
        if self.columns * self.rows == 1:
            raise ValueError("El tiling necesita al menos dos teselas")
        return self


class ImagePreprocessingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tile: TileInput | None = None
    resize: ResizeInput | None = None

    @model_validator(mode="after")
    def valid_steps(self):
        if not self.tile and not self.resize:
            raise ValueError("Indica al menos un paso de preprocesado de imágenes")
        return self


class PreprocessingInput(BaseModel):
    """Una clave por tipo de recurso (domain.RESOURCE_TYPE_NAMES); `classes` se aplica a todos."""

    model_config = ConfigDict(extra="forbid")

    # id -> nombre en la versión (vacío: el original), o None para omitirla
    classes: dict[int, Annotated[StorableText, AfterValidator(str.strip), Field(max_length=50)] | None] = Field(default_factory=dict)
    image: ImagePreprocessingInput | None = None


class VersionInput(BaseModel):
    name: str | None = Field(default=None, max_length=100)
    export_format: Literal["coco", "raw"] = Field(default="raw")
    compression: Literal["zip", "tgz"] = Field(default="zip")
    split_proportions: SplitProportionsInput = Field(default_factory=SplitProportionsInput)
    keep_splits: bool = False
    preprocessing: PreprocessingInput = Field(default_factory=PreprocessingInput)
    augmentations: list[AugmentationInput] = Field(default_factory=list, max_length=20)
    augmentation_copies: int = Field(default=1, ge=1, le=10)


class VersionExportInput(BaseModel):
    export_format: str = Field(max_length=20)
    compression: Literal["zip", "tgz"] = "zip"


class AugmentationPreviewInput(BaseModel):
    augmentations: list[AugmentationInput] = Field(min_length=1, max_length=20)
    seed: int = Field(default=0, ge=0, le=2_147_483_647)
    original: bool = False


class WorkspaceSwitchInput(BaseModel):
    workspace_id: UuidStr


class ResourceDeleteInput(BaseModel):
    resource_ids: list[int] = Field(min_length=1, max_length=1000)


class ResourceTagsInput(BaseModel):
    """Tags que se añaden o quitan a las imágenes elegidas directamente, por sus tasks o por un job entero."""

    add: list[TagStr] = Field(default_factory=list, max_length=20)
    remove: list[TagStr] = Field(default_factory=list, max_length=20)
    resource_ids: list[int] | None = Field(default=None, min_length=1, max_length=1000)
    task_ids: list[UuidStr] | None = Field(default=None, min_length=1, max_length=1000)
    job_id: int | None = None

    @model_validator(mode="after")
    def valid_request(self):
        if sum(value is not None for value in (self.resource_ids, self.task_ids, self.job_id)) != 1:
            raise ValueError("Indica solo uno de resource_ids, task_ids o job_id")
        if not self.add and not self.remove:
            raise ValueError("Indica al menos un tag para añadir o quitar")
        if set(self.add) & set(self.remove):
            raise ValueError("Un tag no puede añadirse y quitarse a la vez")
        return self


class WorkspaceCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        return normalize_name(value)


class MemberRoleInput(BaseModel):
    role: Literal["admin", "member"]


class WorkspaceDeleteInput(BaseModel):
    confirmation: str = Field(min_length=1, max_length=20)


class WorkspaceInviteAcceptInput(BaseModel):
    invite_token: str = Field(min_length=1, max_length=128)


class AssignmentInput(BaseModel):
    mode: Literal["self", "team"]
    user_ids: list[UuidStr] = Field(default_factory=list, max_length=50)


class PointInput(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class AssistedPointInput(PointInput):
    include: bool = True


class AssistedInput(BaseModel):
    points: list[AssistedPointInput] = Field(default_factory=list, max_length=100)


MAX_MASK_POINTS = 20_000


class AnnotationShapeInput(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    type: Literal["box", "polygon", "mask", "keypoints", "classification"] = "box"
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    width: float | None = Field(default=None, gt=0, le=1)
    height: float | None = Field(default=None, gt=0, le=1)
    points: list[PointInput] | None = Field(default=None, min_length=3, max_length=1000)
    # Contornos cerrados con relleno par-impar: un contorno dentro de otro es un hueco.
    rings: list[Annotated[list[PointInput], Field(min_length=3)]] | None = Field(default=None, min_length=1, max_length=500)
    keypoints: list[PointInput] | None = Field(default=None, max_length=50)

    @model_validator(mode="after")
    def valid_shape(self):
        dimensions = (self.x, self.y, self.width, self.height)
        if self.type == "mask":
            if self.rings is None:
                raise ValueError("La máscara necesita al menos un contorno")
            if any(value is not None for value in dimensions) or self.points is not None or self.keypoints is not None:
                raise ValueError("La máscara solo admite contornos")
            if sum(len(ring) for ring in self.rings) > MAX_MASK_POINTS:
                raise ValueError(f"La máscara supera los {MAX_MASK_POINTS} vértices")
            return self
        if self.rings is not None:
            raise ValueError("Solo las máscaras admiten contornos")
        if self.type == "polygon":
            if self.points is None:
                raise ValueError("El polígono necesita al menos tres vértices")
            if any(value is not None for value in dimensions) or self.keypoints is not None:
                raise ValueError("El polígono no admite dimensiones de caja ni keypoints")
            return self
        if self.type == "classification":
            if any(value is not None for value in dimensions) or self.points is not None or self.keypoints is not None:
                raise ValueError("La clasificación no admite coordenadas")
            return self
        if self.points is not None:
            raise ValueError("La caja no admite vértices de polígono")
        if any(value is None for value in dimensions):
            raise ValueError("La caja necesita posición y dimensiones")
        if self.x + self.width > 1 or self.y + self.height > 1:
            raise ValueError("La anotación excede los límites de la imagen")
        if self.type == "keypoints":
            if self.keypoints is None:
                raise ValueError("La anotación necesita una lista de keypoints")
            if any(not (self.x <= point.x <= self.x + self.width and self.y <= point.y <= self.y + self.height) for point in self.keypoints):
                raise ValueError("Los keypoints deben permanecer dentro de su caja")
        elif self.keypoints is not None:
            raise ValueError("La caja no admite keypoints")
        return self


class AnnotationInput(AnnotationShapeInput):
    class_id: int = Field(ge=0)
    # Procedencia: presente mientras la anotación sea la de un modelo sin editar; ausente en las humanas.
    source: Literal["model"] | None = None
    model_id: int | None = Field(default=None, ge=1)
    confidence: float | None = Field(default=None, ge=0, le=1)


class QaPairInput(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()), max_length=100)
    question: QuestionText = ""
    # Lista en las preguntas de varias opciones; texto en las demás.
    answer: Annotated[AnswerText | Annotated[list[AnswerText], Field(max_length=MAX_QUESTION_OPTIONS)], AfterValidator(clean_answer)] = ""


class AnnotationsInput(BaseModel):
    annotations: list[AnnotationInput] = Field(max_length=2000)
    caption: StorableText | None = Field(default=None, max_length=2000)
    qa: list[QaPairInput] | None = Field(default=None, max_length=MAX_QA_PAIRS)
    done: bool


ClassName = Annotated[StorableText, AfterValidator(normalize_name), Field(max_length=50)]


class LabelAnnotationInput(AnnotationShapeInput):
    class_name: ClassName


class LabelClassInput(BaseModel):
    name: ClassName
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    keypoints: list[str] | None = Field(default=None, max_length=50)
    skeleton: list[list[int]] | None = Field(default=None, max_length=1225)
    skeleton_positions: list[list[float]] | None = Field(default=None, max_length=50)
    keypoint_colors: list[HexColor | None] | None = Field(default=None, max_length=50)


class LabelImageInput(BaseModel):
    file_name: StorableText = Field(min_length=1, max_length=1024)
    split: Literal["train", "valid", "test"] | None = None
    annotations: list[LabelAnnotationInput] = Field(default_factory=list, max_length=2000)
    caption: StorableText | None = Field(default=None, max_length=2000)
    qa: list[QaPairInput] | None = Field(default=None, max_length=MAX_QA_PAIRS)
    done: bool | None = None  # None: terminada solo si trae anotaciones, caption o preguntas


class LabelsInput(BaseModel):
    job: StorableText | None = Field(default=None, max_length=100)
    classes: list[LabelClassInput] = Field(default_factory=list)
    images: list[LabelImageInput] = Field(min_length=1, max_length=100)

    @field_validator("job")
    @classmethod
    def valid_job(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class ModelInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    method: Literal["api", "llm", "yolo"] = "api"
    url: str = Field(default="", max_length=255)
    api_key: str | None = Field(default=None, max_length=255)
    token_ttl_minutes: int = Field(default=60, ge=5, le=1440)
    config: dict = Field(default_factory=dict)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        return normalize_name(value)

    @field_validator("url")
    @classmethod
    def valid_url(cls, value: str) -> str:
        value = value.strip()
        if value and not re.fullmatch(r"https?://[^\s/?#]+[^\s]*", value):
            raise ValueError("La URL del modelo debe empezar por http:// o https://")
        return value


class ApiModelConfig(BaseModel):
    body: dict = Field(default_factory=dict)

    @field_validator("body")
    @classmethod
    def small_body(cls, value: dict) -> dict:
        import json

        if len(json.dumps(value)) > 16384:
            raise ValueError("El body JSON personalizado no puede superar 16 KB")
        return value


class LlmModelConfig(BaseModel):
    preset: Literal["claude", "gemini", "openai"] = "claude"
    model: str = Field(min_length=1, max_length=100)
    effort: Literal["default", "low", "medium", "high"] = "medium"
    instructions: str = Field(default="", max_length=2000)


class YoloModelConfig(BaseModel):
    confidence: float = Field(default=0.25, ge=0.01, le=1)
    class_map: dict[str, int] = Field(default_factory=dict, max_length=500)


class ModelClassesInput(BaseModel):
    names: list[str] = Field(min_length=1)


class CalibrationSampleInput(BaseModel):
    task_id: UuidStr


class KeypointCalibrationInput(BaseModel):
    request_id: UuidStr
    model_class: str = Field(min_length=1, max_length=255)
    # Sin `class_id` se crea una clase nueva con `class_name`.
    class_id: int | None = Field(default=None, ge=0)
    class_name: StorableText | None = Field(default=None, max_length=50)
    # Por cada punto del modelo, el keypoint de la clase que le corresponde; vacío o `null` lo descarta.
    points: list[StorableText | None] = Field(min_length=1, max_length=1000)


class PrelabelInput(BaseModel):
    model_id: int = Field(ge=1)


class PredictionResultInput(BaseModel):
    task_id: str = Field(min_length=1, max_length=36)
    annotations: list[AnnotationInput] = Field(default_factory=list, max_length=2000)
    caption: StorableText | None = Field(default=None, max_length=2000)
    qa: list[QaPairInput] | None = Field(default=None, max_length=MAX_QA_PAIRS)


class PredictionResultsInput(BaseModel):
    results: list[PredictionResultInput] = Field(max_length=1000)


class RoboflowConnectInput(BaseModel):
    api_key: str = Field(min_length=8, max_length=255)


class UniverseResolveInput(BaseModel):
    credential_id: int = Field(ge=1)
    reference: str = Field(min_length=3, max_length=500)


class ImportInput(BaseModel):
    source: Literal["roboflow", "roboflow_universe"]
    credential_id: int = Field(ge=1)
    workspace: str = Field(min_length=1, max_length=100)
    project: str = Field(min_length=1, max_length=100)
    mode: Literal["clone", "version"] = "version"
    version: int | None = Field(default=None, ge=1)  # obligatoria en `version`; no se usa en `clone`
    target_project_id: int | None = None  # None: crea un proyecto nuevo del tipo equivalente
    project_name: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def version_matches_mode(self):
        if (self.mode == "version") != (self.version is not None):
            raise ValueError("Indica la versión solo al importar desde una versión")
        return self
