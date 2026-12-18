from collections.abc import Generator
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, SmallInteger, String, Text, UniqueConstraint, create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship, sessionmaker

from cvlabeler.config import DATABASE_URL


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(100), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    password_hash: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(timezone.utc))


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True)


class UserWorkspace(Base):
    __tablename__ = "user_workspaces"

    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(10), default="admin")


class WorkspaceInvitation(Base):
    __tablename__ = "workspace_invitations"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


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
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    name: Mapped[str] = mapped_column(String(100))
    project_type: Mapped[int] = mapped_column(ForeignKey("project_types.id"))
    project_metadata: Mapped[dict] = mapped_column("metadata", JSON, default=dict)
    jobs: Mapped[list["LabelingJob"]] = relationship(back_populates="project", cascade="all, delete-orphan")


class Resource(Base):
    __tablename__ = "resources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    prefix: Mapped[str] = mapped_column(String(255), unique=True)
    type: Mapped[int] = mapped_column(ForeignKey("resource_types.id"))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(timezone.utc))


class ModelRecord(Base):
    __tablename__ = "models"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    url: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(100))
    method: Mapped[str] = mapped_column(String(20), default="api")
    api_key: Mapped[str | None] = mapped_column(Text, nullable=True)  # cifrada con AES-256-GCM (infrastructure/secrets.py)
    token_ttl_minutes: Mapped[int] = mapped_column(Integer, default=60)
    config: Mapped[dict] = mapped_column(JSON, default=dict)


class LabelingJob(Base):
    __tablename__ = "labeling_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tag: Mapped[str] = mapped_column(String(100))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    status: Mapped[int] = mapped_column(ForeignKey("statuses.id"), default=0)
    assigned_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    project: Mapped[Project] = relationship(back_populates="jobs")
    tasks: Mapped[list["Task"]] = relationship(back_populates="job", cascade="all, delete-orphan")


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (UniqueConstraint("resource_id", "project_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    resource_id: Mapped[int] = mapped_column(ForeignKey("resources.id"))
    labeling_job_id: Mapped[int] = mapped_column(ForeignKey("labeling_jobs.id"))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    data: Mapped[dict] = mapped_column(JSON, default=lambda: {"annotations": []})
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    split: Mapped[str | None] = mapped_column(String(5), nullable=True)
    job: Mapped[LabelingJob] = relationship(back_populates="tasks")
    resource: Mapped[Resource] = relationship()


class PredictionRequest(Base):
    __tablename__ = "prediction_requests"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    model_id: Mapped[int] = mapped_column(ForeignKey("models.id"))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    labeling_job_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    task_ids: Mapped[list] = mapped_column(JSON, default=list)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(20), default="pending")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    model: Mapped[ModelRecord] = relationship()


class Prediction(Base):
    __tablename__ = "predictions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id"))
    request_id: Mapped[str | None] = mapped_column(ForeignKey("prediction_requests.id"), nullable=True)
    data: Mapped[dict] = mapped_column(JSON)


class DatasetVersion(Base):
    __tablename__ = "dataset_versions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    number: Mapped[int]
    name: Mapped[str] = mapped_column(String(100))
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    export_format: Mapped[str] = mapped_column(String(20))
    compression: Mapped[str] = mapped_column(String(10))
    token: Mapped[str] = mapped_column(String(36), unique=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    key: Mapped[str] = mapped_column(String(255))
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(timezone.utc))
    project: Mapped[Project] = relationship()
    creator: Mapped[User] = relationship()
    items: Mapped[list["VersionItem"]] = relationship(cascade="all, delete-orphan")


class VersionItem(Base):
    __tablename__ = "version_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    version_id: Mapped[int] = mapped_column(ForeignKey("dataset_versions.id"))
    task_id: Mapped[str | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)
    split: Mapped[str] = mapped_column(String(5))
    data: Mapped[dict] = mapped_column(JSON, default=lambda: {"annotations": []})
    thumb: Mapped[str | None] = mapped_column(String(255), nullable=True)
    task: Mapped[Task | None] = relationship()


connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def ensure_schema_compatibility() -> None:
    with engine.begin() as connection:
        columns = inspect(connection).get_columns("tasks")
        if "split" not in {column["name"] for column in columns}:
            connection.execute(text("ALTER TABLE tasks ADD COLUMN split VARCHAR(5)"))
        inspector = inspect(connection)
        if "version_items" in inspector.get_table_names():
            item_columns = {column["name"] for column in inspector.get_columns("version_items")}
            if "thumb" not in item_columns:
                connection.execute(text("ALTER TABLE version_items ADD COLUMN thumb VARCHAR(255)"))
        if "dataset_versions" in inspector.get_table_names():
            version_columns = {column["name"] for column in inspect(connection).get_columns("dataset_versions")}
            if "token_expires_at" not in version_columns:
                connection.execute(text("ALTER TABLE dataset_versions ADD COLUMN token_expires_at TIMESTAMP"))
        model_columns = {column["name"] for column in inspector.get_columns("models")}
        if "method" not in model_columns:
            connection.execute(text("ALTER TABLE models ADD COLUMN method VARCHAR(20) NOT NULL DEFAULT 'api'"))
        if "api_key" not in model_columns:
            connection.execute(text("ALTER TABLE models ADD COLUMN api_key TEXT"))
        elif connection.dialect.name == "postgresql":
            api_key_type = next(column["type"] for column in inspector.get_columns("models") if column["name"] == "api_key")
            if getattr(api_key_type, "length", None):
                # El valor cifrado (nonce + tag en base64) ya no cabe en VARCHAR(255).
                connection.execute(text("ALTER TABLE models ALTER COLUMN api_key TYPE TEXT"))
        if "token_ttl_minutes" not in model_columns:
            connection.execute(text("ALTER TABLE models ADD COLUMN token_ttl_minutes INTEGER NOT NULL DEFAULT 60"))
        if "config" not in model_columns:
            connection.execute(text("ALTER TABLE models ADD COLUMN config JSON"))
        request_columns = {column["name"] for column in inspector.get_columns("prediction_requests")}
        if "heartbeat_at" not in request_columns:
            connection.execute(text("ALTER TABLE prediction_requests ADD COLUMN heartbeat_at TIMESTAMP WITH TIME ZONE"))
        prediction_columns = {column["name"] for column in inspector.get_columns("predictions")}
        if "request_id" not in prediction_columns:
            connection.execute(text("ALTER TABLE predictions ADD COLUMN request_id VARCHAR(36) REFERENCES prediction_requests(id)"))


def get_db() -> Generator[Session]:
    with SessionLocal() as session:
        yield session
