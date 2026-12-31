"""Segmentación asistida del editor: convierte los puntos marcados sobre un objeto en su máscara con SAM.

La inferencia corre en un proceso hijo de la app, no en la cola del worker: el editor espera la respuesta, y así un
fallo de PyTorch o la falta de memoria no detienen la API. El proceso conserva el embedding de las últimas imágenes,
que es la parte lenta; cada consulta posterior sobre la misma imagen solo decodifica la máscara.
"""

import asyncio
import os
import threading
from collections import OrderedDict
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from io import BytesIO
from multiprocessing import get_context, parent_process

import cv2
import numpy as np
from PIL import Image

from cvlabeler.config import BASE_DIR, MODEL_CACHE_DIR, SAM_MODEL, YOLO_DEVICE
from cvlabeler.domain import SEGMENTATION_PROJECT_TYPES, ProjectType
from cvlabeler.infrastructure import storage

ASSISTED_PROJECT_TYPES = SEGMENTATION_PROJECT_TYPES | {ProjectType.BOUNDING_BOXES}
IMAGE_SIZE = 1024  # entrada de SAM: con más resolución la máscara no gana detalle
CACHED_IMAGES = 16
MIN_PART = 0.01  # partes y huecos menores que esta fracción del contorno mayor son ruido
TIMEOUT_SECONDS = 120  # la primera consulta puede descargar los pesos

Points = list[tuple[float, float, bool]]


class AssistedError(Exception):
    pass


def enabled() -> bool:
    return YOLO_DEVICE != "none" and SAM_MODEL != "none"


# --- Proceso de inferencia ---

_predictor = None
_images: OrderedDict[str, tuple] = OrderedDict()


def _exit_with_parent() -> None:
    parent_process().join()
    os._exit(0)


def _start() -> None:
    threading.Thread(target=_exit_with_parent, daemon=True).start()


def _load():
    try:
        from ultralytics import SAM
        from ultralytics.utils.downloads import attempt_download_asset
    except ImportError as error:
        raise AssistedError("ultralytics no está instalado; instala el extra yolo-cpu o yolo-cuda") from error
    path = BASE_DIR / SAM_MODEL
    try:
        if not path.exists():
            MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            path = MODEL_CACHE_DIR / SAM_MODEL
            attempt_download_asset(path)
        sam = SAM(str(path))
        overrides = {"conf": 0, "task": "segment", "mode": "predict", "imgsz": IMAGE_SIZE, "retina_masks": True, "save": False, "verbose": False}
        predictor = sam._smart_load("predictor")(overrides={**overrides, "device": "0" if YOLO_DEVICE == "cuda" else "cpu"})
        predictor.setup_model(sam.model, verbose=False)
    except Exception as error:
        raise AssistedError(f"No se pudo cargar el modelo de segmentación asistida ({SAM_MODEL})") from error
    if YOLO_DEVICE == "cpu":
        import torch

        torch.set_num_threads(max(1, (os.cpu_count() or 2) // 2))  # Ultralytics fija los suyos al preparar el modelo
    return predictor


def _open_image(key: str) -> np.ndarray:
    try:
        content, _ = storage.download_image(key)
        with Image.open(BytesIO(content)) as source:
            source.draft("RGB", (IMAGE_SIZE, IMAGE_SIZE))
            picture = source.convert("RGB")
    except Exception as error:
        raise AssistedError("No se pudo leer la imagen") from error
    picture.thumbnail((IMAGE_SIZE, IMAGE_SIZE))
    return np.ascontiguousarray(np.asarray(picture)[..., ::-1])


def mask_rings(mask: np.ndarray) -> list[list[dict]]:
    """Contornos normalizados de una máscara binaria, con relleno par-impar y sin motas."""
    height, width = mask.shape
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    areas = [cv2.contourArea(contour) for contour in contours]
    smallest = max(areas, default=0) * MIN_PART
    rings = []
    for contour, area in zip(contours, areas):
        if area <= smallest:
            continue
        ring = cv2.approxPolyDP(contour, 1, True)[:, 0]
        if len(ring) >= 3:
            # Los contornos de OpenCV pasan por el centro de los píxeles.
            rings.append([{"x": round((x + 0.5) / width, 5), "y": round((y + 0.5) / height, 5)} for x, y in ring.tolist()])
    return rings


def _segment(key: str, points: Points) -> list[list[dict]]:
    global _predictor
    if _predictor is None:
        _predictor = _load()
    try:
        if key in _images:
            _images.move_to_end(key)
            _predictor.dataset, _predictor.features = _images[key]
        else:
            _predictor.set_image(_open_image(key))
            _images[key] = (_predictor.dataset, _predictor.features)
            if len(_images) > CACHED_IMAGES:
                _images.popitem(last=False)
        if not points:
            return []
        height, width = _predictor.dataset.im0[0].shape[:2]
        # Un único objeto con todos sus puntos: 1 lo incluye y 0 lo excluye.
        result = _predictor(points=[[[x * width, y * height] for x, y, _ in points]], labels=[[int(include) for *_, include in points]])[0]
    except AssistedError:
        raise
    except Exception as error:
        raise AssistedError("La segmentación asistida falló para esta imagen") from error
    if result.masks is None or not len(result.masks.data):
        return []
    return mask_rings(result.masks.data[0].cpu().numpy())


# --- Proceso de la app ---

_pool: ProcessPoolExecutor | None = None


async def segment(key: str, points: Points) -> list[list[dict]]:
    """Máscara del objeto marcado por `points`; sin puntos solo prepara la imagen y devuelve una lista vacía."""
    global _pool
    if _pool is None:
        _pool = ProcessPoolExecutor(max_workers=1, mp_context=get_context("spawn"), initializer=_start)
    pool = _pool
    try:
        # Se espera sin ocupar un hilo: el primer uso puede tardar varios segundos.
        return await asyncio.wait_for(asyncio.wrap_future(pool.submit(_segment, key, points)), TIMEOUT_SECONDS)
    except BrokenProcessPool as error:
        if _pool is pool:
            _pool = None  # la siguiente consulta arranca otro proceso
        raise AssistedError("El proceso de segmentación asistida se detuvo; vuelve a intentarlo") from error
    except TimeoutError as error:
        raise AssistedError("La segmentación asistida tardó demasiado") from error
