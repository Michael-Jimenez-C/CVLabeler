"""Borrado de objetos S3 respaldado por la tabla pending_deletions.

Las claves se registran en la misma transacción que borra las filas y el worker las borra después, para que
nadie espere a S3. Se quitan cuando S3 confirma, así que un fallo o una caída no deja archivos huérfanos.
"""

import threading

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import PendingDeletion

BATCH_SIZE = 500  # cada imagen son dos objetos, y S3 borra hasta 1000 por llamada


def commit_and_delete(db: Session, keys: list[str]) -> None:
    """Confirma la transacción actual y deja las claves para que el worker las borre de S3; las terminadas en "/" son prefijos completos."""
    if keys:
        db.execute(insert(PendingDeletion), [{"key": key} for key in keys])
    db.commit()


def rollback_and_delete(db: Session, keys: list[str]) -> None:
    """Descarta la transacción actual y deja para borrar lo que ya se había subido a S3."""
    db.rollback()
    commit_and_delete(db, keys)


def purge(db: Session, keys: list[str], stop: threading.Event | None = None) -> bool:
    """Borra las claves de S3; devuelve False si alguna quedó pendiente."""
    complete = True
    for start in range(0, len(keys), BATCH_SIZE):
        if stop is not None and stop.is_set():
            return False
        batch = keys[start : start + BATCH_SIZE]
        failed = set(storage.delete_images([key for key in batch if not key.endswith("/")]))
        failed.update(key for key in batch if key.endswith("/") and not storage.delete_prefix(key))
        db.execute(delete(PendingDeletion).where(PendingDeletion.key.in_([key for key in batch if key not in failed])))
        db.commit()
        complete = complete and not failed
        if len(failed) == len(batch):
            return False  # S3 no responde o rechaza todo: el resto queda para la próxima revisión
    return complete


def purge_pending(db: Session, stop: threading.Event) -> bool:
    keys = list(db.scalars(select(PendingDeletion.key).order_by(PendingDeletion.id)))
    db.commit()
    return purge(db, keys, stop)
