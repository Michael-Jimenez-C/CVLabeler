import logging
from collections.abc import Callable, Iterable, Iterator
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
from math import cos, pi, sin
from pathlib import PurePosixPath
from random import shuffle
from tempfile import NamedTemporaryFile
from typing import BinaryIO
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from PIL import ExifTags, Image, ImageOps
from sqlalchemy import ARRAY, ColumnElement, Text, all_, cast, column, delete, func, select, true, update
from sqlalchemy.dialects.postgresql import JSONB, JSONPATH
from sqlalchemy.orm import Session, contains_eager, joinedload

from cvlabeler.application import exporters
from cvlabeler.application.preprocessing import map_classes, resolve_classes, unique_labels, validate_image_steps
from cvlabeler.application.videos import MAX_VIDEO_BYTES, read_video
from cvlabeler.config import ALLOW_NEW_USERS, AUTO_SEED, DEMO_EMAIL, DEMO_NAME, DEMO_PASSWORD
from cvlabeler.domain import (
    ALLOWED_JOB_TRANSITIONS,
    CLASSLESS_PROJECT_TYPES,
    JOB_STATUS_NAMES,
    PROJECT_TYPE_NAMES,
    RESOURCE_TYPE_NAMES,
    JobStatus,
    ProjectType,
    ResourceType,
)
from cvlabeler.infrastructure import secrets, storage
from cvlabeler.infrastructure.database import (
    ApiKey,
    DatasetVersion,
    ImportJob,
    IntegrationCredential,
    LabelingJob,
    ModelRecord,
    Prediction,
    PredictionRequest,
    Project,
    ProjectOperation,
    ProjectTypeRecord,
    Resource,
    ResourceTypeRecord,
    StatusRecord,
    Task,
    User,
    UserWorkspace,
    VersionItem,
    Workspace,
    WorkspaceInvitation,
    engine,
    run_migrations,
)
from cvlabeler.presentation.schemas import (
    MAX_QA_PAIRS,
    MAX_QUESTION_OPTIONS,
    AnnotationsInput,
    AugmentationPreviewInput,
    ClassesUpdateInput,
    LabelCopyInput,
    ProjectInput,
    QuestionInput,
    QuestionsUpdateInput,
    RegisterInput,
    SplitProportionsInput,
    VersionInput,
)
from cvlabeler.security import hash_password, hash_token

CLASS_COLORS = ["#a78bfa", "#38bdf8", "#fb7185", "#fbbf24", "#34d399", "#f97316"]
DEFAULT_KEYPOINTS = ["lt", "rt", "rb", "lb"]

MAX_IMAGE_BYTES = 25 * 1024 * 1024
IMAGE_FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}

logger = logging.getLogger(__name__)


def is_lossless_webp(data: bytes) -> bool:
    offset = 12
    while offset + 8 <= len(data):
        chunk = data[offset : offset + 4]
        if chunk in (b"VP8 ", b"VP8L"):
            return chunk == b"VP8L"
        size = int.from_bytes(data[offset + 4 : offset + 8], "little")
        offset += 8 + size + size % 2
    return False


def encoding_options(image: Image.Image, data: bytes, rotated: bool) -> dict:
    """Opciones para recodificar con la menor pérdida; Pillow usa por defecto calidad 75 en JPEG y 80 en WEBP."""
    if image.format == "WEBP":
        return {"lossless": True} if is_lossless_webp(data) else {"quality": 95}
    if image.format != "JPEG":
        return {}
    if rotated or image.mode not in ("RGB", "L"):
        return {"quality": 95, "subsampling": 0}
    # Con las tablas originales apenas hay pérdida; al girar no sirven, porque los bloques dejan de coincidir.
    return {"quality": "keep"}


def sanitize_image(stream) -> tuple[bytes, str]:
    """Recodifica la imagen sin metadatos, con la orientación EXIF ya aplicada a los píxeles."""
    data = stream.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("La imagen supera el límite de 25 MB")
    try:
        probe = Image.open(BytesIO(data))
        probe.verify()
        image = Image.open(BytesIO(data))
        image.load()
    except Exception as error:
        raise ValueError("El archivo no es una imagen válida") from error
    image_format = image.format
    if image_format not in IMAGE_FORMATS:
        raise ValueError("Formato no admitido: solo PNG, JPG o WEBP")
    rotated = False
    try:
        rotated = image.getexif().get(ExifTags.Base.Orientation, 1) in range(2, 9)
        ImageOps.exif_transpose(image, in_place=True)
    except Exception:
        logger.warning("Se ignoró la orientación de una imagen con EXIF ilegible")
    options = encoding_options(image, data, rotated)
    if image_format == "JPEG" and image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    buffer = BytesIO()
    image.save(buffer, format=image_format, **options)
    return buffer.getvalue(), IMAGE_FORMATS[image_format]


def image_size(data: bytes) -> tuple[int, int]:
    with Image.open(BytesIO(data)) as image:
        return image.size


def image_hash(data: bytes) -> str:
    return sha256(data).hexdigest()


def upload_image_with_thumbnail(key: str, content: bytes, content_type: str) -> None:
    storage.upload_image(key, BytesIO(content), content_type)
    thumbnail = exporters.make_thumbnail(content)
    if thumbnail:
        try:
            storage.upload_bytes(storage.thumb_key(key), thumbnail)
        except (ClientError, BotoCoreError) as error:
            # No invalida la imagen: la miniatura se genera al pedirla.
            logger.warning("No se pudo guardar la miniatura de %s: %s", key, error)


def store_image(
    db: Session, project: Project, filename: str, content: bytes, content_type: str, uploaded: list[str], uploads: storage.UploadQueue | None = None
) -> Resource:
    """Devuelve el recurso del workspace con ese mismo contenido o, si no existe, sube la imagen con su miniatura y lo crea.

    `content` es la salida de `sanitize_image`. Añade a `uploaded` la clave subida, para borrarla si la transacción falla.
    Con `uploads` la subida queda en curso: hay que llamar a `uploads.wait()` antes de confirmar o de borrar esas claves.
    """

    def upload(key: str) -> None:
        if uploads is None:
            upload_image_with_thumbnail(key, content, content_type)
        else:
            uploads.submit(lambda: upload_image_with_thumbnail(key, content, content_type))

    return store_resource(db, project, filename, upload, image_hash(content), image_size(content), ResourceType.IMAGE, uploaded)


def store_video(db: Session, project: Project, filename: str, stream: BinaryIO, content_type: str, uploaded: list[str]) -> Resource:
    """Como `store_image`, para un video: se guarda tal cual, sin recodificarlo, junto con su miniatura."""
    with NamedTemporaryFile(suffix=".video") as file:
        digest = sha256()
        size = 0
        while chunk := stream.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_VIDEO_BYTES:
                raise ValueError(f"El video supera el límite de {MAX_VIDEO_BYTES // (1024 * 1024)} MB")
            digest.update(chunk)
            file.write(chunk)
        file.flush()
        width, height, thumbnail = read_video(file.name)

        def upload(key: str) -> None:
            with open(file.name, "rb") as content:
                storage.upload_image(key, content, content_type)
            if thumbnail:
                storage.upload_bytes(storage.thumb_key(key), thumbnail)

        return store_resource(db, project, filename, upload, digest.hexdigest(), (width, height), ResourceType.VIDEO, uploaded)


def lock_digests(db: Session, workspace_id: str, digests: Iterable[str]) -> None:
    """Hasta confirmar, otra subida de las mismas imágenes en el workspace espera aquí en lugar de duplicarlas.

    Una transacción con varias imágenes debe bloquearlas todas de una vez: el orden fijo evita interbloqueos con otras.
    """
    for digest in sorted(set(digests)):
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"{workspace_id}:{digest}", 0))))


