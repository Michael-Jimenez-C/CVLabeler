import logging
import re
import time
import unicodedata
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timezone
from functools import cache
from pathlib import PurePosixPath
from typing import BinaryIO
from uuid import uuid4

import boto3
from botocore.client import Config
from botocore.exceptions import BotoCoreError, ClientError

from cvlabeler.config import S3_ACCESS_KEY, S3_BUCKET, S3_ENDPOINT_URL, S3_SECRET_KEY

logger = logging.getLogger(__name__)

client = boto3.client(
    "s3",
    endpoint_url=S3_ENDPOINT_URL,
    aws_access_key_id=S3_ACCESS_KEY,
    aws_secret_access_key=S3_SECRET_KEY,
    # Los hilos que piden o suben imágenes a la vez reutilizan conexiones; con las 10 predeterminadas se descartarían.
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}, max_pool_connections=50),
)


DELETE_BATCH = 1000  # máximo de S3 por llamada


@cache
def ensure_bucket() -> None:
    """Crea el bucket si no existe. Solo se comprueba una vez por proceso; un fallo no se recuerda."""
    try:
        client.head_bucket(Bucket=S3_BUCKET)
    except ClientError as error:
        if error.response["Error"]["Code"] not in {"404", "NoSuchBucket"}:
            raise
        try:
            client.create_bucket(Bucket=S3_BUCKET)
        except client.exceptions.BucketAlreadyOwnedByYou:
            pass  # otro proceso lo creó a la vez


def safe_name(value: str) -> str:
    ascii_value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Za-z0-9_-]+", "-", ascii_value).strip("-")


def image_key(workspace_id: str, filename: str) -> str:
    """Clave nueva de una imagen: `projects/{workspace}/{día de subida en UTC}/{nombre}-{uuid}.{extensión}`."""
    path = PurePosixPath(filename.replace("\\", "/"))
    # El nombre se acorta para caber en `resources.prefix` (255 caracteres); el completo queda en `resources.name`.
    name = safe_name(path.stem)[:100] or "imagen"
    extension = safe_name(path.suffix)[:10].lower()
    return f"projects/{workspace_id}/{datetime.now(timezone.utc):%Y-%m-%d}/{name}-{uuid4().hex}{f'.{extension}' if extension else ''}"


def upload_image(key: str, stream: BinaryIO, content_type: str) -> None:
    ensure_bucket()
    client.upload_fileobj(stream, S3_BUCKET, key, ExtraArgs={"ContentType": content_type})


class UploadQueue:
    """Subidas a S3 en paralelo. Llama a `wait` antes de confirmar las filas que dependen de ellas."""

    def __init__(self, workers: int = 8):
        self.pool = ThreadPoolExecutor(workers, thread_name_prefix="s3-upload")
        self.pending: list[Future] = []

    def __enter__(self) -> "UploadQueue":
        return self

    def __exit__(self, *_) -> None:
        self.pool.shutdown()

    def submit(self, action: Callable[[], None]) -> None:
        self.pending.append(self.pool.submit(action))

    def wait(self) -> None:
        """Espera a que terminen todas, también si alguna falla, y propaga el primer error."""
        pending, self.pending = self.pending, []
        errors = [error for future in pending if (error := future.exception())]
        if errors:
            raise errors[0]


def download_image(key: str) -> tuple[bytes, str]:
    response = client.get_object(Bucket=S3_BUCKET, Key=key)
    return response["Body"].read(), response.get("ContentType", "application/octet-stream")


def copy_image(source_key: str, destination_key: str) -> None:
    ensure_bucket()
    client.copy_object(Bucket=S3_BUCKET, Key=destination_key, CopySource={"Bucket": S3_BUCKET, "Key": source_key})


def thumb_key(key: str) -> str:
    return f"thumbs/{key}"


def delete_objects(keys: list[str]) -> list[str]:
    """Borra objetos sin propagar los fallos de S3 y devuelve las claves que no se pudieron borrar."""
    failed = []
    for start in range(0, len(keys), DELETE_BATCH):
        batch = keys[start : start + DELETE_BATCH]
        try:
            response = client.delete_objects(Bucket=S3_BUCKET, Delete={"Objects": [{"Key": key} for key in batch], "Quiet": True})
        except ClientError:
            # No todos los servicios compatibles con S3 admiten el borrado por lotes.
            failed.extend(delete_one_by_one(batch))
        except BotoCoreError as error:
            # Sin conexión, cada lote agotaría sus reintentos: se abandona el resto.
            failed.extend(keys[start:])
            logger.error("No se pudieron borrar %s objetos de S3: %s", len(keys) - start, error)
            break
        else:
            if errors := response.get("Errors"):
                failed.extend(item["Key"] for item in errors)
                logger.error("S3 rechazó borrar %s objetos (%s): %s", len(errors), errors[0].get("Code"), ", ".join(item["Key"] for item in errors))
    return failed


