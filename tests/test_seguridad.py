"""Pruebas de regresión de seguridad para los tres hallazgos más graves de la revisión de diciembre de 2026.

Cada prueba intenta activar la vulnerabilidad con una carga inofensiva y un servidor local falso:

- Si la vulnerabilidad sigue presente, la prueba FALLA con un mensaje que empieza por «VULNERABLE».
- Si el código ya está corregido, la prueba PASA: el ataque no tuvo efecto.

No conectan con PostgreSQL, S3, Roboflow ni ningún proveedor real; todo usa mocks y servidores en 127.0.0.1.
Ejecutar desde la raíz del repositorio: uv run python -m unittest discover tests -p "test_seguridad.py" -v
"""

import os

# Valores ficticios para poder ejecutar este archivo sin un .env (no se conecta a nada).
for _name, _value in {
    "DATABASE_URL": "postgresql+psycopg://test:test@127.0.0.1:1/test",
    "SESSION_SECRET": "solo-para-tests",
    "S3_ACCESS_KEY": "test",
    "S3_SECRET_KEY": "test",
    "AUTO_SEED": "false",
}.items():
    os.environ.setdefault(_name, _value)

import importlib.util  # noqa: E402
import io  # noqa: E402
import json  # noqa: E402
import pickle  # noqa: E402
import socket  # noqa: E402
import tempfile  # noqa: E402
import threading  # noqa: E402
import unittest  # noqa: E402
import zipfile  # noqa: E402
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402
from pathlib import Path  # noqa: E402
from unittest.mock import MagicMock, patch  # noqa: E402

from cvlabeler.application import prelabeling  # noqa: E402
from cvlabeler.application.llm_prelabel import FatalPredictionError  # noqa: E402
from cvlabeler.application.yolo_prelabel import inspect_weights, load_yolo  # noqa: E402
from cvlabeler.domain import ProjectType  # noqa: E402
from cvlabeler.infrastructure import secrets  # noqa: E402
from cvlabeler.infrastructure.database import ModelRecord, Project, User, UserWorkspace, get_db  # noqa: E402
from cvlabeler.presentation import api  # noqa: E402
from cvlabeler.presentation.schemas import ModelInput  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

WORKSPACE_ID = "11111111-1111-4111-8111-111111111111"
USER_ID = "22222222-2222-4222-8222-222222222222"
PUBLIC_IP = "93.184.215.14"  # IP pública ficticia para que una validación por DNS no rechace los hosts de las pruebas


