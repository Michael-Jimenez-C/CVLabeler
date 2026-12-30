"""Fusiones de proyectos y copias de etiquetas en el worker de background.

Cada operación se hace en una sola transacción, que también la marca `completed`: si falla o se interrumpe no
cambia nada y se puede repetir. El avance se guarda desde otra sesión para que se vea antes de confirmar.
"""

import logging
import threading
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from cvlabeler.application.claims import Claim, Interrupted, Lost, claim_next
from cvlabeler.application.service import check_merge, copy_project_labels, map_copied_classes, merge_projects
from cvlabeler.infrastructure.database import Project, ProjectOperation, SessionLocal, Task, User
from cvlabeler.presentation.schemas import LabelCopyInput

logger = logging.getLogger("cvlabeler.worker")

# Una fusión bloquea sus proyectos: si el worker cae, no deben esperar tanto como una versión.
STALE_AFTER = timedelta(minutes=5)
ACTIVE = ("queued", "running")


def active_operation(db: Session, project_ids: list[int], kind: str | None = None) -> str | None:
    """Tipo de una operación pendiente que usa alguno de los proyectos."""
    query = select(ProjectOperation.kind).where(
        ProjectOperation.status.in_(ACTIVE),
        or_(ProjectOperation.target_project_id.in_(project_ids), ProjectOperation.source_project_ids.overlap(project_ids)),
    )
    return db.scalar((query.where(ProjectOperation.kind == kind) if kind else query).limit(1))


def enqueue(db: Session, user: User, kind: str, target: Project, sources: list[Project], params: dict) -> ProjectOperation:
    # Serializa las peticiones del workspace para que dos simultáneas no se salten la comprobación.
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"operations:{target.workspace_id}"))))
    if active_operation(db, [target.id, *(source.id for source in sources)], None if kind == "merge" else "merge"):
        raise ValueError("Uno de los proyectos ya tiene una fusión o una copia de etiquetas en curso; espera a que termine")
    operation = ProjectOperation(
        id=str(uuid4()),
        workspace_id=target.workspace_id,
        kind=kind,
        target_project_id=target.id,
        source_project_ids=[source.id for source in sources],
        target_name=target.name,
        source_names=[source.name for source in sources],
        params=params,
        total=db.scalar(select(func.count(Task.id)).where(Task.project_id.in_([source.id for source in sources]))),
        created_by=user.id,
    )
    db.add(operation)
    db.commit()
    return operation


def enqueue_merge(db: Session, user: User, target: Project, sources: list[Project]) -> ProjectOperation:
    check_merge(db, target, sources)
    return enqueue(db, user, "merge", target, sources, {})


def enqueue_copy(db: Session, user: User, source: Project, target: Project, data: LabelCopyInput) -> ProjectOperation:
    map_copied_classes(source, target, data)
    return enqueue(db, user, "copy_labels", target, [source], data.model_dump())


def operation_dict(operation: ProjectOperation) -> dict:
    return {
        "id": operation.id,
        "kind": operation.kind,
        "status": operation.status,
        "target_project_id": operation.target_project_id,
        "source_project_ids": operation.source_project_ids,
        "target_name": operation.target_name,
        "source_names": operation.source_names,
        "total": operation.total,
        "processed": operation.processed,
        "result": operation.result,
        "error": operation.error,
        "created_at": operation.created_at.isoformat(),
    }


def run(db: Session, operation: ProjectOperation, claim: Claim) -> None:
    ids = [operation.target_project_id, *operation.source_project_ids]
    query = select(Project).where(Project.id.in_(ids), Project.workspace_id == operation.workspace_id).order_by(Project.id)
    if operation.kind == "merge":
        # Con las filas bloqueadas nadie puede añadir jobs o imágenes a un proyecto que se va a eliminar.
        query = query.with_for_update()
    projects = {project.id: project for project in db.scalars(query)}
    if len(projects) < len(ids):
        raise ValueError("Uno de los proyectos ya no existe")
    target, *sources = (projects[project_id] for project_id in ids)
    if operation.kind == "merge":
        merge_projects(db, target, sources, claim.progress)
        claim.save(db, status="completed", processed=operation.total)
    else:
        job, copied, skipped = copy_project_labels(
            db, sources[0], target, operation.created_by, LabelCopyInput.model_validate(operation.params), claim.progress
        )
        claim.save(db, status="completed", processed=copied, total=copied, result={"job_id": job.id, "copied": copied, "skipped": skipped})
    db.commit()


def process_operation(operation: ProjectOperation, stop: threading.Event) -> None:
    operation_id = operation.id
    with SessionLocal() as db, SessionLocal() as progress_db:
        claim = Claim(progress_db, operation, stop)

        def close(**values) -> None:
            db.rollback()
            claim.save(processed=0, **values)
            progress_db.commit()

        try:
            try:
                run(db, operation, claim)
            except Interrupted:
                close(status="queued")
                logger.info("Operación %s devuelta a la cola al detener el worker", operation_id)
            except Lost:
                raise
            except ValueError as error:
                close(status="failed", error=str(error))
            except Exception:
                logger.exception("Error inesperado en la operación %s", operation_id)
                close(status="failed", error="Error inesperado del worker; no se cambió nada. Revisa sus logs")
        except Lost:
            db.rollback()
            progress_db.rollback()
            logger.warning("La operación %s la continúa otro worker", operation_id)


def run_next(stop: threading.Event) -> bool:
    with SessionLocal() as db:
        operation = claim_next(db, ProjectOperation, STALE_AFTER)
    if operation is None:
        return False
    logger.info("Procesando operación %s (%s)", operation.id, operation.kind)
    process_operation(operation, stop)
    return True
