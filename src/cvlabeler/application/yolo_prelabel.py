"""Preetiquetado con pesos YOLO (.pt) de Ultralytics, ejecutado por el worker.

Bounding boxes: detección (cajas) o segmentación (polígonos). Segmentación de instancias y
semántica: solo pesos de segmentación. Clasificación: clase top-1.
Las clases del modelo se asignan por `class_map` (nombre YOLO -> id de clase) o por nombre igual.
"""
import hashlib
import pickle
import zipfile
from io import BytesIO
from typing import BinaryIO

from botocore.exceptions import BotoCoreError, ClientError
from PIL import Image

from cvlabeler.application.llm_prelabel import FatalPredictionError, PredictionError
from cvlabeler.config import MODEL_CACHE_DIR, YOLO_DEVICE
from cvlabeler.domain import MODEL_METHOD_PROJECT_TYPES, SEGMENTATION_PROJECT_TYPES, ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import ModelRecord, Project

MAX_POLYGON_POINTS = 1000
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


class _InertUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        return _Inert

    def persistent_load(self, pid):
        return None


def read_class_names(stream: BinaryIO) -> list[str]:
    """Lee los nombres de clase de un .pt sin PyTorch ni ejecutar su código; lista vacía si no se reconocen."""
    try:
        with zipfile.ZipFile(stream) as archive:
            entry = next(item for item in archive.infolist() if item.filename.endswith("/data.pkl"))
            if entry.file_size > MAX_PICKLE_BYTES:
                return []
            checkpoint = _InertUnpickler(BytesIO(archive.read(entry))).load()
        # Mismo orden de preferencia que Ultralytics: EMA y después el modelo.
        names = getattr(checkpoint.get("ema") or checkpoint["model"], "names", None)
        if isinstance(names, dict):
            names = [names[index] for index in sorted(names)]
        if not isinstance(names, list):
            return []
        cleaned = (str(name).replace("\x00", "").strip() for name in names)
        return list(dict.fromkeys(name for name in cleaned if name))
    except Exception:  # un pickle arbitrario puede fallar de cualquier forma; los pesos se validan al cargarlos
        return []


def cached_weights(key: str) -> str:
    MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = MODEL_CACHE_DIR / f"{hashlib.sha256(key.encode()).hexdigest()}.pt"
    if not path.exists():
        partial = path.with_suffix(".part")
        try:
            storage.download_file(key, str(partial))
        except (ClientError, BotoCoreError, OSError) as error:
            partial.unlink(missing_ok=True)
            raise FatalPredictionError("No se pudieron descargar los pesos del modelo desde S3") from error
        partial.replace(path)
    return str(path)


def clamp(value: float) -> float:
    return min(max(float(value), 0.0), 1.0)


class YoloPredictor:
    def __init__(self, model: ModelRecord, project: Project):
        if YOLO_DEVICE == "none":
            raise FatalPredictionError("YOLO está deshabilitado en este servidor (YOLO_DEVICE=none)")
        project_type = ProjectType(project.project_type)
        if project_type not in MODEL_METHOD_PROJECT_TYPES["yolo"]:
            raise FatalPredictionError("El método YOLO solo admite proyectos de bounding boxes, segmentación o clasificación")
        config = model.config or {}
        if not config.get("weights_key"):
            raise FatalPredictionError("El modelo no tiene pesos .pt cargados")
        try:
            from ultralytics import YOLO
        except ImportError as error:
            raise FatalPredictionError("ultralytics no está instalado; instala el extra yolo-cpu o yolo-cuda") from error
        try:
            self.yolo = YOLO(cached_weights(config["weights_key"]))
        except FatalPredictionError:
            raise
        except Exception as error:
            raise FatalPredictionError("No se pudieron cargar los pesos: no parecen un modelo YOLO de Ultralytics válido") from error
        if project_type in SEGMENTATION_PROJECT_TYPES and self.yolo.task != "segment":
            raise FatalPredictionError("Un proyecto de segmentación necesita un modelo YOLO de segmentación (-seg)")
        self.project_type = project_type
        self.confidence = float(config.get("confidence", 0.25))
        self.device = "0" if YOLO_DEVICE == "cuda" else "cpu"
        by_name = {item["name"].strip().lower(): item["id"] for item in project.project_metadata.get("classes", [])}
        class_map = config.get("class_map", {})
        self.classes = {
            index: class_map.get(name, by_name.get(str(name).strip().lower()))
            for index, name in self.yolo.names.items()
        }
        if not any(class_id is not None for class_id in self.classes.values()):
            raise FatalPredictionError("Ninguna clase del modelo coincide con las del proyecto; configura el mapeo de clases")

    def predict(self, image: bytes) -> dict:
        try:
            with Image.open(BytesIO(image)) as source:
                picture = source.convert("RGB")
        except Exception as error:
            raise PredictionError("No se pudo leer la imagen") from error
        try:
            result = self.yolo.predict(picture, conf=self.confidence, device=self.device, verbose=False)[0]
        except Exception as error:
            raise PredictionError("La inferencia YOLO falló para esta imagen") from error
        if self.project_type == ProjectType.CLASSIFICATION:
            return {"annotations": self.classification(result)}
        return {"annotations": self.detections(result)}

    def classification(self, result) -> list[dict]:
        if result.probs is None:
            raise FatalPredictionError("Un proyecto de clasificación necesita un modelo YOLO de clasificación (-cls)")
        class_id = self.classes.get(int(result.probs.top1))
        if class_id is None or float(result.probs.top1conf) < self.confidence:
            return []
        return [{"class_id": class_id, "type": "classification"}]

    def detections(self, result) -> list[dict]:
        if result.boxes is None:
            raise FatalPredictionError("Un proyecto de bounding boxes necesita un modelo YOLO de detección o segmentación")
        polygons = result.masks.xyn if result.masks is not None else None
        annotations = []
        for index, (box, cls) in enumerate(zip(result.boxes.xyxyn.tolist(), result.boxes.cls.tolist())):
            class_id = self.classes.get(int(cls))
            if class_id is None:
                continue
            if polygons is not None and index < len(polygons) and len(polygons[index]) >= 3:
                points = polygons[index].tolist()
                step = max(1, -(-len(points) // MAX_POLYGON_POINTS))
                points = [{"x": clamp(x), "y": clamp(y)} for x, y in points[::step]]
                if len(points) >= 3:
                    annotations.append({"class_id": class_id, "type": "polygon", "points": points})
                    continue
            if self.project_type in SEGMENTATION_PROJECT_TYPES:
                continue
            x1, y1, x2, y2 = (clamp(value) for value in box)
            if x2 - x1 <= 0 or y2 - y1 <= 0:
                continue
            annotations.append({"class_id": class_id, "type": "box", "x": x1, "y": y1, "width": min(x2 - x1, 1 - x1), "height": min(y2 - y1, 1 - y1)})
        return annotations
