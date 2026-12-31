import hmac
import json
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, joinedload

from cvlabeler.application.label_import import new_class
from cvlabeler.application.service import CLASS_COLORS, has_labels, project_questions, transfer_class, validated_task_data
from cvlabeler.config import MODEL_ALLOW_LOCAL_URLS, YOLO_DEVICE
from cvlabeler.domain import MODEL_METHOD_PROJECT_TYPES, PROJECT_TYPE_NAMES, RESOURCE_TYPE_NAMES, JobStatus, ProjectType, ResourceType
from cvlabeler.infrastructure.database import LabelingJob, ModelRecord, Prediction, PredictionRequest, Project, Task, User
from cvlabeler.infrastructure.outbound import check_model_url, open_model_url
from cvlabeler.infrastructure.secrets import SecretDecryptionError, decrypt_secret, encrypt_secret
from cvlabeler.presentation.schemas import (
    AnnotationsInput,
    ApiModelConfig,
    KeypointCalibrationInput,
    LabelClassInput,
    LlmModelConfig,
    ModelInput,
    PredictionResultInput,
    PredictionResultsInput,
    YoloModelConfig,
)
from cvlabeler.security import hash_token

MODEL_TIMEOUT_SECONDS = 120
MAX_TASKS_PER_REQUEST = 1000
MAX_RESPONSE_BYTES = 20 * 1024 * 1024
MAX_WEIGHTS_BYTES = 500 * 1024 * 1024
ACTIVE_STATUSES = {"pending", "received"}
QUEUED_STATUSES = {"queued", "running"}
EDITABLE_JOB_STATUSES = {int(JobStatus.UNASSIGNED), int(JobStatus.IN_PROGRESS)}

