"""Creación de versiones de dataset en el worker de background.

`service.create_version` valida la petición y deja la versión `queued` con sus ítems ya congelados; aquí se
copian o generan sus imágenes en S3. Repetir una versión a medias es seguro: escribe los mismos archivos bajo
su prefijo, así que las que quedan sin latido durante STALE_AFTER se vuelven a reclamar y empiezan de nuevo.
"""

import logging
import threading
from datetime import timedelta

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup
from cvlabeler.application.claims import Claim, Interrupted, Lost, claim_next
from cvlabeler.application.exporters import ExportItem, store_raw_version, version_storage_prefix
from cvlabeler.domain import ResourceType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import DatasetVersion, Project, Resource, Task, VersionItem

logger = logging.getLogger("cvlabeler.worker")

STALE_AFTER = timedelta(minutes=30)
MAX_REPORTED_NAMES = 5


def claim_next_version(db: Session) -> DatasetVersion | None:
    return claim_next(db, DatasetVersion, STALE_AFTER)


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
    for index, (task_id, thumbnail, augmented) in enumerate(thumbs):
        key = f"{prefix}thumbs/{index:03d}.jpg"
        storage.upload_bytes(key, thumbnail)
        augmented_key = f"{prefix}thumbs/{index:03d}_aug.jpg" if augmented else None
        if augmented:
            storage.upload_bytes(augmented_key, augmented)
        db.execute(update(VersionItem).where(VersionItem.id == item_ids[task_id]).values(thumb=key, augmented_thumb=augmented_key))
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
        except Interrupted:
            db.rollback()
            claim.save(status="queued", processed=0)
            db.commit()
            logger.info("Versión %s devuelta a la cola al detener el worker", version_id)
        except Lost:
            raise
        except ValueError as error:
            fail(db, claim, prefix, str(error))
        except (ClientError, BotoCoreError) as error:
            logger.warning("Fallo de S3 al crear la versión %s: %s", version_id, error)
            fail(db, claim, prefix, "Almacenamiento S3 no disponible")
        except Exception:
            logger.exception("Error inesperado al crear la versión %s", version_id)
            fail(db, claim, prefix, "Error inesperado del worker; revisa sus logs")
    except Lost:
        db.rollback()
        if db.scalar(select(DatasetVersion.id).where(DatasetVersion.id == version_id)) is None:
            # Se eliminó durante el proceso: se borra también lo subido después de eliminarla.
            cleanup.commit_and_delete(db, [prefix])
            logger.info("Versión %s eliminada durante su creación", version_id)
        else:
            logger.warning("La versión %s la continúa otro worker", version_id)
