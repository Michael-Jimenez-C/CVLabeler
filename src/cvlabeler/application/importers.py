"""Importación de proyectos desde Roboflow (workspaces propios y Roboflow Universe).

Las API keys se guardan cifradas por workspace de CVLabeler (una por workspace de Roboflow). Cada
importación queda en `import_jobs` y la procesa el worker de background, en uno de dos modos:

- `version`: pide el export de la versión elegida, lo descarga a un archivo temporal y sube sus
  imágenes a un único job nuevo del proyecto destino.
- `clone`: recorre los jobs, batches y dataset del proyecto por la API (ver `roboflow_clone.py`) y
  recrea esa distribución en jobs de CVLabeler con las imágenes originales.
"""

import json
import logging
import posixpath
import re
import tempfile
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from itertools import batched
from math import ceil
from pathlib import Path
from typing import TypeVar
from urllib.parse import urlparse
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup
from cvlabeler.application.service import (
    CLASS_COLORS,
    add_task,
    image_hash,
    lock_digests,
    normalize_keypoints,
    normalize_skeleton,
    sanitize_image,
    store_image,
    transfer_class,
    validated_task_data,
)
from cvlabeler.domain import PROJECT_TYPE_NAMES, ROBOFLOW_PROJECT_TYPES, JobStatus, ProjectType
from cvlabeler.infrastructure import roboflow, secrets, storage
from cvlabeler.infrastructure.database import ImportJob, IntegrationCredential, LabelingJob, Project, User
from cvlabeler.presentation.schemas import AnnotationInput, AnnotationsInput

logger = logging.getLogger(__name__)

T = TypeVar("T")

