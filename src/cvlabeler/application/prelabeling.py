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

from cvlabeler.application.service import validated_task_data
from cvlabeler.domain import PROJECT_TYPE_NAMES, JobStatus, ProjectType
from cvlabeler.infrastructure.database import LabelingJob, ModelRecord, Prediction, PredictionRequest, Project, Task, User
from cvlabeler.presentation.schemas import AnnotationsInput, PredictionResultInput, PredictionResultsInput
from cvlabeler.security import hash_token

MODEL_TIMEOUT_SECONDS = 120
MAX_TASKS_PER_REQUEST = 1000
MAX_RESPONSE_BYTES = 20 * 1024 * 1024
ACTIVE_STATUSES = {"pending", "received"}
EDITABLE_JOB_STATUSES = {int(JobStatus.UNASSIGNED), int(JobStatus.IN_PROGRESS)}


class ModelCallError(Exception):
    pass


def as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def model_dict(model: ModelRecord) -> dict:
    return {
        "id": model.id,
        "name": model.name,
        "method": model.method,
        "url": model.url,
        "has_api_key": bool(model.api_key),
        "token_ttl_minutes": model.token_ttl_minutes,
    }


def request_dict(db: Session, request: PredictionRequest) -> dict:
    received = db.scalar(select(func.count(func.distinct(Prediction.task_id))).where(Prediction.request_id == request.id)) or 0
    status = request.status
    if status in ACTIVE_STATUSES and as_utc(request.expires_at) <= datetime.now(timezone.utc):
        status = "expired"
    return {
        "id": request.id,
        "model_id": request.model_id,
        "model_name": request.model.name,
        "job_id": request.labeling_job_id,
        "status": status,
        "error": request.error,
        "task_count": len(request.task_ids),
        "result_count": received,
        "created_at": as_utc(request.created_at).isoformat(),
        "expires_at": as_utc(request.expires_at).isoformat(),
    }


def delete_model(db: Session, model: ModelRecord) -> None:
    request_ids = select(PredictionRequest.id).where(PredictionRequest.model_id == model.id)
    db.execute(delete(Prediction).where(Prediction.request_id.in_(request_ids)))
    db.execute(delete(PredictionRequest).where(PredictionRequest.model_id == model.id))
    db.delete(model)


def delete_project_models(db: Session, project_id: int) -> None:
    task_ids = select(Task.id).where(Task.project_id == project_id)
    db.execute(delete(Prediction).where(Prediction.task_id.in_(task_ids)))
    db.execute(delete(PredictionRequest).where(PredictionRequest.project_id == project_id))
    db.execute(delete(ModelRecord).where(ModelRecord.project_id == project_id))


def delete_job_predictions(db: Session, job_id: int) -> None:
    db.execute(delete(Prediction).where(Prediction.task_id.in_(select(Task.id).where(Task.labeling_job_id == job_id))))


def create_request(db: Session, model: ModelRecord, job: LabelingJob, user: User) -> tuple[PredictionRequest, str, list[Task]]:
    if job.project_id != model.project_id:
        raise ValueError("El modelo no pertenece al proyecto del job")
    if job.status not in EDITABLE_JOB_STATUSES:
        raise ValueError("Solo se pueden preetiquetar jobs sin asignar o en etiquetado")
    tasks = list(db.scalars(
        select(Task)
        .where(Task.labeling_job_id == job.id, Task.done.is_(False))
        .options(joinedload(Task.resource))
        .order_by(Task.resource_id)
    ))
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
        status="pending",
        created_by=user.id,
    )
    db.add(request)
    db.commit()
    return request, token, tasks


def build_payload(request: PredictionRequest, token: str, project: Project, tasks: list[Task], base_url: str) -> dict:
    prefix = f"{base_url}/api/prelabel/{request.id}"
    return {
        "request_id": request.id,
        "token": token,
        "expires_at": as_utc(request.expires_at).isoformat(),
        "results_url": f"{prefix}/results",
        "project": {
            "id": project.id,
            "name": project.name,
            "project_type": PROJECT_TYPE_NAMES[ProjectType(project.project_type)],
            "project_type_id": project.project_type,
            "classes": [
                {key: item[key] for key in ("id", "name", "keypoints", "skeleton") if key in item}
                for item in project.project_metadata.get("classes", [])
            ],
        },
        "tasks": [
            {"task_id": task.id, "name": task.resource.name, "image_url": f"{prefix}/tasks/{task.id}/image"}
            for task in tasks
        ],
    }


def call_model(model: ModelRecord, payload: dict) -> dict:
    headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "CVLabeler"}
    if model.api_key:
        headers["Authorization"] = f"Bearer {model.api_key}"
    outgoing = urllib.request.Request(model.url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(outgoing, timeout=MODEL_TIMEOUT_SECONDS) as response:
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
    """Llama al modelo y procesa su respuesta inmediata; devuelve el resumen si trajo resultados."""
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
        or as_utc(request.expires_at) <= datetime.now(timezone.utc)
    ):
        return None
    return request


def apply_results(db: Session, request: PredictionRequest, results: list[PredictionResultInput]) -> dict:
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
        try:
            data = validated_task_data(task.job.project, AnnotationsInput(annotations=result.annotations, caption=result.caption, done=False))
        except ValueError as error:
            rejected.append({"task_id": result.task_id, "error": str(error)})
            continue
        db.execute(delete(Prediction).where(Prediction.request_id == request.id, Prediction.task_id == task.id))
        db.add(Prediction(task_id=task.id, request_id=request.id, data=data))
        accepted += 1
        current = task.data or {}
        if not task.done and not current.get("annotations") and not current.get("caption") and task.job.status in EDITABLE_JOB_STATUSES:
            task.data = data
            applied += 1
    db.flush()
    received = db.scalar(select(func.count(func.distinct(Prediction.task_id))).where(Prediction.request_id == request.id)) or 0
    if received >= len(allowed):
        request.status = "completed"
    elif request.status == "pending":
        request.status = "received"
    db.commit()
    return {"accepted": accepted, "applied": applied, "rejected": rejected}
