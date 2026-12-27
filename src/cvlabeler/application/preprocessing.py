"""Preprocesado de versiones: cambios que se aplican a todos los splits antes de las augmentations.

`classes` vale para cualquier tipo de recurso, porque solo cambia anotaciones. El resto de la configuración
va bajo el nombre de su tipo (`image`), de modo que un tipo nuevo añade su clave sin tocar las demás.
"""

from collections.abc import Iterator

from PIL import Image, ImageColor

from cvlabeler.application.masks import clip_ring, ring_arrays, signed_area
from cvlabeler.domain import IMAGE_LEVEL_PROJECT_TYPES, ProjectType

FULL_TILE_AREA = 1 - 1e-9


def validate_image_steps(project_type: ProjectType, steps: dict | None) -> None:
    if steps and steps.get("tile") and project_type in IMAGE_LEVEL_PROJECT_TYPES:
        raise ValueError("El tiling no está disponible en este tipo de proyecto: la etiqueta describe la imagen completa")


def resolve_classes(project_type: ProjectType, classes: list[dict], changes: dict[int, str | None]) -> tuple[list[dict], dict[int, int | None]]:
    """Aplica `changes` (id -> nombre nuevo, vacío para el original o `None` para omitirla).

    Devuelve las clases de la versión y el mapa de ids que cambian. Las que acaban con el mismo nombre, sin
    distinguir mayúsculas, se unen en la que ya lo tenía o, si ninguna, en la primera.
    """
    if not changes:
        return classes, {}
    if not changes.keys() <= {klass["id"] for klass in classes}:
        raise ValueError("El preprocesado usa una clase que no pertenece al proyecto")
    groups: dict[str, list[dict]] = {}
    mapping: dict[int, int | None] = {}
    for klass in classes:
        name = changes.get(klass["id"], "")
        if name is None:
            mapping[klass["id"]] = None
        else:
            groups.setdefault((name or klass["name"]).casefold(), []).append({**klass, "name": name or klass["name"]})
    if not groups:
        raise ValueError("La versión debe conservar al menos una clase")
    originals = {klass["id"]: klass["name"].casefold() for klass in classes}
    resolved = []
    for name, members in groups.items():
        kept = next((klass for klass in members if originals[klass["id"]] == name), members[0])
        if project_type == ProjectType.KEYPOINTS and any(klass.get("keypoints", []) != kept.get("keypoints", []) for klass in members):
            raise ValueError(f"No se pueden unir en «{kept['name']}» clases con distinta plantilla de keypoints")
        resolved.append(kept)
        mapping.update({klass["id"]: kept["id"] for klass in members if klass is not kept})
    return resolved, mapping


def unique_labels(annotations: list[dict]) -> list[dict]:
    """Quita las etiquetas de imagen completa repetidas que aparecen al unir clases; las formas no cambian."""
    seen = set()
    kept = []
    for annotation in annotations:
        if annotation.get("type") == "classification":
            if annotation["class_id"] in seen:
                continue
            seen.add(annotation["class_id"])
        kept.append(annotation)
    return kept


def map_classes(data: dict, mapping: dict[int, int | None]) -> dict:
    """Cambia la clase de las anotaciones; las que apuntan a `None` se omiten."""
    if not mapping:
        return data
    annotations = []
    for annotation in data.get("annotations", []):
        class_id = mapping.get(annotation["class_id"], annotation["class_id"])
        if class_id is not None:
            annotations.append({**annotation, "class_id": class_id})
    return {**data, "annotations": unique_labels(annotations)}


def preprocess_image(image: Image.Image, data: dict, steps: dict) -> Iterator[tuple[str, Image.Image, dict]]:
    """Genera (sufijo del nombre, imagen, datos): primero divide en teselas y después redimensiona cada una."""
    tiles = tile_image(image, data, steps["tile"]) if steps.get("tile") else [("", image, data)]
    for suffix, tile, tile_data in tiles:
        if steps.get("resize"):
            tile, tile_data = resize_image(tile, tile_data, steps["resize"])
        yield suffix, tile, tile_data