def delete_one_by_one(keys: list[str]) -> list[str]:
    failed = []
    for index, key in enumerate(keys):
        try:
            client.delete_object(Bucket=S3_BUCKET, Key=key)
        except ClientError as error:
            failed.append(key)
            reason = error
        except BotoCoreError as error:
            # Sin conexión, cada clave agotaría sus reintentos: se abandona el resto.
            failed.extend(keys[index:])
            reason = error
            break
    if failed:
        logger.error("No se pudieron borrar %s objetos de S3 (%s): %s", len(failed), reason, ", ".join(failed))
    return failed


def delete_images(keys: list[str]) -> list[str]:
    """Borra cada imagen y su miniatura; devuelve las imágenes que quedaron incompletas."""
    failed = set(delete_objects([item for key in keys for item in (key, thumb_key(key))]))
    return [key for key in keys if key in failed or thumb_key(key) in failed]


def upload_file(key: str, path: str) -> None:
    ensure_bucket()
    client.upload_file(path, S3_BUCKET, key)


def upload_bytes(key: str, data: bytes, content_type: str = "image/jpeg") -> None:
    ensure_bucket()
    client.put_object(Bucket=S3_BUCKET, Key=key, Body=data, ContentType=content_type)


def list_keys(prefix: str) -> list[str]:
    pages = client.get_paginator("list_objects_v2").paginate(Bucket=S3_BUCKET, Prefix=prefix)
    return [item["Key"] for page in pages for item in page.get("Contents", [])]


def open_stream(key: str, byte_range: str | None = None):
    return client.get_object(Bucket=S3_BUCKET, Key=key, **({"Range": byte_range} if byte_range else {}))


def signed_url(key: str, expires: int, cache_control: str) -> str:
    """URL temporal para leer un objeto directamente de S3. Se firma en local: no comprueba que el objeto exista."""
    params = {"Bucket": S3_BUCKET, "Key": key, "ResponseCacheControl": cache_control}
    return client.generate_presigned_url("get_object", Params=params, ExpiresIn=expires)


def is_missing(error: ClientError) -> bool:
    return str(error.response["Error"]["Code"]) in {"404", "NoSuchKey", "NotFound"}


def open_cached_stream(key: str):
    try:
        response = client.head_object(Bucket=S3_BUCKET, Key=key)
    except ClientError as error:
        if is_missing(error):
            return None
        raise
    if float(response.get("Metadata", {}).get("expires-at", "0")) <= time.time():
        # ponytail: borrado perezoso; añadir limpieza programada si debe liberarse a las 5 h exactas
        client.delete_object(Bucket=S3_BUCKET, Key=key)
        return None
    return client.get_object(Bucket=S3_BUCKET, Key=key)["Body"]


def cache_stream(key: str, chunks: Iterable[bytes], content_type: str) -> Iterator[bytes]:
    ensure_bucket()
    upload = client.create_multipart_upload(
        Bucket=S3_BUCKET,
        Key=key,
        ContentType=content_type,
        Metadata={"expires-at": str(int(time.time() + 5 * 60 * 60))},
    )
    upload_id = upload["UploadId"]
    parts = []
    buffered = bytearray()
    try:
        for chunk in chunks:
            buffered.extend(chunk)
            if len(buffered) >= 5 * 1024 * 1024:
                response = client.upload_part(Bucket=S3_BUCKET, Key=key, UploadId=upload_id, PartNumber=len(parts) + 1, Body=bytes(buffered))
                parts.append({"ETag": response["ETag"], "PartNumber": len(parts) + 1})
                buffered.clear()
            yield chunk
        if buffered or not parts:
            response = client.upload_part(Bucket=S3_BUCKET, Key=key, UploadId=upload_id, PartNumber=len(parts) + 1, Body=bytes(buffered))
            parts.append({"ETag": response["ETag"], "PartNumber": len(parts) + 1})
        client.complete_multipart_upload(Bucket=S3_BUCKET, Key=key, UploadId=upload_id, MultipartUpload={"Parts": parts})
    except BaseException:
        close = getattr(chunks, "close", None)
        if close:
            close()
        try:
            client.abort_multipart_upload(Bucket=S3_BUCKET, Key=key, UploadId=upload_id)
        except (BotoCoreError, ClientError):
            pass
        raise


def delete_prefix(prefix: str) -> bool:
    try:
        keys = list_keys(prefix)
    except (BotoCoreError, ClientError) as error:
        logger.error("No se pudo borrar el prefijo de S3 %s: %s", prefix, error)
        return False
    return not delete_objects(keys)


def download_file(key: str, path: str) -> None:
    client.download_file(S3_BUCKET, key, path)
