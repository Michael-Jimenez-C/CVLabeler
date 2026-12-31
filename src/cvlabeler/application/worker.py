"""Worker de background: procesa las solicitudes de preetiquetado LLM y YOLO, las importaciones, las
versiones de dataset y sus archivos de descarga en cola, borra de S3 los archivos pendientes, fusiona proyectos y copia etiquetas, crea al
arrancar las miniaturas que faltan y, si está libre, mide las imágenes sin dimensiones.

El trabajo se reparte en WORKER_CONCURRENCY slots, cada uno con un trabajo a la vez: hilos
de la app (EMBEDDED_WORKER=true) o procesos de `python -m cvlabeler.worker`. Con tres o más, el 0
solo preetiqueta y se ocupa del mantenimiento, el 1 solo importa, el 2 solo prepara descargas y crea versiones y los demás hacen
de todo, así que ninguna cola bloquea a otra; con dos, el 1 importa y crea versiones. Los borrados de S3 y las
operaciones de proyectos no ocupan slots: van en hilos propios del 0.
Varias instancias pueden convivir: cada solicitud se reclama bloqueando su fila y las que dejan de latir durante STALE_AFTER se vuelven a reclamar, igual que las versiones y las descargas (las
importaciones, en cambio, se marcan fallidas para no duplicar imágenes; ver application/importers.py).
"""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import ValidationError
from sqlalchemy import and_, or_, select, update
from sqlalchemy.orm import Session, joinedload

from cvlabeler.application import cleanup, exports, health, importers, operations, versions
from cvlabeler.application.exporters import make_thumbnail
from cvlabeler.application.llm_prelabel import FatalPredictionError, LlmPredictor, PredictionError
from cvlabeler.application.prelabeling import apply_results
from cvlabeler.domain import ResourceType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Prediction, PredictionRequest, Project, Resource, SessionLocal, Task
from cvlabeler.presentation.schemas import PredictionResultInput

logger = logging.getLogger("cvlabeler.worker")

POLL_SECONDS = 2
CLEANUP_RETRY_SECONDS = 300
MEASURE_SECONDS = 300
STALE_AFTER = timedelta(minutes=30)
MAX_REPORTED_ERRORS = 5
THUMBNAIL_WORKERS = 4


def claimable(now: datetime):
    return or_(
        PredictionRequest.status == "queued",
        and_(PredictionRequest.status == "running", PredictionRequest.heartbeat_at < now - STALE_AFTER),
    )


