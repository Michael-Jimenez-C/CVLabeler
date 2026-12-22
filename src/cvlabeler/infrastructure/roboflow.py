"""Cliente mínimo de la API REST de Roboflow (https://api.roboflow.com) con `urllib`.

La API key va en la cabecera `Authorization: Bearer`, la vía que la documentación recomienda frente
al parámetro `api_key` heredado, para que no quede en URLs ni logs. Cada key pertenece a un único
workspace de Roboflow; `GET /` devuelve cuál es.
"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

API_URL = "https://api.roboflow.com"
TIMEOUT_SECONDS = 60
DOWNLOAD_TIMEOUT_SECONDS = 300
MAX_JSON_BYTES = 50 * 1024 * 1024
SLUG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")


class RoboflowError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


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


def request_json(path: str, api_key: str) -> tuple[int, dict]:
    """GET a `API_URL + path`; devuelve el código (200 o 202) y el JSON. Los errores se traducen a RoboflowError."""
    request = urllib.request.Request(
        API_URL + path,
        headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json", "User-Agent": "cvlabeler"},
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            body = response.read(MAX_JSON_BYTES + 1)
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
            raise RoboflowError("Roboflow limitó las solicitudes; inténtalo más tarde", 429) from error
        raise RoboflowError(f"Roboflow respondió con error {error.code}" + (f": {detail}" if detail else ""), error.code) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise RoboflowError("No se pudo conectar con Roboflow") from error
    if len(body) > MAX_JSON_BYTES:
        raise RoboflowError("La respuesta de Roboflow es demasiado grande")
    try:
        data = json.loads(body)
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

