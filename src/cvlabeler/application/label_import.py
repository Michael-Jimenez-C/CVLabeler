import logging
from collections import Counter
from typing import BinaryIO

from sqlalchemy import select
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup
from cvlabeler.application.service import (
    CLASS_COLORS,
    add_task,
    normalize_keypoint_colors,
    normalize_keypoints,
    normalize_skeleton,
    normalize_skeleton_positions,
    sanitize_image,
    store_image,
    transfer_class,
    validated_task_data,
)
from cvlabeler.domain import CLASSLESS_PROJECT_TYPES, JobStatus, ProjectType
from cvlabeler.infrastructure.database import LabelingJob, Project, Resource, User
from cvlabeler.presentation.schemas import AnnotationsInput, LabelClassInput, LabelImageInput, LabelsInput

MAX_LABELS_BYTES = 50 * 1024 * 1024
DEFAULT_JOB_NAME = "Importación"

logger = logging.getLogger(__name__)


def new_class(name: str, definition: LabelClassInput | None, position: int, project_type: ProjectType) -> dict:
    klass = {"name": name, "color": (definition and definition.color) or CLASS_COLORS[position % len(CLASS_COLORS)]}
    if project_type == ProjectType.KEYPOINTS:
        if definition is None or not definition.keypoints:
            raise ValueError(f"La clase «{name}» no existe en el proyecto: define sus keypoints en `classes`")
        keypoints = normalize_keypoints(definition.keypoints)
        klass["keypoints"] = keypoints
        klass["skeleton"] = normalize_skeleton(definition.skeleton, len(keypoints))
        klass["skeleton_positions"] = normalize_skeleton_positions(definition.skeleton_positions, len(keypoints))
        klass["keypoint_colors"] = normalize_keypoint_colors(definition.keypoint_colors, len(keypoints))
    return klass


def image_done(image: LabelImageInput) -> bool:
    if image.done is not None:
        return image.done
    # Las preguntas sin responder se importan como pendientes.
    answered = bool(image.qa) and all(pair.question and pair.answer for pair in image.qa)
    return bool(image.annotations or (image.caption or "").strip() or answered)


def plan_labels(project: Project, data: LabelsInput) -> tuple[list[dict], list[dict]]:
    """Resuelve las clases por nombre y valida las anotaciones; devuelve las clases finales y el `Task.data` de cada imagen."""
    project_type = ProjectType(project.project_type)
    if project_type in CLASSLESS_PROJECT_TYPES and (data.classes or any(image.annotations for image in data.images)):
        raise ValueError("Este tipo de proyecto no usa clases ni anotaciones")
    classes = [dict(item) for item in project.project_metadata.get("classes", [])]
    class_ids = {item["name"].strip().lower(): item["id"] for item in classes}
    definitions = {item.name.lower(): item for item in data.classes}
    names = [item.name for item in data.classes]
    names.extend(annotation.class_name for image in data.images for annotation in image.annotations)
    for name in dict.fromkeys(names):
        if name.lower() not in class_ids:
            class_ids[name.lower()] = transfer_class(classes, new_class(name, definitions.get(name.lower()), len(classes), project_type), project_type)
    target = Project(project_type=project.project_type, project_metadata={**project.project_metadata, "classes": classes})
    tasks_data = []
    for image in data.images:
        annotations = [
            {**annotation.model_dump(exclude={"class_name"}, exclude_none=True), "class_id": class_ids[annotation.class_name.lower()]}
            for annotation in image.annotations
        ]
        try:
            tasks_data.append(
                validated_task_data(target, AnnotationsInput(annotations=annotations, caption=image.caption, qa=image.qa, done=image_done(image)))
            )
        except ValueError as error:
            raise ValueError(f"{image.file_name}: {error}") from error
    return classes, tasks_data


def check_files(data: LabelsInput, files: dict[str, BinaryIO], file_count: int) -> None:
    repeated = [name for name, count in Counter(image.file_name for image in data.images).items() if count > 1]
    if repeated or len(files) != file_count:
        raise ValueError("Los nombres de archivo no pueden repetirse en la misma solicitud")
    unmatched = sorted(set(files) ^ {image.file_name for image in data.images})
    if unmatched:
        raise ValueError(f"Cada imagen debe tener un archivo y una entrada en `labels`; sin pareja: {', '.join(unmatched[:5])}")


def import_labels(db: Session, project: Project, user: User, data: LabelsInput, files: dict[str, BinaryIO]) -> tuple[LabelingJob, list[str], int]:
    """Crea una task etiquetada por imagen en el job indicado por nombre;
    devuelve el job, las clases añadidas y las imágenes omitidas por estar ya en el proyecto."""
    plan_labels(project, data)  # rechaza datos inválidos antes de subir nada a S3
    uploaded: list[str] = []
    resources: list[Resource] = []
    try:
        for image in data.images:
            try:
                content, content_type = sanitize_image(files[image.file_name])
            except ValueError as error:
                raise ValueError(f"{image.file_name}: {error}") from error
            resources.append(store_image(db, project, image.file_name, content, content_type, uploaded))
        # El bloqueo evita que lotes simultáneos dupliquen clases o el job; se replanifica con las clases vigentes.
        locked = db.scalar(select(Project).where(Project.id == project.id).with_for_update().execution_options(populate_existing=True))
        if locked is None:
            raise ValueError("El proyecto ya no existe")
        previous = {item["id"] for item in locked.project_metadata.get("classes", [])}
        classes, tasks_data = plan_labels(locked, data)
        tag = data.job or DEFAULT_JOB_NAME
        job = db.scalar(
            select(LabelingJob)
            .where(LabelingJob.project_id == locked.id, LabelingJob.tag == tag, LabelingJob.status.in_([int(JobStatus.UNASSIGNED), int(JobStatus.IN_PROGRESS)]))
            .order_by(LabelingJob.id)
            .limit(1)
        )
        if job is None:
            job = LabelingJob(tag=tag, project_id=locked.id)
            db.add(job)
        job.status = int(JobStatus.IN_PROGRESS)
        job.assigned_id = job.assigned_id or user.id
        db.flush()
        skipped = 0
        for image, resource, task_data in zip(data.images, resources, tasks_data, strict=True):
            if add_task(db, job, resource, task_data, image_done(image), image.split) is None:
                skipped += 1
        added = [item["name"] for item in classes if item["id"] not in previous]
        if added:
            locked.project_metadata = {**locked.project_metadata, "classes": classes}
        db.commit()
    except BaseException:
        try:
            cleanup.rollback_and_delete(db, uploaded)
        except Exception:
            logger.exception("No se pudieron borrar las imágenes S3 de una importación fallida")
        raise
    db.expire(job, ["tasks"])
    return job, added, skipped