# El primer preset es el predeterminado de la UI.
LLM_PRESETS = {
    "claude": {"label": "Claude (Anthropic)", "base_url": "https://api.anthropic.com", "model": "claude-opus-5-5"},
    "gemini": {"label": "Gemini (Google)", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai", "model": "gemini-3.6-flash"},
    "openai": {"label": "Compatible con OpenAI", "base_url": "https://api.openai.com/v1", "model": ""},
}

ACCEPTED_LABELS = {
    ProjectType.BOUNDING_BOXES: {"annotation_types": ["box", "polygon", "mask"], "caption": False, "qa": False},
    ProjectType.CLASSIFICATION: {"annotation_types": ["classification"], "caption": False, "qa": False},
    ProjectType.KEYPOINTS: {"annotation_types": ["keypoints"], "caption": False, "qa": False},
    ProjectType.IMAGE_CAPTIONING: {"annotation_types": [], "caption": True, "qa": False},
    ProjectType.INSTANCE_SEGMENTATION: {"annotation_types": ["polygon", "mask"], "caption": False, "qa": False},
    ProjectType.SEMANTIC_SEGMENTATION: {"annotation_types": ["polygon", "mask"], "caption": False, "qa": False},
    ProjectType.MULTILABEL_CLASSIFICATION: {"annotation_types": ["classification"], "caption": False, "qa": False},
    ProjectType.VISUAL_QA: {"annotation_types": [], "caption": False, "qa": True},
}


class ModelCallError(Exception):
    pass


def available_methods() -> list[str]:
    return ["api", "llm"] + ([] if YOLO_DEVICE == "none" else ["yolo"])


def model_options() -> dict:
    return {
        "methods": available_methods(),
        "project_types": {method: sorted(int(item) for item in types) for method, types in MODEL_METHOD_PROJECT_TYPES.items() if method in available_methods()},
        "llm_presets": [{"id": key, **value} for key, value in LLM_PRESETS.items()],
        "yolo_device": YOLO_DEVICE,
        "allow_local_urls": MODEL_ALLOW_LOCAL_URLS,
        "max_weights_mb": MAX_WEIGHTS_BYTES // (1024 * 1024),
    }


def apply_model_input(model: ModelRecord, data: ModelInput, project: Project) -> None:
    """Valida la configuración según el método y la copia al modelo. Conserva los pesos y, si la URL no cambia, la API key."""
    if data.method not in available_methods():
        raise ValueError("Ese método de preetiquetado no está habilitado en este servidor")
    if model.id is not None and model.method != data.method:
        raise ValueError("No se puede cambiar el método de un modelo existente; crea uno nuevo")
    if ProjectType(project.project_type) not in MODEL_METHOD_PROJECT_TYPES[data.method]:
        raise ValueError("Este método no admite el tipo de proyecto actual")
    current = dict(model.config or {})
    try:
        if data.method == "api":
            if not data.url:
                raise ValueError("Indica la URL del endpoint del modelo")
            config = ApiModelConfig.model_validate(data.config).model_dump()
            url = data.url
        elif data.method == "llm":
            raw = dict(data.config)
            preset = LLM_PRESETS.get(raw.get("preset", "claude"))
            if preset and not str(raw.get("model") or "").strip():
                raw["model"] = preset["model"]  # vacío en "openai": allí el modelo es obligatorio
            config = LlmModelConfig.model_validate(raw).model_dump()
            url = data.url or LLM_PRESETS[config["preset"]]["base_url"]
        else:
            config = YoloModelConfig.model_validate(data.config).model_dump()
            config.update({key: current[key] for key in ("weights_key", "weights_name", "class_names", "keypoint_maps") if key in current})
            url = ""
    except ValidationError as error:
        first = error.errors()[0]
        field = ".".join(str(part) for part in first["loc"])
        raise ValueError(f"Configuración no válida en {field or 'config'}: {first['msg']}") from error
    if data.method == "yolo":
        class_ids = {item["id"] for item in project.project_metadata.get("classes", [])}
        if any(class_id not in class_ids for class_id in config["class_map"].values()):
            raise ValueError("El mapeo de clases apunta a una clase que no existe en el proyecto")
    if url:
        check_model_url(url)
    if data.api_key is not None:
        model.api_key = encrypt_secret(data.api_key.strip()) if data.api_key.strip() else None
    elif url != model.url:
        if data.method == "llm" and model.api_key:
            raise ValueError("Al cambiar la URL debes volver a introducir el token o API key del proveedor")
        model.api_key = None  # la key guardada es del host anterior: nunca se envía a otra URL
    if data.method == "llm" and not model.api_key:
        raise ValueError("El método LLM necesita el token o API key del proveedor")
    model.name = data.name
    model.method = data.method
    model.url = url
    model.token_ttl_minutes = data.token_ttl_minutes
    model.config = config


def add_model_classes(db: Session, model: ModelRecord, names: list[str]) -> list[dict]:
    """Añade al proyecto las clases elegidas del modelo YOLO; las homónimas existentes se reutilizan."""
    available = set((model.config or {}).get("class_names", []))
    if any(name not in available for name in names):
        raise ValueError("Alguna clase seleccionada no pertenece al modelo")
    long_name = next((name for name in names if len(name) > 50), None)
    if long_name:
        raise ValueError(f"El nombre de la clase «{long_name}» supera los 50 caracteres")
    project = db.get(Project, model.project_id, with_for_update=True, populate_existing=True)
    project_type = ProjectType(project.project_type)
    if project_type not in MODEL_METHOD_PROJECT_TYPES["yolo"]:
        raise ValueError("Este método no admite el tipo de proyecto actual")
    if project_type == ProjectType.KEYPOINTS:
        raise ValueError("En proyectos de keypoints, las clases del modelo se crean al calibrar sus puntos")
    classes = [dict(item) for item in project.project_metadata.get("classes", [])]
    for name in names:
        next_id = max((item["id"] for item in classes), default=-1) + 1
        transfer_class(classes, {"name": name, "color": CLASS_COLORS[next_id % len(CLASS_COLORS)]}, project_type)
    project.project_metadata = {**project.project_metadata, "classes": classes}
    return classes


def model_dict(model: ModelRecord) -> dict:
    config = {key: value for key, value in (model.config or {}).items() if key != "weights_key"}
    if model.method == "yolo":
        config["has_weights"] = bool((model.config or {}).get("weights_key"))
    return {
        "id": model.id,
        "name": model.name,
        "method": model.method,
        "url": model.url,
        "has_api_key": bool(model.api_key),
        "token_ttl_minutes": model.token_ttl_minutes,
        "config": config,
    }


def request_dict(db: Session, request: PredictionRequest) -> dict:
    received = db.scalar(select(func.count(func.distinct(Prediction.task_id))).where(Prediction.request_id == request.id)) or 0
    status = request.status
    if status in ACTIVE_STATUSES and request.expires_at <= datetime.now(timezone.utc):
        status = "expired"
    return {
        "id": request.id,
        "model_id": request.model_id,
        "model_name": request.model.name,
        "method": request.model.method,
        "job_id": request.labeling_job_id,
        "status": status,
        "error": request.error,
        "task_count": len(request.task_ids),
        "result_count": received,
        "created_at": request.created_at.isoformat(),
        "expires_at": request.expires_at.isoformat(),
    }


def task_request_dict(db: Session, request: PredictionRequest, task: Task) -> dict:
    """Estado de la solicitud y, si ya llegó, el resultado del modelo para esa imagen."""
    prediction = db.scalar(select(Prediction.data).where(Prediction.request_id == request.id, Prediction.task_id == task.id))
    return {**request_dict(db, request), "prediction": prediction}


def weights_keys(models: list[ModelRecord]) -> list[str]:
    return [model.config["weights_key"] for model in models if (model.config or {}).get("weights_key")]


def delete_model(db: Session, model: ModelRecord) -> list[str]:
    request_ids = select(PredictionRequest.id).where(PredictionRequest.model_id == model.id)
    db.execute(delete(Prediction).where(Prediction.request_id.in_(request_ids)))
    db.execute(delete(PredictionRequest).where(PredictionRequest.model_id == model.id))
    keys = weights_keys([model])
    db.delete(model)
    return keys


def delete_project_models(db: Session, project_ids: list[int]) -> list[str]:
    """Borra modelos, solicitudes y predicciones de los proyectos; devuelve las claves S3 de pesos a eliminar."""
    task_ids = select(Task.id).where(Task.project_id.in_(project_ids))
    keys = weights_keys(list(db.scalars(select(ModelRecord).where(ModelRecord.project_id.in_(project_ids)))))
    db.execute(delete(Prediction).where(Prediction.task_id.in_(task_ids)))
    db.execute(delete(PredictionRequest).where(PredictionRequest.project_id.in_(project_ids)))
    db.execute(delete(ModelRecord).where(ModelRecord.project_id.in_(project_ids)))
    return keys


def create_request(db: Session, model: ModelRecord, job: LabelingJob, user: User, task: Task | None = None) -> tuple[PredictionRequest, str, list[Task]]:
    """Crea la solicitud para las tasks pendientes del job o, si se indica `task`, solo para esa imagen aunque esté terminada."""
    if job.project_id != model.project_id:
        raise ValueError("El modelo no pertenece al proyecto del job")
    if job.status not in EDITABLE_JOB_STATUSES:
        raise ValueError("Solo se pueden preetiquetar jobs sin asignar o en etiquetado")
    if model.method not in available_methods():
        raise ValueError("Ese método de preetiquetado no está habilitado en este servidor")
    if ProjectType(job.project.project_type) not in MODEL_METHOD_PROJECT_TYPES[model.method]:
        raise ValueError("El método del modelo no admite este tipo de proyecto")
    if model.method == "yolo" and not (model.config or {}).get("weights_key"):
        raise ValueError("Sube los pesos .pt del modelo antes de preetiquetar")
    if model.method == "yolo" and job.project.project_type == int(ProjectType.KEYPOINTS) and not model.config.get("keypoint_maps"):
        raise ValueError("Calibra los puntos del modelo en la pestaña Modelos antes de preetiquetar")
    tasks = (
        [task]
        if task
        else list(
            db.scalars(select(Task).where(Task.labeling_job_id == job.id, Task.done.is_(False)).options(joinedload(Task.resource)).order_by(Task.resource_id))
        )
    )
    if not tasks:
        raise ValueError("No hay imágenes pendientes en este job")
    if len(tasks) > MAX_TASKS_PER_REQUEST:
        raise ValueError(f"Un preetiquetado admite hasta {MAX_TASKS_PER_REQUEST} imágenes pendientes; divide el job")
    token = secrets.token_urlsafe(32)
    request = PredictionRequest(
        id=str(uuid4()),
        model_id=model.id,
        project_id=job.project_id,
        labeling_job_id=job.id,
        task_ids=[task.id for task in tasks],
        token_hash=hash_token(token),
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=model.token_ttl_minutes),
        status="pending" if model.method == "api" else "queued",
        created_by=user.id,
    )
    db.add(request)
    db.commit()
    return request, token, tasks


