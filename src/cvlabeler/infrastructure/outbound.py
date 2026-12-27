"""Peticiones salientes a las URLs que configuran los usuarios en los modelos de preetiquetado."""

import ipaddress
import socket
import urllib.request
from urllib.parse import urlsplit

from cvlabeler.config import MODEL_ALLOW_LOCAL_URLS

# El frontend muestra este mismo mensaje (frontend/src/modelUrl.ts).
LOCAL_URL_MESSAGE = "Este servidor no permite URLs locales o de red interna para los modelos"


def is_public_address(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_global and not ip.is_multicast


def check_model_url(url: str) -> None:
    """Lanza ValueError si las URLs locales están deshabilitadas y el host es, o resuelve a, una dirección no pública."""
    if MODEL_ALLOW_LOCAL_URLS:
        return
    try:
        parts = urlsplit(url)
        host, port = parts.hostname, parts.port
    except ValueError as error:
        raise ValueError("La URL del modelo no es válida") from error
    if not host or "%" in host:  # urllib decodifica el host: con «%» se validaría uno distinto del que se llama
        raise ValueError("La URL del modelo no es válida")
    try:
        resolved = socket.getaddrinfo(host, port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as error:
        raise ValueError(f"No se pudo resolver el host de la URL del modelo: {host}") from error
    if not resolved or not all(is_public_address(item[4][0]) for item in resolved):
        raise ValueError(LOCAL_URL_MESSAGE)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Una redirección podría llevar la petición, y la API key, a un host sin validar: se trata como error HTTP."""

    def redirect_request(self, *args, **kwargs):
        return None


def open_model_url(request: urllib.request.Request, timeout: float):
    return urllib.request.build_opener(NoRedirect).open(request, timeout=timeout)