CREDENTIAL_PURPOSE = "integration_credentials.api_key"
MAX_EXPORT_BYTES = 10 * 1024**3
EXPORT_POLL_SECONDS = 5
EXPORT_WAIT = timedelta(minutes=30)
STALE_AFTER = timedelta(minutes=30)
HEARTBEAT_SECONDS = 30
COMMIT_EVERY = 25
MAX_POLYGON_POINTS = 1000
SPLITS = {"train", "valid", "test"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
SOURCE_LABELS = {"roboflow": "Roboflow", "roboflow_universe": "Roboflow Universe"}


class ImportFailure(Exception):
    pass


class ImportInterrupted(Exception):
    pass


# --- Conexiones ---------------------------------------------------------------------------------


def credential_dict(credential: IntegrationCredential) -> dict:
    return {
        "id": credential.id,
        "provider": credential.provider,
        "workspace": credential.external_workspace,
        "name": credential.name,
        "created_at": credential.created_at.isoformat(),
    }


def credential_key(credential: IntegrationCredential) -> str:
    try:
        return secrets.decrypt_secret(credential.api_key, CREDENTIAL_PURPOSE) or ""
    except secrets.SecretDecryptionError as error:
        raise ImportFailure(str(error).replace("La API key", "La API key de Roboflow")) from error


def connect_roboflow(db: Session, workspace_id: str, user: User, api_key: str) -> IntegrationCredential:
    """Comprueba la key contra Roboflow y la guarda cifrada; si ese workspace ya estaba conectado, reemplaza su key."""
    api_key = api_key.strip()
    if not api_key or any(character.isspace() for character in api_key):
        raise ValueError("Pega la API key de Roboflow sin espacios")
    encrypted = secrets.encrypt_secret(api_key, CREDENTIAL_PURPOSE)
    slug = roboflow.key_workspace(api_key)
    detail = roboflow.get_workspace(api_key, slug)
    name = str(detail.get("name") or slug).strip()[:100] or slug
    credential = db.scalar(
        select(IntegrationCredential).where(
            IntegrationCredential.workspace_id == workspace_id,
            IntegrationCredential.provider == "roboflow",
            IntegrationCredential.external_workspace == slug[:100],
        )
    )
    if credential is None:
        credential = IntegrationCredential(workspace_id=workspace_id, provider="roboflow", external_workspace=slug[:100], created_by=user.id)
        db.add(credential)
    credential.name = name
    credential.api_key = encrypted
    db.commit()
    return credential


def project_summary(entry: dict, workspace: str | None = None) -> dict:
    raw_id = str(entry.get("id") or "")
    slug = raw_id.split("/")[-1]
    roboflow_type = str(entry.get("type") or "")
    mapping = ROBOFLOW_PROJECT_TYPES.get(roboflow_type)
    reason = None
    if entry.get("multilabel") or "multi" in roboflow_type:
        mapping = None
        reason = "La clasificación multietiqueta no tiene equivalente en CVLabeler"
    elif mapping is None:
        reason = f"Los proyectos de tipo «{roboflow_type or 'desconocido'}» no se pueden importar en CVLabeler"
    classes = entry.get("classes")
    return {
        "id": slug,
        "workspace": raw_id.split("/")[0] if "/" in raw_id else workspace,
        "name": str(entry.get("name") or slug),
        "type": roboflow_type,
        "project_type_id": int(mapping[0]) if mapping else None,
        "project_type": PROJECT_TYPE_NAMES[mapping[0]] if mapping else None,
        "supported": mapping is not None,
        "unsupported_reason": reason,
        "images": int(entry.get("images") or 0),
        "versions": int(entry.get("versions") or 0) if not isinstance(entry.get("versions"), list) else len(entry["versions"]),
        "classes": len(classes) if isinstance(classes, dict) else 0,
        "public": bool(entry.get("public")),
    }


def list_projects(credential: IntegrationCredential) -> list[dict]:
    detail = roboflow.get_workspace(credential_key(credential), credential.external_workspace)
    projects = [project_summary(entry, credential.external_workspace) for entry in detail.get("projects") or [] if isinstance(entry, dict)]
    return sorted(projects, key=lambda item: item["name"].lower())


def version_summary(entry: dict) -> dict | None:
    number = str(entry.get("id") or "").split("/")[-1]
    if not number.isdigit():
        return None
    return {
        "number": int(number),
        "name": str(entry.get("name") or ""),
        "images": int(entry.get("images") or 0),
        "splits": entry.get("splits") if isinstance(entry.get("splits"), dict) else {},
        "created": entry.get("created") if isinstance(entry.get("created"), (int, float)) else None,
        "generating": bool(entry.get("generating")),
    }


def project_detail(api_key: str, workspace: str, project: str) -> dict:
    if not roboflow.valid_slug(workspace) or not roboflow.valid_slug(project):
        raise ValueError("El workspace o el proyecto de Roboflow no son válidos")
    data = roboflow.get_project(api_key, workspace, project)
    entry = data.get("project")
    if not isinstance(entry, dict):
        raise roboflow.RoboflowError("Roboflow no devolvió el proyecto", 404)
    versions = [summary for summary in (version_summary(item) for item in data.get("versions") or [] if isinstance(item, dict)) if summary]
    return {"project": project_summary(entry, workspace), "versions": sorted(versions, key=lambda item: -item["number"])}


UNIVERSE_SECTIONS = {"dataset", "model", "browse", "images", "health", "deploy"}


def parse_universe_reference(reference: str) -> tuple[str, str, int | None]:
    """Acepta una URL de Roboflow Universe (`https://universe.roboflow.com/ws/proyecto[/dataset/3]`) o `ws/proyecto[/3]`."""
    text = reference.strip()
    if re.match(r"^[a-z]+://", text, re.IGNORECASE) or text.lower().startswith(("universe.roboflow.com", "app.roboflow.com")):
        parsed = urlparse(text if "://" in text else f"https://{text}")
        host = (parsed.hostname or "").lower()
        if host != "roboflow.com" and not host.endswith(".roboflow.com"):
            raise ValueError("La URL debe ser de Roboflow Universe (universe.roboflow.com)")
        text = parsed.path
    parts = [part for part in text.split("/") if part]
    if len(parts) < 2 or not roboflow.valid_slug(parts[0]) or not roboflow.valid_slug(parts[1]):
        raise ValueError("Indica el proyecto como URL de Roboflow Universe o como workspace/proyecto")
    version = None
    if len(parts) >= 3 and parts[2].isdigit():
        version = int(parts[2])
    elif len(parts) >= 4 and parts[2].lower() in UNIVERSE_SECTIONS and parts[3].isdigit():
        version = int(parts[3])
    return parts[0], parts[1], version


# --- Solicitudes de importación ----------------------------------------------------------------


def create_import(
    db: Session,
    user: User,
    workspace_id: str,
    credential: IntegrationCredential,
    source: str,
    mode: str,
    workspace: str,
    project_slug: str,
    version: int | None,
    target: Project | None,
    project_name: str | None,
) -> ImportJob:
    if source == "roboflow" and workspace != credential.external_workspace:
        raise ValueError("El proyecto no pertenece al workspace de Roboflow de esa conexión")
    detail = project_detail(credential_key(credential), workspace, project_slug)
    summary = detail["project"]
    if not summary["supported"]:
        raise ValueError(summary["unsupported_reason"])
    selected = next((item for item in detail["versions"] if item["number"] == version), None)
    if mode == "version" and selected is None:
        raise ValueError("La versión no existe en ese proyecto de Roboflow; genera una versión en Roboflow o clona el proyecto")
    project_type, export_format = ROBOFLOW_PROJECT_TYPES[summary["type"]]
    if target is not None:
        if target.project_type != int(project_type):
            raise ValueError(f"El proyecto destino debe ser de tipo {PROJECT_TYPE_NAMES[project_type]}, como el de Roboflow")
        name = target.name
    else:
        name = (project_name or summary["name"]).strip()[:100]
        if not name:
            raise ValueError("Indica el nombre del proyecto nuevo")
    job = ImportJob(
        id=str(uuid4()),
        workspace_id=workspace_id,
        source=source,
        credential_id=credential.id,
        external={
            "mode": mode,
            "workspace": workspace,
            "project": project_slug,
            "version": version,
            "name": summary["name"],
            "version_name": selected["name"] if selected else None,
            "type": summary["type"],
            "format": export_format,
            "project_type": int(project_type),
        },
        project_name=name,
        target_project_id=target.id if target else None,
        status="queued",
        total=selected["images"] if selected else summary["images"],
        created_by=user.id,
    )
    db.add(job)
    db.commit()
    return job


def import_dict(job: ImportJob) -> dict:
    external = job.external or {}
    return {
        "id": job.id,
        "source": job.source,
        "mode": external.get("mode", "version"),
        "status": job.status,
        "workspace": external.get("workspace"),
        "project": external.get("project"),
        "version": external.get("version"),
        "external_name": external.get("name"),
        "project_type": PROJECT_TYPE_NAMES.get(ProjectType(external["project_type"])) if external.get("project_type") else None,
        "project_name": job.project_name,
        "target_project_id": job.target_project_id,
        "labeling_job_id": job.labeling_job_id,
        "total": job.total,
        "processed": job.processed,
        "skipped": job.skipped,
        "message": job.message,
        "error": job.error,
        "created_at": job.created_at.isoformat(),
    }


# --- Conversión de exports ----------------------------------------------------------------------


@dataclass
class ParsedImage:
    member: str
    name: str
    split: str | None
    annotations: list[dict]
    done: bool = True
    placement: object = None  # solo `clone`: posición de la imagen en el tablero de Roboflow


@dataclass
class ParsedDataset:
    classes: list[dict] = field(default_factory=list)
    images: list[ParsedImage] = field(default_factory=list)
    unlabeled_keypoints: int = 0
    rectangles: int = 0
    dropped_annotations: int = 0
    missing_files: int = 0
    notes: list[str] = field(default_factory=list)


def split_of(path: str) -> str | None:
    for part in reversed(path.split("/")):
        if part.lower() in SPLITS:
            return part.lower()
    return None


def fit(start: float, size: float) -> tuple[float, float]:
    """Recorta un intervalo normalizado a [0, 1] garantizando start + size <= 1 en coma flotante."""
    start = min(max(start, 0.0), 1.0)
    size = min(max(size, 0.0), 1.0 - start)
    while size > 0 and start + size > 1:
        size -= 1e-9
    return start, size


def class_index(dataset: ParsedDataset, index_by_name: dict[str, int], category: dict, project_type: ProjectType, keypoint_count: int) -> int:
    name = str(category.get("name") or "").strip()[:50]
    key = name.lower()
    if key in index_by_name:
        return index_by_name[key]
    entry: dict = {"name": name, "color": CLASS_COLORS[len(dataset.classes) % len(CLASS_COLORS)]}
    if project_type == ProjectType.KEYPOINTS:
        names = [str(item).strip()[:50] for item in category.get("keypoints") or []]
        if len(names) != keypoint_count or len({item.lower() for item in names}) != len(names) or not all(names):
            names = [str(index) for index in range(1, keypoint_count + 1)]
        entry["keypoints"] = normalize_keypoints(names)
        try:
            entry["skeleton"] = normalize_skeleton(category.get("skeleton") or None, len(names))
        except ValueError:
            entry["skeleton"] = normalize_skeleton(None, len(names))
    index_by_name[key] = len(dataset.classes)
    dataset.classes.append(entry)
    return index_by_name[key]


def coco_box(annotation: dict, width: float, height: float) -> tuple[float, float, float, float] | None:
    bbox = annotation.get("bbox")
    if not isinstance(bbox, list) or len(bbox) != 4 or width <= 0 or height <= 0:
        return None
    try:
        x, w = fit(float(bbox[0]) / width, float(bbox[2]) / width)
        y, h = fit(float(bbox[1]) / height, float(bbox[3]) / height)
    except (TypeError, ValueError):
        return None
    return (x, y, w, h) if w > 0 and h > 0 else None


def box_polygon(box: dict) -> dict:
    """Los proyectos de segmentación no admiten cajas: la convierte en un polígono rectangular."""
    left, top, right, bottom = box["x"], box["y"], min(box["x"] + box["width"], 1.0), min(box["y"] + box["height"], 1.0)
    return {"type": "polygon", "points": [{"x": x, "y": y} for x, y in ((left, top), (right, top), (right, bottom), (left, bottom))]}


def coco_polygons(annotation: dict, width: float, height: float) -> list[list[dict]]:
    segmentation = annotation.get("segmentation")
    if not isinstance(segmentation, list) or width <= 0 or height <= 0:
        return []
    polygons = []
    for coordinates in segmentation:
        if not isinstance(coordinates, list) or len(coordinates) < 6:
            continue
        try:
            points = [
                {"x": min(max(float(coordinates[index]) / width, 0.0), 1.0), "y": min(max(float(coordinates[index + 1]) / height, 0.0), 1.0)}
                for index in range(0, len(coordinates) - 1, 2)
            ]
        except (TypeError, ValueError):
            continue
        if len(points) > MAX_POLYGON_POINTS:
            step = ceil(len(points) / MAX_POLYGON_POINTS)
            points = points[::step]
        if len(points) >= 3:
            polygons.append(points)
    return polygons


def coco_keypoints(annotation: dict, box: tuple[float, float, float, float], width: float, height: float, count: int) -> tuple[list[dict], int]:
    x, y, w, h = box
    values = annotation.get("keypoints") if isinstance(annotation.get("keypoints"), list) else []
    points = []
    unlabeled = 0
    for index in range(count):
        triple = values[index * 3 : index * 3 + 3]
        try:
            px, py, visibility = float(triple[0]) / width, float(triple[1]) / height, float(triple[2])
        except (IndexError, TypeError, ValueError):
            px, py, visibility = 0.0, 0.0, 0.0
        if visibility <= 0:
            # CVLabeler exige todos los puntos de la plantilla: los no etiquetados quedan en el centro de la caja.
            unlabeled += 1
            px, py = x + w / 2, y + h / 2
        points.append({"x": min(max(px, x), x + w), "y": min(max(py, y), y + h)})
    return points, unlabeled


def parse_coco(archive: ZipFile, project_type: ProjectType, use_polygons: bool) -> ParsedDataset:
    members = set(archive.namelist())
    files = sorted(name for name in members if name.endswith(".json") and posixpath.basename(name).startswith("_annotations"))
    if not files:
        raise ImportFailure("El export de Roboflow no contiene anotaciones COCO")
    dataset = ParsedDataset()
    index_by_name: dict[str, int] = {}
    for file_name in files:
        folder = posixpath.dirname(file_name)
        try:
            document = json.loads(archive.read(file_name))
        except ValueError as error:
            raise ImportFailure(f"No se pudo leer {file_name} del export") from error
        categories = [item for item in document.get("categories") or [] if isinstance(item, dict) and str(item.get("name") or "").strip()]
        annotations = [item for item in document.get("annotations") or [] if isinstance(item, dict)]
        used = {item.get("category_id") for item in annotations}
        parents = {str(item.get("supercategory") or "").strip() for item in categories}
        keypoint_counts: dict = defaultdict(int)
        for item in annotations:
            if isinstance(item.get("keypoints"), list):
                keypoint_counts[item.get("category_id")] = max(keypoint_counts[item.get("category_id")], len(item["keypoints"]) // 3)
        categories_by_id = {}
        for category in sorted(categories, key=lambda item: item.get("id") if isinstance(item.get("id"), int) else 0):
            # Roboflow añade una categoría raíz (el grupo de anotación) que solo agrupa a las demás.
            if category.get("id") not in used and str(category["name"]).strip() in parents:
                continue
            count = len(category.get("keypoints") or []) or keypoint_counts[category.get("id")]
            if project_type == ProjectType.KEYPOINTS and not count:
                continue
            categories_by_id[category.get("id")] = class_index(dataset, index_by_name, category, project_type, count)
        by_image = defaultdict(list)
        for item in annotations:
            by_image[item.get("image_id")].append(item)
        split = split_of(folder)
        for image in document.get("images") or []:
            if not isinstance(image, dict) or not image.get("file_name"):
                continue
            member = posixpath.normpath(posixpath.join(folder, str(image["file_name"])))
            if member not in members:
                dataset.missing_files += 1
                continue
            width, height = float(image.get("width") or 0), float(image.get("height") or 0)
            converted = []
            for item in by_image[image.get("id")]:
                index = categories_by_id.get(item.get("category_id"))
                if index is None:
                    dataset.dropped_annotations += 1
                    continue
                box = coco_box(item, width, height)
                if use_polygons:
                    polygons = coco_polygons(item, width, height)
                    if len(polygons) > 1 and project_type == ProjectType.INSTANCE_SEGMENTATION:
                        # Las partes de un mismo objeto quedan en una sola máscara.
                        converted.append({"class_index": index, "type": "mask", "rings": polygons})
                        continue
                    if polygons:
                        converted.extend({"class_index": index, "type": "polygon", "points": points} for points in polygons)
                        continue
                if box is None:
                    dataset.dropped_annotations += 1
                    continue
                x, y, w, h = box
                shape = {"class_index": index, "type": "box", "x": x, "y": y, "width": w, "height": h}
                if project_type == ProjectType.KEYPOINTS:
                    points, unlabeled = coco_keypoints(item, box, width, height, len(dataset.classes[index]["keypoints"]))
                    dataset.unlabeled_keypoints += unlabeled
                    shape = {**shape, "type": "keypoints", "keypoints": points}
                elif project_type == ProjectType.INSTANCE_SEGMENTATION:
                    dataset.rectangles += 1
                    shape = {"class_index": index, **box_polygon(shape)}
                converted.append(shape)
            dataset.images.append(ParsedImage(member, posixpath.basename(member), split, converted))
    return dataset


def parse_folder(archive: ZipFile) -> ParsedDataset:
    """Export `folder` de clasificación: `{split}/{clase}/{imagen}`."""
    dataset = ParsedDataset()
    index_by_name: dict[str, int] = {}
    for member in sorted(archive.namelist()):
        parts = member.split("/")
        if member.endswith("/") or len(parts) < 2 or Path(parts[-1]).suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        class_name = parts[-2].strip()
        if not class_name or class_name.lower() in SPLITS:
            continue
        index = class_index(dataset, index_by_name, {"name": class_name}, ProjectType.CLASSIFICATION, 0)
        dataset.images.append(ParsedImage(member, parts[-1], split_of("/".join(parts[:-2])), [{"class_index": index, "type": "classification"}]))
    if not dataset.images:
        raise ImportFailure("El export de Roboflow no contiene imágenes clasificadas en carpetas")
    return dataset


def parse_export(archive: ZipFile, external: dict) -> ParsedDataset:
    project_type = ProjectType(external["project_type"])
    if external["format"] == "folder":
        return parse_folder(archive)
    return parse_coco(archive, project_type, use_polygons=external["format"] == "coco-segmentation")


# --- Worker -------------------------------------------------------------------------------------


def claim_next_import(db: Session) -> ImportJob | None:
    now = datetime.now(timezone.utc)
    # Una importación a medias no se repite (duplicaría imágenes): si su worker dejó de latir, falla.
    stale = db.execute(
        update(ImportJob)
        .where(ImportJob.status == "running", ImportJob.heartbeat_at < now - STALE_AFTER)
        .values(status="failed", error="El worker se detuvo durante la importación; las imágenes ya importadas se conservan")
    ).rowcount
    if stale:
        db.commit()
    candidate = db.scalar(select(ImportJob.id).where(ImportJob.status == "queued").order_by(ImportJob.created_at).limit(1).with_for_update(skip_locked=True))
    if candidate is None:
        db.rollback()
        return None
    claimed = db.execute(
        update(ImportJob).where(ImportJob.id == candidate, ImportJob.status == "queued").values(status="running", heartbeat_at=now, error=None)
    ).rowcount
    db.commit()
    return db.get(ImportJob, candidate) if claimed == 1 else None


class Progress:
    def __init__(self, db: Session, job_id: str, stop: threading.Event):
        self.db = db
        self.job_id = job_id
        self.stop = stop
        self.last = 0.0

    def check(self) -> None:
        if self.stop.is_set():
            raise ImportInterrupted()

    def beat(self) -> None:
        """Comprueba la parada y actualiza el latido. Solo antes de crear filas: hace commit de la sesión."""
        self.check()
        if time.monotonic() - self.last >= HEARTBEAT_SECONDS:
            self.db.execute(update(ImportJob).where(ImportJob.id == self.job_id).values(heartbeat_at=datetime.now(timezone.utc)))
            self.db.commit()
            self.last = time.monotonic()


def wait_for_export(api_key: str, external: dict, progress: Progress) -> str:
    deadline = time.monotonic() + EXPORT_WAIT.total_seconds()
    while True:
        ready, link, _ = roboflow.request_export(api_key, external["workspace"], external["project"], int(external["version"]), external["format"])
        if ready and link:
            return link
        if time.monotonic() > deadline:
            raise ImportFailure("Roboflow no terminó de generar el export en 30 minutos; vuelve a intentarlo más tarde")
        progress.beat()
        progress.stop.wait(EXPORT_POLL_SECONDS)


def prepare_target(db: Session, job: ImportJob, dataset: ParsedDataset) -> tuple[Project, dict[int, int]]:
    project_type = ProjectType(job.external["project_type"])
    if job.target_project_id is not None:
        # El bloqueo evita que otra importación simultánea al mismo proyecto pierda o duplique clases.
        project = db.get(Project, job.target_project_id, with_for_update=True, populate_existing=True)
        if project is None or project.workspace_id != job.workspace_id or project.project_type != int(project_type):
            raise ImportFailure("El proyecto destino ya no existe o cambió de tipo")
        classes = [dict(item) for item in project.project_metadata.get("classes", [])]
        try:
            mapping = {index: transfer_class(classes, entry, project_type) for index, entry in enumerate(dataset.classes)}
        except ValueError as error:
            raise ImportFailure(str(error)) from error
        project.project_metadata = {**project.project_metadata, "classes": classes}
        return project, mapping
    if not dataset.classes and job.external.get("mode") != "clone":
        raise ImportFailure("El export no contiene clases que importar")
    classes = [{**entry, "id": index} for index, entry in enumerate(dataset.classes)]
    project = Project(workspace_id=job.workspace_id, name=job.project_name, project_type=int(project_type), project_metadata={"classes": classes})
    db.add(project)
    db.flush()
    job.target_project_id = project.id
    return project, {index: index for index in range(len(classes))}


def task_data(project: Project, image: ParsedImage, mapping: dict[int, int]) -> tuple[dict, bool, int]:
    """Convierte las anotaciones a `Task.data` validándolas una a una; devuelve los datos, `done` y las descartadas."""
    annotations = []
    dropped = 0
    for shape in image.annotations:
        values = {key: value for key, value in shape.items() if key != "class_index"}
        try:
            annotations.append(AnnotationInput.model_validate({**values, "class_id": mapping[shape["class_index"]]}))
        except (ValidationError, KeyError):
            dropped += 1
    project_type = ProjectType(project.project_type)
    done = image.done and (bool(annotations) or project_type != ProjectType.CLASSIFICATION)
    data = validated_task_data(project, AnnotationsInput(annotations=annotations[:2000], done=done))
    return data, done, dropped


def finish(db: Session, job_id: str, status: str, *, error: str | None = None, message: str | None = None) -> None:
    db.rollback()
    job = db.get(ImportJob, job_id)
    if job is not None:
        job.status = status
        job.error = error
        if message is not None:
            job.message = message
        job.heartbeat_at = datetime.now(timezone.utc)
        db.commit()


def summary_message(dataset: ParsedDataset, skipped: int, dropped: int, repeated: int = 0) -> str | None:
    notes = []
    if skipped:
        notes.append(f"{skipped} imágenes no se pudieron leer y se omitieron")
    if repeated:
        notes.append(f"{repeated} imágenes ya estaban en el proyecto y se omitieron")
    if dataset.missing_files:
        notes.append(f"{dataset.missing_files} imágenes del export no venían en el archivo")
    if dropped:
        notes.append(f"{dropped} anotaciones no válidas se descartaron")
    if dataset.unlabeled_keypoints:
        notes.append(f"{dataset.unlabeled_keypoints} keypoints que Roboflow no entregó quedaron en el centro de su caja")
    if dataset.rectangles:
        notes.append(f"{dataset.rectangles} anotaciones sin polígono quedaron como rectángulos")
    return "; ".join(notes + dataset.notes) or None


def interruptible(contents: Iterable[T], progress: Progress) -> Iterator[T]:
    for item in contents:
        progress.check()
        yield item


def import_images(
    db: Session,
    job: ImportJob,
    project: Project,
    mapping: dict[int, int],
    dataset: ParsedDataset,
    contents: Iterable[tuple[ParsedImage, tuple[bytes, str] | None]],
    job_for: Callable[[ParsedImage, bool], LabelingJob],
    progress: Progress,
) -> None:
    """Sube las imágenes de `contents` (`None` si no se pudo leer) y crea sus tasks en el job que indique `job_for`."""
    job.total = len(dataset.images)
    job.processed = 0
    job.skipped = 0
    job.message = None
    db.commit()
    pending_keys: list[str] = []
    dropped = dataset.dropped_annotations
    repeated = 0
    with storage.UploadQueue() as uploads:
        try:
            for batch in batched(interruptible(contents, progress), COMMIT_EVERY):
                lock_digests(db, project.workspace_id, [image_hash(content[0]) for _, content in batch if content is not None])
                for image, content in batch:
                    progress.check()
                    if content is None:
                        job.skipped += 1
                        continue
                    try:
                        data, done, rejected = task_data(project, image, mapping)
                    except ValueError:
                        job.skipped += 1
                        continue
                    dropped += rejected
                    labeling_job = job_for(image, done)
                    resource = store_image(db, project, image.name, content[0], content[1], pending_keys, uploads)
                    if add_task(db, labeling_job, resource, data, done, image.split) is None:
                        repeated += 1
                        job.skipped += 1
                    else:
                        job.processed += 1
                uploads.wait()
                job.heartbeat_at = datetime.now(timezone.utc)
                db.commit()
                pending_keys = []
            job.message = summary_message(dataset, job.skipped - repeated, dropped, repeated)
            db.commit()
        finally:
            if pending_keys:
                try:
                    # Una subida en curso podría crear el objeto después de borrarlo.
                    with suppress(Exception):
                        uploads.wait()
                    cleanup.rollback_and_delete(db, pending_keys)
                except Exception:
                    logger.exception("No se pudieron borrar las imágenes S3 de un lote de importación fallido")


def archive_contents(archive: ZipFile, dataset: ParsedDataset) -> Iterator[tuple[ParsedImage, tuple[bytes, str] | None]]:
    for image in dataset.images:
        try:
            with archive.open(image.member) as stream:
                content = sanitize_image(stream)
        except (KeyError, ValueError, OSError, BadZipFile):
            content = None
        yield image, content


def import_version(db: Session, job: ImportJob, archive: ZipFile, dataset: ParsedDataset, progress: Progress) -> None:
    project, mapping = prepare_target(db, job, dataset)
    external = job.external
    source = SOURCE_LABELS.get(job.source, "Roboflow")
    labeling_job = LabelingJob(
        tag=f"{source} · {external['name']} v{external['version']}"[:100],
        project_id=project.id,
        status=int(JobStatus.IN_PROGRESS),
        assigned_id=job.created_by,
    )
    db.add(labeling_job)
    db.flush()
    job.labeling_job_id = labeling_job.id
    import_images(db, job, project, mapping, dataset, archive_contents(archive, dataset), lambda image, done: labeling_job, progress)


def process_import(db: Session, job: ImportJob, stop: threading.Event) -> None:
    job_id = job.id
    progress = Progress(db, job_id, stop)
    started = False
    try:
        credential = db.get(IntegrationCredential, job.credential_id) if job.credential_id else None
        if credential is None or credential.workspace_id != job.workspace_id:
            raise ImportFailure("La conexión de Roboflow usada para esta importación se eliminó")
        api_key = credential_key(credential)
        if job.external.get("mode") == "clone":
            from cvlabeler.application import roboflow_clone

            source = roboflow_clone.Source(api_key, job.external["workspace"], job.external["project"], job.source == "roboflow_universe", progress)
            dataset = roboflow_clone.read_project(db, job_id, source, ProjectType(job.external["project_type"]))
            started = True
            roboflow_clone.import_clone(db, db.get(ImportJob, job_id), source, dataset)
        else:
            link = wait_for_export(api_key, job.external, progress)
            with tempfile.TemporaryDirectory(prefix="cvlabeler-import-") as folder:
                path = Path(folder) / "export.zip"
                with path.open("wb") as destination:
                    roboflow.download(link, destination, MAX_EXPORT_BYTES, on_chunk=progress.beat)
                try:
                    with ZipFile(path) as archive:
                        dataset = parse_export(archive, job.external)
                        if not dataset.images:
                            raise ImportFailure("El export de Roboflow no contiene imágenes")
                        started = True
                        import_version(db, db.get(ImportJob, job_id), archive, dataset, progress)
                except BadZipFile as error:
                    raise ImportFailure("El archivo descargado de Roboflow no es un ZIP válido") from error
        finish(db, job_id, "completed")
    except ImportInterrupted:
        if started:
            finish(db, job_id, "failed", error="La importación se interrumpió al detener el worker; las imágenes ya importadas se conservan")
        else:
            finish(db, job_id, "queued")
            logger.info("Importación %s devuelta a la cola al detener el worker", job_id)
    except (ImportFailure, roboflow.RoboflowError, ValueError) as error:
        finish(db, job_id, "failed", error=str(error))
    except (ClientError, BotoCoreError) as error:
        logger.warning("Fallo de S3 en la importación %s: %s", job_id, error)
        finish(db, job_id, "failed", error="Almacenamiento S3 no disponible; las imágenes ya importadas se conservan")
    except Exception:
        logger.exception("Error inesperado en la importación %s", job_id)
        finish(db, job_id, "failed", error="Error inesperado del worker; revisa sus logs")
