from collections.abc import Generator
from datetime import datetime, timezone
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, Integer, SmallInteger, String, Text, UniqueConstraint, Uuid, create_engine
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship, sessionmaker

from cvlabeler.config import DATABASE_URL

# UUID nativo en PostgreSQL; en Python y en la API los identificadores siguen siendo strings.
UuidText = Uuid(as_uuid=False)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    email: Mapped[str] = mapped_column(String(100), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    password_hash: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True)


class UserWorkspace(Base):
    __tablename__ = "user_workspaces"

    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"), primary_key=True)
    user_id: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(10), default="admin")


class WorkspaceInvitation(Base):
    __tablename__ = "workspace_invitations"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ApiKey(Base):
    __tablename__ = "api_keys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    name: Mapped[str] = mapped_column(String(100))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    token_hint: Mapped[str] = mapped_column(String(12))
    capabilities: Mapped[list] = mapped_column(JSONB)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    workspace: Mapped[Workspace] = relationship()


class ProjectTypeRecord(Base):
    __tablename__ = "project_types"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    name: Mapped[str] = mapped_column(String(30), unique=True)
    description: Mapped[str] = mapped_column(Text)


class StatusRecord(Base):
    __tablename__ = "statuses"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    name: Mapped[str] = mapped_column(String(20), unique=True)
    description: Mapped[str] = mapped_column(Text)


class ResourceTypeRecord(Base):
    __tablename__ = "resource_types"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    name: Mapped[str] = mapped_column(String(20), unique=True)
    description: Mapped[str] = mapped_column(Text)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    name: Mapped[str] = mapped_column(String(100))
    project_type: Mapped[int] = mapped_column(ForeignKey("project_types.id"))
    project_metadata: Mapped[dict] = mapped_column("metadata", JSONB, default=dict)
    jobs: Mapped[list["LabelingJob"]] = relationship(back_populates="project", cascade="all, delete-orphan")


class Resource(Base):
    __tablename__ = "resources"
    __table_args__ = (
        Index("ix_resources_workspace_id_hash", "workspace_id", "hash"),
        Index("ix_resources_tags", "tags", postgresql_using="gin"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    prefix: Mapped[str] = mapped_column(String(255), unique=True)
    type: Mapped[int] = mapped_column(ForeignKey("resource_types.id"))
    # Píxeles de la imagen: NULL si falta medirla y 0 si no se puede leer.
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # SHA-256 del archivo guardado: NULL si falta calcularlo y vacío si el archivo no existe.
    hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Normalizados (`normalize_tag`), sin repetir y en orden alfabético.
    tags: Mapped[list[str]] = mapped_column(ARRAY(Text), default=list, server_default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class ModelRecord(Base):
    __tablename__ = "models"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    url: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(100))
    method: Mapped[str] = mapped_column(String(20), default="api")
    api_key: Mapped[str | None] = mapped_column(Text, nullable=True)  # cifrada con AES-256-GCM (infrastructure/secrets.py)
    token_ttl_minutes: Mapped[int] = mapped_column(Integer, default=60)
    config: Mapped[dict] = mapped_column(JSONB, default=dict)


class LabelingJob(Base):
    __tablename__ = "labeling_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tag: Mapped[str] = mapped_column(String(100))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    status: Mapped[int] = mapped_column(ForeignKey("statuses.id"), default=0)
    assigned_id: Mapped[str | None] = mapped_column(UuidText, ForeignKey("users.id"), nullable=True)
    project: Mapped[Project] = relationship(back_populates="jobs")
    tasks: Mapped[list["Task"]] = relationship(back_populates="job", cascade="all, delete-orphan")


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        UniqueConstraint("resource_id", "project_id"),
        # Los listados filtran por proyecto o job y ordenan por recurso.
        Index("ix_tasks_project_id_resource_id", "project_id", "resource_id"),
        Index("ix_tasks_labeling_job_id_resource_id", "labeling_job_id", "resource_id"),
    )

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    resource_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("resources.id"))
    labeling_job_id: Mapped[int] = mapped_column(ForeignKey("labeling_jobs.id"))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    data: Mapped[dict] = mapped_column(JSONB, default=lambda: {"annotations": []})
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    split: Mapped[str | None] = mapped_column(String(5), nullable=True)
    job: Mapped[LabelingJob] = relationship(back_populates="tasks")
    resource: Mapped[Resource] = relationship()


class PredictionRequest(Base):
    __tablename__ = "prediction_requests"

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    model_id: Mapped[int] = mapped_column(ForeignKey("models.id"))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    labeling_job_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    task_ids: Mapped[list] = mapped_column(JSONB, default=list)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(20), default="pending")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Muestra para calibrar los puntos de un modelo pose: su resultado no se aplica a la task.
    calibration: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    model: Mapped[ModelRecord] = relationship()