def create_calibration(db: Session, model: ModelRecord, task: Task, user: User) -> PredictionRequest:
    """Pone en cola la inferencia de una imagen de muestra para calibrar los puntos de un modelo pose."""
    project = db.get(Project, model.project_id)
    if model.method != "yolo" or project.project_type != int(ProjectType.KEYPOINTS):
        raise ValueError("Solo se calibran los modelos YOLO de proyectos de keypoints")
    if "yolo" not in available_methods():
        raise ValueError("Ese método de preetiquetado no está habilitado en este servidor")
    if not (model.config or {}).get("weights_key"):
        raise ValueError("Sube los pesos .pt del modelo antes de calibrarlo")
    if task.project_id != model.project_id:
        raise ValueError("La imagen no pertenece al proyecto del modelo")
    if task.resource.type != int(ResourceType.IMAGE):
        raise ValueError("Elige una imagen para calibrar el modelo")
    request = PredictionRequest(
        id=str(uuid4()),
        model_id=model.id,
        project_id=model.project_id,
        task_ids=[task.id],
        token_hash=hash_token(secrets.token_urlsafe(32)),  # la columna es obligatoria; este token no se entrega a nadie
        expires_at=datetime.now(timezone.utc),
        status="queued",
        calibration=True,
        created_by=user.id,
    )
    db.add(request)
    db.commit()
    return request