def store_resource(
    db: Session,
    project: Project,
    filename: str,
    upload: Callable[[str], None],
    digest: str,
    size: tuple[int, int],
    resource_type: ResourceType,
    uploaded: list[str],
) -> Resource:
    lock_digests(db, project.workspace_id, [digest])
    in_project = Resource.id.in_(select(Task.resource_id).where(Task.project_id == project.id))
    resource = db.scalar(
        select(Resource)
        .where(Resource.workspace_id == project.workspace_id, Resource.hash == digest)
        .order_by(in_project.desc(), Resource.id)
        .limit(1)
        .with_for_update(read=True, key_share=True)
    )
    if resource is not None:
        return resource
    key = storage.image_key(project.workspace_id, filename)
    uploaded.append(key)
    upload(key)
    width, height = size
    resource = Resource(
        name=PurePosixPath(filename).name[:255],
        workspace_id=project.workspace_id,
        prefix=key,
        type=int(resource_type),
        width=width,
        height=height,
        hash=digest,
    )
    db.add(resource)
    db.flush()
    return resource


def has_labels(data: dict | None) -> bool:
    data = data or {}
    return bool(data.get("annotations") or data.get("caption") or data.get("qa"))


def add_task(db: Session, job: LabelingJob, resource: Resource, data: dict | None = None, done: bool = False, split: str | None = None) -> Task | None:
    """Crea la task de la imagen en `job`; si el proyecto ya la tiene, solo completa una task vacía y en etiquetado.

    Devuelve `None` si la imagen se omite porque ya estaba en el proyecto.
    """
    data = data or {"annotations": []}
    task = db.scalar(select(Task).where(Task.resource_id == resource.id, Task.project_id == job.project_id).options(joinedload(Task.job)))
    if task is None:
        task = Task(id=str(uuid4()), resource_id=resource.id, labeling_job_id=job.id, project_id=job.project_id, data=data, done=done, split=split)
        db.add(task)
        db.flush()
        return task
    labeled = done or has_labels(data)
    untouched = not (task.done or has_labels(task.data))
    if not labeled or not untouched or JobStatus(task.job.status) not in (JobStatus.UNASSIGNED, JobStatus.IN_PROGRESS):
        return None
    task.data, task.done, task.split = data, done, split or task.split
    db.flush()
    return task


def encrypt_stored_api_keys() -> None:
    """Cifra las API keys guardadas en texto plano antes de que existiera el cifrado en reposo."""
    with Session(bind=engine) as db:
        legacy = [model for model in db.scalars(select(ModelRecord).where(ModelRecord.api_key.is_not(None))) if not secrets.is_encrypted(model.api_key)]
        if not legacy:
            return
        if secrets.KEY is None:
            logger.warning("Hay %s API keys de modelos sin cifrar: configura ENCRIPTION_SECRET_KEY para cifrarlas", len(legacy))
            return
        for model in legacy:
            model.api_key = secrets.encrypt_secret(model.api_key)
        db.commit()
        logger.info("Se cifraron %s API keys de modelos guardadas en texto plano", len(legacy))


def initialize_database() -> None:
    run_migrations()
    encrypt_stored_api_keys()
    with Session(bind=engine) as db:
        descriptions = {
            ProjectTypeRecord: {
                ProjectType.BOUNDING_BOXES: "Localiza objetos mediante rectángulos y polígonos",
                ProjectType.CLASSIFICATION: "Asigna una clase a la imagen completa",
                ProjectType.KEYPOINTS: "Localiza objetos y sus puntos clave dentro de una caja",
                ProjectType.IMAGE_CAPTIONING: "Describe el contenido de la imagen o el video completos",
                ProjectType.INSTANCE_SEGMENTATION: "Pinta la máscara de cada objeto por separado",
                ProjectType.SEMANTIC_SEGMENTATION: "Pinta a qué clase pertenece cada píxel, sin separar objetos",
                ProjectType.MULTILABEL_CLASSIFICATION: "Asigna una o varias clases a la imagen completa",
                ProjectType.VISUAL_QA: "Responde preguntas sobre la imagen",
            },
            StatusRecord: {
                JobStatus.UNASSIGNED: "Sin asignar",
                JobStatus.IN_PROGRESS: "En etiquetado",
                JobStatus.REVIEW: "Pendiente de revisión",
                JobStatus.DATASET: "Aprobado para el dataset",
            },
            ResourceTypeRecord: {ResourceType.IMAGE: "Imagen estática", ResourceType.VIDEO: "Video completo"},
        }
        names = {
            ProjectTypeRecord: PROJECT_TYPE_NAMES,
            StatusRecord: JOB_STATUS_NAMES,
            ResourceTypeRecord: RESOURCE_TYPE_NAMES,
        }
        for model, values in descriptions.items():
            for enum_value, description in values.items():
                if record := db.get(model, int(enum_value)):
                    record.name = names[model][enum_value]
                else:
                    db.add(model(id=int(enum_value), name=names[model][enum_value], description=description))
        db.commit()
        if AUTO_SEED:
            workspace = db.scalar(select(Workspace).where(Workspace.name == "Mi espacio"))
            if not workspace:
                workspace = Workspace(id=str(uuid4()), name="Mi espacio")
                db.add(workspace)
                db.flush()
            members = [(DEMO_EMAIL, DEMO_NAME, DEMO_PASSWORD)]
            users = []
            for email, name, password in members:
                user = db.scalar(select(User).where(User.email == email))
                if not user:
                    user = User(id=str(uuid4()), email=email, name=name, password_hash=hash_password(password))
                    db.add(user)
                    db.flush()
                if not db.get(UserWorkspace, (workspace.id, user.id)):
                    db.add(UserWorkspace(workspace_id=workspace.id, user_id=user.id))
                users.append(user)
            db.commit()
            if not db.scalar(select(Project).where(Project.workspace_id == workspace.id).limit(1)):
                create_project(
                    db,
                    users[0],
                    ProjectInput(name="Detección de daños", classes=["Flexural", "Shear", "Corrosión"]),
                    workspace.id,
                )


def get_valid_invitation(db: Session, token: str) -> WorkspaceInvitation:
    invitation = db.scalar(select(WorkspaceInvitation).where(WorkspaceInvitation.token_hash == hash_token(token)).with_for_update())
    if not invitation or invitation.expires_at <= datetime.now(timezone.utc):
        raise ValueError("La invitación no es válida o ha caducado")
    return invitation


def register_user(db: Session, data: RegisterInput) -> User:
    if db.scalar(select(User.id).where(User.email == data.email)):
        raise ValueError("Ya existe una cuenta con ese correo")

    invitation = get_valid_invitation(db, data.invite_token) if data.invite_token else None
    if not invitation and not ALLOW_NEW_USERS:
        raise ValueError("El registro está cerrado; necesitas una invitación")

    user = User(id=str(uuid4()), email=data.email, name=data.name, password_hash=hash_password(data.password))
    db.add(user)
    db.flush()
    if invitation:
        db.delete(invitation)
    workspace_name = f"Espacio de {data.email}"[:100]
    if db.scalar(select(Workspace.id).where(Workspace.name == workspace_name)):
        workspace_name = f"{workspace_name[:91]} {uuid4().hex[:8]}"
    workspace = Workspace(id=str(uuid4()), name=workspace_name)
    db.add(workspace)
    db.flush()
    db.add(UserWorkspace(workspace_id=workspace.id, user_id=user.id, role="admin"))
    if invitation:
        db.add(UserWorkspace(workspace_id=invitation.workspace_id, user_id=user.id, role="member"))
    db.commit()
    return user


