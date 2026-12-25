import logging
from collections import Counter
from io import BytesIO
from pathlib import PurePosixPath
from typing import BinaryIO
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup
from cvlabeler.application.service import (
    CLASS_COLORS,
    image_size,
    normalize_keypoint_colors,
    normalize_keypoints,
    normalize_skeleton,
    normalize_skeleton_positions,
    sanitize_image,
    transfer_class,
    validated_task_data,
)
from cvlabeler.domain import JobStatus, ProjectType, ResourceType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import LabelingJob, Project, Resource, Task, User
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
    return image.done if image.done is not None else bool(image.annotations or (image.caption or "").strip())


def plan_labels(project: Project, data: LabelsInput) -> tuple[list[dict], list[dict]]:
    """Resuelve las clases por nombre y valida las anotaciones; devuelve las clases finales y el `Task.data` de cada imagen."""
    project_type = ProjectType(project.project_type)
    if project_type == ProjectType.IMAGE_CAPTIONING and (data.classes or any(image.annotations for image in data.images)):
        raise ValueError("Los proyectos de image captioning no usan clases ni anotaciones")
    classes = [dict(item) for item in project.project_metadata.get("classes", [])]
    class_ids = {item["name"].strip().lower(): item["id"] for item in classes}
    definitions = {item.name.lower(): item for item in data.classes}
    names = [item.name for item in data.classes]
    names.extend(annotation.class_name for image in data.images for annotation in image.annotations)
    for name in dict.fromkeys(names):
        if name.lower() not in class_ids:
            class_ids[name.lower()] = transfer_class(classes, new_class(name, definitions.get(name.lower()), len(classes), project_type), project_type)
    target = Project(project_type=project.project_type, project_metadata={"classes": classes})
    tasks_data = []
    for image in data.images:
        annotations = [
            {**annotation.model_dump(exclude={"class_name"}, exclude_none=True), "class_id": class_ids[annotation.class_name.lower()]}
            for annotation in image.annotations
        ]
        try:
            tasks_data.append(validated_task_data(target, AnnotationsInput(annotations=annotations, caption=image.caption, done=image_done(image))))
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


def import_labels(db: Session, project: Project, user: User, data: LabelsInput, files: dict[str, BinaryIO]) -> tuple[LabelingJob, list[str]]:
    """Crea una task etiquetada por imagen en el job indicado por nombre; devuelve el job y las clases añadidas."""
    plan_labels(project, data)  # rechaza datos inválidos antes de subir nada a S3
    uploaded: list[str] = []
    sizes: list[tuple[int, int]] = []
    try:
        for image in data.images:
            try:
                content, content_type = sanitize_image(files[image.file_name])
            except ValueError as error:
                raise ValueError(f"{image.file_name}: {error}") from error
            key = storage.image_key(project.workspace_id, image.file_name)
            uploaded.append(key)
            sizes.append(image_size(content))
            storage.upload_image(key, BytesIO(content), content_type)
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
        for image, key, (width, height), task_data in zip(data.images, uploaded, sizes, tasks_data, strict=True):
            resource = Resource(
                name=PurePosixPath(image.file_name).name[:255],
                workspace_id=locked.workspace_id,
                prefix=key,
                type=int(ResourceType.IMAGE),
                width=width,
                height=height,
            )
            db.add(resource)
            db.flush()
            db.add(
                Task(
                    id=str(uuid4()),
                    resource_id=resource.id,
                    labeling_job_id=job.id,
                    project_id=locked.id,
                    data=task_data,
                    done=image_done(image),
                    split=image.split,
                )
            )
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
    return job, added
