import io
import json
import struct
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, TypedDict

from PIL import Image

from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Project

THUMB_LIMIT = 12
THUMB_SIZE = 256


@dataclass
class ExportItem:
    task_id: str
    resource_name: str
    resource_prefix: str
    split: str
    data: dict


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
            return struct.unpack(">HH", data[offset + 5:offset + 9])[::-1]
        if marker == 0xDA:
            break
        offset += 2 + struct.unpack(">H", data[offset + 2:offset + 4])[0]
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


def coco_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> dict[str, str]:
    images, annotations = [], []
    next_id = 1
    project_type = ProjectType(project.project_type)
    categories = [{"id": klass["id"], "name": klass["name"], "supercategory": "none"} for klass in project.project_metadata.get("classes", [])]
    if project_type == ProjectType.KEYPOINTS:
        for category, klass in zip(categories, project.project_metadata.get("classes", []), strict=True):
            keypoint_names = klass.get("keypoints", [])
            category["keypoints"] = keypoint_names
            category["skeleton"] = [[index, index + 1] for index in range(1, len(keypoint_names))]
    for index, entry in enumerate(entries, start=1):
        images.append({"id": index, "file_name": entry["file_name"], "width": entry["width"], "height": entry["height"]})
        width, height = entry["width"], entry["height"]
        data = data_by_task.get(entry["task_id"], {})
        if project_type == ProjectType.IMAGE_CAPTIONING:
            if data.get("caption"):
                annotations.append({"id": next_id, "image_id": index, "caption": data["caption"]})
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
            else:
                box_width, box_height = annotation["width"] * width, annotation["height"] * height
                item["bbox"] = [annotation["x"] * width, annotation["y"] * height, box_width, box_height]
                item["area"] = box_width * box_height
                if shape_type == "keypoints":
                    item["keypoints"] = [coordinate for point in annotation["keypoints"] for coordinate in (point["x"] * width, point["y"] * height, 2)]
                    item["num_keypoints"] = len(annotation["keypoints"])
            annotations.append(item)
    return {"annotations.json": json.dumps({"info": {"description": project.name}, "images": images, "annotations": annotations, "categories": categories}, indent=2)}


def raw_files(project: Project, entries: list[ImageEntry], data_by_task: dict[str, dict]) -> dict[str, str]:
    images = [{"id": index, "file_name": entry["file_name"], "width": entry["width"], "height": entry["height"]} for index, entry in enumerate(entries, start=1)]
    annotations = [{"id": index, "image_id": index, "data": data_by_task.get(entry["task_id"], {})} for index, entry in enumerate(entries, start=1)]
    categories = [{"id": klass["id"], "name": klass["name"]} for klass in project.project_metadata.get("classes", [])]
    return {"annotations.json": json.dumps({"info": {"description": project.name, "format": "raw"}, "images": images, "annotations": annotations, "categories": categories}, indent=2)}


# Para agregar un formato nuevo (p. ej. YOLO): escribir una función que reciba
# (project, entries, data_by_task) y devuelva {ruta_en_el_archivo: contenido}.
EXPORTERS: dict[str, Callable[[Project, list[ImageEntry], dict[str, dict]], dict[str, str]]] = {
    "coco": coco_files,
    "raw": raw_files,
}
COMPRESSIONS = {"zip": "zip", "tgz": "tar.gz"}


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


def build_export(project: Project, items: list[ExportItem], export_format: str, compression: str) -> tuple[Path, list[str], list[tuple[str, bytes]]]:
    exporter = EXPORTERS.get(export_format)
    if exporter is None:
        raise ValueError(f"Formato '{export_format}' no soportado. Disponibles: {', '.join(EXPORTERS)}")
    if compression not in COMPRESSIONS:
        raise ValueError(f"Compresión '{compression}' no soportada. Disponibles: {', '.join(COMPRESSIONS)}")
    suffix = COMPRESSIONS[compression]
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=f".{suffix}")
    tmp.close()
    entries: list[ImageEntry] = []
    skipped: list[str] = []
    thumbs: list[tuple[str, bytes]] = []
    data_by_task = {item.task_id: item.data for item in items}
    with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_DEFLATED) if compression == "zip" else tarfile.open(tmp.name, "w:gz") as archive:
        def write(name: str, content: bytes | str) -> None:
            data = content.encode() if isinstance(content, str) else content
            if isinstance(archive, zipfile.ZipFile):
                archive.writestr(name, data)
            else:
                info = tarfile.TarInfo(name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))

        for index, item in enumerate(items, start=1):
            data, _ = storage.download_image(item.resource_prefix)
            try:
                width, height = image_dimensions(data)
            except ValueError:
                skipped.append(item.resource_name)
                continue
            file_name = f"images/{item.split}/{index:05d}_{Path(item.resource_name).name}"
            write(file_name, data)
            entries.append({"task_id": item.task_id, "file_name": file_name, "width": width, "height": height})
            if len(thumbs) < THUMB_LIMIT:
                thumbnail = make_thumbnail(data)
                if thumbnail:
                    thumbs.append((item.task_id, thumbnail))
        for name, content in exporter(project, entries, data_by_task).items():
            write(name, content)
    return Path(tmp.name), skipped, thumbs
