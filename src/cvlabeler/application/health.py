"""Salud del dataset: estadísticas de las imágenes etiquetadas y medición de las imágenes sin dimensiones o hash."""

import logging
from collections import Counter
from statistics import median

import numpy as np
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from cvlabeler.application.service import image_hash, image_size, task_dict
from cvlabeler.domain import CLASSLESS_PROJECT_TYPES, ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Project, Resource, Task

logger = logging.getLogger(__name__)

HEATMAP_SIZE = 16
SPLITS = ("train", "valid", "test")
SCARCE_RATIO = 0.1  # respecto a la clase con más anotaciones
SMALL_AREA = 32**2  # umbrales de COCO, en píxeles
LARGE_AREA = 96**2
TINY_SIDE = 4  # píxeles
FULL_AREA = 0.95
OVERLAP_IOU = 0.9
MAX_ISSUE_IMAGES = 24
MAX_RESOLUTIONS = 8
MEASURE_BATCH = 50
ISSUES = ("tiny", "full_image", "duplicate", "class_conflict")


def bounds(annotation: dict) -> tuple[float, float, float, float] | None:
    """Rectángulo envolvente normalizado (x1, y1, x2, y2); `None` si la anotación no tiene geometría."""
    kind = annotation.get("type", "box")
    if kind == "classification":
        return None
    if kind in ("polygon", "mask"):
        rings = [annotation["points"]] if kind == "polygon" else annotation["rings"]
        xs = [point["x"] for ring in rings for point in ring]
        ys = [point["y"] for ring in rings for point in ring]
        return min(xs), min(ys), max(xs), max(ys)
    x, y = annotation["x"], annotation["y"]
    return x, y, x + annotation["width"], y + annotation["height"]


def overlapping_pairs(boxes: np.ndarray) -> list[tuple[int, int]]:
    """Pares (i, j), con i < j, cuyos rectángulos coinciden casi por completo."""
    if len(boxes) < 2:
        return []
    low = np.maximum(boxes[:, None, :2], boxes[None, :, :2])
    high = np.minimum(boxes[:, None, 2:], boxes[None, :, 2:])
    intersection = np.clip(high - low, 0, None).prod(axis=2)
    areas = (boxes[:, 2:] - boxes[:, :2]).prod(axis=1)
    union = areas[:, None] + areas[None, :] - intersection
    return [(int(i), int(j)) for i, j in np.argwhere(np.triu(intersection > OVERLAP_IOU * union, 1))]


def find_issues(annotations: list[dict], boxes: list[tuple], size: tuple[int, int] | None, project_type: ProjectType) -> dict[str, set[int]]:
    """Índices de las anotaciones sospechosas por motivo. `size` es (ancho, alto) en píxeles si se conoce."""
    found: dict[str, set[int]] = {issue: set() for issue in ISSUES}
    if size:
        found["tiny"] = {i for i, (x1, y1, x2, y2) in enumerate(boxes) if min((x2 - x1) * size[0], (y2 - y1) * size[1]) < TINY_SIDE}
    # En semántica es normal que una clase cubra toda la imagen o que dos compartan rectángulo.
    if project_type == ProjectType.SEMANTIC_SEGMENTATION:
        return found
    found["full_image"] = {i for i, (x1, y1, x2, y2) in enumerate(boxes) if (x2 - x1) * (y2 - y1) >= FULL_AREA}
    for first, second in overlapping_pairs(np.array(boxes)):
        if annotations[first]["class_id"] == annotations[second]["class_id"]:
            found["duplicate"].add(second)
        else:
            found["class_conflict"].update((first, second))
    return found


def class_warnings(entry: dict, most_annotations: int, split_totals: dict[str, int]) -> list[str]:
    if not entry["annotations"]:
        return ["empty"]
    warnings = ["scarce"] if entry["annotations"] < SCARCE_RATIO * most_annotations else []
    return warnings + [f"missing_{split}" for split in SPLITS if split_totals[split] and not entry["splits"][split]]