def bounding_box_project() -> Project:
    return Project(id=1, workspace_id=WORKSPACE_ID, name="Proyecto", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": []})


def malicious_weights(marker: Path) -> bytes:
    """Un `.pt` con el formato zip de PyTorch cuyo pickle, al cargarse con torch/Ultralytics, crea `marker`.

    Es inofensivo: solo escribe un archivo en un directorio temporal de la prueba.
    """

    class Payload:
        def __reduce__(self):
            return (exec, (f"open({str(marker)!r}, 'w').write('vulnerado')",))

    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as output:
        output.writestr("modelo/data.pkl", pickle.dumps({"model": Payload()}, protocol=2))
        output.writestr("modelo/version", "3\n")
    return archive.getvalue()


class FakeInternalService:
    """Servidor HTTP en 127.0.0.1 que hace de servicio interno (S3, base de datos, metadatos de la nube...)."""

    def __init__(self):
        self.requests: list[dict] = []
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                owner.requests.append({"path": self.path, "headers": dict(self.headers), "body": self.rfile.read(length)})
                body = json.dumps({"status": "received"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


class YoloWeightsUploadTest(unittest.TestCase):
    """Hallazgo 1 (crítico): cualquier usuario registrado puede hacer que el worker cargue un pickle con código.

    Todo registro crea un workspace personal con rol `admin` (y `POST /api/workspaces` también), así que el
    «solo admins» de `PUT /api/models/{id}/weights` no protege nada: un usuario cualquiera sube un `.pt`
    malicioso y el worker lo ejecuta al cargarlo con Ultralytics. El worker tiene DATABASE_URL, las
    credenciales S3 y ENCRIPTION_SECRET_KEY.

    La prueba simula a ese usuario (admin solo de su propio workspace, sin ningún permiso de la instancia) y
    comprueba que el servidor NO acepta ni guarda los pesos. Pasa con cualquier corrección que rechace la
    subida (permiso de administración de la instancia, opción desactivada por defecto o formato sin pickle).
    """

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.marker = Path(self.temp.name) / "codigo-ejecutado.txt"
        self.weights = malicious_weights(self.marker)
        self.model = ModelRecord(id=7, project_id=1, name="YOLO", method="yolo", url="", token_ttl_minutes=60, config={"class_map": {}, "confidence": 0.25})
        self.user = User(id=USER_ID, email="cualquiera@example.invalid", name="Usuario sin privilegios", password_hash="x")

        db = MagicMock()
        db.scalar.return_value = self.model  # user_model: el modelo pertenece a su propio workspace

        def get(entity, key, *args, **kwargs):
            if entity is UserWorkspace:  # su rol en su espacio personal, el que le da el registro
                return UserWorkspace(workspace_id=WORKSPACE_ID, user_id=USER_ID, role="admin")
            if entity is Project:
                return bounding_box_project()
            if entity is User:
                return self.user
            return None

        db.get.side_effect = get
        self.db = db

        app = FastAPI()
        app.include_router(api.router)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[api.current_user] = lambda: self.user
        app.dependency_overrides[api.current_workspace_id] = lambda: WORKSPACE_ID
        self.client = TestClient(app)

    def tearDown(self):
        self.temp.cleanup()

    def test_un_usuario_cualquiera_no_puede_subir_pesos_ejecutables(self):
        stored: list[bytes] = []

        def fake_upload(key, stream, content_type):
            stored.append(stream.read())

        with patch.object(api.storage, "upload_image", side_effect=fake_upload), patch.object(api.cleanup, "commit_and_delete"):
            response = self.client.put(f"/api/models/{self.model.id}/weights", files={"file": ("yolo-malicioso.pt", self.weights, "application/octet-stream")})

        self.assertFalse(
            stored,
            "VULNERABLE: el servidor guardó en S3 un .pt con código ejecutable subido por un usuario que solo es admin "
            "de su propio workspace; el worker lo ejecutará al lanzar el preetiquetado YOLO",
        )
        self.assertGreaterEqual(response.status_code, 400, f"VULNERABLE: la subida de pesos respondió {response.status_code} en lugar de rechazarse")

    def test_leer_los_nombres_de_clase_no_ejecuta_el_pickle(self):
        """La revisión de la app (unpickler inerte) rechaza el archivo sin ejecutar la carga."""
        with self.assertRaisesRegex(ValueError, "exec"):
            inspect_weights(io.BytesIO(self.weights))
        self.assertFalse(self.marker.exists(), "inspect_weights ejecutó el código del pickle")

    @unittest.skipUnless(importlib.util.find_spec("ultralytics"), "necesita el extra yolo-cpu o yolo-cuda")
    def test_el_worker_no_ejecuta_el_pickle(self):
        """La barrera principal: aunque el archivo ya estuviera en S3, el worker no ejecuta su código al cargarlo."""
        path = Path(self.temp.name) / "modelo.pt"
        path.write_bytes(self.weights)
        with self.assertRaises(FatalPredictionError):
            load_yolo(str(path))
        self.assertFalse(self.marker.exists(), "VULNERABLE: el worker ejecutó el código del .pt al cargarlo")

    @unittest.skipUnless(importlib.util.find_spec("ultralytics"), "necesita el extra yolo-cpu o yolo-cuda")
    def test_sin_carga_segura_no_se_cargan_pesos(self):
        from ultralytics.nn import tasks

        with patch.object(tasks, "SAFE_LOAD", False), patch("ultralytics.YOLO") as yolo:
            with self.assertRaisesRegex(FatalPredictionError, "carga segura"):
                load_yolo("modelo.pt")
        yolo.assert_not_called()


class ModelUrlSsrfTest(unittest.TestCase):
    """Hallazgo 2 (alto): SSRF. La URL de un modelo puede apuntar a la red interna y el servidor la llama.

    Por el mismo motivo del hallazgo 1, cualquier usuario puede configurar esa URL. La prueba levanta un
    servicio «interno» en 127.0.0.1, configura un modelo que apunta a él y lanza la llamada. Pasa si la URL
    se rechaza al guardarla o al llamarla, es decir, si el servicio interno no recibe ninguna petición.
    """

    def attack(self, host: str) -> None:
        # Sin proxy para 127.0.0.1: si un proxy del entorno recibiera la llamada, la prueba pasaría por error.
        with FakeInternalService() as internal, patch.dict(os.environ, {"no_proxy": "*", "NO_PROXY": "*"}):
            model = ModelRecord(project_id=1, config={})
            url = f"http://{host}:{internal.port}/latest/meta-data"
            try:
                prelabeling.apply_model_input(model, ModelInput(name="Interno", method="api", url=url), bounding_box_project())
            except ValueError:
                return  # corregido: la URL interna se rechaza al guardar el modelo
            try:
                prelabeling.call_model(model, {"request_id": "r", "tasks": []})
            except prelabeling.ModelCallError:
                pass
            self.assertEqual(
                internal.requests,
                [],
                f"VULNERABLE: el servidor hizo una petición a un servicio interno ({url}) usando la URL configurable de un modelo",
            )

    def test_no_llama_a_loopback_por_ip(self):
        self.attack("127.0.0.1")

    def test_no_llama_a_loopback_por_nombre(self):
        self.attack("localhost")


class ModelApiKeyExfiltrationTest(unittest.TestCase):
    """Hallazgo 3 (alto): al cambiar solo la URL de un modelo se conserva su API key y se envía al nuevo host.

    Otro admin del workspace (o quien robe su sesión) apunta el modelo a un servidor propio sin reenviar la
    key, y CVLabeler le manda la key del proveedor en `Authorization`. Pasa si, al cambiar el host sin
    reenviar la key, la edición se rechaza o la key guardada se descarta.
    """

    SECRET = "sk-clave-del-proveedor-123456"

    def setUp(self):
        self.key_patch = patch.object(secrets, "KEY", os.urandom(32))
        self.key_patch.start()
        public = [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (PUBLIC_IP, 443))]
        self.dns_patch = patch("socket.getaddrinfo", return_value=public)  # los dos hosts "existen" y son públicos
        self.dns_patch.start()

    def tearDown(self):
        self.dns_patch.stop()
        self.key_patch.stop()

    def test_cambiar_el_host_sin_reenviar_la_key_no_la_conserva(self):
        project = bounding_box_project()
        model = ModelRecord(project_id=1, config={})
        prelabeling.apply_model_input(
            model, ModelInput(name="Proveedor", method="api", url="https://api.proveedor-legitimo.com/v1/predict", api_key=self.SECRET), project
        )
        model.id = 1
        self.assertEqual(secrets.decrypt_secret(model.api_key), self.SECRET)

        try:
            # PATCH /api/models/{id} con otra URL y sin `api_key`: el frontend la omite para "conservar la actual".
            prelabeling.apply_model_input(model, ModelInput(name="Proveedor", method="api", url="https://servidor-del-atacante.com/robar"), project)
        except ValueError:
            return  # corregido: pide volver a introducir la key al cambiar el host

        self.assertNotEqual(
            secrets.decrypt_secret(model.api_key) if model.api_key else None,
            self.SECRET,
            "VULNERABLE: tras cambiar la URL a otro host sin reenviar la API key, el modelo conserva la key "
            "y la enviará al nuevo servidor en la cabecera Authorization",
        )


if __name__ == "__main__":
    unittest.main()
