from typing import BinaryIO

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from cvlabeler.config import S3_ACCESS_KEY, S3_BUCKET, S3_ENDPOINT_URL, S3_SECRET_KEY

client = boto3.client(
    "s3",
    endpoint_url=S3_ENDPOINT_URL,
    aws_access_key_id=S3_ACCESS_KEY,
    aws_secret_access_key=S3_SECRET_KEY,
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
)


def ensure_bucket() -> None:
    try:
        client.head_bucket(Bucket=S3_BUCKET)
    except ClientError as error:
        if error.response["Error"]["Code"] not in {"404", "NoSuchBucket"}:
            raise
        client.create_bucket(Bucket=S3_BUCKET)


def upload_image(key: str, stream: BinaryIO, content_type: str) -> None:
    ensure_bucket()
    client.upload_fileobj(stream, S3_BUCKET, key, ExtraArgs={"ContentType": content_type})


def download_image(key: str) -> tuple[bytes, str]:
    response = client.get_object(Bucket=S3_BUCKET, Key=key)
    return response["Body"].read(), response.get("ContentType", "application/octet-stream")


def delete_images(keys: list[str]) -> None:
    for key in keys:
        client.delete_object(Bucket=S3_BUCKET, Key=key)


def upload_file(key: str, path: str) -> None:
    ensure_bucket()
    client.upload_file(path, S3_BUCKET, key)


def upload_bytes(key: str, data: bytes, content_type: str = "image/jpeg") -> None:
    ensure_bucket()
    client.put_object(Bucket=S3_BUCKET, Key=key, Body=data, ContentType=content_type)


def list_keys(prefix: str) -> list[str]:
    response = client.list_objects_v2(Bucket=S3_BUCKET, Prefix=prefix)
    return [item["Key"] for item in response.get("Contents", [])]


def open_stream(key: str):
    return client.get_object(Bucket=S3_BUCKET, Key=key)


def delete_prefix(prefix: str) -> None:
    for key in list_keys(prefix):
        client.delete_object(Bucket=S3_BUCKET, Key=key)
