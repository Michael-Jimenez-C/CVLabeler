"""Modo `clone` de la importación desde Roboflow: copia el tablero actual de un proyecto sin pasar por una versión.

Cada imagen conserva su posición: los batches quedan sin asignar, los jobs en etiquetado o revisión
y lo que ya está en el dataset en jobs `dataset`. Las anotaciones se leen todas antes de crear nada,
porque la plantilla de keypoints solo se conoce al haber visto las de cada clase.

La API de imágenes omite algunos keypoints que sí están etiquetados, y no informa de sus nombres ni del
esqueleto. Los exports COCO de las versiones sí los traen: se usan para completar lo que falte.
"""

import json
import logging
import posixpath
import re
from collections import defaultdict, deque
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from io import BufferedReader, BytesIO
from typing import TypeVar
from zipfile import BadZipFile, ZipFile

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cvlabeler.application.importers import (
    COMMIT_EVERY,
    MAX_POLYGON_POINTS,
    SPLITS,
    ImportFailure,
    ParsedDataset,
    ParsedImage,
    Progress,
    box_polygon,
    class_index,
    fit,
    import_images,
    prepare_target,
    wait_for_export,
)
from cvlabeler.application.service import MAX_IMAGE_BYTES, sanitize_image
from cvlabeler.domain import JobStatus, ProjectType
from cvlabeler.infrastructure import roboflow
from cvlabeler.infrastructure.database import ImportJob, LabelingJob, User, UserWorkspace

logger = logging.getLogger(__name__)

T = TypeVar("T")

REQUEST_WORKERS = 6
READ_CHUNK = 30
DOWNLOAD_AHEAD = COMMIT_EVERY  # el lote siguiente se descarga mientras se sube el actual
RETRY_SECONDS = (2, 5, 15, 30)
MAX_RETRY_AFTER = 120
MAX_KEYPOINT_EXPORTS = 3
MATCH_TOLERANCE = 0.002  # fracción de la imagen; los exports redondean y pueden cambiar la resolución
MAX_LISTED_IMAGES = 10
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
# Un job `complete` cuyas imágenes no llegaron al dataset todavía necesita una decisión: queda en revisión.
ROBOFLOW_JOB_STATUSES = {"assigned": JobStatus.IN_PROGRESS, "review": JobStatus.REVIEW, "complete": JobStatus.REVIEW}


@dataclass(frozen=True)
class Placement:
    key: str
    tag: str
    status: JobStatus
    labeler: str | None = None


@dataclass
class Source:
    api_key: str
    workspace: str
    project: str
    universe: bool
    progress: Progress
    originals: dict[str, str] = field(default_factory=dict)  # id de imagen -> enlace de la original

    def call(self, function: Callable[..., T], *args) -> T:
        """Llama al cliente reintentando los cortes de red, 429 y 5xx."""
        return self.retry(lambda: function(self.api_key, self.workspace, self.project, *args))

    def retry(self, action: Callable[[], T]) -> T:
        for delay in (*RETRY_SECONDS, None):
            self.progress.check()
            try:
                return action()
            except roboflow.RoboflowError as error:
                if delay is None or (error.status is not None and error.status != 429 and error.status < 500):
                    raise
                self.progress.stop.wait(max(delay, min(error.retry_after, MAX_RETRY_AFTER)))
        raise AssertionError("inalcanzable")


# --- Lectura del tablero ------------------------------------------------------------------------


def board_items(source: Source, collection: str) -> list[dict]:
    try:
        return source.call(roboflow.list_items, collection)
    except roboflow.RoboflowError as error:
        # Los proyectos públicos ajenos no exponen su tablero, solo el dataset.
        if source.universe and error.status in (401, 403, 404):
            return []
        raise