def delete_workspace(db: Session, workspace_id: str) -> list[str]:
    workspace = db.get(Workspace, workspace_id)
    if db.scalar(select(ProjectOperation.id).where(ProjectOperation.workspace_id == workspace_id, ProjectOperation.status.in_(("queued", "running"))).limit(1)):
        raise ValueError("Espera a que terminen las fusiones y copias de etiquetas en curso del workspace")
    project_ids = list(db.scalars(select(Project.id).where(Project.workspace_id == workspace_id)))
    version_ids = list(db.scalars(select(DatasetVersion.id).where(DatasetVersion.project_id.in_(project_ids))))
    task_ids = list(db.scalars(select(Task.id).where(Task.project_id.in_(project_ids))))
    keys = list(db.scalars(select(Resource.prefix).where(Resource.workspace_id == workspace_id)))
    version_keys = list(db.scalars(select(DatasetVersion.key).where(DatasetVersion.project_id.in_(project_ids))))
    keys.extend(exporters.version_storage_prefix(key) for key in version_keys)
    db.execute(delete(VersionItem).where(VersionItem.version_id.in_(version_ids)))
    db.execute(delete(Prediction).where(Prediction.task_id.in_(task_ids)))
    db.execute(delete(Task).where(Task.project_id.in_(project_ids)))
    db.execute(delete(DatasetVersion).where(DatasetVersion.project_id.in_(project_ids)))
    db.execute(delete(LabelingJob).where(LabelingJob.project_id.in_(project_ids)))
    keys.extend(
        model.config["weights_key"]
        for model in db.scalars(select(ModelRecord).where(ModelRecord.project_id.in_(project_ids)))
        if (model.config or {}).get("weights_key")
    )
    db.execute(delete(ImportJob).where(ImportJob.workspace_id == workspace_id))
    db.execute(delete(ProjectOperation).where(ProjectOperation.workspace_id == workspace_id))
    db.execute(delete(IntegrationCredential).where(IntegrationCredential.workspace_id == workspace_id))
    db.execute(delete(PredictionRequest).where(PredictionRequest.project_id.in_(project_ids)))
    db.execute(delete(ModelRecord).where(ModelRecord.project_id.in_(project_ids)))
    db.execute(delete(Project).where(Project.workspace_id == workspace_id))
    db.execute(delete(Resource).where(Resource.workspace_id == workspace_id))
    db.execute(delete(WorkspaceInvitation).where(WorkspaceInvitation.workspace_id == workspace_id))
    db.execute(delete(ApiKey).where(ApiKey.workspace_id == workspace_id))
    db.execute(delete(UserWorkspace).where(UserWorkspace.workspace_id == workspace_id))
    db.delete(workspace)
    db.flush()
    return keys


def close_account(db: Session, user: User) -> list[str]:
    memberships = list(db.scalars(select(UserWorkspace).where(UserWorkspace.user_id == user.id)))
    personal_workspace_ids = []
    for membership in memberships:
        members = db.scalar(select(func.count()).select_from(UserWorkspace).where(UserWorkspace.workspace_id == membership.workspace_id))
        admins = db.scalar(
            select(func.count()).select_from(UserWorkspace).where(UserWorkspace.workspace_id == membership.workspace_id, UserWorkspace.role == "admin")
        )
        if members == 1:
            personal_workspace_ids.append(membership.workspace_id)
        elif membership.role == "admin" and admins == 1:
            raise ValueError("Transfiere el rol de admin o elimina los workspaces compartidos donde eres el único admin")

    keys = []
    for workspace_id in personal_workspace_ids:
        keys.extend(delete_workspace(db, workspace_id))
    db.execute(update(LabelingJob).where(LabelingJob.assigned_id == user.id).values(assigned_id=None))
    db.execute(delete(WorkspaceInvitation).where(WorkspaceInvitation.created_by == user.id))
    db.execute(delete(ApiKey).where(ApiKey.user_id == user.id))
    db.execute(delete(UserWorkspace).where(UserWorkspace.user_id == user.id))
    user.name = "Cuenta eliminada"
    user.email = f"deleted-{user.id}@deleted.invalid"
    user.password_hash = ""
    return keys


def normalize_keypoints(values: list[str] | None) -> list[str]:
    names = [value.strip() for value in (values or [])]
    if not names or any(not name or len(name) > 50 for name in names):
        raise ValueError("Define entre 1 y 50 nombres de keypoints no vacíos")
    if len({name.lower() for name in names}) != len(names):
        raise ValueError("Los nombres de keypoints de una clase no pueden repetirse")
    return names


def normalize_skeleton(values: list[list[int]] | None, keypoint_count: int) -> list[list[int]]:
    edges = values if values is not None else [[index, index + 1] for index in range(1, keypoint_count)]
    seen = set()
    normalized = []
    for edge in edges:
        if len(edge) != 2 or edge[0] == edge[1] or any(index < 1 or index > keypoint_count for index in edge):
            raise ValueError("Cada conexión debe unir dos keypoints distintos de la plantilla")
        pair = tuple(sorted(edge))
        if pair not in seen:
            seen.add(pair)
            normalized.append(list(edge))
    return normalized


def normalize_skeleton_positions(values: list[list[float]] | None, keypoint_count: int) -> list[list[float]]:
    positions = (
        values
        if values is not None
        else [
            [50 + 40 * cos(index * 2 * pi / keypoint_count - pi / 2), 50 + 40 * sin(index * 2 * pi / keypoint_count - pi / 2)]
            for index in range(keypoint_count)
        ]
    )
    if len(positions) != keypoint_count or any(
        len(position) != 2 or any(coordinate < 0 or coordinate > 100 for coordinate in position) for position in positions
    ):
        raise ValueError("Cada keypoint necesita una posición x/y entre 0 y 100")
    return positions


def normalize_keypoint_colors(values: list[str | None] | None, keypoint_count: int) -> list[str | None]:
    """Un color por keypoint; `None` hereda el color de la clase."""
    colors = values if values is not None else [None] * keypoint_count
    if len(colors) != keypoint_count:
        raise ValueError("Indica un color (o null) por cada keypoint")
    return colors


def project_questions(project: Project) -> list[dict]:
    """Preguntas base; las guardadas como texto, anteriores a los tipos de respuesta, son de respuesta libre."""
    return [{"text": item, "type": "text", "options": []} if isinstance(item, str) else item for item in project.project_metadata.get("questions", [])]


def normalize_questions(values: list[QuestionInput]) -> list[dict]:
    if any(not value.text for value in values):
        raise ValueError("Las preguntas no pueden estar vacías")
    if len({value.text.lower() for value in values}) != len(values):
        raise ValueError("Las preguntas del proyecto no pueden repetirse")
    for value in values:
        if value.type == "text":
            if value.options:
                raise ValueError(f"La pregunta «{value.text}» es de respuesta libre y no admite opciones")
            continue
        if len(value.options) < 2 or any(not option for option in value.options):
            raise ValueError(f"La pregunta «{value.text}» necesita al menos dos opciones, sin vacías")
        if len({option.lower() for option in value.options}) != len(value.options):
            raise ValueError(f"La pregunta «{value.text}» tiene opciones repetidas")
    return [value.model_dump() for value in values]


def merge_questions(projects: list[Project]) -> list[dict]:
    """Une las preguntas base sin repetirlas; las de opciones suman las de todos los proyectos."""
    questions: dict[str, dict] = {}
    for question in (item for project in projects for item in project_questions(project)):
        match = questions.setdefault(question["text"].lower(), question)
        if match["type"] != question["type"]:
            raise ValueError(f"La pregunta «{match['text']}» tiene distinto tipo de respuesta en los proyectos")
        options = {option.lower(): option for option in [*question["options"], *match["options"]]}
        order = dict.fromkeys(option.lower() for option in [*match["options"], *question["options"]])
        if len(order) > MAX_QUESTION_OPTIONS:
            raise ValueError(f"La pregunta «{match['text']}» suma más de {MAX_QUESTION_OPTIONS} opciones")
        questions[question["text"].lower()] = {**match, "options": [options[key] for key in order]}
    if len(questions) > MAX_QA_PAIRS:
        raise ValueError(f"Los proyectos suman más de {MAX_QA_PAIRS} preguntas base distintas")
    return list(questions.values())


