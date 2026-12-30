"""Reclamo de trabajos que el worker puede repetir desde el principio: versiones, sus descargas y operaciones de proyectos."""

import threading
import time
from datetime import datetime, timedelta, timezone
from typing import TypeVar

from sqlalchemy import and_, or_, select, update
from sqlalchemy.orm import Session

from cvlabeler.infrastructure.database import DatasetVersion, ProjectOperation, VersionExport

PROGRESS_SECONDS = 2

Job = TypeVar("Job", DatasetVersion, ProjectOperation, VersionExport)


class Interrupted(Exception):
    """El worker se está deteniendo."""


class Lost(Exception):
    """El trabajo se eliminó o lo reclamó otro worker."""


def claim_next(db: Session, model: type[Job], stale_after: timedelta) -> Job | None:
    """Reclama el trabajo en cola más antiguo, o uno en curso cuyo worker dejó de latir."""
    now = datetime.now(timezone.utc)
    claimable = or_(model.status == "queued", and_(model.status == "running", model.heartbeat_at < now - stale_after))
    candidate = db.scalar(select(model.id).where(claimable).order_by(model.created_at).limit(1).with_for_update(skip_locked=True))
    if candidate is None:
        db.rollback()
        return None
    db.execute(update(model).where(model.id == candidate).values(status="running", heartbeat_at=now, processed=0, error=None))
    db.commit()
    return db.get(model, candidate, populate_existing=True)


class Claim:
    """Trabajo reclamado por este worker. El último latido lo identifica: si cambió en la base, ya no es suyo."""

    def __init__(self, db: Session, job: DatasetVersion | ProjectOperation | VersionExport, stop: threading.Event):
        self.db = db  # `progress` la confirma: no debe tener cambios pendientes
        self.model = type(job)
        self.job_id = job.id
        self.heartbeat = job.heartbeat_at
        self.stop = stop
        self.last = time.monotonic()

    def save(self, db: Session | None = None, **values) -> None:
        """Actualiza el trabajo sin confirmar la transacción."""
        now = datetime.now(timezone.utc)
        updated = (
            (db or self.db)
            .execute(
                update(self.model)
                .where(self.model.id == self.job_id, self.model.status == "running", self.model.heartbeat_at == self.heartbeat)
                .values(heartbeat_at=now, **values)
                .execution_options(synchronize_session=False)
            )
            .rowcount
        )
        if not updated:
            raise Lost()
        self.heartbeat = now

    def progress(self, processed: int, total: int | None = None) -> None:
        if self.stop.is_set():
            raise Interrupted()
        if time.monotonic() - self.last >= PROGRESS_SECONDS:
            self.save(processed=processed, **({} if total is None else {"total": total}))
            self.db.commit()
            self.last = time.monotonic()
