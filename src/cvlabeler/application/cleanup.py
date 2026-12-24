"""Borrado de objetos S3 respaldado por la tabla pending_deletions.

Las claves se registran en la misma transacción que borra las filas y se quitan cuando S3 confirma,
así que un fallo de S3 o una caída del proceso no deja archivos huérfanos: el worker los reintenta.
"""

import threading

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import PendingDeletion

BATCH_SIZE = 100


def commit_and_delete(db: Session, keys: list[str]) -> None:
    """Confirma la transacción actual y borra de S3 las claves; las terminadas en "/" son prefijos completos."""
    if keys:
        db.execute(insert(PendingDeletion), [{"key": key} for key in keys])
    db.commit()
    purge(db, keys)


def rollback_and_delete(db: Session, keys: list[str]) -> None:
    """Descarta la transacción actual y borra de S3 lo que ya se había subido."""
    db.rollback()
    commit_and_delete(db, keys)


def purge(db: Session, keys: list[str], stop: threading.Event | None = None) -> None:
    for start in range(0, len(keys), BATCH_SIZE):
        if stop is not None and stop.is_set():
            return
        batch = keys[start : start + BATCH_SIZE]
        failed = set(storage.delete_images([key for key in batch if not key.endswith("/")]))
        failed.update(key for key in batch if key.endswith("/") and not storage.delete_prefix(key))
        db.execute(delete(PendingDeletion).where(PendingDeletion.key.in_([key for key in batch if key not in failed])))
        db.commit()
        if len(failed) == len(batch):
            return  # S3 no responde o rechaza todo: el resto queda para la próxima revisión


def purge_pending(db: Session, stop: threading.Event) -> None:
    keys = list(db.scalars(select(PendingDeletion.key).order_by(PendingDeletion.id)))
    db.commit()
    purge(db, keys, stop)