def normalize_answer(question: dict | None, answer: str | list[str], saved: str | list[str]) -> str | list[str]:
    """Ajusta la respuesta a las opciones de su pregunta base, con la escritura y el orden definidos en el proyecto.

    Lo ya guardado en la imagen se admite aunque la pregunta base haya cambiado después.
    """
    if question is None or not answer or answer == saved:
        return answer
    if question["type"] == "text":
        if isinstance(answer, list):
            raise ValueError(f"La respuesta a «{question['text']}» debe ser un texto")
        return answer
    if question["type"] == "single" and isinstance(answer, list):
        raise ValueError(f"La pregunta «{question['text']}» admite una sola opción")
    kept = saved if isinstance(saved, list) else [saved] if saved else []
    options = {option.lower(): option for option in [*kept, *question["options"]]}
    chosen = {value.lower() for value in ([answer] if isinstance(answer, str) else answer)}
    if not chosen <= options.keys():
        raise ValueError(f"La respuesta a «{question['text']}» no es una de sus opciones: {', '.join(question['options'])}")
    order = dict.fromkeys(option.lower() for option in [*question["options"], *kept])
    values = [options[key] for key in order if key in chosen]
    return values if question["type"] == "multiple" else values[0]


def update_project_questions(db: Session, project: Project, data: QuestionsUpdateInput) -> list[dict]:
    """Cambia las preguntas base; las respuestas guardadas en las imágenes conservan su propio texto."""
    if ProjectType(project.project_type) != ProjectType.VISUAL_QA:
        raise ValueError("Este tipo de proyecto no usa preguntas")
    questions = normalize_questions(data.questions)
    project.project_metadata = {**project.project_metadata, "questions": questions}
    db.commit()
    return questions


def create_project(db: Session, user: User, data: ProjectInput, workspace_id: str) -> Project:
    if not db.get(UserWorkspace, (workspace_id, user.id)):
        raise ValueError("El usuario no pertenece a ese workspace")
    classless = data.project_type in CLASSLESS_PROJECT_TYPES
    if data.questions and data.project_type != ProjectType.VISUAL_QA:
        raise ValueError("Este tipo de proyecto no usa preguntas")
    classes = (
        []
        if classless
        else [
            {
                "id": index,
                "name": name.strip(),
                "color": CLASS_COLORS[index % len(CLASS_COLORS)],
                **({"keypoints": normalize_keypoints(data.keypoints or DEFAULT_KEYPOINTS)} if data.project_type == ProjectType.KEYPOINTS else {}),
            }
            for index, name in enumerate(data.classes)
            if name.strip()
        ]
    )
    if not classless and not classes:
        raise ValueError("Agrega al menos una clase")
    project = Project(
        workspace_id=workspace_id,
        name=data.name.strip(),
        project_type=int(data.project_type),
        project_metadata={"classes": classes, **({"questions": normalize_questions(data.questions)} if data.project_type == ProjectType.VISUAL_QA else {})},
    )
    db.add(project)
    db.flush()
    db.add(LabelingJob(tag="Lote inicial", project_id=project.id, status=int(JobStatus.UNASSIGNED)))
    db.commit()
    db.refresh(project)
    return project


def update_project_classes(db: Session, project: Project, data: ClassesUpdateInput) -> list[dict]:
    project_type = ProjectType(project.project_type)
    if project_type in CLASSLESS_PROJECT_TYPES:
        if data.classes or data.merges or data.delete_annotations:
            raise ValueError("Este tipo de proyecto no usa clases")
        return []
    existing = {item["id"]: item for item in project.project_metadata.get("classes", [])}
    tasks = list(db.scalars(select(Task).where(Task.project_id == project.id)))
    used: dict[int, int] = {}
    for task in tasks:
        for annotation in (task.data or {}).get("annotations", []):
            class_id = annotation.get("class_id")
            used[class_id] = used.get(class_id, 0) + 1
    classes = []
    next_id = max(existing, default=-1) + 1
    names = set()
    for item in data.classes:
        name = item.name.strip()
        if not name:
            raise ValueError("El nombre de la clase no puede estar vacío")
        if name.lower() in names:
            raise ValueError(f"La clase «{name}» está duplicada")
        names.add(name.lower())
        if item.id is not None:
            current = existing.get(item.id)
            if current is None:
                raise ValueError("La clase no pertenece al proyecto")
            keypoints = item.keypoints if item.keypoints is not None else current.get("keypoints")
            normalized_keypoints = normalize_keypoints(keypoints or DEFAULT_KEYPOINTS)
            skeleton = item.skeleton if item.skeleton is not None else current.get("skeleton")
            positions = item.skeleton_positions if item.skeleton_positions is not None else current.get("skeleton_positions")
            colors = item.keypoint_colors
            if colors is None and len(current.get("keypoint_colors") or []) == len(normalized_keypoints):
                colors = current["keypoint_colors"]
            classes.append(
                {
                    **current,
                    "name": name,
                    "color": item.color or current["color"],
                    **(
                        {
                            "keypoints": normalized_keypoints,
                            "skeleton": normalize_skeleton(skeleton, len(normalized_keypoints)),
                            "skeleton_positions": normalize_skeleton_positions(positions, len(normalized_keypoints)),
                            "keypoint_colors": normalize_keypoint_colors(colors, len(normalized_keypoints)),
                        }
                        if project_type == ProjectType.KEYPOINTS
                        else {}
                    ),
                }
            )
        else:
            keypoints = normalize_keypoints(item.keypoints or DEFAULT_KEYPOINTS) if project_type == ProjectType.KEYPOINTS else None
            classes.append(
                {
                    "id": next_id,
                    "name": name,
                    "color": item.color or CLASS_COLORS[next_id % len(CLASS_COLORS)],
                    **(
                        {
                            "keypoints": keypoints,
                            "skeleton": normalize_skeleton(item.skeleton, len(keypoints)),
                            "skeleton_positions": normalize_skeleton_positions(item.skeleton_positions, len(keypoints)),
                            "keypoint_colors": normalize_keypoint_colors(item.keypoint_colors, len(keypoints)),
                        }
                        if keypoints
                        else {}
                    ),
                }
            )
            next_id += 1
    if not classes:
        raise ValueError("Agrega al menos una clase")
    retained = {item["id"] for item in classes}
    removed = set(existing) - retained
    merge_sources = set(data.merges)
    delete_sources = set(data.delete_annotations)
    if not merge_sources.issubset(removed) or not delete_sources.issubset(removed):
        raise ValueError("Solo puedes fusionar o borrar anotaciones de clases eliminadas")
    if merge_sources & delete_sources:
        raise ValueError("Una clase no se puede fusionar y borrar al mismo tiempo")
    if any(target not in retained for target in data.merges.values()):
        raise ValueError("La clase destino debe permanecer en el proyecto")
    updated_by_id = {item["id"]: item for item in classes}
    if project_type == ProjectType.KEYPOINTS:
        changed = [
            existing[class_id]["name"]
            for class_id in retained
            if used.get(class_id)
            and existing[class_id].get("keypoints", []) != updated_by_id[class_id]["keypoints"]
            and len(existing[class_id].get("keypoints", [])) != len(updated_by_id[class_id]["keypoints"])
        ]
        if changed:
            raise ValueError(f"No puedes cambiar el número de keypoints de clases con anotaciones: {', '.join(changed)}")
        if any(existing[source].get("keypoints", []) != updated_by_id[target]["keypoints"] for source, target in data.merges.items()):
            raise ValueError("Solo puedes fusionar clases con la misma plantilla de keypoints")
    blocking = [existing[class_id]["name"] for class_id in sorted(removed) if used.get(class_id) and class_id not in merge_sources | delete_sources]
    if blocking:
        raise ValueError(f"No puedes eliminar clases con anotaciones: {', '.join(blocking)}")
    for task in tasks:
        annotations = (task.data or {}).get("annotations", [])
        updated = []
        changed = False
        for annotation in annotations:
            class_id = annotation.get("class_id")
            if class_id in delete_sources:
                changed = True
                continue
            if class_id in data.merges:
                annotation = {**annotation, "class_id": data.merges[class_id]}
                changed = True
            updated.append(annotation)
        if changed:
            task.data = {**(task.data or {}), "annotations": unique_labels(updated)}
            if not updated:
                task.done = False
    project.project_metadata = {**project.project_metadata, "classes": classes}
    db.commit()
    return classes