def search_all(source: Source, filters: dict) -> list[str]:
    found: dict[str, None] = {}
    offset = 0
    while True:
        page, total = source.call(roboflow.search_image_ids, filters, offset)
        found.update(dict.fromkeys(page))
        offset += len(page)
        if offset >= total:
            return list(found)
        if not page:
            raise ImportFailure(f"Roboflow solo devolvió {offset} de {total} imágenes; vuelve a intentarlo más tarde")
        source.progress.beat()


def read_board(source: Source) -> tuple[dict[str, Placement], int]:
    """Posición de cada imagen y cuántas del dataset no pertenecen a ningún job conocido."""
    in_dataset = dict.fromkeys(search_all(source, {"in_dataset": True}))
    placements: dict[str, Placement] = {}
    for item in board_items(source, "jobs"):
        tag = str(item.get("name") or "Job de Roboflow")
        labeler = str(item.get("labeler") or "").lower() or None
        status = ROBOFLOW_JOB_STATUSES.get(str(item.get("status")), JobStatus.IN_PROGRESS)
        for image_id in search_all(source, {"annotation_job_id": str(item["id"])}):
            placements.setdefault(image_id, Placement(f"job:{item['id']}", tag, JobStatus.DATASET if image_id in in_dataset else status, labeler))
    for item in board_items(source, "batches"):
        placement = Placement(f"batch:{item['id']}", str(item.get("name") or "Batch de Roboflow"), JobStatus.UNASSIGNED)
        for image_id in search_all(source, {"batch_id": str(item["id"])}):
            if image_id not in in_dataset:
                placements.setdefault(image_id, placement)
    loose = [image_id for image_id in in_dataset if image_id not in placements]
    placements.update(dict.fromkeys(loose, Placement("dataset", "Dataset", JobStatus.DATASET)))
    return placements, len(loose)


# --- Anotaciones --------------------------------------------------------------------------------


def detail_shapes(detail: dict) -> tuple[list[dict], float, float]:
    annotation = detail.get("annotation")
    if not isinstance(annotation, dict):
        return [], 0, 0
    shapes = [item for item in annotation.get("boxes") or [] if isinstance(item, dict)]
    try:
        return shapes, float(annotation.get("width") or 0), float(annotation.get("height") or 0)
    except (TypeError, ValueError):
        return shapes, 0, 0


def label_of(shape: dict) -> str:
    return str(shape.get("label") or "").strip()


def class_key(name: object) -> str:
    return str(name).strip()[:50].lower()


def shape_keypoints(shape: dict) -> dict[str, dict]:
    return {str(point["id"]): point for point in shape.get("keypoints") or [] if isinstance(point, dict) and point.get("id") is not None}


def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return min(max(value, low), high)


