import io
import json
import re
import struct
import tarfile
import threading
import zipfile
from collections import deque
from collections.abc import Generator, Iterable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing, suppress
from dataclasses import dataclass, field
from functools import partial
from itertools import islice
from pathlib import Path
from typing import Callable, TypedDict

import albumentations as A
import numpy as np
from botocore.exceptions import ClientError
from PIL import Image

from cvlabeler.application.keypoints import flip_indexes
from cvlabeler.application.masks import clip_rings, mask_area, mask_polygons, oriented_box, rasterize, single_polygon
from cvlabeler.application.preprocessing import preprocess_image
from cvlabeler.domain import RESOURCE_TYPE_NAMES, ProjectType, ResourceType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Project

THUMB_LIMIT = 12
THUMB_SIZE = 512
VERSION_WORKERS = 8  # imágenes a la vez por versión; cada una ocupa memoria decodificada si hay preprocesado o aumentos

PREFETCH_BYTES = 25 * 1024 * 1024  # tamaño máximo de una imagen subida; los videos mayores se leen por partes


@dataclass
class ExportItem:
    task_id: str
    resource_name: str
    resource_prefix: str
    split: str
    data: dict
    resource_type: ResourceType = ResourceType.IMAGE
    width: int = 0  # 0 si se desconoce: las imágenes se descargan para medirlas
    height: int = 0


# Los archivos binarios se generan al escribirlos en el stream, para no acumularlos en memoria.
ExportFiles = dict[str, str | Callable[[], bytes]]


class ImageEntry(TypedDict):
    task_id: str
    file_name: str
    width: int
    height: int


def _png_size(data: bytes) -> tuple[int, int]:
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("No es PNG")
    return struct.unpack(">II", data[16:24])


def _gif_size(data: bytes) -> tuple[int, int]:
    if data[:6] not in (b"GIF87a", b"GIF89a"):
        raise ValueError("No es GIF")
    return struct.unpack("<HH", data[6:10])