OPERATION_BATCH = 500  # tasks que se escriben entre dos avances de una fusión o copia
ACTIVE_REQUEST_STATUSES = ("pending", "received", "queued", "running")


def transfer_class(classes: list[dict], source_class: dict, project_type: ProjectType) -> int:
    """Devuelve el id de la clase homónima de `classes` o la añade copiando color y plantilla de keypoints."""
    name = source_class["name"].strip().lower()
    match = next((item for item in classes if item["name"].strip().lower() == name), None)
    if match is None:
        match = {**source_class, "id": max((item["id"] for item in classes), default=-1) + 1}
        classes.append(match)
    check_keypoint_template(match, source_class, project_type)
    return match["id"]


def check_keypoint_template(target_class: dict, source_class: dict, project_type: ProjectType) -> None:
    if project_type == ProjectType.KEYPOINTS and len(target_class.get("keypoints", [])) != len(source_class.get("keypoints", [])):
        raise ValueError(f"La clase «{source_class['name']}» no tiene el mismo número de keypoints que «{target_class['name']}» en el proyecto destino")


def combine_task_work(kept: Task, other: Task, project_type: ProjectType) -> tuple[dict, bool]:
    """Une el trabajo de dos tasks de la misma imagen; ambas deben usar ya los mismos ids de clase."""
    data, extra = kept.data or {"annotations": []}, other.data or {"annotations": []}
    if project_type in (ProjectType.CLASSIFICATION, ProjectType.IMAGE_CAPTIONING):
        # Solo admiten una clase o un texto: prevalece la task que se conserva, salvo que esté vacía.
        return (data, kept.done) if kept.done or has_labels(data) else (extra, other.done)
    if project_type == ProjectType.VISUAL_QA:
        # Si ambas responden la misma pregunta, prevalece la task que se conserva.
        done = kept.done or other.done
        pairs = [pair for pair in data.get("qa", []) if pair["answer"]]
        for candidates in (extra.get("qa", []), data.get("qa", [])):
            questions = {pair["question"].lower() for pair in pairs}
            pairs += [pair for pair in candidates if pair["question"].lower() not in questions and (pair["answer"] or not done)]
        # Una imagen terminada no puede conservar borradores incompletos.
        return {**data, "qa": [pair for pair in pairs if not done or (pair["question"] and pair["answer"])]}, done
    annotations = list(data.get("annotations", []))

    def label(annotation: dict) -> dict:
        return {key: value for key, value in annotation.items() if key not in ("id", "source", "model_id", "confidence")}

    seen = [label(annotation) for annotation in annotations]
    annotations += [annotation for annotation in extra.get("annotations", []) if label(annotation) not in seen]
    return {**data, "annotations": annotations}, kept.done or other.done


def check_merge(db: Session, target: Project, sources: list[Project]) -> None:
    """Rechaza una fusión imposible antes de ponerla en cola y de nuevo antes de hacerla."""
    if any(source.project_type != target.project_type for source in sources):
        raise ValueError("Solo se pueden fusionar proyectos del mismo tipo")
    source_ids = [source.id for source in sources]
    if db.scalar(
        select(func.count(PredictionRequest.id)).where(PredictionRequest.project_id.in_(source_ids), PredictionRequest.status.in_(ACTIVE_REQUEST_STATUSES))
    ):
        raise ValueError("Espera a que terminen los preetiquetados en curso de los proyectos a fusionar")
    if db.scalar(
        select(func.count(DatasetVersion.id)).where(DatasetVersion.project_id.in_([target.id, *source_ids]), DatasetVersion.status.in_(ACTIVE_REQUEST_STATUSES))
    ):
        raise ValueError("Espera a que terminen de crearse las versiones de los proyectos a fusionar")
    if db.scalar(
        select(func.count(ImportJob.id)).where(ImportJob.target_project_id.in_([target.id, *source_ids]), ImportJob.status.in_(ACTIVE_REQUEST_STATUSES))
    ):
        raise ValueError("Espera a que terminen las importaciones en curso hacia los proyectos a fusionar")
    classes = [dict(item) for item in target.project_metadata.get("classes", [])]
    for source in sources:
        for item in source.project_metadata.get("classes", []):
            transfer_class(classes, item, ProjectType(target.project_type))
    if target.project_type == int(ProjectType.VISUAL_QA):
        merge_questions([target, *sources])


def merge_projects(db: Session, target: Project, sources: list[Project], on_progress: Callable[[int], None] = lambda _: None) -> None:
    """Mueve jobs, tasks, versiones y modelos de `sources` a `target` y elimina los proyectos origen ya vacíos, sin confirmar la transacción.

    Una imagen compartida por varios de los proyectos queda en una sola task con las anotaciones de todos.
    """
    check_merge(db, target, sources)
    source_ids = [source.id for source in sources]
    processed = 0
    project_type = ProjectType(target.project_type)
    classes = [dict(item) for item in target.project_metadata.get("classes", [])]
    version_number = db.scalar(select(func.max(DatasetVersion.number)).where(DatasetVersion.project_id == target.id)) or 0
    shared = select(Task.resource_id).where(Task.project_id.in_([target.id, *source_ids])).group_by(Task.resource_id).having(func.count(Task.id) > 1)
    merged = {
        task.resource_id: task
        for task in db.scalars(select(Task).where(Task.project_id == target.id, Task.resource_id.in_(shared)).options(joinedload(Task.job)))
    }
    for source in sources:
        mapping = {item["id"]: transfer_class(classes, item, project_type) for item in source.project_metadata.get("classes", [])}
        for task in db.scalars(select(Task).where(Task.project_id == source.id).options(joinedload(Task.job))).all():
            if processed % OPERATION_BATCH == 0:
                db.flush()
            on_progress(processed)
            processed += 1
            data = task.data or {"annotations": []}
            annotations = [
                {**annotation, "class_id": mapping[annotation.get("class_id")]}
                for annotation in data.get("annotations", [])
                if annotation.get("class_id") in mapping
            ]
            task.data = {**data, "annotations": unique_labels(annotations)}
            previous = merged.get(task.resource_id)
            if previous is not None:
                # Se conserva la task más avanzada, para no sacar del dataset una imagen ya aprobada.
                kept, other = (task, previous) if (task.done, task.job.status) > (previous.done, previous.job.status) else (previous, task)
                kept.data, kept.done = combine_task_work(kept, other, project_type)
                db.execute(update(Prediction).where(Prediction.task_id == other.id).values(task_id=kept.id))
                db.delete(other)
                db.flush()  # libera (resource_id, project_id) antes de mover la task conservada
                task = kept
            task.project_id = target.id
            merged[task.resource_id] = task
        for job in list(source.jobs):
            db.execute(update(LabelingJob).where(LabelingJob.id == job.id).values(project_id=target.id, tag=f"{source.name} · {job.tag}"[:100]))
        for version in db.scalars(select(DatasetVersion).where(DatasetVersion.project_id == source.id).order_by(DatasetVersion.number)):
            version_number += 1
            version.number = version_number
            version.name = f"{source.name} · {version.name}"[:100]
            version.project = target
        for model in db.scalars(select(ModelRecord).where(ModelRecord.project_id == source.id)):
            model.project_id = target.id
            config = dict(model.config or {})
            if "class_map" in config:
                config["class_map"] = {name: mapping[class_id] for name, class_id in config["class_map"].items() if class_id in mapping}
                model.config = config
            if "keypoint_maps" in config:
                config["keypoint_maps"] = {
                    name: {**item, "class_id": mapping[item["class_id"]]} for name, item in config["keypoint_maps"].items() if item["class_id"] in mapping
                }
                model.config = config
        db.execute(update(PredictionRequest).where(PredictionRequest.project_id == source.id).values(project_id=target.id))
    target.project_metadata = {**target.project_metadata, "classes": classes}
    if project_type == ProjectType.VISUAL_QA:
        target.project_metadata = {**target.project_metadata, "questions": merge_questions([target, *sources])}
    db.flush()
    for source in sources:
        db.expire(source, ["jobs"])
        db.delete(source)
    db.flush()