def calibration_dict(db: Session, request: PredictionRequest) -> dict:
    sample = db.scalar(select(Prediction.data).where(Prediction.request_id == request.id))
    return {"id": request.id, "status": request.status, "error": request.error, "detections": sample["detections"] if sample else None}


def save_calibration(db: Session, model: ModelRecord, data: KeypointCalibrationInput) -> None:
    """Guarda qué punto del modelo corresponde a cada keypoint de una clase, que se crea si no se indica `class_id`."""
    project = db.get(Project, model.project_id, with_for_update=True, populate_existing=True)
    request = db.get(PredictionRequest, data.request_id)
    if request is None or not request.calibration or request.model_id != model.id:
        raise ValueError("La muestra ya no existe; vuelve a ejecutar el modelo sobre una imagen")
    sample = db.scalar(select(Prediction.data).where(Prediction.request_id == request.id))
    if sample is None or sample["weights_key"] != (model.config or {}).get("weights_key"):
        raise ValueError("La muestra no corresponde a los pesos actuales; vuelve a ejecutar el modelo sobre una imagen")
    detection = next((item for item in sample["detections"] if item["model_class"] == data.model_class), None)
    if detection is None:
        raise ValueError("La clase del modelo no aparece en la muestra")
    if len(data.points) != len(detection["points"]):
        raise ValueError(f"El modelo tiene {len(detection['points'])} puntos por objeto")
    names = [(name or "").strip() for name in data.points]
    used = [name for name in names if name]
    if len(set(used)) != len(used):
        raise ValueError("Cada keypoint solo puede asignarse a un punto del modelo")
    classes = [dict(item) for item in project.project_metadata.get("classes", [])]
    if data.class_id is None:
        class_name = (data.class_name or "").strip()
        if not class_name:
            raise ValueError("Escribe el nombre de la clase nueva")
        if any(item["name"].strip().lower() == class_name.lower() for item in classes):
            raise ValueError(f"La clase «{class_name}» ya existe en el proyecto")
        if len(used) > 50:
            raise ValueError("Una clase admite hasta 50 keypoints; deja sin nombre los que no necesites")
        class_id = max((item["id"] for item in classes), default=-1) + 1
        definition = LabelClassInput(name=class_name, keypoints=used)
        target = {**new_class(class_name, definition, class_id, ProjectType.KEYPOINTS), "id": class_id}
        project.project_metadata = {**project.project_metadata, "classes": [*classes, target]}
    else:
        target = next((item for item in classes if item["id"] == data.class_id), None)
        if target is None:
            raise ValueError("La clase no pertenece al proyecto")
    template = target.get("keypoints", [])
    unknown = next((name for name in used if name not in template), None)
    if unknown:
        raise ValueError(f"El keypoint «{unknown}» no pertenece a la clase «{target['name']}»")
    missing = [name for name in template if name not in used]
    if missing or not template:
        raise ValueError(f"Falta indicar qué punto del modelo es: {', '.join(missing)}")
    maps = {**model.config.get("keypoint_maps", {}), data.model_class: {"class_id": target["id"], "points": [names.index(name) for name in template]}}
    model.config = {**model.config, "keypoint_maps": maps}
    samples = select(PredictionRequest.id).where(
        PredictionRequest.model_id == model.id, PredictionRequest.calibration, PredictionRequest.status.not_in(QUEUED_STATUSES)
    )
    db.execute(delete(Prediction).where(Prediction.request_id.in_(samples)))
    db.execute(delete(PredictionRequest).where(PredictionRequest.id.in_(samples)))