class Prediction(Base):
    __tablename__ = "predictions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    task_id: Mapped[str] = mapped_column(UuidText, ForeignKey("tasks.id"))
    request_id: Mapped[str | None] = mapped_column(UuidText, ForeignKey("prediction_requests.id"), nullable=True)
    data: Mapped[dict] = mapped_column(JSONB)


class IntegrationCredential(Base):
    """API key de otra app conectada a un workspace. En Roboflow cada key pertenece a un único workspace suyo."""

    __tablename__ = "integration_credentials"
    __table_args__ = (UniqueConstraint("workspace_id", "provider", "external_workspace"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    provider: Mapped[str] = mapped_column(String(20))
    external_workspace: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(100))
    api_key: Mapped[str] = mapped_column(Text)  # cifrada con AES-256-GCM (infrastructure/secrets.py)
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class ImportJob(Base):
    __tablename__ = "import_jobs"

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    source: Mapped[str] = mapped_column(String(30))
    credential_id: Mapped[int | None] = mapped_column(ForeignKey("integration_credentials.id", ondelete="SET NULL"), nullable=True)
    external: Mapped[dict] = mapped_column(JSONB, default=dict)
    project_name: Mapped[str] = mapped_column(String(100))
    target_project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), nullable=True)
    labeling_job_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    total: Mapped[int] = mapped_column(Integer, default=0)
    processed: Mapped[int] = mapped_column(Integer, default=0)
    skipped: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class DatasetVersion(Base):
    __tablename__ = "dataset_versions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    number: Mapped[int]
    name: Mapped[str] = mapped_column(String(100))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    export_format: Mapped[str] = mapped_column(String(20))
    compression: Mapped[str] = mapped_column(String(10))
    token: Mapped[str] = mapped_column(UuidText, unique=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    key: Mapped[str] = mapped_column(String(255))
    config: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    status: Mapped[str] = mapped_column(String(20), default="queued")
    processed: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    project: Mapped[Project] = relationship()
    creator: Mapped[User] = relationship()
    items: Mapped[list["VersionItem"]] = relationship(cascade="all, delete-orphan", order_by="VersionItem.id")


class VersionItem(Base):
    __tablename__ = "version_items"
    __table_args__ = (Index("ix_version_items_version_id_split", "version_id", "split"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    version_id: Mapped[int] = mapped_column(ForeignKey("dataset_versions.id"))
    task_id: Mapped[str | None] = mapped_column(UuidText, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)
    split: Mapped[str] = mapped_column(String(5))
    data: Mapped[dict] = mapped_column(JSONB, default=lambda: {"annotations": []})
    thumb: Mapped[str | None] = mapped_column(String(255), nullable=True)
    augmented_thumb: Mapped[str | None] = mapped_column(String(255), nullable=True)
    task: Mapped[Task | None] = relationship()


class VersionExport(Base):
    """Archivo de descarga de una versión, que el worker genera y borra al caducar."""

    __tablename__ = "version_exports"
    __table_args__ = (UniqueConstraint("version_id", "export_format", "compression"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    version_id: Mapped[int] = mapped_column(ForeignKey("dataset_versions.id", ondelete="CASCADE"))
    export_format: Mapped[str] = mapped_column(String(20))
    compression: Mapped[str] = mapped_column(String(10))
    key: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(20), default="queued")
    total: Mapped[int] = mapped_column(Integer, default=0)
    processed: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class ProjectOperation(Base):
    """Fusión de proyectos o copia de etiquetas en cola para el worker."""

    __tablename__ = "project_operations"
    __table_args__ = (Index("ix_project_operations_workspace_id_status", "workspace_id", "status"),)

    id: Mapped[str] = mapped_column(UuidText, primary_key=True)
    workspace_id: Mapped[str] = mapped_column(UuidText, ForeignKey("workspaces.id"))
    kind: Mapped[str] = mapped_column(String(20))
    # Sin FK: el historial sobrevive a los proyectos, y una fusión elimina los de origen.
    target_project_id: Mapped[int] = mapped_column(Integer)
    source_project_ids: Mapped[list[int]] = mapped_column(ARRAY(Integer))
    target_name: Mapped[str] = mapped_column(String(100))
    source_names: Mapped[list[str]] = mapped_column(ARRAY(Text))
    params: Mapped[dict] = mapped_column(JSONB, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    total: Mapped[int] = mapped_column(Integer, default=0)
    processed: Mapped[int] = mapped_column(Integer, default=0)
    result: Mapped[dict] = mapped_column(JSONB, default=dict)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(UuidText, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class PendingDeletion(Base):
    """Objeto S3 por borrar. Una clave terminada en "/" es un prefijo completo."""

    __tablename__ = "pending_deletions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


engine = create_engine(DATABASE_URL, pool_size=10, max_overflow=20)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def run_migrations() -> None:
    """Lleva el esquema a la última revisión de Alembic; no hace nada si ya está al día."""
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent / "migrations").replace("%", "%%"))
    command.upgrade(config, "head")


def get_db() -> Generator[Session]:
    with SessionLocal() as session:
        yield session