def convert_shape(shape: dict, width: float, height: float, template: list[str] | None) -> tuple[dict, int] | None:
    """Pasa una forma de Roboflow (píxeles, caja definida por su centro) a coordenadas normalizadas.

    Devuelve también cuántos keypoints de la plantilla no traía, que quedan en el centro de la caja.
    """
    if width <= 0 or height <= 0:
        return None
    try:
        points = shape.get("points")
        if template is None and isinstance(points, list) and len(points) >= 3 and shape.get("type") in (None, "polygon"):
            points = points[:: -(-len(points) // MAX_POLYGON_POINTS)]
            return {"type": "polygon", "points": [{"x": clamp(float(x) / width), "y": clamp(float(y) / height)} for x, y in points]}, 0
        box_width, box_height = float(shape["width"]), float(shape["height"])
        left, top = float(shape["x"]) - box_width / 2, float(shape["y"]) - box_height / 2
        # Se recortan los dos bordes: recortar solo el origen desplazaría las cajas que salen de la imagen.
        x1, x2 = clamp(left / width), clamp((left + box_width) / width)
        y1, y2 = clamp(top / height), clamp((top + box_height) / height)
        (x, w), (y, h) = fit(x1, x2 - x1), fit(y1, y2 - y1)
        if w <= 0 or h <= 0:
            return None
        box = {"type": "box", "x": x, "y": y, "width": w, "height": h}
        if template is None:
            return box, 0
        labeled = shape_keypoints(shape)
        keypoints = []
        missing = 0
        for point_id in template:
            point = labeled.get(point_id)
            if point is None:
                missing += 1
                keypoints.append({"x": x + w / 2, "y": y + h / 2})
            else:
                keypoints.append({"x": clamp(float(point["x"]) / width, x, x + w), "y": clamp(float(point["y"]) / height, y, y + h)})
        return {**box, "type": "keypoints", "keypoints": keypoints}, missing
    except (KeyError, TypeError, ValueError):
        return None


# --- Keypoints que la API omite -----------------------------------------------------------------


@dataclass
class ExportedShape:
    box: tuple[float, float, float, float]
    points: list[tuple[float, float] | None]


def read_keypoint_export(link: str) -> tuple[dict[str, dict], dict[tuple[str, str], list[ExportedShape]]]:
    """Plantilla de cada clase y formas de cada (imagen original, clase), en coordenadas normalizadas."""
    templates: dict[str, dict] = {}
    shapes: dict[tuple[str, str], list[ExportedShape]] = defaultdict(list)
    with ZipFile(BufferedReader(roboflow.RemoteFile(link), 1024 * 1024)) as archive:
        for member in archive.namelist():
            if not (member.endswith(".json") and posixpath.basename(member).startswith("_annotations")):
                continue
            document = json.loads(archive.read(member))
            categories = {item["id"]: item for item in document.get("categories") or [] if item.get("keypoints")}
            for item in categories.values():
                templates.setdefault(class_key(item["name"]), {"keypoints": item["keypoints"], "skeleton": item.get("skeleton")})
            images = {item["id"]: item for item in document.get("images") or []}
            for item in document.get("annotations") or []:
                image, category = images.get(item.get("image_id")), categories.get(item.get("category_id"))
                name = (image.get("extra") or {}).get("name") if image else None
                if not name or category is None:
                    continue
                width, height = float(image["width"]), float(image["height"])
                x, y, w, h = (float(value) for value in item["bbox"])
                values = item.get("keypoints") or []
                shapes[str(name), class_key(category["name"])].append(
                    ExportedShape(
                        (x / width, y / height, w / width, h / height),
                        [(float(values[i]) / width, float(values[i + 1]) / height) if values[i + 2] > 0 else None for i in range(0, len(values) - 2, 3)],
                    )
                )
    return templates, shapes


def fill_keypoints(shape: dict, width: float, height: float, count: int, candidates: list[ExportedShape]) -> None:
    """Añade a la forma los puntos que le faltan si alguna del export coincide con ella en la caja y en todos los demás.

    Esa coincidencia descarta las copias giradas o deformadas por la augmentation y las anotaciones cambiadas después.
    """
    converted = convert_shape(shape, width, height, [])
    if converted is None:
        return
    box = tuple(converted[0][key] for key in ("x", "y", "width", "height"))
    known = shape_keypoints(shape)
    missing = [index for index in range(count) if str(index) not in known]

    def close(first: float, second: float) -> bool:
        return abs(first - second) <= MATCH_TOLERANCE

    for candidate in candidates:
        points = candidate.points
        if len(points) != count or any(points[index] is None for index in missing) or not all(map(close, box, candidate.box)):
            continue
        if all(
            key.isdecimal()
            and int(key) < count
            and points[int(key)] is not None
            and close(float(point["x"]) / width, points[int(key)][0])
            and close(float(point["y"]) / height, points[int(key)][1])
            for key, point in known.items()
        ):
            shape["keypoints"] = [
                *(shape.get("keypoints") or []),
                *({"id": index, "x": points[index][0] * width, "y": points[index][1] * height} for index in missing),
            ]
            return


def complete_keypoints(source: Source, versions: list, details: list[tuple[str, dict]]) -> dict[str, dict]:
    """Completa `details` con los exports de las versiones más recientes y devuelve la plantilla de cada clase.

    Es una mejora sobre lo que da la API: si un export falla, el clonado sigue con lo que haya.
    """
    templates: dict[str, dict] = {}

    def incomplete() -> list[tuple[str, dict, float, float, int]]:
        found = []
        for _, detail in details:
            shapes, width, height = detail_shapes(detail)
            for shape in shapes:
                key = class_key(label_of(shape))
                count = len(templates[key]["keypoints"]) if key in templates else seen.get(key, 0)
                if width > 0 and height > 0 and len(shape_keypoints(shape)) < count:
                    found.append((str(detail.get("name") or ""), shape, width, height, count))
        return found

    seen: dict[str, int] = {}
    for _, detail in details:
        for shape in detail_shapes(detail)[0]:
            ids = [int(item) + 1 for item in shape_keypoints(shape) if item.isdecimal()]
            key = class_key(label_of(shape))
            seen[key] = max([seen.get(key, 0), *ids])
    numbers = {}
    for item in versions:
        number = str(item.get("id") or "").split("/")[-1] if isinstance(item, dict) else ""
        if number.isdigit() and not item.get("generating"):
            numbers[int(number)] = "coco" in (item.get("exports") or [])
    # Primero los exports ya generados; los demás hay que esperar a que Roboflow los prepare.
    for number in sorted(numbers, key=lambda item: (not numbers[item], -item))[:MAX_KEYPOINT_EXPORTS]:
        if templates and not incomplete():
            break
        try:
            external = {"workspace": source.workspace, "project": source.project, "version": number, "format": "coco"}
            link = source.retry(lambda: wait_for_export(source.api_key, external, source.progress))
            found, shapes = source.retry(lambda: read_keypoint_export(link))
        except (roboflow.RoboflowError, ImportFailure, BadZipFile, ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
            logger.warning("No se pudieron leer los keypoints de la versión %s: %s", number, error)
            continue
        templates = {**found, **templates}
        for name, shape, width, height, count in incomplete():
            try:
                fill_keypoints(shape, width, height, count, shapes.get((name, class_key(label_of(shape))), []))
            except (KeyError, TypeError, ValueError):
                continue  # forma ilegible: build_dataset la descarta
        source.progress.beat()
    return templates


def build_dataset(
    project: dict,
    details: list[tuple[str, dict]],
    placements: dict[str, Placement],
    project_type: ProjectType,
    exported: dict[str, dict] | None = None,
) -> ParsedDataset:
    dataset = ParsedDataset()
    index_by_name: dict[str, int] = {}
    colors = {class_key(name): color for name, color in (project.get("colors") or {}).items()} if isinstance(project.get("colors"), dict) else {}
    templates: dict[str, dict[str, str]] = {}
    names = dict.fromkeys(str(name).strip() for name in project.get("classes") or {})
    for _, detail in details:
        if project_type == ProjectType.CLASSIFICATION:
            names.update(dict.fromkeys(str(label).strip() for label in detail.get("labels") or []))
            continue
        for shape in detail_shapes(detail)[0]:
            names.setdefault(label_of(shape))
            if project_type == ProjectType.KEYPOINTS:
                template = templates.setdefault(class_key(label_of(shape)), {})
                for point_id, point in shape_keypoints(shape).items():
                    template.setdefault(point_id, str(point.get("name") or point_id))
    template_ids: dict[str, list[str]] = {}
    without_skeleton = False
    guessed: dict[str, None] = {}
    for name in names:
        if not name:
            continue
        template = templates.get(class_key(name)) or {}
        if project_type == ProjectType.KEYPOINTS and not template and class_key(name) not in (exported or {}):
            continue
        ids = sorted(template, key=lambda item: (0, int(item), "") if item.isdecimal() else (1, 0, item))
        category = {"name": name, "keypoints": [template[item] for item in ids]}
        official = (exported or {}).get(class_key(name))
        # El export numera los puntos por posición: solo vale si los ids de la API encajan en ella.
        if official and set(ids) <= {str(position) for position in range(len(official["keypoints"]))}:
            ids = [str(position) for position in range(len(official["keypoints"]))]
            category = {"name": name, **official}
        elif project_type == ProjectType.KEYPOINTS:
            without_skeleton = True
        template_ids[class_key(name)] = ids
        known = len(dataset.classes)
        index = class_index(dataset, index_by_name, category, project_type, len(ids))
        color = colors.get(class_key(name))
        if len(dataset.classes) > known and isinstance(color, str) and HEX_COLOR.fullmatch(color):
            dataset.classes[index]["color"] = color

    unreadable = 0
    for image_id, detail in details:
        annotations = []
        if project_type == ProjectType.CLASSIFICATION:
            labels = [str(label).strip() for label in detail.get("labels") or [] if str(label).strip()]
            annotations = [{"class_index": index_by_name[class_key(label)], "type": "classification"} for label in labels[:1]]
            dataset.dropped_annotations += len(labels[1:])
            done = bool(annotations)
        else:
            shapes, width, height = detail_shapes(detail)
            for shape in shapes:
                name = label_of(shape)
                index = index_by_name.get(class_key(name)) if name else None
                template = template_ids.get(class_key(name)) if project_type == ProjectType.KEYPOINTS else None
                converted = convert_shape(shape, width, height, template) if index is not None else None
                if converted is None:
                    dataset.dropped_annotations += 1
                    continue
                values = converted[0]
                if project_type == ProjectType.INSTANCE_SEGMENTATION and values["type"] == "box":
                    dataset.rectangles += 1
                    values = box_polygon(values)
                annotations.append({"class_index": index, **values})
                dataset.unlabeled_keypoints += converted[1]
                if converted[1]:
                    guessed[str(detail.get("name") or image_id)] = None
            done = bool(annotations) or (detail.get("isNull") is True and not shapes)
            unreadable += detail.get("validAnnotation") is False
        split = detail.get("split")
        dataset.images.append(
            ParsedImage(
                image_id,
                str(detail.get("name") or image_id).split("/")[-1],
                split if split in SPLITS else None,
                annotations,
                done,
                placements[image_id],
            )
        )
    if unreadable:
        dataset.notes.append(f"{unreadable} imágenes tienen en Roboflow una anotación ilegible y quedaron sin etiquetar")
    if guessed:
        more = f" y {len(guessed) - MAX_LISTED_IMAGES} más" if len(guessed) > MAX_LISTED_IMAGES else ""
        dataset.notes.append(f"revisa los keypoints de: {', '.join(list(guessed)[:MAX_LISTED_IMAGES])}{more}")
    if without_skeleton:
        dataset.notes.append("Roboflow no informa del esqueleto al clonar: revisa las conexiones de los keypoints en Clases")
    return dataset


def read_project(db: Session, job_id: str, source: Source, project_type: ProjectType) -> ParsedDataset:
    response = source.retry(lambda: roboflow.get_project(source.api_key, source.workspace, source.project))
    project = response.get("project") or {}
    placements, loose = read_board(source)
    if not placements:
        raise ImportFailure("El proyecto de Roboflow no tiene imágenes en su dataset, jobs ni batches")

    def read(image_id: str) -> dict | None:
        try:
            detail = source.call(roboflow.get_image, image_id)
        except roboflow.RoboflowError as error:
            if error.status == 404:
                return None
            raise
        original = (detail.get("urls") or {}).get("original")
        if original:
            source.originals[image_id] = original
        return {key: detail.get(key) for key in ("name", "annotation", "labels", "split", "isNull", "validAnnotation")}

    ids = list(placements)
    details: list[tuple[str, dict]] = []
    with ThreadPoolExecutor(REQUEST_WORKERS) as pool:
        for start in range(0, len(ids), READ_CHUNK):
            chunk = ids[start : start + READ_CHUNK]
            details.extend((image_id, detail) for image_id, detail in zip(chunk, pool.map(read, chunk), strict=True) if detail is not None)
            job = db.get(ImportJob, job_id)
            job.total = len(ids)
            job.message = f"Leyendo anotaciones: {min(start + READ_CHUNK, len(ids))} de {len(ids)}"
            db.commit()
            source.progress.beat()
    exported = None
    if project_type == ProjectType.KEYPOINTS:
        db.get(ImportJob, job_id).message = "Completando keypoints con los exports del proyecto"
        db.commit()
        exported = complete_keypoints(source, response.get("versions") or [], details)
    dataset = build_dataset(project, details, placements, project_type, exported)
    if len(details) < len(ids):
        dataset.notes.append(f"{len(ids) - len(details)} imágenes se borraron en Roboflow durante el clonado")
    if loose:
        dataset.notes.append(f"{loose} imágenes del dataset no pertenecen a ningún job en Roboflow y quedaron en el job «Dataset»")
    return dataset


# --- Escritura ----------------------------------------------------------------------------------


def load_image(source: Source, image_id: str) -> tuple[bytes, str] | None:
    """Imagen original; si su enlace no es accesible usa el firmado, que caduca a los 15 minutos y por eso se pide aquí."""
    try:
        for signed in (False, True):
            link = (source.call(roboflow.get_image, image_id).get("media") or {}).get("url") if signed else source.originals.get(image_id)
            if not link:
                continue
            try:
                content = source.retry(lambda: roboflow.download_image(link, MAX_IMAGE_BYTES))
            except roboflow.RoboflowError as error:
                if error.status in (401, 403, 404, 410):
                    continue
                raise
            return sanitize_image(BytesIO(content))
    except ValueError:
        return None
    except roboflow.RoboflowError as error:
        if error.status != 404:
            raise
    return None


def remote_contents(source: Source, dataset: ParsedDataset) -> Iterator[tuple[ParsedImage, tuple[bytes, str] | None]]:
    with ThreadPoolExecutor(REQUEST_WORKERS) as pool:
        # Siempre hay DOWNLOAD_AHEAD descargas pedidas: una lenta no detiene a las demás.
        pending: deque = deque()
        try:
            for image in dataset.images:
                pending.append((image, pool.submit(load_image, source, image.member)))
                if len(pending) >= DOWNLOAD_AHEAD:
                    ready, content = pending.popleft()
                    yield ready, content.result()
            while pending:
                ready, content = pending.popleft()
                yield ready, content.result()
        finally:
            for _, content in pending:
                content.cancel()


def import_clone(db: Session, job: ImportJob, source: Source, dataset: ParsedDataset) -> None:
    project, mapping = prepare_target(db, job, dataset)
    members = dict(
        db.execute(
            select(func.lower(User.email), User.id).join(UserWorkspace, UserWorkspace.user_id == User.id).where(UserWorkspace.workspace_id == job.workspace_id)
        )
        .tuples()
        .all()
    )
    created_by = job.created_by
    created: dict[tuple[str, JobStatus, bool], LabelingJob] = {}

    def job_for(image: ParsedImage, done: bool) -> LabelingJob:
        placement = image.placement
        # Un job `dataset` solo contiene imágenes terminadas, igual que al pasar un job a dataset en CVLabeler.
        pending = placement.status == JobStatus.DATASET and not done
        key = (placement.key, placement.status, pending)
        if key not in created:
            suffix = " · sin etiquetar" if pending else ""
            status = JobStatus.IN_PROGRESS if pending else placement.status
            created[key] = LabelingJob(
                tag=placement.tag[: 100 - len(suffix)] + suffix,
                project_id=project.id,
                status=int(status),
                assigned_id=None if status == JobStatus.UNASSIGNED else members.get(placement.labeler, created_by),
            )
            db.add(created[key])
            db.flush()
        return created[key]

    import_images(db, job, project, mapping, dataset, remote_contents(source, dataset), job_for, source.progress)
