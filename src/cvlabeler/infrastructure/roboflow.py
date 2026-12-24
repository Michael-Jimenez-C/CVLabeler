"""Cliente mínimo de la API REST de Roboflow (https://api.roboflow.com) con `urllib`.

La API key va en la cabecera `Authorization: Bearer`, la vía que la documentación recomienda frente
al parámetro `api_key` heredado, para que no quede en URLs ni logs. Cada key pertenece a un único
workspace de Roboflow; `GET /` devuelve cuál es.
"""

import io
import json
import re
import urllib.error
import urllib.parse
import urllib.request

API_URL = "https://api.roboflow.com"
TIMEOUT_SECONDS = 60
DOWNLOAD_TIMEOUT_SECONDS = 300
MAX_JSON_BYTES = 50 * 1024 * 1024
SEARCH_PAGE = 250
SLUG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")


class RoboflowError(Exception):
    def __init__(self, message: str, status: int | None = None, retry_after: int = 0):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


def valid_slug(value: str) -> bool:
    return bool(SLUG.fullmatch(value or ""))


def error_message(body: bytes) -> str | None:
    try:
        data = json.loads(body)
    except ValueError:
        return None
    error = data.get("error") if isinstance(data, dict) else None
    if isinstance(error, dict):
        error = error.get("message")
    if not isinstance(error, str) and isinstance(data, dict):
        error = data.get("message")
    return error[:300] if isinstance(error, str) else None


