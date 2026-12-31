import re
from pathlib import Path
from tempfile import gettempdir
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", extra="ignore", hide_input_in_errors=True)

    database_url: str
    session_secret: str
    secure_cookies: bool = False
    allow_new_users: bool = False
    auto_seed: bool = True
    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key: str
    s3_secret_key: str
    s3_bucket: str = "cvlabeler"
    s3_direct_urls: bool = False
    download_ttl_hours: int = Field(default=24, ge=1, le=720)
    demo_email: str | None = None
    demo_name: str | None = None
    demo_password: str | None = None
    frontend_dist: Path = BASE_DIR / "frontend" / "dist"
    public_url: str | None = None
    frontend_origins: str = ""
    yolo_device: Literal["none", "cpu", "cuda"] = "none"
    sam_model: str = Field(default="mobile_sam.pt", pattern=r"^(none|[\w.-]+\.pt)$")
    model_allow_local_urls: bool = False
    embedded_worker: bool = True
    worker_concurrency: int = Field(default=4, ge=1, le=32)
    model_cache_dir: Path = Path(gettempdir()) / "cvlabeler-models"
    encription_secret_key: str | None = None

    @field_validator("database_url")
    @classmethod
    def require_postgresql(cls, value: str) -> str:
        if not value.startswith("postgresql+psycopg://"):
            raise ValueError("DATABASE_URL debe ser una URL de PostgreSQL: postgresql+psycopg://usuario:clave@host:5432/base")
        return value

    @field_validator("frontend_origins")
    @classmethod
    def require_exact_origins(cls, value: str) -> str:
        origins = [origin.strip().rstrip("/") for origin in value.split(",") if origin.strip()]
        if any("*" in origin or not re.fullmatch(r"https?://[^/\s]+", origin) for origin in origins):
            raise ValueError("FRONTEND_ORIGINS debe ser una lista de orígenes exactos separados por comas: https://app.example.com")
        return ",".join(origins)

    @model_validator(mode="after")
    def require_demo_credentials(self):
        if self.auto_seed and not all((self.demo_email, self.demo_name, self.demo_password)):
            raise ValueError("DEMO_EMAIL, DEMO_NAME y DEMO_PASSWORD son obligatorias con AUTO_SEED=true")
        return self


settings = Settings()
DATABASE_URL = settings.database_url
SESSION_SECRET = settings.session_secret
SECURE_COOKIES = settings.secure_cookies
ALLOW_NEW_USERS = settings.allow_new_users
AUTO_SEED = settings.auto_seed
S3_ENDPOINT_URL = settings.s3_endpoint_url
S3_ACCESS_KEY = settings.s3_access_key
S3_SECRET_KEY = settings.s3_secret_key
S3_BUCKET = settings.s3_bucket
S3_DIRECT_URLS = settings.s3_direct_urls
DOWNLOAD_TTL_HOURS = settings.download_ttl_hours
DEMO_EMAIL = settings.demo_email
DEMO_NAME = settings.demo_name
DEMO_PASSWORD = settings.demo_password
FRONTEND_DIST = settings.frontend_dist
PUBLIC_URL = settings.public_url.rstrip("/") if settings.public_url else None
FRONTEND_ORIGINS = [origin for origin in settings.frontend_origins.split(",") if origin]
YOLO_DEVICE = settings.yolo_device
SAM_MODEL = settings.sam_model
MODEL_ALLOW_LOCAL_URLS = settings.model_allow_local_urls
EMBEDDED_WORKER = settings.embedded_worker
WORKER_CONCURRENCY = settings.worker_concurrency
MODEL_CACHE_DIR = settings.model_cache_dir
ENCRIPTION_SECRET_KEY = settings.encription_secret_key or None