def claim_next(db: Session) -> PredictionRequest | None:
    now = datetime.now(timezone.utc)
    # Primero las calibraciones: son de una sola imagen y alguien espera el resultado.
    candidate = db.scalar(
        select(PredictionRequest.id)
        .where(claimable(now))
        .order_by(PredictionRequest.calibration.desc(), PredictionRequest.created_at)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if candidate is None:
        db.rollback()
        return None
    claimed = db.execute(
        update(PredictionRequest).where(PredictionRequest.id == candidate, claimable(now)).values(status="running", heartbeat_at=now, error=None)
    ).rowcount
    db.commit()
    return db.get(PredictionRequest, candidate) if claimed == 1 else None


def build_predictor(request: PredictionRequest, project: Project):
    if request.model.method == "llm":
        return LlmPredictor(request.model, project)
    if request.model.method == "yolo":
        from cvlabeler.application.yolo_prelabel import YoloPredictor

        return YoloPredictor(request.model, project, calibrating=request.calibration)
    raise FatalPredictionError("El método del modelo no se procesa en el worker")


def finish(db: Session, request_id: str, status: str, error: str | None) -> None:
    request = db.get(PredictionRequest, request_id)
    if request is not None:
        request.status = status
        request.error = error
        request.heartbeat_at = datetime.now(timezone.utc)
        db.commit()


def process_calibration(db: Session, request: PredictionRequest) -> None:
    """Guarda los puntos que da el modelo en la imagen de muestra, sin tocar sus anotaciones."""
    request_id = request.id
    # La que tenía al empezar: si entretanto se cambian los pesos, la muestra ya no sirve para calibrar.
    weights_key = (request.model.config or {}).get("weights_key")
    try:
        predictor = build_predictor(request, db.get(Project, request.project_id))
        task = db.get(Task, request.task_ids[0])
        if task is None:
            raise PredictionError("La imagen de muestra ya no existe")
        image, _ = storage.download_image(task.resource.prefix)
        detections = predictor.calibration(image)
        db.expire_all()
        if db.get(PredictionRequest, request_id) is None:
            return
        db.add(Prediction(task_id=task.id, request_id=request_id, data={"weights_key": weights_key, "detections": detections}))
        finish(db, request_id, "completed", None)
    except (PredictionError, FatalPredictionError) as error:
        db.rollback()
        finish(db, request_id, "failed", str(error))
    except (ClientError, BotoCoreError):
        db.rollback()
        finish(db, request_id, "failed", "No se pudo descargar la imagen de muestra")
    except Exception:
        logger.exception("Error inesperado calibrando con la solicitud %s", request_id)
        db.rollback()
        finish(db, request_id, "failed", "Error inesperado del worker; revisa sus logs")


def process(db: Session, request: PredictionRequest, stop: threading.Event) -> None:
    request_id = request.id
    project = db.get(Project, request.project_id)
    errors: list[str] = []
    accepted = 0
    try:
        predictor = build_predictor(request, project)
        for task_id in list(request.task_ids):
            if stop.is_set():
                finish(db, request_id, "queued", None)
                logger.info("Solicitud %s devuelta a la cola al detener el worker", request_id)
                return
            db.expire_all()
            request = db.get(PredictionRequest, request_id)
            if request is None or request.status != "running":
                logger.info("Solicitud %s cancelada o eliminada durante el proceso", request_id)
                return
            # También si la imagen falla: sin latido, otro slot reclamaría la solicitud en curso.
            request.heartbeat_at = datetime.now(timezone.utc)
            db.commit()
            task = db.scalar(select(Task).where(Task.id == task_id).options(joinedload(Task.resource)))
            if task is None or (task.done and len(request.task_ids) > 1) or task.project_id != request.project_id:
                continue
            try:
                if task.resource.type == int(ResourceType.VIDEO):
                    raise PredictionError("este método no admite videos; usa un modelo por API")
                image, _ = storage.download_image(task.resource.prefix)
                result = PredictionResultInput.model_validate({"task_id": task.id, **predictor.predict(image)})
            except (PredictionError, ValidationError, ClientError, BotoCoreError) as error:
                message = str(error) if isinstance(error, PredictionError) else "resultado o imagen no válidos"
                errors.append(f"{task.resource.name}: {message}")
                continue
            summary = apply_results(db, request, [result], update_status=False)
            accepted += summary["accepted"]
            errors.extend(f"{task.resource.name}: {item['error']}" for item in summary["rejected"])
    except FatalPredictionError as error:
        db.rollback()
        finish(db, request_id, "failed", str(error))
        return
    except Exception:
        logger.exception("Error inesperado procesando la solicitud %s", request_id)
        db.rollback()
        finish(db, request_id, "failed", "Error inesperado del worker; revisa sus logs")
        return
    detail = None
    if errors:
        shown = "; ".join(errors[:MAX_REPORTED_ERRORS])
        more = len(errors) - MAX_REPORTED_ERRORS
        detail = f"{len(errors)} imágenes con error: {shown}" + (f" (y {more} más)" if more > 0 else "")
    finish(db, request_id, "completed" if accepted or not errors else "failed", detail)


def run_once(stop: threading.Event, *, prelabels: bool = True, imports: bool = True, dataset_versions: bool = True) -> bool:
    with SessionLocal() as db:
        request = claim_next(db) if prelabels else None
        if request is not None:
            logger.info("Procesando solicitud de preetiquetado %s (%s imágenes)", request.id, len(request.task_ids))
            if request.calibration:
                process_calibration(db, request)
            else:
                process(db, request, stop)
            return True
        job = importers.claim_next_import(db) if imports else None
        if job is not None:
            logger.info("Procesando importación %s desde %s", job.id, job.source)
            importers.process_import(db, job, stop)
            return True
        # Antes que las versiones: alguien espera la descarga y suele tardar menos.
        export = exports.claim_next_export(db) if dataset_versions else None
        if export is not None:
            logger.info("Preparando la descarga %s de la versión %s", export.id, export.version_id)
            exports.process_export(db, export, stop)
            return True
        version = versions.claim_next_version(db) if dataset_versions else None
        if version is None:
            return False
        logger.info("Creando la versión %s del proyecto %s", version.id, version.project_id)
        versions.process_version(db, version, stop)
        return True


def clean_storage(stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            with SessionLocal() as db:
                exports.delete_expired(db)
                complete = cleanup.purge_pending(db, stop)
        except Exception:
            logger.exception("Fallo al revisar los borrados pendientes de S3")
            complete = False
        # Tras un fallo se espera más, para no insistir a un S3 que no responde.
        stop.wait(POLL_SECONDS if complete else CLEANUP_RETRY_SECONDS)


def run_operations(stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            worked = operations.run_next(stop)
        except Exception:
            logger.exception("Fallo del worker al reclamar operaciones de proyectos; reintentando")
            worked = False
        if not worked:
            stop.wait(POLL_SECONDS)


def measure_images() -> bool:
    try:
        with SessionLocal() as db:
            return health.measure_images(db)
    except Exception:
        logger.exception("Fallo al medir las imágenes sin dimensiones")
        return False


def create_thumbnail(key: str, stop: threading.Event) -> None:
    if stop.is_set():
        return
    try:
        thumbnail = make_thumbnail(storage.download_image(key)[0])
        if thumbnail:
            storage.upload_bytes(storage.thumb_key(key), thumbnail)
    except (ClientError, BotoCoreError) as error:
        logger.warning("No se pudo crear la miniatura de %s: %s", key, error)


def create_missing_thumbnails(stop: threading.Event) -> None:
    """Crea las miniaturas de las imágenes guardadas antes de que se generaran al subirlas."""
    try:
        with SessionLocal() as db:
            keys = db.scalars(select(Resource.prefix).where(Resource.type == int(ResourceType.IMAGE)).order_by(Resource.id.desc())).all()
        existing = set(storage.list_keys(storage.thumb_key("")))
        missing = [key for key in keys if storage.thumb_key(key) not in existing]
        if not missing:
            return
        logger.info("Creando %s miniaturas que faltan", len(missing))
        with ThreadPoolExecutor(THUMBNAIL_WORKERS, thread_name_prefix="thumbnails") as pool:
            for _ in pool.map(lambda key: create_thumbnail(key, stop), missing):
                pass
        if not stop.is_set():
            logger.info("Miniaturas pendientes procesadas")
    except Exception:
        logger.exception("Fallo al crear las miniaturas que faltan")


def slot_kinds(slot: int, slots: int) -> dict[str, bool]:
    """Trabajos que atiende un slot; los primeros se reservan para que ninguna cola espere a otra."""
    if slots == 1 or slot > 2:
        return {"prelabels": True, "imports": True, "dataset_versions": True}
    return {"prelabels": slot == 0, "imports": slot == 1, "dataset_versions": slot == 2 or (slot == 1 and slots == 2)}


def run_worker(stop: threading.Event, slot: int = 0, slots: int = 1) -> None:
    kinds = slot_kinds(slot, slots)
    maintenance = slot == 0
    logger.info("Worker de preetiquetado, importaciones y versiones iniciado (slot %s de %s)", slot + 1, slots)
    operations_thread = threading.Thread(target=run_operations, args=(stop,), name="project-operations", daemon=True)
    if maintenance:
        # En hilos aparte: una cola larga no debe retrasarlos.
        threading.Thread(target=create_missing_thumbnails, args=(stop,), name="missing-thumbnails", daemon=True).start()
        threading.Thread(target=clean_storage, args=(stop,), name="storage-cleanup", daemon=True).start()
        operations_thread.start()
    next_measure = 0.0
    measuring = False
    while not stop.is_set():
        if maintenance and time.monotonic() >= next_measure:
            next_measure = time.monotonic() + MEASURE_SECONDS
            measuring = True
        try:
            worked = run_once(stop, **kinds)
        except Exception:
            logger.exception("Fallo del worker al reclamar solicitudes; reintentando")
            worked = False
        if not worked and measuring:
            worked = measuring = measure_images()
        if not worked:
            stop.wait(POLL_SECONDS)
    if maintenance:
        operations_thread.join()  # deja la operación a medias de nuevo en la cola
    logger.info("Worker de preetiquetado, importaciones y versiones detenido (slot %s de %s)", slot + 1, slots)