def project_summary(project: Project) -> dict:
    return {
        "id": project.id,
        "name": project.name,
        "project_type": PROJECT_TYPE_NAMES[ProjectType(project.project_type)],
        "project_type_id": project.project_type,
        "classes": [{key: item[key] for key in ("id", "name", "keypoints", "skeleton") if key in item} for item in project.project_metadata.get("classes", [])],
        "questions": project_questions(project),
    }


def build_payload(model: ModelRecord, request: PredictionRequest, token: str, project: Project, tasks: list[Task], base_url: str) -> dict:
    prefix = f"{base_url}/api/prelabel/{request.id}"
    reserved = {
        "request_id": request.id,
        "token": token,
        "expires_at": request.expires_at.isoformat(),
        "results_url": f"{prefix}/results",
        "accepted_labels": {**ACCEPTED_LABELS[ProjectType(project.project_type)], "coordinates": "normalized_0_1"},
        "project": project_summary(project),
        "tasks": [
            {
                "task_id": task.id,
                "name": task.resource.name,
                "resource_type": RESOURCE_TYPE_NAMES[ResourceType(task.resource.type)],
                "image_url": f"{prefix}/tasks/{task.id}/image",
            }
            for task in tasks
        ],
    }
    return {**(model.config or {}).get("body", {}), **reserved}