def _webp_size(data: bytes) -> tuple[int, int]:
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise ValueError("No es WebP")
    chunk = data[12:16]
    if chunk == b"VP8X":
        width = 1 + int.from_bytes(data[24:27], "little")
        height = 1 + int.from_bytes(data[27:30], "little")
        return width, height
    if chunk == b"VP8 ":
        return struct.unpack("<HH", data[26:30])[0] & 0x3FFF, struct.unpack("<HH", data[28:32])[0] & 0x3FFF
    if chunk == b"VP8L":
        bits = int.from_bytes(data[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    raise ValueError("WebP sin cabecera de tamaño")


def _jpeg_size(data: bytes) -> tuple[int, int]:
    if data[:2] != b"\xff\xd8":
        raise ValueError("No es JPEG")
    sof_markers = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
    offset = 2
    while offset < len(data) - 9:
        if data[offset] != 0xFF:
            offset += 1
            continue
        marker = data[offset + 1]
        if marker in sof_markers:
            return struct.unpack(">HH", data[offset + 5 : offset + 9])[::-1]
        if marker == 0xDA:
            break
        offset += 2 + struct.unpack(">H", data[offset + 2 : offset + 4])[0]
    raise ValueError("JPEG sin cabecera SOF")


def image_dimensions(data: bytes) -> tuple[int, int]:
    for parser in (_png_size, _jpeg_size, _gif_size, _webp_size):
        try:
            width, height = parser(data)
        except (ValueError, struct.error, IndexError):
            continue
        if width > 0 and height > 0:
            return width, height
    raise ValueError("Formato de imagen no soportado")


def media_id(entry: ImageEntry, identifier: int) -> dict:
    return {"video_id" if is_video(entry) else "image_id": identifier}


def is_video(entry: ImageEntry) -> bool:
    return entry["file_name"].startswith("videos/")


def media_lists(entries: list[ImageEntry]) -> dict[str, list[dict]]:
    """Las listas `images` y, si hay alguno, `videos`; comparten numeración para que ningún id se repita."""
    lists: dict[str, list[dict]] = {"images": []}
    for index, entry in enumerate(entries, start=1):
        item = {"id": index, "file_name": entry["file_name"], "width": entry["width"], "height": entry["height"]}
        lists.setdefault("videos" if is_video(entry) else "images", []).append(item)
    return lists


def split_path(entry: ImageEntry) -> str:
    """Ruta sin la carpeta del tipo de recurso: `images/train/a.jpg` -> `train/a.jpg`."""
    return entry["file_name"].split("/", 1)[1]


def coco_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> ExportFiles:
    """Un documento COCO por split, junto a sus archivos; los splits sin archivos no aparecen."""
    splits: dict[str, list[ImageEntry]] = {}
    for entry in entries:
        splits.setdefault(split_path(entry).split("/")[0], []).append(entry)
    return {f"{split}/_annotations.coco.json": json.dumps(coco_document(project, items, data_by_task), indent=2) for split, items in splits.items()}


def coco_document(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> dict:
    annotations = []
    next_id = 1
    project_type = ProjectType(project.project_type)
    categories = [{"id": klass["id"], "name": klass["name"], "supercategory": "none"} for klass in project.project_metadata.get("classes", [])]
    if project_type == ProjectType.KEYPOINTS:
        for category, klass in zip(categories, project.project_metadata.get("classes", []), strict=True):
            keypoint_names = klass.get("keypoints", [])
            category["keypoints"] = keypoint_names
            category["skeleton"] = klass["skeleton"] if klass.get("skeleton") is not None else [[index, index + 1] for index in range(1, len(keypoint_names))]
    for index, entry in enumerate(entries, start=1):
        width, height = entry["width"], entry["height"]
        data = data_by_task.get(entry["task_id"], {})
        if project_type == ProjectType.IMAGE_CAPTIONING:
            if data.get("caption"):
                annotations.append({"id": next_id, **media_id(entry, index), "caption": data["caption"]})
                next_id += 1
            continue
        if project_type == ProjectType.VISUAL_QA:
            for pair in data.get("qa", []):
                annotations.append({"id": next_id, **media_id(entry, index), "question": pair["question"], "answer": pair["answer"]})
                next_id += 1
            continue
        for annotation in data.get("annotations", []):
            item = {
                "id": next_id,
                "image_id": index,
                "category_id": annotation["class_id"],
                "iscrowd": 0,
            }
            next_id += 1
            shape_type = annotation.get("type", "box")
            if shape_type == "classification":
                annotations.append(item)
                continue
            if shape_type == "polygon":
                flat = [coordinate for point in annotation["points"] for coordinate in (point["x"] * width, point["y"] * height)]
                xs, ys = flat[0::2], flat[1::2]
                item["segmentation"] = [flat]
                item["bbox"] = [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]
                item["area"] = abs(sum(xs[i] * ys[i - 1] - xs[i - 1] * ys[i] for i in range(len(xs)))) / 2
            elif shape_type == "mask":
                polygons = mask_polygons(annotation["rings"], width, height)
                left, top = np.min([polygon.min(axis=0) for polygon in polygons], axis=0).tolist()
                right, bottom = np.max([polygon.max(axis=0) for polygon in polygons], axis=0).tolist()
                item["segmentation"] = [polygon.ravel().tolist() for polygon in polygons]
                item["bbox"] = [left, top, right - left, bottom - top]
                item["area"] = mask_area(annotation["rings"], width, height)
            else:
                box_width, box_height = annotation["width"] * width, annotation["height"] * height
                item["bbox"] = [annotation["x"] * width, annotation["y"] * height, box_width, box_height]
                item["area"] = box_width * box_height
                if shape_type == "keypoints":
                    item["keypoints"] = [coordinate for point in annotation["keypoints"] for coordinate in (point["x"] * width, point["y"] * height, 2)]
                    item["num_keypoints"] = len(annotation["keypoints"])
            annotations.append(item)
    media = media_lists(entries)
    for item in (item for items in media.values() for item in items):
        item["file_name"] = Path(item["file_name"]).name  # relativo al JSON
    return {"info": {"description": project.name}, **media, "annotations": annotations, "categories": categories}


def raw_files(
    project: Project,
    entries: list[ImageEntry],
    data_by_task: dict[str, dict],
    augmentations: dict | None = None,
    preprocessing: dict | None = None,
) -> dict[str, str]:
    annotations = [{"id": index, **media_id(entry, index), "data": data_by_task.get(entry["task_id"], {})} for index, entry in enumerate(entries, start=1)]
    categories = [dict(klass) for klass in project.project_metadata.get("classes", [])]
    document = {
        "info": {"description": project.name, "format": "raw", "project_type": project.project_type},
        **media_lists(entries),
        "annotations": annotations,
        "categories": categories,
    }
    if preprocessing:
        document["preprocessing"] = preprocessing
    if augmentations:
        document["augmentations"] = augmentations
    files = {"annotations.json": json.dumps(document, indent=2)}
    if preprocessing:
        files["preprocessing.json"] = json.dumps(preprocessing, indent=2)
    if augmentations:
        files["augmentations.json"] = json.dumps(augmentations, indent=2)
    return files


def yolo_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict], oriented: bool = False) -> ExportFiles:
    """Con `oriented` (YOLO-OBB), cada objeto es una caja girada dada por sus 4 esquinas."""
    project_type = ProjectType(project.project_type)
    if project_type not in YOLO_PROJECT_TYPES:
        raise ValueError("YOLO solo está disponible para bounding boxes, segmentación de instancias y keypoints")
    classes = project.project_metadata.get("classes", [])
    class_indexes = {klass["id"]: index for index, klass in enumerate(classes)}
    segmented = any(annotation.get("type") in ("polygon", "mask") for data in data_by_task.values() for annotation in data.get("annotations", []))
    # Sin `path`: Ultralytics resuelve las rutas desde la carpeta de data.yaml; con "." lo haría desde el directorio de trabajo.
    config = {
        "train": "images/train",
        "val": "images/valid",
        "test": "images/test",
        "names": {index: klass["name"] for index, klass in enumerate(classes)},
    }
    keypoint_count = max((len(klass.get("keypoints", [])) for klass in classes), default=0)
    if project_type == ProjectType.KEYPOINTS and keypoint_count:
        config["kpt_shape"] = [keypoint_count, 3]
        # YOLO admite un solo flip_idx: si las clases no coinciden se omite y Ultralytics desactiva sus flips.
        flips = [[*flip_indexes(klass["keypoints"]), *range(len(klass["keypoints"]), keypoint_count)] for klass in classes]
        if flips[0] != list(range(keypoint_count)) and all(flip == flips[0] for flip in flips):
            config["flip_idx"] = flips[0]
    files: ExportFiles = {"data.yaml": json.dumps(config, indent=2)}
    for entry in entries:
        lines = []
        for annotation in data_by_task.get(entry["task_id"], {}).get("annotations", []):
            class_index = class_indexes[annotation["class_id"]]
            if project_type == ProjectType.KEYPOINTS:
                x, y = annotation["x"], annotation["y"]
                width, height = annotation["width"], annotation["height"]
                values = [x + width / 2, y + height / 2, width, height]
                values.extend(coordinate for point in annotation["keypoints"] for coordinate in (point["x"], point["y"], 2))
                # Todas las filas deben medir lo mismo: las plantillas más cortas se completan con puntos sin etiquetar.
                values.extend([0] * 3 * (keypoint_count - len(annotation["keypoints"])))
            elif oriented and annotation.get("type") in ("polygon", "mask"):
                values = oriented_box(shape_rings(annotation), entry["width"], entry["height"]).ravel().tolist()
            elif annotation.get("type") == "polygon":
                values = [coordinate for point in annotation["points"] for coordinate in (point["x"], point["y"])]
            elif annotation.get("type") == "mask":
                values = single_polygon(annotation["rings"]).ravel().tolist()
            elif segmented or oriented:
                x, y = annotation["x"], annotation["y"]
                width, height = annotation["width"], annotation["height"]
                values = [x, y, x + width, y, x + width, y + height, x, y + height]
            else:
                x, y = annotation["x"], annotation["y"]
                width, height = annotation["width"], annotation["height"]
                values = [x + width / 2, y + height / 2, width, height]
            lines.append(f"{class_index} " + " ".join(f"{value:.6f}" for value in values))
        label_name = str(Path(entry["file_name"]).with_suffix(".txt")).replace("images/", "labels/", 1)
        files[label_name] = "\n".join(lines) + ("\n" if lines else "")
    return files


def semantic_mask(data: dict, class_values: dict[int, int], width: int, height: int) -> bytes:
    """PNG de un canal del tamaño de la imagen; si dos anotaciones se solapan manda la última."""
    pixels = np.zeros((height, width), dtype=np.uint8)
    for annotation in data.get("annotations", []):
        pixels[rasterize(shape_rings(annotation), width, height)] = class_values[annotation["class_id"]]
    output = io.BytesIO()
    Image.fromarray(pixels).save(output, "PNG")
    return output.getvalue()


def mask_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> ExportFiles:
    classes = project.project_metadata.get("classes", [])
    if len(classes) > 255:
        raise ValueError("Las máscaras PNG admiten hasta 255 clases")
    class_values = {klass["id"]: value for value, klass in enumerate(classes, start=1)}
    legend = [
        {"value": 0, "name": "background"},
        *({"value": class_values[klass["id"]], "class_id": klass["id"], "name": klass["name"], "color": klass["color"]} for klass in classes),
    ]
    files: ExportFiles = {"classes.json": json.dumps(legend, indent=2, ensure_ascii=False)}
    for entry in entries:
        name = str(Path(entry["file_name"]).with_suffix(".png")).replace("images/", "masks/", 1)
        files[name] = partial(semantic_mask, data_by_task.get(entry["task_id"], {}), class_values, entry["width"], entry["height"])
    return files


def class_folders(classes: list[dict]) -> dict[int, str]:
    """Nombre de carpeta de cada clase: válido también en Windows y sin repetirse."""
    folders: dict[int, str] = {}
    used = set()
    for klass in classes:
        name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", klass["name"]).strip(" .") or "class"
        if name.casefold() in used:
            name = f"{name}_{klass['id']}"
        used.add(name.casefold())
        folders[klass["id"]] = name
    return folders


def folder_paths(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> list[str | None]:
    """`{split}/{clase}/{archivo}` de cada imagen, o `None` si no tiene clase porque la versión la omitió."""
    folders = class_folders(project.project_metadata.get("classes", []))
    paths = []
    for entry in entries:
        annotations = data_by_task.get(entry["task_id"], {}).get("annotations", [])
        split, name = split_path(entry).split("/", 1)
        paths.append(f"{split}/{folders[annotations[0]['class_id']]}/{name}" if annotations else None)
    return paths


def folder_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> ExportFiles:
    """Carpetas vacías de las clases que faltan en algún split: los lectores numeran las clases por las carpetas de cada uno."""
    parts = [path.split("/") for path in folder_paths(project, entries, data_by_task) if path]
    if not parts:
        raise ValueError("Ninguna imagen de la versión tiene clase")
    present = {(split, folder) for split, folder, _ in parts}
    splits, folders = sorted({split for split, _ in present}), sorted({folder for _, folder in present})
    return {f"{split}/{folder}/": "" for split in splits for folder in folders if (split, folder) not in present}


def archive_paths(export_format: str, project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> list[str | None]:
    """Ruta de cada imagen o video dentro de la descarga; `None` si no se incluye."""
    if export_format == "folder":
        return folder_paths(project, entries, data_by_task)
    return [split_path(entry) if export_format == "coco" else entry["file_name"] for entry in entries]


EXPORTERS: dict[str, Callable[[Project, list[ImageEntry], dict[str, dict]], ExportFiles]] = {
    "coco": coco_files,
    "raw": raw_files,
    "yolo": yolo_files,
    "yolo-obb": partial(yolo_files, oriented=True),
    "masks": mask_files,
    "folder": folder_files,
}
YOLO_PROJECT_TYPES = (ProjectType.BOUNDING_BOXES, ProjectType.KEYPOINTS, ProjectType.INSTANCE_SEGMENTATION)


def available_formats(project_type: int) -> list[str]:
    formats = ["coco", "raw"]
    if project_type in YOLO_PROJECT_TYPES:
        formats.append("yolo")
    if project_type == ProjectType.BOUNDING_BOXES:
        formats.append("yolo-obb")
    if project_type == ProjectType.SEMANTIC_SEGMENTATION:
        formats.append("masks")
    if project_type == ProjectType.CLASSIFICATION:
        formats.append("folder")
    return formats


def is_raw_version(key: str) -> bool:
    return key.endswith("/raw/annotations.json")


def version_storage_prefix(key: str) -> str:
    return key.removesuffix("raw/annotations.json") if is_raw_version(key) else key.rsplit("/", 1)[0] + "/"


def generated_count(config: dict, split: str, images: int, videos: int) -> int:
    """Archivos que salen de los ítems de un split: teselas y copias aumentadas; los videos se copian tal cual."""
    tile = (config.get("preprocessing", {}).get("image") or {}).get("tile")
    tiles = tile["columns"] * tile["rows"] if tile else 1
    copies = config["augmentation_copies"] if split == "train" and config.get("augmentations") else 0
    return images * tiles * (1 + copies) + videos


def make_thumbnail(data: bytes) -> bytes | None:
    try:
        with Image.open(io.BytesIO(data)) as image:
            converted = image.convert("RGB")
            converted.thumbnail((THUMB_SIZE, THUMB_SIZE))
            output = io.BytesIO()
            converted.save(output, "JPEG", quality=80)
            return output.getvalue()
    except Exception:
        return None


def augmentation_pipeline(steps: list[dict], width: int, height: int, seed: int | None = None) -> A.Compose:
    transforms = []
    for step in steps:
        probability = step["probability"]
        if step["type"] == "crop":
            transforms.append(
                A.RandomResizedCrop(
                    size=(height, width),
                    scale=((1 - step["max_zoom"] / 100) ** 2, (1 - step["min_zoom"] / 100) ** 2),
                    ratio=(1, 1),
                    p=probability,
                )
            )
        elif step["type"] == "rotate":
            transforms.append(A.Rotate(limit=step["limit"], p=probability))
        elif step["type"] == "shear":
            transforms.append(A.Affine(shear={"x": (-step["horizontal"], step["horizontal"]), "y": (-step["vertical"], step["vertical"])}, p=probability))
        elif step["type"] == "hue":
            transforms.append(A.HueSaturationValue(hue_shift_limit=step["limit"], sat_shift_limit=0, val_shift_limit=0, p=probability))
        elif step["type"] == "horizontal_flip":
            transforms.append(A.HorizontalFlip(p=probability))
        elif step["type"] == "vertical_flip":
            transforms.append(A.VerticalFlip(p=probability))
        elif step["type"] == "brightness_contrast":
            transforms.append(A.RandomBrightnessContrast(brightness_limit=step["brightness"], contrast_limit=step["contrast"], p=probability))
        elif step["type"] == "blur":
            transforms.append(A.GaussianBlur(blur_limit=step["limit"], p=probability))
        elif step["type"] == "noise":
            transforms.append(A.GaussNoise(std_range=(step["std"], step["std"]), p=probability))
        elif step["type"] == "grayscale":
            transforms.append(A.ToGray(p=probability))
    return A.Compose(
        transforms,
        seed=seed,
        bbox_params=A.BboxParams(format="pascal_voc", label_fields=["annotation_ids"], clip=True),
        keypoint_params=A.KeypointParams(format="xy", remove_invisible=False),
    )


def encode_jpeg(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, "JPEG", quality=95)
    return output.getvalue()


def shape_rings(annotation: dict) -> list[list[dict]]:
    return [annotation["points"]] if annotation["type"] == "polygon" else annotation["rings"]


def augment_image(
    image: Image.Image, annotations: dict, steps: list[dict], seed: int | None = None, flips: dict[int, list[int]] | None = None
) -> tuple[bytes, dict, int, int]:
    """`flips` indica, por clase, el orden de los keypoints cuando la imagen queda reflejada (ver `flip_indexes`)."""
    width, height = image.size
    # Albumentations sitúa los puntos en centros de píxel; las anotaciones van por sus bordes: medio píxel de diferencia.
    boxes, annotation_ids, points = [], [], []
    for index, annotation in enumerate(annotations.get("annotations", [])):
        shape_type = annotation.get("type", "box")
        if shape_type in ("box", "keypoints"):
            boxes.append(
                [
                    annotation["x"] * width,
                    annotation["y"] * height,
                    (annotation["x"] + annotation["width"]) * width,
                    (annotation["y"] + annotation["height"]) * height,
                ]
            )
            annotation_ids.append(index)
            points.extend((point["x"] * width - 0.5, point["y"] * height - 0.5) for point in annotation.get("keypoints", []))
        elif shape_type in ("polygon", "mask"):
            points.extend((point["x"] * width - 0.5, point["y"] * height - 0.5) for ring in shape_rings(annotation) for point in ring)
    # Tres puntos de referencia al final: su orientación indica si la imagen quedó reflejada (dos flips se compensan).
    points.extend([(0, 0), (width, 0), (0, height)])
    transformed = augmentation_pipeline(steps, width, height, seed)(
        image=np.asarray(image),
        bboxes=boxes,
        annotation_ids=annotation_ids,
        keypoints=points,
    )
    origin, right, bottom = np.asarray(transformed["keypoints"][-3:], dtype=float)
    mirrored = (right - origin)[0] * (bottom - origin)[1] - (right - origin)[1] * (bottom - origin)[0] < 0
    output_annotations = []
    transformed_boxes = dict(zip(transformed["annotation_ids"], transformed["bboxes"], strict=True))
    point_offset = 0
    for index, annotation in enumerate(annotations.get("annotations", [])):
        shape_type = annotation.get("type", "box")
        if shape_type in ("box", "keypoints"):
            keypoint_count = len(annotation.get("keypoints", []))
            transformed_points = [
                ((float(x) + 0.5) / width, (float(y) + 0.5) / height) for x, y in transformed["keypoints"][point_offset : point_offset + keypoint_count]
            ]
            point_offset += keypoint_count
            if index not in transformed_boxes:
                continue
            box = transformed_boxes[index]
            item = {**annotation, "x": box[0] / width, "y": box[1] / height, "width": (box[2] - box[0]) / width, "height": (box[3] - box[1]) / height}
            if shape_type == "keypoints":
                # La plantilla debe quedar completa: si un punto sale de la imagen se descarta el objeto.
                if not all(-1e-4 <= value <= 1 + 1e-4 for point in transformed_points for value in point):
                    continue
                if mirrored and flips:
                    transformed_points = [transformed_points[position] for position in flips[annotation["class_id"]]]
                item["keypoints"] = [{"x": min(max(x, 0.0), 1.0), "y": min(max(y, 0.0), 1.0)} for x, y in transformed_points]
            output_annotations.append(item)
        elif shape_type in ("polygon", "mask"):
            moved = []
            for ring in shape_rings(annotation):
                moved.append(
                    [((float(x) + 0.5) / width, (float(y) + 0.5) / height) for x, y in transformed["keypoints"][point_offset : point_offset + len(ring)]]
                )
                point_offset += len(ring)
            if rings := clip_rings(moved):
                output_annotations.append({**annotation, **({"points": rings[0]} if shape_type == "polygon" else {"rings": rings})})
        else:
            output_annotations.append(dict(annotation))
    augmented = {key: value for key, value in annotations.items() if key != "annotations"}
    augmented["annotations"] = output_annotations
    return encode_jpeg(Image.fromarray(transformed["image"])), augmented, width, height


@dataclass
class StoredItem:
    """Resultado de guardar un ítem de la versión: el original y sus variantes, o nada si se omitió."""

    entries: list[ImageEntry] = field(default_factory=list)
    data: dict[str, dict] = field(default_factory=dict)  # anotaciones de las variantes, por id
    thumbnail: bytes | None = None
    augmented_thumbnail: bytes | None = None  # de la primera copia aumentada
    skipped: bool = False


def store_item(
    index: int,
    item: ExportItem,
    prefix: str,
    augmentations: list[dict] | None,
    augmentation_copies: int,
    preprocessing: dict | None,
    flips: dict[int, list[int]],
    want_thumbnail: bool,
    cancelled: threading.Event,
) -> StoredItem:
    """Copia o genera los archivos de un ítem. Se ejecuta en un hilo: no usa la base de datos ni estado compartido."""
    result = StoredItem()
    if item.resource_type == ResourceType.VIDEO:
        # Los videos se copian tal cual: el preprocesado y las augmentations son solo para imágenes.
        file_name = f"videos/{item.split}/{index:05d}_{Path(item.resource_name).name}"
        if not copy_original(item, prefix + file_name):
            return StoredItem(skipped=True)
        result.entries.append({"task_id": item.task_id, "file_name": file_name, "width": item.width, "height": item.height})
        if want_thumbnail:
            with suppress(ClientError):  # sin miniatura, la versión se crea igual
                result.thumbnail = storage.download_image(storage.thumb_key(item.resource_prefix))[0]
        return result
    # La configuración va por tipo de recurso.
    steps = (preprocessing or {}).get(RESOURCE_TYPE_NAMES[item.resource_type])
    augmented = bool(augmentations) and item.split == "train"
    width, height = item.width, item.height
    image = None
    if steps or augmented or want_thumbnail or not (width and height):
        try:
            data, _ = storage.download_image(item.resource_prefix)
        except ClientError as error:
            # Se pudo eliminar mientras se creaba la versión.
            if not storage.is_missing(error):
                raise
            return StoredItem(skipped=True)
        try:
            width, height = image_dimensions(data)
        except ValueError:
            return StoredItem(skipped=True)
        if want_thumbnail:
            result.thumbnail = make_thumbnail(data)
        if steps or augmented:
            with Image.open(io.BytesIO(data)) as source:
                image = source.convert("RGB")
    folder, stem = f"images/{item.split}/{index:05d}_", Path(item.resource_name).stem
    if steps:
        variants = preprocess_image(image, item.data, steps)
    else:
        # Sin preprocesado se copia el archivo original, sin recomprimirlo.
        file_name = folder + Path(item.resource_name).name
        if not copy_original(item, prefix + file_name):
            return StoredItem(skipped=True)
        result.entries.append({"task_id": item.task_id, "file_name": file_name, "width": width, "height": height})
        variants = [("", image, item.data)]
    for suffix, variant, variant_data in variants:
        variant_id = item.task_id + suffix
        if steps:
            file_name = f"{folder}{stem}{suffix}.jpg"
            storage.upload_bytes(prefix + file_name, encode_jpeg(variant))
            result.data[variant_id] = variant_data
            result.entries.append({"task_id": variant_id, "file_name": file_name, "width": variant.width, "height": variant.height})
        if not augmented:
            continue
        for copy_index in range(1, augmentation_copies + 1):
            if cancelled.is_set():
                return result
            augmented_data, augmented_annotations, augmented_width, augmented_height = augment_image(variant, variant_data, augmentations, flips=flips)
            task_id = f"{variant_id}:augmented:{copy_index}"
            augmented_name = f"{folder}{stem}{suffix}_aug_{copy_index:02d}.jpg"
            storage.upload_bytes(prefix + augmented_name, augmented_data)
            if want_thumbnail and result.augmented_thumbnail is None:
                result.augmented_thumbnail = make_thumbnail(augmented_data)
            result.data[task_id] = augmented_annotations
            result.entries.append({"task_id": task_id, "file_name": augmented_name, "width": augmented_width, "height": augmented_height})
    return result


def copy_original(item: ExportItem, key: str) -> bool:
    """Copia el archivo dentro de S3; devuelve `False` si ya no existe."""
    try:
        storage.copy_image(item.resource_prefix, key)
    except ClientError as error:
        if not storage.is_missing(error):
            raise
        return False
    return True


def store_raw_version(
    project: Project,
    items: list[ExportItem],
    prefix: str,
    augmentations: list[dict] | None = None,
    augmentation_copies: int = 1,
    preprocessing: dict | None = None,
    on_progress: Callable[[int], None] = lambda _: None,
) -> tuple[str, list[str], list[tuple[str, bytes, bytes | None]]]:
    """Guarda las imágenes y el `annotations.json` bajo `prefix`; repetirla con el mismo prefijo sobrescribe los mismos archivos.

    Devuelve la clave del JSON, los nombres omitidos y hasta THUMB_LIMIT miniaturas: (task, original, aumentada si la hay).
    Procesa VERSION_WORKERS ítems a la vez y recoge los resultados en orden. `on_progress` se llama siempre desde el
    hilo que invoca, con los ítems ya recogidos, antes de cada uno y al terminar; puede lanzar una excepción para
    interrumpir. Ante cualquier error se espera a los hilos, de modo que nada se sube después de salir.
    """
    entries: list[ImageEntry] = []
    skipped: list[str] = []
    thumbs: list[tuple[str, bytes, bytes | None]] = []
    data_by_task = {item.task_id: item.data for item in items}
    flips = {klass["id"]: flip_indexes(klass.get("keypoints") or []) for klass in project.project_metadata.get("classes", [])}
    remaining = iter(enumerate(items, start=1))
    pending: deque[tuple[ExportItem, Future[StoredItem]]] = deque()
    cancelled = threading.Event()
    pool = ThreadPoolExecutor(VERSION_WORKERS, thread_name_prefix="version")
    try:
        for processed in range(len(items)):
            on_progress(processed)
            for index, item in islice(remaining, VERSION_WORKERS * 2 - len(pending)):
                want_thumbnail = len(thumbs) < THUMB_LIMIT
                arguments = (index, item, prefix, augmentations, augmentation_copies, preprocessing, flips, want_thumbnail, cancelled)
                pending.append((item, pool.submit(store_item, *arguments)))
            item, future = pending.popleft()
            result = future.result()
            if result.skipped:
                skipped.append(item.resource_name)
                continue
            entries.extend(result.entries)
            data_by_task.update(result.data)
            if result.thumbnail and len(thumbs) < THUMB_LIMIT:
                thumbs.append((item.task_id, result.thumbnail, result.augmented_thumbnail))
    finally:
        cancelled.set()
        pool.shutdown(cancel_futures=True)
    on_progress(len(items))
    augmentation_config = {"copies_per_training_image": augmentation_copies, "steps": augmentations} if augmentations else None
    for name, content in raw_files(project, entries, data_by_task, augmentation_config, preprocessing).items():
        storage.upload_bytes(prefix + name, content.encode(), "application/json")
    return prefix + "annotations.json", skipped, thumbs


class ChunkWriter:
    def __init__(self):
        self.chunks: list[bytes] = []

    def write(self, data: bytes) -> int:
        self.chunks.append(bytes(data))
        return len(data)

    def flush(self) -> None:
        pass

    def drain(self) -> bytes:
        data = b"".join(self.chunks)
        self.chunks.clear()
        return data


def fetch_file(key: str) -> tuple[int, list[bytes] | None]:
    """Tamaño y contenido de un archivo; sin contenido si es grande y conviene leerlo por partes."""
    response = storage.open_stream(key)
    with closing(response["Body"]) as body:
        size = response["ContentLength"]
        return size, [body.read()] if size <= PREFETCH_BYTES else None


def stream_file(key: str) -> Iterator[bytes]:
    with closing(storage.open_stream(key)["Body"]) as body:
        yield from body.iter_chunks(512 * 1024)


def read_files(keys: list[str]) -> Iterator[tuple[int, Iterable[bytes]]]:
    """Lee archivos de S3 en orden, adelantando VERSION_WORKERS a la vez: uno a uno, cada imagen esperaría a la red."""
    remaining = iter(keys)
    pending: deque[tuple[str, Future[tuple[int, list[bytes] | None]]]] = deque()
    pool = ThreadPoolExecutor(VERSION_WORKERS, thread_name_prefix="export")
    try:
        for _ in keys:
            pending.extend((key, pool.submit(fetch_file, key)) for key in islice(remaining, VERSION_WORKERS - len(pending)))
            key, future = pending.popleft()
            size, content = future.result()
            yield size, stream_file(key) if content is None else content
    finally:
        pool.shutdown(cancel_futures=True)


def export_chunks(key: str, export_format: str, compression: str, on_progress: Callable[[int, int], None]) -> Generator[bytes]:
    """Genera por partes el ZIP o TAR.GZ de una versión raw. `on_progress(hechos, total)` puede lanzar una excepción para interrumpir."""
    try:
        raw, _ = storage.download_image(key)
        document = json.loads(raw)
        project = Project(
            name=document["info"]["description"],
            project_type=document["info"]["project_type"],
            project_metadata={"classes": document.get("categories", [])},
        )
        entries = [
            {"task_id": str(image["id"]), "file_name": image["file_name"], "width": image["width"], "height": image["height"]}
            for image in sorted([*document["images"], *document.get("videos", [])], key=lambda image: image["id"])
        ]
        data_by_task = {str(annotation.get("image_id", annotation.get("video_id"))): annotation["data"] for annotation in document["annotations"]}
        if export_format == "raw":
            files = raw_files(project, entries, data_by_task, document.get("augmentations"), document.get("preprocessing"))
        else:
            files = EXPORTERS[export_format](project, entries, data_by_task)
        paths = archive_paths(export_format, project, entries, data_by_task)
        included = [(entry["file_name"], path) for entry, path in zip(entries, paths, strict=True) if path]
    except (KeyError, IndexError, TypeError, json.JSONDecodeError) as error:
        raise ValueError("La versión raw no contiene los metadatos necesarios para exportarla") from error
    prefix = key.rsplit("/", 1)[0] + "/"
    # Las máscaras se dibujan al escribirlas y tardan como una imagen; los demás archivos son texto ya generado.
    total = len(included) + sum(callable(content) for content in files.values())
    processed = 0
    writer = ChunkWriter()

    def written() -> bytes:
        on_progress(processed, total)
        return writer.drain()

    with closing(read_files([prefix + source for source, _ in included])) as contents:
        if compression == "zip":
            with zipfile.ZipFile(writer, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
                for (_, path), (size, chunks) in zip(included, contents, strict=True):
                    info = zipfile.ZipInfo(path)
                    info.file_size = size  # para que use ZIP64 si el archivo lo necesita
                    with archive.open(info, "w") as output:
                        for chunk in chunks:
                            output.write(chunk)
                            yield written()
                    processed += 1
                for name, content in files.items():
                    # Sin fecha: dos generaciones de la misma versión son idénticas y una descarga a medias se puede reanudar.
                    info = zipfile.ZipInfo(name)
                    if info.is_dir():
                        info.external_attr = 0o40755 << 16 | 0x10
                    archive.writestr(info, content() if callable(content) else content.encode())
                    processed += callable(content)
                    yield written()
        else:
            with tarfile.open(fileobj=writer, mode="w|gz") as archive:
                for (_, path), (size, chunks) in zip(included, contents, strict=True):
                    info = tarfile.TarInfo(path)
                    info.size = size
                    # Como `addfile`, pero por partes: un video entero no debe acumularse en memoria.
                    archive.fileobj.write(info.tobuf(archive.format, archive.encoding, archive.errors))
                    for chunk in chunks:
                        archive.fileobj.write(chunk)
                        yield written()
                    padding = -size % tarfile.BLOCKSIZE
                    archive.fileobj.write(b"\0" * padding)
                    archive.offset += tarfile.BLOCKSIZE + size + padding
                    processed += 1
                for name, content in files.items():
                    content_bytes = content() if callable(content) else content.encode()
                    info = tarfile.TarInfo(name)
                    info.size = len(content_bytes)
                    if name.endswith("/"):
                        info.type, info.mode = tarfile.DIRTYPE, 0o755
                    archive.addfile(info, io.BytesIO(content_bytes))
                    processed += callable(content)
                    yield written()
    yield written()
