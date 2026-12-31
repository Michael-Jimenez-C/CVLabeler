"""Preetiquetado con pesos YOLO (.pt) de Ultralytics, ejecutado por el worker.

Bounding boxes: detección (cajas) o segmentación (polígonos). Segmentación de instancias y
semántica: solo pesos de segmentación. Clasificación: clase top-1.
Las clases del modelo se asignan por `class_map` (nombre YOLO -> id de clase) o por nombre igual; en
keypoints, por `keypoint_maps`, que guarda la clase y el punto del modelo de cada keypoint (calibración).
"""

import hashlib
import os
import pickle
import zipfile
from io import BytesIO
from typing import BinaryIO
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from PIL import Image

from cvlabeler.application.llm_prelabel import FatalPredictionError, PredictionError
from cvlabeler.config import MODEL_CACHE_DIR, WORKER_CONCURRENCY, YOLO_DEVICE
from cvlabeler.domain import MODEL_METHOD_PROJECT_TYPES, SEGMENTATION_PROJECT_TYPES, ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import ModelRecord, Project

MAX_POLYGON_POINTS = 1000
MAX_CALIBRATION_DETECTIONS = 20
MAX_PICKLE_BYTES = 50 * 1024 * 1024


class _Inert:
    """Sustituye a cualquier clase o función del pickle: acepta todo y no ejecuta nada."""

    def __new__(cls, *args, **kwargs):
        return super().__new__(cls)

    def __init__(self, *args, **kwargs):
        pass

    def __setstate__(self, state):
        if isinstance(state, dict):
            self.__dict__.update(state)

    def __setitem__(self, key, value):
        pass

    def append(self, value):
        pass

    def extend(self, values):
        pass

    def add(self, value):
        pass


# Lo que puede pedir un checkpoint de Ultralytics. Es un primer filtro para avisar al subir: la barrera que
# impide ejecutar código es la carga restringida del worker (`load_yolo`).
ALLOWED_PACKAGES = ("torch.nn", "torch._utils", "torch.storage", "torchvision.transforms", "ultralytics", "numpy", "pathlib")
ALLOWED_MODULES = {"torch", "collections"}
ALLOWED_BUILTINS = {"getattr", "set", "frozenset", "dict", "list", "tuple", "slice", "int", "float", "complex", "bool", "str", "bytes", "bytearray"}


def is_expected_global(module: str, name: str) -> bool:
    if "." in name:  # nombre anidado: permitiría alcanzar otros módulos, como `os.system`
        return False
    if module in ("builtins", "__builtin__"):
        return name in ALLOWED_BUILTINS
    if module == "_codecs":
        return name == "encode"  # escalares de NumPy en pickles de protocolo 2
    return module in ALLOWED_MODULES or any(module == package or module.startswith(f"{package}.") for package in ALLOWED_PACKAGES)


class _InertUnpickler(pickle.Unpickler):
    def __init__(self, stream: BinaryIO):
        super().__init__(stream)
        self.unexpected: list[str] = []

    def find_class(self, module, name):
        if not is_expected_global(module, name):
            self.unexpected.append(f"{module}.{name}")
        return _Inert

    def persistent_load(self, pid):
        return None


def class_names_of(checkpoint) -> list[str]:
    try:
        # Mismo orden de preferencia que Ultralytics: EMA y después el modelo.
        names = getattr(checkpoint.get("ema") or checkpoint["model"], "names", None)
        if isinstance(names, dict):
            names = [names[index] for index in sorted(names)]
        if not isinstance(names, list):
            return []
        cleaned = (str(name).replace("\x00", "").strip() for name in names)
        return list(dict.fromkeys(name for name in cleaned if name))
    except Exception:  # el contenido es arbitrario; sin nombres reconocibles los pesos siguen siendo utilizables
        return []