def map_copied_classes(source: Project, target: Project, data: LabelCopyInput) -> tuple[list[dict], dict[int, int]]:
    """Valida una copia de etiquetas; devuelve las clases que tendrá el destino y la clase destino de cada una de origen."""
    if source.id == target.id:
        raise ValueError("Elige un proyecto destino distinto del origen")
    if source.project_type != target.project_type:
        raise ValueError("Solo se pueden copiar etiquetas entre proyectos del mismo tipo")
    project_type = ProjectType(target.project_type)
    if project_type in CLASSLESS_PROJECT_TYPES:
        raise ValueError("Este tipo de proyecto no tiene clases que copiar")
    source_classes = {item["id"]: item for item in source.project_metadata.get("classes", [])}
    classes = [dict(item) for item in target.project_metadata.get("classes", [])]
    mapping: dict[int, int] = {}
    for entry in data.classes:
        source_class = source_classes.get(entry.source_id)
        if source_class is None:
            raise ValueError("La clase no pertenece al proyecto origen")
        if entry.target_id is None:
            mapping[entry.source_id] = transfer_class(classes, source_class, project_type)
            continue
        target_class = next((item for item in classes if item["id"] == entry.target_id), None)
        if target_class is None:
            raise ValueError("La clase destino no pertenece al proyecto")
        check_keypoint_template(target_class, source_class, project_type)
        mapping[entry.source_id] = entry.target_id
    return classes, mapping


def copy_project_labels(
    db: Session, source: Project, target: Project, user_id: str, data: LabelCopyInput, on_progress: Callable[[int, int], None] = lambda *_: None
) -> tuple[LabelingJob, int, int]:
    """Crea en `target` un job con las imágenes de `source` (los mismos recursos, sin duplicarlos) y las anotaciones de las clases elegidas.

    Devuelve el job, las imágenes copiadas y las omitidas porque ya estaban en `target`, sin confirmar la transacción.
    `on_progress` recibe las imágenes copiadas y el total.
    """
    # Dos copias simultáneas al mismo destino chocarían al crear tasks de la misma imagen.
    db.refresh(target, with_for_update={"key_share": True})
    classes, mapping = map_copied_classes(source, target, data)
    project_type = ProjectType(target.project_type)
    existing = set(db.scalars(select(Task.resource_id).where(Task.project_id == target.id)))
    plan = []
    skipped = 0
    # El bloqueo evita que otra petición borre una imagen mientras se enlaza al proyecto destino.
    tasks = db.scalars(
        select(Task)
        .join(Task.resource)
        .where(Task.project_id == source.id)
        .options(contains_eager(Task.resource))
        .order_by(Task.resource_id)
        .with_for_update(of=Resource, read=True, key_share=True)
    )
    for task in tasks:
        annotations = [
            # Los modelos son del proyecto origen: la copia conserva la procedencia, pero no el id.
            {**{key: value for key, value in annotation.items() if key != "model_id"}, "id": str(uuid4()), "class_id": mapping[annotation["class_id"]]}
            for annotation in (task.data or {}).get("annotations", [])
            if annotation.get("class_id") in mapping
        ]
        annotations = unique_labels(annotations)
        if annotations or data.include_unlabeled:
            if task.resource_id in existing:
                skipped += 1
                continue
            # Clasificación solo queda terminada si conserva su clase; en el resto, done=true sin anotaciones es una imagen nula.
            done = task.done and (bool(annotations) or project_type != ProjectType.CLASSIFICATION)
            plan.append((task.resource_id, annotations, done))
    if not plan and skipped:
        raise ValueError("Todas las imágenes seleccionadas ya están en el proyecto destino")
    if not plan:
        raise ValueError("Ninguna imagen del origen tiene anotaciones de las clases seleccionadas")
    job = LabelingJob(tag=data.job_tag.strip(), project_id=target.id, status=int(JobStatus.IN_PROGRESS), assigned_id=user_id)
    db.add(job)
    db.flush()
    for start in range(0, len(plan), OPERATION_BATCH):
        on_progress(start, len(plan))
        db.add_all(
            Task(id=str(uuid4()), resource_id=resource_id, labeling_job_id=job.id, project_id=target.id, data={"annotations": annotations}, done=done)
            for resource_id, annotations, done in plan[start : start + OPERATION_BATCH]
        )
        db.flush()
    target.project_metadata = {**target.project_metadata, "classes": classes}
    db.flush()
    return job, len(plan), skipped


def planned_splits(tasks: list[Task], proportions: SplitProportionsInput) -> dict[str, str]:
    shuffled = list(tasks)
    shuffle(shuffled)
    weights = [proportions.train, proportions.valid, proportions.test]
    exact_counts = [len(tasks) * weight / 100 for weight in weights]
    counts = [int(count) for count in exact_counts]
    remaining = len(tasks) - sum(counts)
    by_remainder = sorted(range(3), key=lambda index: exact_counts[index] - counts[index], reverse=True)
    for index in by_remainder[:remaining]:
        counts[index] += 1
    mapping = {}
    offset = 0
    for split, count in zip(("train", "valid", "test"), counts, strict=True):
        for task in shuffled[offset : offset + count]:
            mapping[task.id] = split
        offset += count
    return mapping


def assign_task_splits(tasks: list[Task], proportions: SplitProportionsInput) -> None:
    mapping = planned_splits(tasks, proportions)
    for task in tasks:
        task.split = mapping[task.id]


def move_unfinished_tasks(db: Session, job: LabelingJob, label: str) -> LabelingJob | None:
    """Pasa las tasks sin terminar de `job` a un job nuevo en etiquetado; devuelve None si no había ninguna."""
    if not db.scalar(select(func.count(Task.id)).where(Task.labeling_job_id == job.id, Task.done.is_(False))):
        return None
    suffix = f" · {label}"
    pending = LabelingJob(
        tag=f"{job.tag[:100 - len(suffix)]}{suffix}",
        project_id=job.project_id,
        status=int(JobStatus.IN_PROGRESS),
        assigned_id=job.assigned_id,
    )
    db.add(pending)
    db.flush()
    db.execute(update(Task).where(Task.labeling_job_id == job.id, Task.done.is_(False)).values(labeling_job_id=pending.id))
    db.expire(job, ["tasks"])
    return pending


def move_tasks(tasks: list[Task], target: LabelingJob) -> None:
    """Mueve tasks a otro job con las mismas reglas que un job al cambiar de estado."""
    status = JobStatus(target.status)
    for current in {JobStatus(task.job.status) for task in tasks} - {status}:
        if status not in ALLOWED_JOB_TRANSITIONS[current]:
            raise ValueError(f"No se pueden mover imágenes de un job {JOB_STATUS_NAMES[current]} a uno {JOB_STATUS_NAMES[status]}")
    pending = sum(not task.done for task in tasks)
    if status == JobStatus.DATASET and pending:
        raise ValueError(f"Al dataset solo entran imágenes etiquetadas y la selección incluye {pending} sin etiquetar")
    for task in tasks:
        task.job = target


