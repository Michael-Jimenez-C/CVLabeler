"""Preetiquetado con LLMs de visión: una llamada por imagen con salida JSON estructurada.

Estrategias por tipo de proyecto: bounding boxes (cajas en píxeles de la imagen enviada,
normalizadas aquí) e image captioning. Presets: Claude (SDK oficial) y APIs compatibles con OpenAI.
"""

import base64
import json
import math
import re
import urllib.error
import urllib.request
from io import BytesIO

import anthropic
from PIL import Image

from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import ModelRecord, Project
from cvlabeler.infrastructure.outbound import check_model_url, open_model_url
from cvlabeler.infrastructure.secrets import SecretDecryptionError, decrypt_secret

REQUEST_TIMEOUT_SECONDS = 180
DEFAULT_CLAUDE_BASE_URL = "https://api.anthropic.com"
# Modelos con server-side fallback ante rechazos (beta server-side-fallback-2026-07-01).
FALLBACK_MODELS = {"claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}
# Claude 4.7 y posteriores procesan imágenes de hasta 2576 px / 4784 tokens visuales; el resto 1568 / 1568.
HIGH_RES_MODELS = re.compile(r"^claude-(fable|mythos|opus-5|opus-4-[78]|sonnet-5|haiku-5)")
OPENAI_MAX_EDGE = 1568

SYSTEM_PROMPT = (
    "Eres un asistente de etiquetado de datasets de visión por computadora. " "Analiza la imagen y responde únicamente con el JSON pedido, sin texto adicional."
)


class PredictionError(Exception):
    """Fallo de una imagen concreta; el resto de la solicitud continúa."""


class FatalPredictionError(Exception):
    """Fallo de configuración o credenciales; detiene toda la solicitud."""


def resized_size(width: int, height: int, max_edge: int, max_tokens: int) -> tuple[int, int]:
    """Tamaño al que Claude redimensiona una imagen; enviarla ya a este tamaño hace exactas las coordenadas."""

    def fits(w: int, h: int) -> bool:
        return math.ceil(w / 28) * 28 <= max_edge and math.ceil(h / 28) * 28 <= max_edge and math.ceil(w / 28) * math.ceil(h / 28) <= max_tokens

    if fits(width, height):
        return width, height
    if height > width:
        h, w = resized_size(height, width, max_edge, max_tokens)
        return w, h
    aspect = width / height
    lo, hi = 1, width
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if fits(mid, max(round(mid / aspect), 1)):
            lo = mid
        else:
            hi = mid
    return lo, max(round(lo / aspect), 1)


def prepare_image(data: bytes, size_for) -> tuple[str, int, int]:
    try:
        with Image.open(BytesIO(data)) as source:
            image = source.convert("RGB")
    except Exception as error:
        raise PredictionError("No se pudo leer la imagen") from error
    width, height = size_for(*image.size)
    if (width, height) != image.size:
        image = image.resize((width, height), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    image.save(buffer, "JPEG", quality=90)
    return base64.standard_b64encode(buffer.getvalue()).decode(), width, height


def task_spec(project: Project, instructions: str, width: int, height: int, box_format: str = "pixels") -> tuple[str, dict]:
    """Prompt y JSON schema según el tipo de proyecto.

    box_format "pixels" pide x_min/y_min/x_max/y_max en píxeles absolutos (Claude y compatibles con OpenAI);
    "box_2d" pide [ymin, xmin, ymax, xmax] normalizado a 0-1000, el formato con el que se entrena Gemini.
    """
    project_type = ProjectType(project.project_type)
    extra = f"\n\nInstrucciones adicionales del proyecto:\n{instructions}" if instructions.strip() else ""
    if project_type == ProjectType.IMAGE_CAPTIONING:
        prompt = "Escribe una descripción (caption) precisa y concisa del contenido de la imagen." + extra
        schema = {
            "type": "object",
            "properties": {"caption": {"type": "string"}},
            "required": ["caption"],
            "additionalProperties": False,
        }
        return prompt, schema
    classes = project.project_metadata.get("classes", [])
    class_lines = "\n".join(f"- class_id {item['id']}: {item['name']}" for item in classes)
    class_id = {"type": "integer", "enum": [item["id"] for item in classes]}
    if box_format == "box_2d":
        prompt = (
            f"Detecta cada instancia visible de estas clases:\n{class_lines}\n\n"
            "Para cada objeto devuelve su class_id y box_2d con la caja ajustada como [ymin, xmin, ymax, xmax] "
            "normalizada a 0-1000. Ignora objetos que no pertenezcan a ninguna clase. Si no hay ninguno, "
            "devuelve una lista vacía." + extra
        )
        box = {
            "type": "object",
            "properties": {
                "class_id": class_id,
                "box_2d": {"type": "array", "items": {"type": "integer"}, "minItems": 4, "maxItems": 4},
            },
            "required": ["class_id", "box_2d"],
            "additionalProperties": False,
        }
    else:
        prompt = (
            f"La imagen mide {width}x{height} píxeles. Detecta cada instancia visible de estas clases:\n{class_lines}\n\n"
            "Para cada objeto devuelve su class_id y la caja ajustada en coordenadas absolutas de píxeles "
            "(origen arriba a la izquierda): x_min, y_min, x_max, y_max. Ignora objetos que no pertenezcan a "
            "ninguna clase. Si no hay ninguno, devuelve una lista vacía." + extra
        )
        box = {
            "type": "object",
            "properties": {
                "class_id": class_id,
                "x_min": {"type": "number"},
                "y_min": {"type": "number"},
                "x_max": {"type": "number"},
                "y_max": {"type": "number"},
            },
            "required": ["class_id", "x_min", "y_min", "x_max", "y_max"],
            "additionalProperties": False,
        }
    schema = {
        "type": "object",
        "properties": {"objects": {"type": "array", "items": box}},
        "required": ["objects"],
        "additionalProperties": False,
    }
    return prompt, schema


def to_result(project: Project, output: dict, width: int, height: int) -> dict:
    if ProjectType(project.project_type) == ProjectType.IMAGE_CAPTIONING:
        caption = output.get("caption")
        if not isinstance(caption, str) or not caption.strip():
            raise PredictionError("El modelo no devolvió una descripción")
        return {"annotations": [], "caption": caption.strip()[:2000]}
    objects = output.get("objects")
    if not isinstance(objects, list):
        raise PredictionError("El modelo no devolvió la lista de objetos")
    class_ids = {item["id"] for item in project.project_metadata.get("classes", [])}
    annotations = []
    for item in objects:
        try:
            class_id = int(item["class_id"])
            if "box_2d" in item:
                y0, x0, y1, x1 = (float(value) for value in item["box_2d"])
                item = {"x_min": x0 * width / 1000, "y_min": y0 * height / 1000, "x_max": x1 * width / 1000, "y_max": y1 * height / 1000}
            x_min, x_max = sorted(min(max(float(item[key]), 0.0), width) for key in ("x_min", "x_max"))
            y_min, y_max = sorted(min(max(float(item[key]), 0.0), height) for key in ("y_min", "y_max"))
        except (KeyError, TypeError, ValueError):
            continue
        if class_id not in class_ids or x_max - x_min < 1 or y_max - y_min < 1:
            continue
        x, y = x_min / width, y_min / height
        annotations.append(
            {
                "class_id": class_id,
                "type": "box",
                "x": x,
                "y": y,
                "width": min((x_max - x_min) / width, 1 - x),
                "height": min((y_max - y_min) / height, 1 - y),
            }
        )
    return {"annotations": annotations}


def provider_error_message(error: urllib.error.HTTPError) -> str:
    """Extrae el mensaje de error del proveedor (formato OpenAI, o la lista que devuelve Gemini), truncado."""
    try:
        data = json.loads(error.read(4096))
    except (OSError, ValueError):
        return ""
    if isinstance(data, list) and data:
        data = data[0]
    message = data.get("error", {}).get("message") if isinstance(data, dict) and isinstance(data.get("error"), dict) else None
    return " ".join(str(message).split())[:300] if message else ""


def parse_json_text(text: str) -> dict:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    try:
        data = json.loads(cleaned)
    except ValueError as error:
        raise PredictionError("El modelo no devolvió JSON válido") from error
    if not isinstance(data, dict):
        raise PredictionError("El modelo no devolvió un objeto JSON")
    return data


class LlmPredictor:
    def __init__(self, model: ModelRecord, project: Project):
        if ProjectType(project.project_type) not in (ProjectType.BOUNDING_BOXES, ProjectType.IMAGE_CAPTIONING):
            raise FatalPredictionError("El método LLM solo admite proyectos de bounding boxes o image captioning")
        try:
            self.api_key = decrypt_secret(model.api_key)
        except SecretDecryptionError as error:
            raise FatalPredictionError(str(error)) from error
        if not self.api_key:
            raise FatalPredictionError("El modelo LLM no tiene token configurado")
        try:
            check_model_url(model.url or DEFAULT_CLAUDE_BASE_URL)
        except ValueError as error:
            raise FatalPredictionError(str(error)) from error
        self.model = model
        self.project = project
        self.config = model.config or {}
        self.preset = self.config.get("preset", "claude")
        if self.preset == "claude":
            self.client = anthropic.Anthropic(
                api_key=self.api_key,
                base_url=model.url or DEFAULT_CLAUDE_BASE_URL,
                max_retries=3,
                timeout=REQUEST_TIMEOUT_SECONDS,
                http_client=anthropic.DefaultHttpxClient(follow_redirects=False),
            )

    def predict(self, image: bytes) -> dict:
        if self.preset == "claude":
            model_id = self.config.get("model", "")
            limits = (2576, 4784) if HIGH_RES_MODELS.match(model_id) else (1568, 1568)
            data, width, height = prepare_image(image, lambda w, h: resized_size(w, h, *limits))
            prompt, schema = task_spec(self.project, self.config.get("instructions", ""), width, height)
            output = self.call_claude(data, prompt, schema)
        else:

            def openai_size(w: int, h: int) -> tuple[int, int]:
                scale = min(1.0, OPENAI_MAX_EDGE / max(w, h))
                return max(round(w * scale), 1), max(round(h * scale), 1)

            data, width, height = prepare_image(image, openai_size)
            box_format = "box_2d" if self.preset == "gemini" else "pixels"
            prompt, schema = task_spec(self.project, self.config.get("instructions", ""), width, height, box_format)
            output = self.call_openai(data, prompt, schema)
        return to_result(self.project, output, width, height)

    def call_claude(self, data: str, prompt: str, schema: dict) -> dict:
        model_id = self.config.get("model", "")
        output_config: dict = {"format": {"type": "json_schema", "schema": schema}}
        if self.config.get("effort", "medium") != "default":
            output_config["effort"] = self.config.get("effort", "medium")
        request = {
            "model": model_id,
            "max_tokens": 16000,
            "system": SYSTEM_PROMPT,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}},
                        {"type": "text", "text": prompt},
                    ],
                }
            ],
            "output_config": output_config,
        }
        try:
            if model_id in FALLBACK_MODELS and (self.model.url or DEFAULT_CLAUDE_BASE_URL).rstrip("/") == DEFAULT_CLAUDE_BASE_URL:
                response = self.client.beta.messages.create(betas=["server-side-fallback-2026-07-01"], fallbacks="default", **request)
            else:
                response = self.client.messages.create(**request)
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
            raise FatalPredictionError("Claude rechazó las credenciales configuradas") from error
        except anthropic.NotFoundError as error:
            raise FatalPredictionError(f"Modelo o endpoint no encontrado: {model_id}") from error
        except anthropic.BadRequestError as error:
            raise FatalPredictionError(f"Claude rechazó la configuración de la solicitud: {error.message}") from error
        except anthropic.RateLimitError as error:
            raise PredictionError("Límite de uso de Claude alcanzado tras varios reintentos") from error
        except anthropic.APIStatusError as error:
            raise PredictionError(f"Claude respondió HTTP {error.status_code}") from error
        except anthropic.APIConnectionError as error:
            raise PredictionError("No se pudo conectar con Claude") from error
        if response.stop_reason == "refusal":
            raise PredictionError("Claude declinó analizar la imagen")
        if response.stop_reason == "max_tokens":
            raise PredictionError("La respuesta de Claude se truncó por longitud")
        text = next((block.text for block in response.content if block.type == "text"), None)
        if text is None:
            raise PredictionError("Claude no devolvió texto")
        return parse_json_text(text)

    def call_openai(self, data: str, prompt: str, schema: dict) -> dict:
        body = {
            "model": self.config.get("model", ""),
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{data}"}},
                    ],
                },
            ],
            "response_format": {"type": "json_schema", "json_schema": {"name": "prelabel", "schema": schema, "strict": True}},
        }
        outgoing = urllib.request.Request(
            f"{self.model.url.rstrip('/')}/chat/completions",
            data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {self.api_key}", "User-Agent": "CVLabeler"},
            method="POST",
        )
        try:
            with open_model_url(outgoing, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                payload = json.loads(response.read(20 * 1024 * 1024))
        except urllib.error.HTTPError as error:
            detail = provider_error_message(error)
            if error.code in (400, 401, 403, 404):
                raise FatalPredictionError(f"El proveedor respondió HTTP {error.code}: {detail or 'revisa URL, modelo y token'}") from error
            raise PredictionError(f"El proveedor respondió HTTP {error.code}" + (f": {detail}" if detail else "")) from error
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            raise PredictionError("No se pudo obtener respuesta del proveedor") from error
        try:
            text = payload["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as error:
            raise PredictionError("Respuesta del proveedor sin contenido") from error
        if not isinstance(text, str):
            raise PredictionError("Respuesta del proveedor sin texto")
        return parse_json_text(text)