def tile_image(image: Image.Image, data: dict, step: dict) -> Iterator[tuple[str, Image.Image, dict]]:
    width, height = image.size
    columns, rows = step["columns"], step["rows"]
    if width < columns or height < rows:
        raise ValueError(f"Una imagen de {width}×{height} px es demasiado pequeña para dividirla en {columns}×{rows}")
    for row in range(rows):
        top, bottom = round(row * height / rows), round((row + 1) * height / rows)
        for column in range(columns):
            left, right = round(column * width / columns), round((column + 1) * width / columns)
            tile_width, tile_height = right - left, bottom - top
            tile_data = transform_data(
                data,
                scale=(width / tile_width, height / tile_height),
                offset=(-left / tile_width, -top / tile_height),
                min_size=(1 / tile_width, 1 / tile_height),
            )
            yield f"_tile_{row + 1:02d}_{column + 1:02d}", image.crop((left, top, right, bottom)), tile_data


def resize_image(image: Image.Image, data: dict, step: dict) -> tuple[Image.Image, dict]:
    width, height = step["width"], step["height"]
    if step["mode"] == "stretch":
        # Las coordenadas son normalizadas: estirar no las cambia.
        return image.resize((width, height), Image.Resampling.LANCZOS), data
    ratio = min(width / image.width, height / image.height)
    inner_width, inner_height = max(1, round(image.width * ratio)), max(1, round(image.height * ratio))
    left, top = (width - inner_width) // 2, (height - inner_height) // 2
    canvas = Image.new("RGB", (width, height), ImageColor.getrgb(step["color"]))
    canvas.paste(image.resize((inner_width, inner_height), Image.Resampling.LANCZOS), (left, top))
    return canvas, transform_data(data, scale=(inner_width / width, inner_height / height), offset=(left / width, top / height))


def transform_data(data: dict, scale: tuple[float, float], offset: tuple[float, float], min_size: tuple[float, float] = (0, 0)) -> dict:
    """Escala y desplaza las anotaciones normalizadas y las recorta a la imagen resultante.

    Descarta lo que queda fuera o, tras el recorte, no alcanza `min_size` en alguno de sus lados.
    """

    def move(point: dict) -> tuple[float, float]:
        return point["x"] * scale[0] + offset[0], point["y"] * scale[1] + offset[1]

    def large_enough(points: list[tuple[float, float]]) -> bool:
        xs, ys = [x for x, _ in points], [y for _, y in points]
        width, height = max(xs) - min(xs), max(ys) - min(ys)
        return width > 0 and height > 0 and width >= min_size[0] - 1e-9 and height >= min_size[1] - 1e-9

    def clipped_rings(rings: list[list[dict]]) -> list[list[dict]]:
        output, covering = [], []
        for ring in rings:
            points = clip_ring([move(point) for point in ring])
            clipped = [{"x": x, "y": y} for index, (x, y) in enumerate(points) if (x, y) != points[index - 1]]
            if len(clipped) < 3:
                continue
            area = abs(signed_area(ring_arrays([clipped])[0]))
            if area >= FULL_TILE_AREA:
                covering.append(clipped)
            elif area > 1e-12:
                output.append(clipped)
        # Relleno par-impar: dos contornos que cubren toda la imagen (parte y hueco) se anulan.
        return output + covering[: len(covering) % 2]

    annotations = []
    for annotation in data.get("annotations", []):
        shape_type = annotation.get("type", "box")
        if shape_type == "classification":
            annotations.append(annotation)
        elif shape_type in ("polygon", "mask"):
            rings = clipped_rings([annotation["points"]] if shape_type == "polygon" else annotation["rings"])
            if rings and large_enough([(point["x"], point["y"]) for ring in rings for point in ring]):
                annotations.append({**annotation, **({"points": rings[0]} if shape_type == "polygon" else {"rings": rings})})
        else:
            start = move(annotation)
            end = move({"x": annotation["x"] + annotation["width"], "y": annotation["y"] + annotation["height"]})
            left, top, right, bottom = (min(max(value, 0.0), 1.0) for value in (*start, *end))
            if not large_enough([(left, top), (right, bottom)]):
                continue
            item = {**annotation, "x": left, "y": top, "width": right - left, "height": bottom - top}
            if shape_type == "keypoints":
                points = [move(point) for point in annotation["keypoints"]]
                # La plantilla debe quedar completa: si un punto sale de la imagen se descarta el objeto.
                if not all(-1e-9 <= value <= 1 + 1e-9 for point in points for value in point):
                    continue
                item["keypoints"] = [{"x": min(max(x, 0.0), 1.0), "y": min(max(y, 0.0), 1.0)} for x, y in points]
            annotations.append(item)
    return {**data, "annotations": annotations}