def inspect_weights(stream: BinaryIO) -> list[str]:
    """Revisa un .pt sin PyTorch ni ejecutar su código y devuelve sus nombres de clase (vacío si no se reconocen).

    Lanza ValueError si no es un checkpoint legible o pide algo ajeno a un modelo YOLO estándar.
    """
    try:
        with zipfile.ZipFile(stream) as archive:
            entry = next(item for item in archive.infolist() if item.filename.endswith("/data.pkl"))
            if entry.file_size > MAX_PICKLE_BYTES:
                raise ValueError("pickle demasiado grande")
            unpickler = _InertUnpickler(BytesIO(archive.read(entry)))
        checkpoint = unpickler.load()
    except Exception as error:  # un pickle arbitrario puede fallar de cualquier forma
        raise ValueError("El archivo no es un modelo .pt de Ultralytics válido") from error
    if unpickler.unexpected:
        raise ValueError(
            f"El archivo .pt contiene código o tipos no permitidos ({unpickler.unexpected[0][:100]}). "
            "Solo se admiten modelos YOLO estándar de Ultralytics; para uno personalizado usa el método API externa"
        )
    return class_names_of(checkpoint)


def cached_weights(key: str) -> str:
    MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = MODEL_CACHE_DIR / f"{hashlib.sha256(key.encode()).hexdigest()}.pt"
    if not path.exists():
        partial = path.with_suffix(f".{uuid4().hex}.part")  # otro proceso puede estar descargando los mismos pesos
        try:
            storage.download_file(key, str(partial))
        except (ClientError, BotoCoreError, OSError) as error:
            partial.unlink(missing_ok=True)
            raise FatalPredictionError("No se pudieron descargar los pesos del modelo desde S3") from error
        partial.replace(path)
    return str(path)


def clamp(value: float) -> float:
    return min(max(float(value), 0.0), 1.0)


def model_class_name(name) -> str:
    return str(name).replace("\x00", "").strip()


