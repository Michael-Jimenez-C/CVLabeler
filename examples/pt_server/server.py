"""Servidor mínimo para preetiquetar en CVLabeler con un .pt propio, mediante el método «API externa».

    MODEL_API_KEY=una-clave python server.py mis_pesos.pt

Para otro tipo de modelo, cambia solo `load_model` y `predict`. Cargar un .pt puede ejecutar código:
usa únicamente archivos de confianza.
"""

import hmac
import io
import json
import os
import queue
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "9100"))
API_KEY = os.environ.get("MODEL_API_KEY", "")
MAX_BODY_BYTES = 20 * 1024 * 1024
MAX_POINTS = 1000  # máximo de vértices por polígono en CVLabeler


# --- Adapta estas dos funciones a tu modelo ---------------------------------------------------------


def load_model(path: str):
    """Modelo de Ultralytics, también con capas propias: sus clases deben poder importarse desde aquí.

    Para un modelo de PyTorch cualquiera: `return torch.load(path, weights_only=False).eval()`.
    """
    from ultralytics import YOLO

    return YOLO(path)


def predict(model, image: Image.Image, options: dict) -> list[dict]:
    """Devuelve las anotaciones con `name` (nombre de la clase) y coordenadas normalizadas entre 0 y 1.

    {"name": "car", "type": "box", "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4}   (x, y: esquina superior izquierda)
    {"name": "car", "type": "polygon", "points": [{"x": 0.1, "y": 0.2}, ...]}         (al menos 3 puntos)
    {"name": "car", "type": "classification"}                                         (una como máximo)

    Todas admiten `confidence` (opcional, entre 0 y 1): el editor la muestra junto a la predicción.

    `options` es el «Body JSON personalizado» configurado en CVLabeler, por ejemplo {"confidence": 0.4}.
    """
    result = model.predict(image, conf=float(options.get("confidence", 0.25)), verbose=False)[0]
    if result.probs is not None:
        return [{"name": result.names[result.probs.top1], "type": "classification", "confidence": clamp(result.probs.top1conf)}]
    annotations = []
    polygons = result.masks.xyn if result.masks is not None else None
    for index, (box, class_index, conf) in enumerate(zip(result.boxes.xyxyn.tolist(), result.boxes.cls.tolist(), result.boxes.conf.tolist())):
        name = result.names[int(class_index)]
        if polygons is not None:
            points = polygons[index].tolist()
            points = points[:: max(1, -(-len(points) // MAX_POINTS))]
            if len(points) >= 3:
                annotations.append({"name": name, "type": "polygon", "points": [{"x": clamp(x), "y": clamp(y)} for x, y in points], "confidence": clamp(conf)})
            continue
        x1, y1, x2, y2 = map(clamp, box)
        if x2 > x1 and y2 > y1:
            annotations.append({"name": name, "type": "box", "x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1, "confidence": clamp(conf)})
    return annotations


# --- Integración con CVLabeler ----------------------------------------------------------------------


def clamp(value: float) -> float:
    return min(max(float(value), 0.0), 1.0)


def fetch(url: str, token: str, body: dict | None = None) -> bytes:
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    data = json.dumps(body).encode() if body is not None else None
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=60) as response:
        return response.read()


def to_cvlabeler(annotations: list[dict], job: dict) -> list[dict]:
    """Cambia el nombre de la clase por su id y descarta las clases y los tipos que el proyecto no admite."""
    class_ids = {item["name"].strip().lower(): item["id"] for item in job["project"]["classes"]}
    accepted = job["accepted_labels"]["annotation_types"]
    return [
        {"class_id": class_ids[item["name"].strip().lower()], **{key: value for key, value in item.items() if key != "name"}}
        for item in annotations
        if item["type"] in accepted and item["name"].strip().lower() in class_ids
    ]


def process(model, job: dict) -> None:
    for task in job["tasks"]:
        try:
            image = Image.open(io.BytesIO(fetch(task["image_url"], job["token"]))).convert("RGB")
            result = {"task_id": task["task_id"], "annotations": to_cvlabeler(predict(model, image, job), job)}
            summary = json.loads(fetch(job["results_url"], job["token"], {"results": [result]}))
            print(f"{task['name']}: {len(result['annotations'])} anotaciones", summary["rejected"] or "", flush=True)
        except Exception as error:  # una imagen fallida no detiene el resto
            print(f"{task.get('name')}: {type(error).__name__}: {error}", file=sys.stderr, flush=True)


def make_handler(jobs: queue.Queue):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {API_KEY}".encode()):
                return self.reply(401, {"error": "API key no válida"})
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 0 < length <= MAX_BODY_BYTES:
                    raise ValueError
                job = json.loads(self.rfile.read(length))
                if not {"token", "results_url", "accepted_labels", "project", "tasks"} <= job.keys():
                    raise ValueError
            except (ValueError, AttributeError):
                return self.reply(400, {"error": "Solicitud no válida"})
            jobs.put(job)
            self.reply(200, {"status": "received"})  # los resultados se envían después a results_url

        def reply(self, status: int, body: dict) -> None:
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def main() -> None:
    if len(sys.argv) != 2 or not API_KEY:
        sys.exit("Uso: MODEL_API_KEY=una-clave python server.py mis_pesos.pt")
    model = load_model(sys.argv[1])
    jobs: queue.Queue = queue.Queue()

    def work() -> None:
        while True:
            process(model, jobs.get())

    threading.Thread(target=work, daemon=True).start()  # un solo hilo usa el modelo
    print(f"Modelo listo en http://{HOST}:{PORT}/predict", flush=True)
    try:
        ThreadingHTTPServer((HOST, PORT), make_handler(jobs)).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