def update_resource_tags(db: Session, condition: ColumnElement[bool], add: list[str], remove: list[str]) -> int:
    """Añade y quita tags a las imágenes que cumplen la condición; devuelve cuántas son."""
    # Se bloquean por orden de id para que dos cambios simultáneos no se crucen.
    ids = db.scalars(select(Resource.id).where(condition).order_by(Resource.id).with_for_update(key_share=True)).all()
    tag = func.unnest(Resource.tags.op("||")(cast(add, ARRAY(Text)))).column_valued("tag")
    tags = func.array(select(tag).where(tag != all_(cast(remove, ARRAY(Text)))).distinct().order_by(tag).correlate(Resource).scalar_subquery())
    db.execute(update(Resource).where(condition).values(tags=tags).execution_options(synchronize_session=False))
    return len(ids)


def delete_unlinked_resources(db: Session, resource_ids: list[int]) -> list[str]:
    """Elimina los recursos que ya no tienen tasks en ningún proyecto; devuelve las claves S3 que hay que borrar tras confirmar."""
    # El bloqueo va antes de comprobar las tasks: serializa los borrados simultáneos de una imagen compartida y las copias que la enlazan.
    resources = db.scalars(select(Resource).where(Resource.id.in_(resource_ids)).order_by(Resource.id).with_for_update()).all()
    linked = set(db.scalars(select(Task.resource_id).where(Task.resource_id.in_(resource_ids))))
    unlinked = [resource for resource in resources if resource.id not in linked]
    for resource in unlinked:
        db.delete(resource)
    return [resource.prefix for resource in unlinked]


ORPHAN_BATCH = 1000


def orphan_resource_batches(db: Session, workspace_id: str) -> Iterator[list[int]]:
    """Recorre por lotes los ids de los recursos del workspace sin tasks; se puede confirmar o borrar entre lotes."""
    last_id = 0
    orphan = ~select(Task.id).where(Task.resource_id == Resource.id).exists()
    while ids := list(
        db.scalars(select(Resource.id).where(Resource.workspace_id == workspace_id, Resource.id > last_id, orphan).order_by(Resource.id).limit(ORPHAN_BATCH))
    ):
        yield ids
        last_id = ids[-1]


def delete_tasks(db: Session, tasks: list[Task]) -> list[str]:
    """Elimina tasks con sus predicciones y las imágenes que no use otro proyecto; devuelve las claves S3 que hay que borrar tras confirmar."""
    resource_ids = [task.resource_id for task in tasks]
    db.execute(delete(Prediction).where(Prediction.task_id.in_([task.id for task in tasks])))
    for task in tasks:
        db.delete(task)
    db.flush()
    return delete_unlinked_resources(db, resource_ids)


def delete_version(db: Session, version: DatasetVersion) -> str:
    """Elimina la versión y devuelve su prefijo S3."""
    # Directo en la base: el borrado en cascada leería antes todos los ítems con sus anotaciones.
    db.execute(delete(VersionItem).where(VersionItem.version_id == version.id))
    db.delete(version)
    return exporters.version_storage_prefix(version.key)


def delete_project_versions(db: Session, project_id: int) -> list[str]:
    versions = db.scalars(select(DatasetVersion).where(DatasetVersion.project_id == project_id)).all()
    for version in versions:
        delete_version(db, version)
    db.flush()
    return [exporters.version_storage_prefix(version.key) for version in versions]


def delete_job(db: Session, job: LabelingJob) -> list[str]:
    keys = delete_tasks(db, list(db.scalars(select(Task).where(Task.labeling_job_id == job.id))))
    db.expire(job, ["tasks"])
    db.delete(job)
    return keys


def preview_augmentation(db: Session, project: Project, data: AugmentationPreviewInput) -> bytes:
    task = db.scalar(
        select(Task)
        .join(LabelingJob, Task.labeling_job_id == LabelingJob.id)
        .join(Resource, Task.resource_id == Resource.id)
        .where(
            Task.project_id == project.id,
            LabelingJob.status == int(JobStatus.DATASET),
            Task.done.is_(True),
            Resource.type == int(ResourceType.IMAGE),
        )
        .options(joinedload(Task.resource))
        .order_by(Task.id)
    )
    if task is None:
        raise ValueError("No hay imágenes etiquetadas en estado dataset para previsualizar")
    image, _ = storage.download_image(task.resource.prefix)
    with Image.open(BytesIO(image)) as source:
        converted = source.convert("RGB")
    if data.original:
        return exporters.encode_jpeg(converted)
    augmented, _, _, _ = exporters.augment_image(converted, task.data, [step.model_dump() for step in data.augmentations], data.seed)
    return augmented


def create_version(db: Session, project: Project, user: User, data: VersionInput) -> DatasetVersion:
    """Congela anotaciones y splits y deja la versión en cola; sus imágenes las copia el worker (application/versions.py)."""
    tasks = list(
        db.scalars(
            select(Task)
            .join(LabelingJob, Task.labeling_job_id == LabelingJob.id)
            .where(Task.project_id == project.id, LabelingJob.status == int(JobStatus.DATASET), Task.done.is_(True))
            .options(joinedload(Task.resource))
            .order_by(Task.id)
        ).unique()
    )
    if not tasks:
        raise ValueError("No hay imágenes etiquetadas en estado dataset para versionar")
    project_type = ProjectType(project.project_type)
    preprocessing = data.preprocessing.model_dump()
    validate_image_steps(project_type, preprocessing["image"])
    classes, class_mapping = resolve_classes(project_type, project.project_metadata.get("classes", []), preprocessing["classes"])
    data_by_task = {task.id: map_classes(dict(task.data), class_mapping) for task in tasks}
    if project_type == ProjectType.CLASSIFICATION and class_mapping:
        # Sin su clase, una imagen de clasificación no aporta nada; en el resto queda como imagen sin objetos.
        tasks = [task for task in tasks if data_by_task[task.id]["annotations"]]
        if not tasks:
            raise ValueError("Ninguna imagen conserva su clase tras el preprocesado")
    if data.keep_splits:
        splits = {task.id: task.split or "train" for task in tasks}
    else:
        splits = planned_splits(tasks, data.split_proportions)
    number = (db.scalar(select(func.max(DatasetVersion.number)).where(DatasetVersion.project_id == project.id)) or 0) + 1
    # Sufijo único: el número se reutiliza al borrar la última versión y podría haber un borrado pendiente de su prefijo.
    prefix = f"exports/{project.id}/versions/v{number}-{uuid4().hex[:8]}/"
    version = DatasetVersion(
        number=number,
        name=data.name or f"v{number}",
        project_id=project.id,
        export_format="raw",
        compression="zip",
        token=str(uuid4()),
        token_expires_at=datetime.now(timezone.utc) + timedelta(days=7),
        key=f"{prefix}raw/annotations.json",
        config={
            "project_name": project.name,
            "classes": classes,
            "augmentations": [step.model_dump() for step in data.augmentations],
            "augmentation_copies": data.augmentation_copies,
            "preprocessing": {key: value for key, value in preprocessing.items() if value},
        },
        status="queued",
        created_by=user.id,
        items=[VersionItem(task_id=task.id, split=splits[task.id], data=data_by_task[task.id]) for task in tasks],
    )
    db.add(version)
    db.commit()
    return version


def save_annotations(db: Session, task: Task, data: AnnotationsInput) -> None:
    task.data = validated_task_data(task.job.project, data, task.data)
    task.done = data.done
    db.commit()