def request_json(path: str, api_key: str, body: dict | None = None) -> tuple[int, dict]:
    """GET (o POST si hay `body`) a `API_URL + path`; devuelve el código (200 o 202) y el JSON. Los errores se traducen a RoboflowError."""
    request = urllib.request.Request(
        API_URL + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": "cvlabeler",
            **({"Content-Type": "application/json"} if body is not None else {}),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            content = response.read(MAX_JSON_BYTES + 1)
            status = response.status
    except urllib.error.HTTPError as error:
        detail = error_message(error.read(65536))
        if error.code == 401:
            raise RoboflowError("Roboflow rechazó la API key" + (f": {detail}" if detail else ""), 401) from error
        if error.code == 403:
            raise RoboflowError("La API key no tiene permiso para este recurso de Roboflow" + (f": {detail}" if detail else ""), 403) from error
        if error.code == 404:
            raise RoboflowError("Roboflow no encontró el workspace, proyecto o versión" + (f": {detail}" if detail else ""), 404) from error
        if error.code == 429:
            retry_after = error.headers.get("Retry-After") or ""
            raise RoboflowError("Roboflow limitó las solicitudes; inténtalo más tarde", 429, int(retry_after) if retry_after.isdigit() else 0) from error
        raise RoboflowError(f"Roboflow respondió con error {error.code}" + (f": {detail}" if detail else ""), error.code) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise RoboflowError("No se pudo conectar con Roboflow") from error
    if len(content) > MAX_JSON_BYTES:
        raise RoboflowError("La respuesta de Roboflow es demasiado grande")
    try:
        data = json.loads(content)
    except ValueError as error:
        raise RoboflowError("Roboflow devolvió una respuesta que no es JSON") from error
    if not isinstance(data, dict):
        raise RoboflowError("Roboflow devolvió una respuesta inesperada")
    return status, data


def quote(*parts: str) -> str:
    return "/" + "/".join(urllib.parse.quote(part, safe="") for part in parts)


def key_workspace(api_key: str) -> str:
    _, data = request_json("/", api_key)
    workspace = data.get("workspace")
    if not isinstance(workspace, str) or not workspace:
        raise RoboflowError("La API key no está asociada a ningún workspace de Roboflow")
    return workspace


def get_workspace(api_key: str, workspace: str) -> dict:
    _, data = request_json(quote(workspace), api_key)
    return data.get("workspace") or {}


def get_project(api_key: str, workspace: str, project: str) -> dict:
    _, data = request_json(quote(workspace, project), api_key)
    return data


def list_items(api_key: str, workspace: str, project: str, collection: str) -> list[dict]:
    """Jobs de anotación (`jobs`) o batches de subida (`batches`) del proyecto."""
    _, data = request_json(quote(workspace, project, collection), api_key)
    return [item for item in data.get(collection) or [] if isinstance(item, dict) and item.get("id")]


def search_image_ids(api_key: str, workspace: str, project: str, filters: dict, offset: int) -> tuple[list[str], int]:
    """Una página de la búsqueda de imágenes del proyecto: sus ids y el total de coincidencias."""
    _, data = request_json(quote(workspace, project, "search"), api_key, {**filters, "fields": ["id"], "offset": offset, "limit": SEARCH_PAGE})
    ids = [str(item["id"]) for item in data.get("results") or [] if isinstance(item, dict) and item.get("id")]
    return ids, int(data.get("total") or 0)


def get_image(api_key: str, workspace: str, project: str, image_id: str) -> dict:
    _, data = request_json(quote(workspace, project, "images", image_id) + "?include=annotation", api_key)
    image = data.get("image")
    if not isinstance(image, dict):
        raise RoboflowError("Roboflow no devolvió la imagen", 404)
    return image


def download_image(url: str, max_bytes: int) -> bytes:
    """Descarga una imagen sin enviar la API key; lee como máximo `max_bytes + 1` para detectar las que lo superan."""
    if not url.startswith("https://"):
        raise RoboflowError("Roboflow devolvió un enlace de imagen no válido", 404)
    request = urllib.request.Request(url, headers={"User-Agent": "cvlabeler"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return response.read(max_bytes + 1)
    except urllib.error.HTTPError as error:
        raise RoboflowError(f"No se pudo descargar una imagen de Roboflow (error {error.code})", error.code) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise RoboflowError("Se interrumpió la descarga de una imagen de Roboflow") from error


class RemoteFile(io.RawIOBase):
    """Archivo remoto de solo lectura por rangos: permite abrir un export y leer sus anotaciones sin bajar las imágenes."""

    def __init__(self, url: str):
        if not url.startswith("https://"):
            raise RoboflowError("Roboflow devolvió un enlace de descarga no válido")
        self.url = url
        self.position = 0
        self.size = 0
        self.fetch(0, 0)

    def fetch(self, start: int, end: int) -> bytes:
        request = urllib.request.Request(self.url, headers={"User-Agent": "cvlabeler", "Range": f"bytes={start}-{end}"})
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                total = (response.headers.get("Content-Range") or "").rpartition("/")[2]
                if response.status != 206 or not total.isdigit():
                    raise RoboflowError("El servidor de Roboflow no permite leer el export por partes", 416)  # no sirve reintentar
                self.size = int(total)
                return response.read(end - start + 1)
        except urllib.error.HTTPError as error:
            raise RoboflowError(f"No se pudo leer el export (error {error.code})", error.code) from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise RoboflowError("Se interrumpió la lectura del export de Roboflow") from error

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        self.position = max({io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[whence] + offset, 0)
        return self.position

    def readinto(self, buffer) -> int:
        if self.position >= self.size or not len(buffer):
            return 0
        data = self.fetch(self.position, min(self.size, self.position + len(buffer)) - 1)
        buffer[: len(data)] = data
        self.position += len(data)
        return len(data)


def request_export(api_key: str, workspace: str, project: str, version: int, export_format: str) -> tuple[bool, str | None, float | None]:
    """Pide el export de una versión. Devuelve (listo, enlace de descarga, progreso 0–1 si Roboflow lo informa)."""
    status, data = request_json(quote(workspace, project, str(version), export_format), api_key)
    export = data.get("export") if isinstance(data.get("export"), dict) else {}
    link = export.get("link")
    if status == 200 and isinstance(link, str) and link:
        if not link.startswith("https://"):
            raise RoboflowError("Roboflow devolvió un enlace de descarga no válido")
        return True, link, 1.0
    progress = data.get("progress")
    if isinstance(progress, dict):
        progress = progress.get("current")
    return False, None, float(progress) if isinstance(progress, (int, float)) else None


def download(link: str, destination, max_bytes: int, on_chunk=None) -> int:
    """Descarga el ZIP del export (sin la API key: el enlace ya trae su propia firma) en el archivo abierto `destination`."""
    request = urllib.request.Request(link, headers={"User-Agent": "cvlabeler"})
    written = 0
    try:
        with urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
            while chunk := response.read(1024 * 1024):
                written += len(chunk)
                if written > max_bytes:
                    raise RoboflowError(f"El export supera el máximo de {max_bytes // (1024 ** 3)} GB")
                destination.write(chunk)
                if on_chunk:
                    on_chunk()
    except urllib.error.HTTPError as error:
        raise RoboflowError(f"No se pudo descargar el export (error {error.code})", error.code) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise RoboflowError("Se interrumpió la descarga del export de Roboflow") from error
    return written