def project_health(db: Session, project: Project) -> dict:
    project_type = ProjectType(project.project_type)
    classes = {
        item["id"]: {"id": item["id"], "annotations": 0, "images": 0, "splits": dict.fromkeys(SPLITS, 0), "heatmap": [0] * HEATMAP_SIZE**2}
        for item in project.project_metadata.get("classes", [])
    }
    splits = {**dict.fromkeys(SPLITS, 0), "none": 0}
    labeled = null_images = annotation_count = 0
    object_sizes = {"small": 0, "medium": 0, "large": 0}
    sizes: Counter[tuple[int, int]] = Counter()
    issues = {issue: {"type": issue, "annotations": 0, "images": 0, "tasks": []} for issue in ISSUES}
    tasks = db.scalars(
        select(Task)
        .where(Task.project_id == project.id, Task.done.is_(True))
        .options(joinedload(Task.resource))
        .order_by(Task.resource_id)
        .execution_options(yield_per=500)
    )
    for task in tasks:
        labeled += 1
        splits[task.split or "none"] += 1
        size = (task.resource.width, task.resource.height) if task.resource.width and task.resource.height else None
        if size:
            sizes[size] += 1
        annotations = [item for item in (task.data or {}).get("annotations", []) if item.get("class_id") in classes]
        annotation_count += len(annotations)
        if not annotations:
            null_images += 1
        for class_id in {item["class_id"] for item in annotations}:
            classes[class_id]["images"] += 1
            if task.split:
                classes[class_id]["splits"][task.split] += 1
        for item in annotations:
            classes[item["class_id"]]["annotations"] += 1
        shapes = [(item, box) for item in annotations if (box := bounds(item))]
        if not shapes:
            continue
        for item, (x1, y1, x2, y2) in shapes:
            column, row = (min(int((low + high) / 2 * HEATMAP_SIZE), HEATMAP_SIZE - 1) for low, high in ((x1, x2), (y1, y2)))
            classes[item["class_id"]]["heatmap"][row * HEATMAP_SIZE + column] += 1
            if size:
                area = (x2 - x1) * size[0] * (y2 - y1) * size[1]
                object_sizes["small" if area < SMALL_AREA else "medium" if area < LARGE_AREA else "large"] += 1
        spatial = [item for item, _ in shapes]
        for issue, indexes in find_issues(spatial, [box for _, box in shapes], size, project_type).items():
            if not indexes:
                continue
            issues[issue]["annotations"] += len(indexes)
            issues[issue]["images"] += 1
            if len(issues[issue]["tasks"]) < MAX_ISSUE_IMAGES:
                issues[issue]["tasks"].append({**task_dict(task), "annotations": [spatial[index] for index in sorted(indexes)]})
    most_annotations = max((entry["annotations"] for entry in classes.values()), default=0)
    for entry in classes.values():
        entry["warnings"] = class_warnings(entry, most_annotations, splits) if labeled else []
    widths, heights = ([size[axis] for size in sizes.elements()] for axis in (0, 1))
    return {
        "images": db.scalar(select(func.count(Task.id)).where(Task.project_id == project.id)) or 0,
        "labeled": labeled,
        # En captioning y preguntas ninguna imagen tiene anotaciones y en clasificación siempre hay una: no existen las nulas.
        "null_images": None if project_type in CLASSLESS_PROJECT_TYPES | {ProjectType.CLASSIFICATION} else null_images,
        "annotations": annotation_count,
        "splits": splits,
        "classes": list(classes.values()),
        "heatmap_size": HEATMAP_SIZE,
        "object_sizes": object_sizes,
        "image_sizes": {
            "measured": len(widths),
            "width": {"min": min(widths), "median": round(median(widths)), "max": max(widths)} if widths else None,
            "height": {"min": min(heights), "median": round(median(heights)), "max": max(heights)} if heights else None,
            "distinct": len(sizes),
            "common": [{"width": width, "height": height, "images": count} for (width, height), count in sizes.most_common(MAX_RESOLUTIONS)],
        },
        "issues": [issues[issue] for issue in ISSUES],
    }


def measure_images(db: Session) -> bool:
    """Guarda las dimensiones y el hash de un lote de imágenes que no los tienen; devuelve si conviene seguir."""
    pending = or_(Resource.width.is_(None), Resource.hash.is_(None))
    resources = db.scalars(select(Resource).where(pending).order_by(Resource.id).limit(MEASURE_BATCH)).all()
    for resource in resources:
        try:
            content = storage.download_image(resource.prefix)[0]
        except (ClientError, BotoCoreError) as error:
            if not isinstance(error, ClientError) or error.response["Error"]["Code"] not in {"404", "NoSuchKey"}:
                logger.warning("No se pudieron medir las imágenes pendientes: %s", error)
                db.commit()
                return False
            # Los valores vacíos evitan reintentarla siempre.
            resource.width = resource.height = 0
            resource.hash = ""
            continue
        resource.hash = image_hash(content)
        if resource.width is None:
            try:
                resource.width, resource.height = image_size(content)
            except (OSError, ValueError):
                resource.width = resource.height = 0
    db.commit()
    return len(resources) == MEASURE_BATCH