def limit_cpu_threads() -> None:
    """Reparte los núcleos entre los slots que pueden preetiquetar a la vez; Ultralytics usaría casi todos en cada uno."""
    import torch

    limit = max(1, (os.cpu_count() or 1) // max(1, WORKER_CONCURRENCY - 1))
    if torch.get_num_threads() > limit:
        torch.set_num_threads(limit)


def load_yolo(path: str):
    """Carga los pesos solo en el modo restringido de Ultralytics (`torch.load(weights_only=True)` y lista de clases permitidas).

    Ultralytics vuelve a la carga normal, que ejecuta código, si su versión o la de PyTorch no lo admiten: aquí se rechaza.
    """
    os.environ["ULTRALYTICS_SAFE_LOAD"] = "true"  # se lee una sola vez, al importar ultralytics
    try:
        import torch
        from ultralytics import YOLO
        from ultralytics.nn import tasks
    except ImportError as error:
        raise FatalPredictionError("ultralytics no está instalado; instala el extra yolo-cpu o yolo-cuda") from error
    if getattr(tasks, "SAFE_LOAD", False) is not True or not hasattr(torch.serialization, "get_unsafe_globals_in_checkpoint"):
        raise FatalPredictionError("La versión instalada de ultralytics o PyTorch no admite la carga segura de pesos; actualízala")
    try:
        return YOLO(path)
    except Exception as error:
        raise FatalPredictionError("No se pudieron cargar los pesos: no son un modelo YOLO estándar de Ultralytics o contienen código no permitido") from error


def model_points(detection) -> list[tuple[float, float] | None]:
    """Puntos normalizados de un objeto; `None` si el modelo no lo ubica (algunas versiones de Ultralytics lo ponen en 0,0)."""
    return [(clamp(x), clamp(y)) if x > 0 or y > 0 else None for x, y in detection]


def keypoints_shape(box: list[float], points: list[tuple[float, float] | None]) -> dict | None:
    """Caja y keypoints de una anotación. La caja crece hasta contener los puntos; los no ubicados van a su centro."""
    x1, y1, x2, y2 = (clamp(value) for value in box)
    center = ((x1 + x2) / 2, (y1 + y2) / 2)
    points = [point or center for point in points]
    left, top = min([x1, *(x for x, _ in points)]), min([y1, *(y for _, y in points)])
    width, height = max([x2, *(x for x, _ in points)]) - left, max([y2, *(y for _, y in points)]) - top
    if width <= 0 or height <= 0:
        return None
    width, height = min(width, 1 - left), min(height, 1 - top)
    # El redondeo de la suma puede dejar fuera un punto situado justo en el borde.
    return {
        "x": left,
        "y": top,
        "width": width,
        "height": height,
        "keypoints": [{"x": min(x, left + width), "y": min(y, top + height)} for x, y in points],
    }


class YoloPredictor:
    def __init__(self, model: ModelRecord, project: Project, *, calibrating: bool = False):
        if YOLO_DEVICE == "none":
            raise FatalPredictionError("YOLO está deshabilitado en este servidor (YOLO_DEVICE=none)")
        project_type = ProjectType(project.project_type)
        if project_type not in MODEL_METHOD_PROJECT_TYPES["yolo"]:
            raise FatalPredictionError("El método YOLO solo admite proyectos de bounding boxes, segmentación, keypoints o clasificación")
        config = model.config or {}
        if not config.get("weights_key"):
            raise FatalPredictionError("El modelo no tiene pesos .pt cargados")
        self.yolo = load_yolo(cached_weights(config["weights_key"]))
        if project_type in SEGMENTATION_PROJECT_TYPES and self.yolo.task != "segment":
            raise FatalPredictionError("Un proyecto de segmentación necesita un modelo YOLO de segmentación (-seg)")
        self.project_type = project_type
        self.confidence = float(config.get("confidence", 0.25))
        self.device = "0" if YOLO_DEVICE == "cuda" else "cpu"
        if project_type == ProjectType.KEYPOINTS:
            if self.yolo.task != "pose":
                raise FatalPredictionError("Un proyecto de keypoints necesita un modelo YOLO de pose (-pose)")
            templates = {item["id"]: len(item.get("keypoints", [])) for item in project.project_metadata.get("classes", [])}
            maps = {name: item for name, item in config.get("keypoint_maps", {}).items() if templates.get(item["class_id"]) == len(item["points"])}
            self.keypoint_maps = {index: maps[model_class_name(name)] for index, name in self.yolo.names.items() if model_class_name(name) in maps}
            if not calibrating and not self.keypoint_maps:
                raise FatalPredictionError("Los puntos del modelo no están calibrados o la plantilla de la clase cambió; calíbralo en la pestaña Modelos")
            return
        by_name = {item["name"].strip().lower(): item["id"] for item in project.project_metadata.get("classes", [])}
        class_map = config.get("class_map", {})
        self.classes = {index: class_map.get(name, by_name.get(str(name).strip().lower())) for index, name in self.yolo.names.items()}
        if not any(class_id is not None for class_id in self.classes.values()):
            raise FatalPredictionError("Ninguna clase del modelo coincide con las del proyecto; configura el mapeo de clases")

    def infer(self, image: bytes):
        try:
            with Image.open(BytesIO(image)) as source:
                picture = source.convert("RGB")
        except Exception as error:
            raise PredictionError("No se pudo leer la imagen") from error
        try:
            result = self.yolo.predict(picture, conf=self.confidence, device=self.device, verbose=False)[0]
            if self.device == "cpu":
                limit_cpu_threads()  # tras predecir: Ultralytics fija sus hilos en la primera imagen
        except Exception as error:
            raise PredictionError("La inferencia YOLO falló para esta imagen") from error
        return result

    def predict(self, image: bytes) -> dict:
        result = self.infer(image)
        if self.project_type == ProjectType.KEYPOINTS:
            return {"annotations": self.poses(result)}
        if self.project_type == ProjectType.CLASSIFICATION:
            return {"annotations": self.classification(result)}
        return {"annotations": self.detections(result)}

    def calibration(self, image: bytes) -> list[dict]:
        """Objetos de una muestra con todos los puntos del modelo, en su orden, para que una persona los identifique."""
        result = self.infer(image)
        names = getattr(getattr(self.yolo, "model", None), "kpt_names", None)
        detections = []
        for box, cls, conf, points in self.pose_objects(result)[:MAX_CALIBRATION_DETECTIONS]:
            own = names.get(cls) if isinstance(names, dict) else None
            # Sin nombres en el dataset de entrenamiento, Ultralytics guarda los índices: no aportan nada.
            named = isinstance(own, (list, tuple)) and len(own) == len(points) and not all(str(name).isdigit() for name in own)
            detections.append(
                {
                    "model_class": model_class_name(self.yolo.names[cls]),
                    "confidence": clamp(conf),
                    "box": [clamp(value) for value in box],
                    "points": [point and {"x": point[0], "y": point[1]} for point in points],
                    "point_names": [model_class_name(name) for name in own] if named else None,
                }
            )
        return detections

    def pose_objects(self, result) -> list[tuple]:
        if result.boxes is None or result.keypoints is None:
            return []
        rows = zip(result.boxes.xyxyn.tolist(), result.boxes.cls.tolist(), result.boxes.conf.tolist(), result.keypoints.xyn.tolist())
        return [(box, int(cls), conf, model_points(points)) for box, cls, conf, points in rows]

    def poses(self, result) -> list[dict]:
        annotations = []
        for box, cls, conf, points in self.pose_objects(result):
            target = self.keypoint_maps.get(cls)
            shape = keypoints_shape(box, [points[index] for index in target["points"]]) if target else None
            if shape:
                annotations.append({"class_id": target["class_id"], "type": "keypoints", **shape, "confidence": clamp(conf)})
        return annotations

    def classification(self, result) -> list[dict]:
        if result.probs is None:
            raise FatalPredictionError("Un proyecto de clasificación necesita un modelo YOLO de clasificación (-cls)")
        class_id = self.classes.get(int(result.probs.top1))
        if class_id is None or float(result.probs.top1conf) < self.confidence:
            return []
        return [{"class_id": class_id, "type": "classification", "confidence": clamp(result.probs.top1conf)}]

    def detections(self, result) -> list[dict]:
        if result.boxes is None:
            raise FatalPredictionError("Un proyecto de bounding boxes necesita un modelo YOLO de detección o segmentación")
        polygons = result.masks.xyn if result.masks is not None else None
        annotations = []
        for index, (box, cls, conf) in enumerate(zip(result.boxes.xyxyn.tolist(), result.boxes.cls.tolist(), result.boxes.conf.tolist())):
            class_id = self.classes.get(int(cls))
            if class_id is None:
                continue
            if polygons is not None and index < len(polygons) and len(polygons[index]) >= 3:
                points = polygons[index].tolist()
                step = max(1, -(-len(points) // MAX_POLYGON_POINTS))
                points = [{"x": clamp(x), "y": clamp(y)} for x, y in points[::step]]
                if len(points) >= 3:
                    annotations.append({"class_id": class_id, "type": "polygon", "points": points, "confidence": clamp(conf)})
                    continue
            if self.project_type in SEGMENTATION_PROJECT_TYPES:
                continue
            x1, y1, x2, y2 = (clamp(value) for value in box)
            if x2 - x1 <= 0 or y2 - y1 <= 0:
                continue
            annotations.append(
                {
                    "class_id": class_id,
                    "type": "box",
                    "x": x1,
                    "y": y1,
                    "width": min(x2 - x1, 1 - x1),
                    "height": min(y2 - y1, 1 - y1),
                    "confidence": clamp(conf),
                }
            )
        return annotations