def call_model(model: ModelRecord, payload: dict) -> dict:
    headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "CVLabeler"}
    try:
        api_key = decrypt_secret(model.api_key)
    except SecretDecryptionError as error:
        raise ModelCallError(str(error)) from error
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        check_model_url(model.url)  # también aquí: el DNS o la configuración pueden haber cambiado desde que se guardó
    except ValueError as error:
        raise ModelCallError(str(error)) from error
    outgoing = urllib.request.Request(model.url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with open_model_url(outgoing, timeout=MODEL_TIMEOUT_SECONDS) as response:
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        raise ModelCallError(f"El modelo respondió HTTP {error.code}") from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise ModelCallError("No se pudo conectar con el modelo") from error
    if len(body) > MAX_RESPONSE_BYTES:
        raise ModelCallError("La respuesta del modelo supera 20 MB")
    try:
        data = json.loads(body)
    except ValueError as error:
        raise ModelCallError("La respuesta del modelo no es JSON válido") from error
    if not isinstance(data, dict):
        raise ModelCallError("La respuesta del modelo debe ser un objeto JSON")
    return data


def run_request(db: Session, request: PredictionRequest, model: ModelRecord, payload: dict) -> dict | None:
    """Llama al modelo del método API y procesa su respuesta inmediata; devuelve el resumen si trajo resultados."""
    try:
        response = call_model(model, payload)
    except ModelCallError as error:
        db.refresh(request)
        if request.status in ACTIVE_STATUSES:
            request.status = "failed"
            request.error = str(error)
            db.commit()
        return None
    db.refresh(request)
    if "results" in response:
        try:
            results = PredictionResultsInput.model_validate({"results": response["results"]}).results
        except ValidationError:
            request.status = "failed"
            request.error = "Los resultados del modelo no tienen el formato esperado"
            db.commit()
            return None
        return apply_results(db, request, results)
    if response.get("status") == "received":
        if request.status == "pending":
            request.status = "received"
            db.commit()
        return None
    if request.status in ACTIVE_STATUSES:
        request.status = "failed"
        request.error = "Respuesta del modelo no reconocida: se esperaba results o status=received"
        db.commit()
    return None


def authorize_request(db: Session, request_id: str, token: str | None) -> PredictionRequest | None:
    request = db.get(PredictionRequest, request_id)
    if (
        request is None
        or not token
        or not hmac.compare_digest(request.token_hash, hash_token(token))
        or request.status not in ACTIVE_STATUSES
        or request.expires_at <= datetime.now(timezone.utc)
    ):
        return None
    return request


def apply_results(db: Session, request: PredictionRequest, results: list[PredictionResultInput], *, update_status: bool = True) -> dict:
    allowed = set(request.task_ids)
    tasks = {
        task.id: task
        for task in db.scalars(
            select(Task)
            .where(Task.id.in_([result.task_id for result in results if result.task_id in allowed]), Task.project_id == request.project_id)
            .options(joinedload(Task.job).joinedload(LabelingJob.project))
        ).unique()
    }
    accepted = applied = 0
    rejected = []
    for result in results:
        task = tasks.get(result.task_id)
        if task is None:
            rejected.append({"task_id": result.task_id, "error": "La task no pertenece a esta solicitud"})
            continue
        for annotation in result.annotations:
            annotation.source, annotation.model_id = "model", request.model_id
        try:
            data = validated_task_data(task.job.project, AnnotationsInput(annotations=result.annotations, caption=result.caption, qa=result.qa, done=False))
        except ValueError as error:
            rejected.append({"task_id": result.task_id, "error": str(error)})
            continue
        db.execute(delete(Prediction).where(Prediction.request_id == request.id, Prediction.task_id == task.id))
        db.add(Prediction(task_id=task.id, request_id=request.id, data=data))
        accepted += 1
        if not task.done and not has_labels(task.data) and task.job.status in EDITABLE_JOB_STATUSES:
            task.data = data
            applied += 1
    db.flush()
    if update_status:
        received = db.scalar(select(func.count(func.distinct(Prediction.task_id))).where(Prediction.request_id == request.id)) or 0
        if received >= len(allowed):
            request.status = "completed"
        elif request.status == "pending":
            request.status = "received"
    db.commit()
    return {"accepted": accepted, "applied": applied, "rejected": rejected}
