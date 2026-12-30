"""Creación de versiones de dataset en el worker de background.

`service.create_version` valida la petición y deja la versión `queued` con sus ítems ya congelados; aquí se
copian o generan sus imágenes en S3. Repetir una versión a medias es seguro: escribe los mismos archivos bajo
su prefijo, así que las que quedan sin latido durante STALE_AFTER se vuelven a reclamar y empiezan de nuevo.
"""

import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import and_, or_, select, update
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup
from cvlabeler.application.exporters import ExportItem, store_raw_version, version_storage_prefix
from cvlabeler.domain import ResourceType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import DatasetVersion, Project, Resource, Task, VersionItem

logger = logging.getLogger("cvlabeler.worker")

STALE_AFTER = timedelta(minutes=30)
PROGRESS_SECONDS = 2
MAX_REPORTED_NAMES = 5


class VersionInterrupted(Exception):
    """El worker se está deteniendo."""


class VersionLost(Exception):
    """La versión se eliminó o la reclamó otro worker."""


def claimable(now: datetime):
    return or_(
        DatasetVersion.status == "queued",
        and_(DatasetVersion.status == "running", DatasetVersion.heartbeat_at < now - STALE_AFTER),
    )


def claim_next_version(db: Session) -> DatasetVersion | None:
    now = datetime.now(timezone.utc)
    candidate = db.scalar(select(DatasetVersion.id).where(claimable(now)).order_by(DatasetVersion.id).limit(1).with_for_update(skip_locked=True))
    if candidate is None:
        db.rollback()
        return None
    db.execute(update(DatasetVersion).where(DatasetVersion.id == candidate).values(status="running", heartbeat_at=now, processed=0, error=None))
    db.commit()
    return db.get(DatasetVersion, candidate, populate_existing=True)


class Claim:
    """Versión reclamada por este worker. El último latido la identifica: si cambió en la base, ya no es suya."""

    def __init__(self, db: Session, version: DatasetVersion, stop: threading.Event):
        self.db = db
        self.version_id = version.id
        self.heartbeat = version.heartbeat_at
        self.stop = stop
        self.last = time.monotonic()

    def save(self, **values) -> None:
        """Actualiza la versión sin confirmar la transacción."""
        now = datetime.now(timezone.utc)
        updated = self.db.execute(
            update(DatasetVersion)
            .where(DatasetVersion.id == self.version_id, DatasetVersion.status == "running", DatasetVersion.heartbeat_at == self.heartbeat)
            .values(heartbeat_at=now, **values)
            .execution_options(synchronize_session=False)
        ).rowcount
        if not updated:
            raise VersionLost()
        self.heartbeat = now

    def progress(self, processed: int) -> None:
        if self.stop.is_set():
            raise VersionInterrupted()
        if time.monotonic() - self.last >= PROGRESS_SECONDS:
            self.save(processed=processed)
            self.db.commit()
            self.last = time.monotonic()


def skipped_message(names: list[str]) -> str | None:
    if not names:
        return None
    more = len(names) - MAX_REPORTED_NAMES
    return f"Imágenes omitidas por no poder leerse o haberse eliminado ({len(names)}): {', '.join(names[:MAX_REPORTED_NAMES])}" + (
        f" y {more} más" if more > 0 else ""
    )


def build(db: Session, version: DatasetVersion, prefix: str, claim: Claim) -> None:
    config = version.config
    # Copia sin sesión: las clases de la versión pueden diferir de las del proyecto.
    project = Project(name=config["project_name"], project_type=version.project.project_type, project_metadata={"classes": config["classes"]})
    rows = db.execute(
        select(VersionItem, Resource)
        .outerjoin(Task, VersionItem.task_id == Task.id)
        .outerjoin(Resource, Task.resource_id == Resource.id)
        .where(VersionItem.version_id == version.id)
        .order_by(VersionItem.id)
    ).all()
    db.commit()  # no retener la transacción mientras se copian las imágenes
    items = [
        ExportItem(item.task_id, resource.name, resource.prefix, item.split, item.data, ResourceType(resource.type), resource.width or 0, resource.height or 0)
        for item, resource in rows
        if resource is not None
    ]
    deleted = ["imagen eliminada"] * (len(rows) - len(items))
    _, skipped, thumbs = store_raw_version(
        project, items, f"{prefix}raw/", config["augmentations"], config["augmentation_copies"], config["preprocessing"], claim.progress
    )
    skipped += deleted
    if len(skipped) == len(rows):
        raise ValueError("No se pudo leer ninguna imagen de la versión")
    item_ids = {item.task_id: item.id for item, _ in rows}
    for index, (task_id, thumbnail) in enumerate(thumbs):
        key = f"{prefix}thumbs/{index:03d}.jpg"
        storage.upload_bytes(key, thumbnail)
        db.execute(update(VersionItem).where(VersionItem.id == item_ids[task_id]).values(thumb=key))
    claim.save(status="completed", processed=len(rows), message=skipped_message(skipped))
    db.commit()


def fail(db: Session, claim: Claim, prefix: str, error: str) -> None:
    db.rollback()
    claim.save(status="failed", error=error)
    cleanup.commit_and_delete(db, [prefix])


def process_version(db: Session, version: DatasetVersion, stop: threading.Event) -> None:
    version_id = version.id
    prefix = version_storage_prefix(version.key)
    claim = Claim(db, version, stop)
    try:
        try:
            build(db, version, prefix, claim)
        except VersionInterrupted:
            db.rollback()
            claim.save(status="queued", processed=0)
            db.commit()
            logger.info("Versión %s devuelta a la cola al detener el worker", version_id)
        except VersionLost:
            raise
        except ValueError as error:
            fail(db, claim, prefix, str(error))
        except (ClientError, BotoCoreError) as error:
            logger.warning("Fallo de S3 al crear la versión %s: %s", version_id, error)
            fail(db, claim, prefix, "Almacenamiento S3 no disponible")
        except Exception:
            logger.exception("Error inesperado al crear la versión %s", version_id)
            fail(db, claim, prefix, "Error inesperado del worker; revisa sus logs")
    except VersionLost:
        db.rollback()
        if db.scalar(select(DatasetVersion.id).where(DatasetVersion.id == version_id)) is None:
            # Se eliminó durante el proceso: se borra también lo subido después de eliminarla.
            cleanup.commit_and_delete(db, [prefix])
            logger.info("Versión %s eliminada durante su creación", version_id)
        else:
            logger.warning("La versión %s la continúa otro worker", version_id)