def validated_task_data(project: Project, data: AnnotationsInput, previous: dict | None = None) -> dict:
    """Valida las anotaciones según el tipo de proyecto; `previous` es lo que ya tenía guardado la imagen."""
    project_type = ProjectType(project.project_type)
    classes = {item["id"]: item for item in project.project_metadata.get("classes", [])}
    if any(annotation.class_id not in classes for annotation in data.annotations):
        raise ValueError("La clase no pertenece al proyecto")
    allowed_types = {
        ProjectType.BOUNDING_BOXES: {"box", "polygon", "mask"},
        ProjectType.CLASSIFICATION: {"classification"},
        ProjectType.KEYPOINTS: {"keypoints"},
        ProjectType.IMAGE_CAPTIONING: set(),
        ProjectType.INSTANCE_SEGMENTATION: {"polygon", "mask"},
        ProjectType.SEMANTIC_SEGMENTATION: {"polygon", "mask"},
        ProjectType.MULTILABEL_CLASSIFICATION: {"classification"},
        ProjectType.VISUAL_QA: set(),
    }[project_type]
    if any(annotation.type not in allowed_types for annotation in data.annotations):
        raise ValueError("El tipo de anotación no corresponde al proyecto")
    if project_type == ProjectType.CLASSIFICATION:
        if len(data.annotations) > 1 or (data.done and len(data.annotations) != 1):
            raise ValueError("Selecciona una clase para clasificar la imagen")
    if project_type == ProjectType.MULTILABEL_CLASSIFICATION and len({annotation.class_id for annotation in data.annotations}) != len(data.annotations):
        raise ValueError("Una imagen no puede tener la misma clase dos veces")
    if project_type == ProjectType.KEYPOINTS:
        for annotation in data.annotations:
            expected = len(classes[annotation.class_id].get("keypoints", []))
            if len(annotation.keypoints or []) != expected:
                raise ValueError(f"Completa los {expected} keypoints antes de guardar")
    caption = (data.caption or "").strip()
    if project_type == ProjectType.IMAGE_CAPTIONING:
        if data.done and not caption:
            raise ValueError("Escribe una descripción antes de guardar")
    elif data.caption is not None:
        raise ValueError("Este tipo de proyecto no admite captions")
    questions = {question["text"].lower(): question for question in project_questions(project)}
    saved = {pair["question"].lower(): pair["answer"] for pair in (previous or {}).get("qa", [])}
    pairs = [
        {
            "id": pair.id,
            "question": pair.question,
            "answer": normalize_answer(questions.get(pair.question.lower()), pair.answer, saved.get(pair.question.lower(), "")),
        }
        for pair in data.qa or []
    ]
    if project_type == ProjectType.VISUAL_QA:
        if data.done and (not pairs or any(not pair["question"] or not pair["answer"] for pair in pairs)):
            raise ValueError("Completa todas las preguntas y respuestas antes de terminar la imagen")
    elif data.qa is not None:
        raise ValueError("Este tipo de proyecto no admite preguntas y respuestas")
    task_data = {
        "annotations": [
            annotation.model_dump(exclude_none=True, exclude=None if annotation.source else {"model_id", "confidence"}) for annotation in data.annotations
        ]
    }
    if project_type == ProjectType.IMAGE_CAPTIONING:
        task_data["caption"] = caption
    if project_type == ProjectType.VISUAL_QA:
        task_data["qa"] = pairs
    return task_data


def project_dict(db: Session, project: Project, *, include_class_counts: bool = True) -> dict:
    class_counts: dict[int, int] = {}
    if include_class_counts:
        # Se cuenta en PostgreSQL para no traer las anotaciones de todo el proyecto.
        items = func.jsonb_path_query(Task.data, cast("$.annotations[*]", JSONPATH), type_=JSONB)
        annotations = items.table_valued(column("value", JSONB), name="annotation").render_derived()
        class_id = annotations.c.value["class_id"].as_integer()
        class_counts = dict(
            db.execute(select(class_id, func.count()).select_from(Task).join(annotations, true()).where(Task.project_id == project.id).group_by(class_id))
            .tuples()
            .all()
        )
    image_count, annotated_count = db.execute(
        select(func.count(Task.id), func.count(Task.id).filter(Task.done.is_(True))).where(Task.project_id == project.id)
    ).one()
    thumbnail_task_id = db.scalar(select(Task.id).where(Task.project_id == project.id).order_by(Task.resource_id).limit(1))
    return {
        "id": project.id,
        "name": project.name,
        "project_type": PROJECT_TYPE_NAMES[ProjectType(project.project_type)],
        "project_type_id": project.project_type,
        "classes": project.project_metadata.get("classes", []),
        "questions": project_questions(project),
        "class_counts": class_counts,
        "image_count": image_count,
        "annotated_count": annotated_count,
        "thumbnail_task_id": thumbnail_task_id,
    }


def job_dicts(db: Session, jobs: list[LabelingJob]) -> list[dict]:
    """Resumen de varios jobs con una sola consulta de conteos y otra de personas asignadas."""
    counts = {
        job_id: values
        for job_id, *values in db.execute(
            select(Task.labeling_job_id, func.count(Task.id), func.count(Task.id).filter(Task.done.is_(True)), func.count(Task.split))
            .where(Task.labeling_job_id.in_([job.id for job in jobs]))
            .group_by(Task.labeling_job_id)
        )
    }
    names = dict(db.execute(select(User.id, User.name).where(User.id.in_({job.assigned_id for job in jobs if job.assigned_id}))).tuples().all())
    result = []
    for job in jobs:
        image_count, annotated_count, split_count = counts.get(job.id, (0, 0, 0))
        result.append(
            {
                "id": job.id,
                "tag": job.tag,
                "status": JOB_STATUS_NAMES[JobStatus(job.status)],
                "status_id": job.status,
                "assigned_id": job.assigned_id,
                "assigned_name": names.get(job.assigned_id),
                "image_count": image_count,
                "annotated_count": annotated_count,
                "has_splits": split_count > 0,
            }
        )
    return result


def job_dict(db: Session, job: LabelingJob) -> dict:
    return job_dicts(db, [job])[0]


def version_dicts(db: Session, versions: list[DatasetVersion]) -> list[dict]:
    """Resumen de varias versiones con una sola consulta de conteos, sin leer sus ítems."""
    splits = {version.id: {"train": 0, "valid": 0, "test": 0} for version in versions}
    file_splits = {version.id: {"train": 0, "valid": 0, "test": 0} for version in versions}
    configs = {version.id: version.config for version in versions}
    for version_id, split, count, videos in db.execute(
        select(VersionItem.version_id, VersionItem.split, func.count(), func.count().filter(Resource.type == int(ResourceType.VIDEO)))
        .outerjoin(Task, VersionItem.task_id == Task.id)
        .outerjoin(Resource, Task.resource_id == Resource.id)
        .where(VersionItem.version_id.in_(splits))
        .group_by(VersionItem.version_id, VersionItem.split)
    ):
        splits[version_id][split] = count
        # ponytail: se deduce de la configuración, sin restar las omitidas; un video cuya task se borró cuenta como imagen.
        file_splits[version_id][split] = exporters.generated_count(configs[version_id], split, count - videos, videos)
    return [
        {
            "id": version.id,
            "number": version.number,
            "name": version.name,
            "status": version.status,
            "processed": version.processed,
            "message": version.message,
            "error": version.error,
            "export_format": version.export_format,
            "download_formats": exporters.available_formats(version.project.project_type) if exporters.is_raw_version(version.key) else [version.export_format],
            "compression": version.compression,
            "created_at": version.created_at.isoformat(),
            "created_by": version.creator.name,
            "image_count": sum(splits[version.id].values()),
            "splits": splits[version.id],
            "file_count": sum(file_splits[version.id].values()),
            "file_splits": file_splits[version.id],
        }
        for version in versions
    ]


def version_dict(db: Session, version: DatasetVersion) -> dict:
    return version_dicts(db, [version])[0]


def task_dict(task: Task) -> dict:
    return {
        "id": task.id,
        "name": task.resource.name,
        "done": task.done,
        "split": task.split,
        "tags": task.resource.tags,
        "annotations": task.data.get("annotations", []),
        "caption": task.data.get("caption", ""),
        "qa": task.data.get("qa", []),
        "resource_type": RESOURCE_TYPE_NAMES[ResourceType(task.resource.type)],
        "image_url": f"/api/tasks/{task.id}/image",
    }
