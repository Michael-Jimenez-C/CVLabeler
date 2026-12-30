"""Archivos de descarga (ZIP o TAR.GZ) de las versiones, preparados en el worker.

Cada combinación de versión, formato y contenedor se genera una vez en S3 y se conserva DOWNLOAD_TTL_HOURS desde
la última vez que se pidió; después el worker la borra. La versión no cambia, así que se puede volver a generar.
"""

import logging
import threading
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cvlabeler.application import cleanup, exporters
from cvlabeler.application.claims import Claim, Interrupted, Lost, claim_next
from cvlabeler.config import DOWNLOAD_TTL_HOURS
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import DatasetVersion, PendingDeletion, VersionExport

logger = logging.getLogger("cvlabeler.worker")

# Alguien espera la descarga: si el worker cae, no debe tardar tanto en retomarse como una versión.
STALE_AFTER = timedelta(minutes=10)
MEDIA_TYPES = {"zip": "application/zip", "tgz": "application/gzip"}


def expiration() -> datetime:
    return datetime.now(timezone.utc) + timedelta(hours=DOWNLOAD_TTL_HOURS)


def new_key(version: DatasetVersion, export_format: str, compression: str) -> str:
    # Única: borrar un archivo caducado no puede afectar al que lo sustituye.
    extension = "tar.gz" if compression == "tgz" else "zip"
    return f"{exporters.version_storage_prefix(version.key)}downloads/{export_format}-{uuid4().hex[:12]}.{extension}"


def request_export(db: Session, version: DatasetVersion, export_format: str, compression: str, retry_failed: bool = False) -> VersionExport:
    """Devuelve el archivo de esa combinación y lo deja en cola si no existe o caducó. Si está listo, renueva su vigencia."""
    query = select(VersionExport).where(
        VersionExport.version_id == version.id, VersionExport.export_format == export_format, VersionExport.compression == compression
    )
    values = {"status": "queued", "total": 0, "processed": 0, "created_at": datetime.now(timezone.utc)}
    export = None
    while export is None:  # el worker puede borrar la fila caducada entre las dos consultas
        db.execute(
            insert(VersionExport)
            .values(version_id=version.id, export_format=export_format, compression=compression, key=new_key(version, export_format, compression), **values)
            .on_conflict_do_nothing()
        )
        export = db.scalar(query.with_for_update().execution_options(populate_existing=True))
    if export.status == "completed" and export.expires_at > datetime.now(timezone.utc):
        export.expires_at = expiration()
    elif export.status == "completed" or (export.status == "failed" and retry_failed):
        db.add(PendingDeletion(key=export.key))
        export.key = new_key(version, export_format, compression)
        export.error = export.expires_at = None
        for name, value in values.items():
            setattr(export, name, value)
    db.commit()
    return export


def export_dict(export: VersionExport) -> dict:
    return {
        "id": export.id,
        "status": export.status,
        "export_format": export.export_format,
        "compression": export.compression,
        "processed": export.processed,
        "total": export.total,
        "error": export.error,
        "expires_at": export.expires_at.isoformat() if export.expires_at else None,
    }


def delete_expired(db: Session) -> None:
    keys = db.scalars(delete(VersionExport).where(VersionExport.expires_at <= datetime.now(timezone.utc)).returning(VersionExport.key)).all()
    cleanup.commit_and_delete(db, list(keys))


def claim_next_export(db: Session) -> VersionExport | None:
    return claim_next(db, VersionExport, STALE_AFTER)


def process_export(db: Session, export: VersionExport, stop: threading.Event) -> None:
    export_id, key, export_format, compression = export.id, export.key, export.export_format, export.compression
    claim = Claim(db, export, stop)
    source = db.scalar(select(DatasetVersion.key).where(DatasetVersion.id == export.version_id))
    db.commit()  # no retener la transacción mientras se genera el archivo

    def close(**values) -> None:
        db.rollback()
        claim.save(**values)
        db.commit()

    try:
        try:
            if source is None:
                raise Lost()
            chunks = exporters.export_chunks(source, export_format, compression, claim.progress)
            storage.upload_stream(key, chunks, MEDIA_TYPES[compression])
            close(status="completed", expires_at=expiration())
        except Interrupted:
            close(status="queued", processed=0)
            logger.info("Descarga %s devuelta a la cola al detener el worker", export_id)
        except Lost:
            raise
        except ValueError as error:
            close(status="failed", error=str(error))
        except (ClientError, BotoCoreError) as error:
            logger.warning("Fallo de S3 al preparar la descarga %s: %s", export_id, error)
            close(status="failed", error="Almacenamiento S3 no disponible")
        except Exception:
            logger.exception("Error inesperado al preparar la descarga %s", export_id)
            close(status="failed", error="Error inesperado del worker; revisa sus logs")
    except Lost:
        db.rollback()
        if db.scalar(select(VersionExport.id).where(VersionExport.id == export_id)) is None:
            cleanup.commit_and_delete(db, [key])  # la versión se eliminó mientras se generaba
            logger.info("Descarga %s eliminada mientras se preparaba", export_id)
        else:
            logger.warning("La descarga %s la continúa otro worker", export_id)
