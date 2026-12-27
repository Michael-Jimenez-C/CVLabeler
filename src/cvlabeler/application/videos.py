"""Videos subidos como recurso: comprobación del archivo, dimensiones y miniatura."""

import os
from typing import BinaryIO

# Un archivo subido nunca debe hacer que FFmpeg abra otra dirección.
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "protocol_whitelist;file")

import cv2  # noqa: E402

from cvlabeler.application.exporters import make_thumbnail  # noqa: E402

MAX_VIDEO_BYTES = 500 * 1024 * 1024
MAX_FRAME_PIXELS = 8192 * 4320
THUMBNAIL_MS = 1000  # el primer fotograma suele ser negro
# Imágenes que comparten contenedor con MP4.
IMAGE_BRANDS = {b"avif", b"avis", b"heic", b"heix", b"hevc", b"heim", b"heis", b"mif1", b"msf1"}


def video_content_type(stream: BinaryIO) -> str | None:
    """Tipo según la cabecera del archivo, o `None` si no es MP4 ni WebM. Deja el stream al principio.

    Comprobarla antes de abrir el archivo impide que FFmpeg interprete listas de reproducción u otros formatos.
    """
    header = stream.read(64)
    stream.seek(0)
    if header[4:8] == b"ftyp" and header[8:12] not in IMAGE_BRANDS:
        return "video/mp4"
    if header[:4] == b"\x1aE\xdf\xa3" and b"webm" in header:
        return "video/webm"
    return None


def read_video(path: str) -> tuple[int, int, bytes]:
    """Ancho y alto de un fotograma, con la rotación aplicada, y su miniatura JPEG."""
    capture = cv2.VideoCapture(path, cv2.CAP_FFMPEG)
    try:
        if not capture.isOpened():
            raise ValueError("El archivo no es un video válido")
        if capture.get(cv2.CAP_PROP_FRAME_WIDTH) * capture.get(cv2.CAP_PROP_FRAME_HEIGHT) > MAX_FRAME_PIXELS:
            raise ValueError("La resolución del video es demasiado grande")
        valid, first = capture.read()
        if not valid:
            raise ValueError("No se pudo leer ningún fotograma del video")
        capture.set(cv2.CAP_PROP_POS_MSEC, THUMBNAIL_MS)
        valid, later = capture.read()
        frame = later if valid else first
    except cv2.error as error:
        raise ValueError("El archivo no es un video válido") from error
    finally:
        capture.release()
    encoded, data = cv2.imencode(".jpg", frame)
    thumbnail = make_thumbnail(data.tobytes()) if encoded else None
    if thumbnail is None:
        raise ValueError("No se pudo leer ningún fotograma del video")
    height, width = frame.shape[:2]
    return width, height, thumbnail
