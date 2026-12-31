import hmac
import re
import secrets
import time
from asyncio import to_thread
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from typing import Literal
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import RedirectResponse, StreamingResponse
from pydantic import ValidationError
from sqlalchemy import and_, delete, func, literal, select, update
from sqlalchemy.orm import Session, joinedload

from cvlabeler.application import assisted, cleanup, exporters, exports, health, importers, operations, prelabeling, service
from cvlabeler.application.label_import import MAX_LABELS_BYTES, check_files, import_labels
from cvlabeler.application.service import (
    add_task,
    assign_task_splits,
    close_account,
    create_project,
    create_version,
    delete_tasks,
    delete_unlinked_resources,
    delete_workspace,
    get_valid_invitation,
    has_labels,
    job_dict,
    job_dicts,
    move_tasks,
    move_unfinished_tasks,
    orphan_resource_batches,
    preview_augmentation,
    project_dict,
    project_questions,
    register_user,
    sanitize_image,
    save_annotations,
    store_image,
    store_video,
    task_dict,
    update_project_classes,
    update_project_questions,
    update_resource_tags,
    version_dict,
    version_dicts,
)
from cvlabeler.application.videos import video_content_type
from cvlabeler.application.yolo_prelabel import inspect_weights
from cvlabeler.config import ALLOW_NEW_USERS, PUBLIC_URL, S3_DIRECT_URLS
from cvlabeler.domain import (
    ALLOWED_JOB_TRANSITIONS,
    API_KEY_CAPABILITIES,
    JOB_STATUS_NAMES,
    RESOURCE_TYPE_NAMES,
    VIDEO_PROJECT_TYPES,
    JobStatus,
    ProjectType,
    ResourceType,
)
from cvlabeler.infrastructure import roboflow, storage
from cvlabeler.infrastructure.database import (
    ApiKey,
    DatasetVersion,
    ImportJob,
    IntegrationCredential,
    LabelingJob,
    ModelRecord,
    PredictionRequest,
    Project,
    ProjectOperation,
    Resource,
    Task,
    User,
    UserWorkspace,
    VersionExport,
    VersionItem,
    Workspace,
    WorkspaceInvitation,
    get_db,
)
from cvlabeler.presentation.schemas import (
    AccountDeleteInput,
    AccountUpdateInput,
    AnnotationsInput,
    ApiKeyInput,
    AssignmentInput,
    AssistedInput,
    AugmentationPreviewInput,
    CalibrationSampleInput,
    ClassesUpdateInput,
    ImportInput,
    JobInput,
    JobMergeInput,
    JobStatusInput,
    KeypointCalibrationInput,
    LabelCopyInput,
    LabelsInput,
    LoginInput,
    MemberRoleInput,
    ModelClassesInput,
    ModelInput,
    PasswordUpdateInput,
    PredictionResultsInput,
    PrelabelInput,
    ProjectInput,
    ProjectMergeInput,
    QuestionsUpdateInput,
    RegisterInput,
    ResourceDeleteInput,
    ResourceTagsInput,
    RoboflowConnectInput,
    TagStr,
    TaskReviewInput,
    TaskSelectionInput,
    TasksUpdateInput,
    UniverseResolveInput,
    UuidStr,
    VersionExportInput,
    VersionInput,
    WorkspaceCreateInput,
    WorkspaceDeleteInput,
    WorkspaceInviteAcceptInput,
    WorkspaceSwitchInput,
)
from cvlabeler.security import hash_password, hash_token, verify_password

router = APIRouter(prefix="/api")

LOGIN_MAX_ATTEMPTS = 5
LOGIN_LOCK_SECONDS = 600
LOGIN_LOCK_MAX = 3600
# ponytail: rate limit en memoria, un proceso; mover a Redis si se escala horizontal
_login_attempts: dict[str, dict] = {}


def check_login_lock(email: str) -> None:
    entry = _login_attempts.get(email)
    if entry and entry["locked_until"] > time.time():
        remaining = int(entry["locked_until"] - time.time())
        raise HTTPException(status_code=429, detail=f"Demasiados intentos. Espera {remaining // 60 + 1} minutos")


def register_login_failure(email: str) -> None:
    entry = _login_attempts.setdefault(email, {"failures": 0, "locked_until": 0, "lock_seconds": LOGIN_LOCK_SECONDS})
    entry["failures"] += 1
    if entry["failures"] >= LOGIN_MAX_ATTEMPTS:
        entry["locked_until"] = time.time() + entry["lock_seconds"]
        entry["failures"] = 0
        entry["lock_seconds"] = min(entry["lock_seconds"] * 2, LOGIN_LOCK_MAX)


def clear_login_failures(email: str) -> None:
    _login_attempts.pop(email, None)


IMAGE_HEADERS = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "script-src 'none'"}
# Privada porque la imagen exige autorización; pasada la hora se revalida con el ETag, sin volver a descargarla.
IMAGE_CACHE_CONTROL = "private, max-age=3600"


# Vigencia de las URLs firmadas de S3. La de los videos es mayor porque el navegador pide más rangos mientras se reproduce.
SIGNED_IMAGE_SECONDS = 15 * 60
SIGNED_VIDEO_SECONDS = 60 * 60
# S3 solo la comprueba al empezar: este margen permite además reanudar una descarga grande desde el navegador.
SIGNED_DOWNLOAD_SECONDS = 6 * 60 * 60
DOWNLOAD_RETRY_SECONDS = 5


VIDEO_CONTENT_TYPES = ("video/mp4", "video/webm")


def allows_direct(request: Request) -> bool:
    # Con API key no se redirige: un cliente que reenvíe `Authorization` a S3 sería rechazado.
    return S3_DIRECT_URLS and "authorization" not in request.headers and request.query_params.get("direct") != "false"


def redirect_to_s3(key: str, request: Request, expires: int = SIGNED_IMAGE_SECONDS) -> Response | None:
    """Redirección a S3 si está activada, o None si el archivo debe pasar por el backend."""
    if not allows_direct(request):
        return None
    # La redirección caduca antes que la firma para que el navegador nunca reutilice una URL vencida.
    headers = {"Cache-Control": f"private, max-age={expires - 5 * 60}"}
    return RedirectResponse(storage.signed_url(key, expires, IMAGE_CACHE_CONTROL), status_code=307, headers=headers)


def stream_resource(db: Session, resource: Resource, request: Request, thumb: bool = False, direct: bool = True) -> Response:
    """Sirve el archivo de un recurso ya autorizado; `direct` permite redirigir a S3."""
    key, is_video = resource.prefix, resource.type == int(ResourceType.VIDEO)
    # FastAPI no cierra la sesión hasta terminar de enviar la respuesta: sin esto, cada imagen retendría una conexión mientras S3 responde.
    db.close()
    expires = SIGNED_VIDEO_SECONDS if is_video and not thumb else SIGNED_IMAGE_SECONDS
    if direct and (redirect := redirect_to_s3(storage.thumb_key(key) if thumb else key, request, expires)):
        return redirect
    if is_video and not thumb:
        return stream_s3_range(key, request.headers.get("range"))
    # El contenido de una clave nunca cambia, así que basta con ella para identificarlo.
    etag = f'"{sha256(f"{key}:{thumb}".encode()).hexdigest()[:32]}"'
    headers = {"ETag": etag, "Cache-Control": IMAGE_CACHE_CONTROL}
    if etag in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    # La miniatura de un video se crea al subirlo.
    response = stream_s3_thumbnail(key) if thumb and not is_video else stream_s3_image(storage.thumb_key(key) if thumb else key)
    response.headers.update(headers)
    return response


def stream_s3_range(key: str, requested_range: str | None) -> StreamingResponse:
    """Sirve un archivo completo o el rango pedido, necesario para adelantar un video o reanudar una descarga."""
    if requested_range and not re.fullmatch(r"bytes=(\d+-\d*|-\d+)", requested_range):
        requested_range = None  # los rangos múltiples se ignoran, como permite HTTP
    try:
        response = storage.open_stream(key, requested_range)
    except ClientError as error:
        if error.response["Error"]["Code"] in {"InvalidRange", "416"}:
            raise HTTPException(status_code=416, detail="Rango no válido") from error
        raise HTTPException(status_code=404, detail="Archivo no encontrado") from error
    except BotoCoreError as error:
        raise HTTPException(status_code=404, detail="Archivo no encontrado") from error
    body = response["Body"]
    content_type = response.get("ContentType", "")
    headers = {**IMAGE_HEADERS, "Accept-Ranges": "bytes", "Content-Length": str(response["ContentLength"])}
    if "ContentRange" in response:
        headers["Content-Range"] = response["ContentRange"]

    def stream():
        try:
            yield from body.iter_chunks(256 * 1024)
        finally:
            body.close()

    return StreamingResponse(
        stream(),
        status_code=206 if "ContentRange" in response else 200,
        media_type=content_type if content_type in VIDEO_CONTENT_TYPES else "application/octet-stream",
        headers=headers,
    )


def stream_s3_image(key: str) -> StreamingResponse:
    try:
        response = storage.open_stream(key)
    except (ClientError, BotoCoreError) as error:
        raise HTTPException(status_code=404, detail="Archivo no encontrado") from error
    body = response["Body"]
    content_type = response.get("ContentType", "")
    if not content_type.startswith("image/") or content_type == "image/svg+xml":
        content_type = "application/octet-stream"

    def stream():
        try:
            yield from body.iter_chunks(256 * 1024)
        finally:
            body.close()

    return StreamingResponse(stream(), media_type=content_type, headers=IMAGE_HEADERS)


def stream_s3_thumbnail(key: str) -> Response:
    """Sirve la miniatura de una imagen y la genera la primera vez que se pide."""
    thumb_key = storage.thumb_key(key)
    try:
        return stream_s3_image(thumb_key)
    except HTTPException:
        pass
    try:
        data, _ = storage.download_image(key)
    except (ClientError, BotoCoreError) as error:
        raise HTTPException(status_code=404, detail="Archivo no encontrado") from error
    thumbnail = exporters.make_thumbnail(data)
    if thumbnail is None:
        return stream_s3_image(key)
    try:
        storage.upload_bytes(thumb_key, thumbnail)
    except (ClientError, BotoCoreError):
        pass  # Sin guardar se vuelve a generar en la próxima petición.
    return Response(thumbnail, media_type="image/jpeg", headers=IMAGE_HEADERS)


API_KEY_PREFIX = "cvl_"
API_KEY_USE_INTERVAL = timedelta(minutes=1)
# Únicas operaciones que aceptan API keys, por nombre de función; None admite cualquier key válida.
# El resto (cuenta, organización, modelos, borrados, fusiones...) exige sesión.
API_KEY_OPERATIONS = {
    "me": None,
    "list_projects": "read",
    "get_project": "read",
    "list_versions": "read",
    "get_version": "read",
    "version_thumb": "read",
    "prepare_version_export": "read",
    "get_version_export": "read",
    "download_version": "read",
    "list_resources": "read",
    "get_resource_image": "read",
    "get_job": "read",
    "get_task": "read",
    "get_image": "read",
    "add_project": "write",
    "add_job": "write",
    "update_job": "write",
    "upload_tasks": "write",
    "upload_labels": "write",
    "update_annotations": "write",
    "add_version": "versions",
}


def api_key_user(request: Request, db: Session, token: str) -> User:
    """Autentica la API key y comprueba que cubre la operación y el workspace solicitados."""
    now = datetime.now(timezone.utc)
    key = db.scalar(select(ApiKey).where(ApiKey.token_hash == hash_token(token)))
    if key is None or (key.expires_at and key.expires_at <= now) or not db.get(UserWorkspace, (key.workspace_id, key.user_id)):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="API key no válida o caducada")
    operation = request.scope["endpoint"].__name__
    if operation not in API_KEY_OPERATIONS:
        raise HTTPException(status_code=403, detail="Esta operación no admite API keys")
    capability = API_KEY_OPERATIONS[operation]
    if capability and capability not in key.capabilities:
        raise HTTPException(status_code=403, detail=f"La API key no tiene el permiso «{capability}»")
    if request.path_params.get("workspace_id", key.workspace_id) != key.workspace_id:
        raise HTTPException(status_code=403, detail="La API key pertenece a otro workspace")
    if key.last_used_at is None or now - key.last_used_at > API_KEY_USE_INTERVAL:
        db.execute(update(ApiKey).where(ApiKey.id == key.id).values(last_used_at=now))
        db.commit()
    request.state.api_key = key
    return db.get(User, key.user_id)


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    db.info["read_only"] = request.method in ("GET", "HEAD")
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer":
        return api_key_user(request, db, token.strip())
    user_id = request.session.get("user_id")
    user = db.get(User, user_id) if user_id else None
    if not user or not user.password_hash:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sesión no válida")
    return user


def current_workspace_id(request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)) -> str:
    api_key = getattr(request.state, "api_key", None)
    if api_key:
        return api_key.workspace_id
    workspace_id = request.session.get("workspace_id")
    if workspace_id and db.get(UserWorkspace, (workspace_id, user.id)):
        return workspace_id
    membership = db.scalar(select(UserWorkspace).where(UserWorkspace.user_id == user.id).limit(1))
    if not membership:
        raise HTTPException(status_code=404, detail="Workspace no encontrado")
    request.session["workspace_id"] = membership.workspace_id
    return membership.workspace_id


def require_admin(db: Session, user: User, workspace_id: str) -> UserWorkspace:
    membership = db.get(UserWorkspace, (workspace_id, user.id))
    if not membership or membership.role != "admin":
        raise HTTPException(status_code=403, detail="Solo los admins pueden realizar esta acción")
    return membership


def check_not_merging(db: Session, project_id: int) -> None:
    """Una fusión mueve todo el contenido del proyecto: lo que se guardara mientras tanto se perdería."""
    if db.info.get("read_only") is False and operations.active_operation(db, [project_id], "merge"):
        raise HTTPException(status_code=409, detail="El proyecto se está fusionando; podrás modificarlo cuando termine")


def check_no_operations(db: Session, project_id: int) -> None:
    if operations.active_operation(db, [project_id]):
        raise HTTPException(status_code=409, detail="El proyecto tiene una fusión o una copia de etiquetas en curso; espera a que termine")


def user_project(db: Session, user: User, project_id: int, workspace_id: str) -> Project:
    project = db.scalar(
        select(Project)
        .join(UserWorkspace, UserWorkspace.workspace_id == Project.workspace_id)
        .where(Project.id == project_id, UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
    )
    if not project:
        raise HTTPException(status_code=404, detail="Proyecto no encontrado")
    check_not_merging(db, project.id)
    return project


def user_resource(db: Session, user: User, resource_id: int, workspace_id: str) -> Resource:
    resource = db.scalar(
        select(Resource)
        .join(UserWorkspace, UserWorkspace.workspace_id == Resource.workspace_id)
        .where(Resource.id == resource_id, UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
    )
    if not resource:
        raise HTTPException(status_code=404, detail="Imagen no encontrada")
    return resource


def user_job(db: Session, user: User, job_id: int, workspace_id: str) -> LabelingJob:
    job = db.scalar(
        select(LabelingJob)
        .join(Project, Project.id == LabelingJob.project_id)
        .join(UserWorkspace, UserWorkspace.workspace_id == Project.workspace_id)
        .options(joinedload(LabelingJob.project))
        .where(LabelingJob.id == job_id, UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
    )
    if not job:
        raise HTTPException(status_code=404, detail="Job no encontrado")
    check_not_merging(db, job.project_id)
    return job


def user_model(db: Session, user: User, model_id: int, workspace_id: str) -> ModelRecord:
    model = db.scalar(
        select(ModelRecord)
        .join(Project, Project.id == ModelRecord.project_id)
        .join(UserWorkspace, UserWorkspace.workspace_id == Project.workspace_id)
        .where(ModelRecord.id == model_id, UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
    )
    if not model:
        raise HTTPException(status_code=404, detail="Modelo no encontrado")
    check_not_merging(db, model.project_id)
    return model


def user_task(db: Session, user: User, task_id: str, workspace_id: str) -> Task:
    task = db.scalar(
        select(Task)
        .join(Project, Project.id == Task.project_id)
        .join(UserWorkspace, UserWorkspace.workspace_id == Project.workspace_id)
        .options(joinedload(Task.resource), joinedload(Task.job).joinedload(LabelingJob.project))
        .where(Task.id == task_id, UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
    )
    if not task:
        raise HTTPException(status_code=404, detail="Imagen no encontrada")
    check_not_merging(db, task.project_id)
    return task


def project_tasks(db: Session, project: Project, task_ids: list[str]) -> list[Task]:
    ids = set(task_ids)
    tasks = list(db.scalars(select(Task).where(Task.id.in_(ids), Task.project_id == project.id).options(joinedload(Task.resource), joinedload(Task.job))))
    if len(tasks) != len(ids):
        raise HTTPException(status_code=404, detail="Una o más imágenes ya no existen en este proyecto")
    return tasks


@router.get("/auth/registration")
async def registration_config():
    return {"allow_new_users": ALLOW_NEW_USERS}


@router.post("/auth/register", status_code=201)
async def register(data: RegisterInput, request: Request, db: Session = Depends(get_db)):
    if not ALLOW_NEW_USERS and not data.invite_token:
        raise HTTPException(status_code=403, detail="El registro está cerrado; necesitas una invitación")

    def work():
        try:
            user = register_user(db, data)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        request.session["user_id"] = user.id
        return {"id": user.id, "email": user.email, "name": user.name}

    return await to_thread(work)


@router.get("/organization")
async def get_organization(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        workspace = db.get(Workspace, workspace_id)
        membership = db.get(UserWorkspace, (workspace_id, user.id))
        members = db.execute(
            select(User, UserWorkspace.role)
            .join(UserWorkspace, UserWorkspace.user_id == User.id)
            .where(UserWorkspace.workspace_id == workspace.id)
            .order_by(User.name)
        ).all()
        return {
            "id": workspace.id,
            "name": workspace.name,
            "role": membership.role,
            "members": [{"id": member.id, "name": member.name, "email": member.email, "role": role} for member, role in members],
        }

    return await to_thread(work)


@router.patch("/organization")
async def update_organization(
    data: WorkspaceCreateInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        require_admin(db, user, workspace_id)
        if db.scalar(select(Workspace.id).where(Workspace.name == data.name, Workspace.id != workspace_id)):
            raise HTTPException(status_code=409, detail="Ya existe un workspace con ese nombre")
        workspace = db.get(Workspace, workspace_id)
        workspace.name = data.name
        db.commit()
        return {"id": workspace.id, "name": workspace.name, "role": "admin"}

    return await to_thread(work)


@router.delete("/organization", status_code=204)
async def delete_organization(
    data: WorkspaceDeleteInput,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        require_admin(db, user, workspace_id)
        if data.confirmation != "ELIMINAR":
            raise HTTPException(status_code=400, detail="Escribe ELIMINAR para confirmar el borrado")
        try:
            keys = delete_workspace(db, workspace_id)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        cleanup.commit_and_delete(db, keys)
        membership = db.scalar(select(UserWorkspace).where(UserWorkspace.user_id == user.id).limit(1))
        if membership:
            request.session["workspace_id"] = membership.workspace_id
        else:
            request.session.pop("workspace_id", None)
        return Response(status_code=204)

    return await to_thread(work)


@router.patch("/organization/members/{member_id}", status_code=204)
async def update_member_role(
    member_id: UuidStr,
    data: MemberRoleInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        require_admin(db, user, workspace_id)
        target = db.get(UserWorkspace, (workspace_id, member_id))
        if not target:
            raise HTTPException(status_code=404, detail="Miembro no encontrado")
        if target.role == "admin" and data.role == "member":
            admins = db.scalar(select(func.count()).select_from(UserWorkspace).where(UserWorkspace.workspace_id == workspace_id, UserWorkspace.role == "admin"))
            if admins <= 1:
                raise HTTPException(status_code=409, detail="El workspace debe conservar al menos un admin")
        target.role = data.role
        db.commit()
        return Response(status_code=204)

    return await to_thread(work)


@router.delete("/organization/members/{member_id}", status_code=204)
async def remove_member(
    member_id: UuidStr, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        require_admin(db, user, workspace_id)
        if member_id == user.id:
            raise HTTPException(status_code=400, detail="No puedes eliminarte a ti mismo del workspace")
        target = db.get(UserWorkspace, (workspace_id, member_id))
        if not target:
            raise HTTPException(status_code=404, detail="Miembro no encontrado")
        if target.role == "admin":
            admins = db.scalar(select(func.count()).select_from(UserWorkspace).where(UserWorkspace.workspace_id == workspace_id, UserWorkspace.role == "admin"))
            if admins <= 1:
                raise HTTPException(status_code=409, detail="El workspace debe conservar al menos un admin")
        db.execute(delete(ApiKey).where(ApiKey.workspace_id == workspace_id, ApiKey.user_id == member_id))
        db.delete(target)
        db.commit()
        return Response(status_code=204)

    return await to_thread(work)


@router.post("/organization/invitations", status_code=201)
async def create_invitation(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        require_admin(db, user, workspace_id)
        token = secrets.token_urlsafe(32)
        expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        db.add(WorkspaceInvitation(token_hash=hash_token(token), workspace_id=workspace_id, created_by=user.id, expires_at=expires_at))
        db.commit()
        return {"token": token, "expires_at": expires_at.isoformat()}

    return await to_thread(work)


@router.get("/workspaces")
async def list_workspaces(db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        rows = db.execute(
            select(Workspace, UserWorkspace.role)
            .join(UserWorkspace, UserWorkspace.workspace_id == Workspace.id)
            .where(UserWorkspace.user_id == user.id)
            .order_by(Workspace.name)
        ).all()
        return [{"id": workspace.id, "name": workspace.name, "role": role} for workspace, role in rows]

    return await to_thread(work)


@router.post("/workspaces", status_code=201)
async def create_workspace(data: WorkspaceCreateInput, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        name = data.name.strip()[:100]
        if db.scalar(select(Workspace.id).where(Workspace.name == name)):
            raise HTTPException(status_code=409, detail="Ya existe un workspace con ese nombre")
        workspace = Workspace(id=str(uuid4()), name=name)
        db.add(workspace)
        db.flush()
        db.add(UserWorkspace(workspace_id=workspace.id, user_id=user.id, role="admin"))
        db.commit()
        request.session["workspace_id"] = workspace.id
        return {"id": workspace.id, "name": workspace.name, "role": "admin"}

    return await to_thread(work)


@router.post("/workspaces/invitations/accept")
async def accept_invitation(data: WorkspaceInviteAcceptInput, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        try:
            invitation = get_valid_invitation(db, data.invite_token)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        if not db.get(UserWorkspace, (invitation.workspace_id, user.id)):
            db.add(UserWorkspace(workspace_id=invitation.workspace_id, user_id=user.id, role="member"))
        db.delete(invitation)
        db.commit()
        request.session["workspace_id"] = invitation.workspace_id
        return {"id": invitation.workspace_id}

    return await to_thread(work)


@router.post("/workspaces/switch")
async def switch_workspace(data: WorkspaceSwitchInput, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        membership = db.get(UserWorkspace, (data.workspace_id, user.id))
        if not membership:
            raise HTTPException(status_code=404, detail="Workspace no encontrado")
        request.session["workspace_id"] = data.workspace_id
        return {"id": data.workspace_id}

    return await to_thread(work)


@router.post("/auth/login")
async def login(data: LoginInput, request: Request, db: Session = Depends(get_db)):
    def work():
        email = data.email.lower().strip()
        check_login_lock(email)
        user = db.scalar(select(User).where(User.email == email))
        if not user or not verify_password(data.password, user.password_hash):
            register_login_failure(email)
            raise HTTPException(status_code=401, detail="Correo o contraseña incorrectos")
        clear_login_failures(email)
        request.session["user_id"] = user.id
        return {"id": user.id, "email": user.email, "name": user.name}

    return await to_thread(work)


@router.post("/auth/logout", status_code=204)
async def logout(request: Request):
    request.session.clear()
    return Response(status_code=204)


@router.get("/auth/me")
async def me(request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        api_key = getattr(request.state, "api_key", None)
        if api_key:
            return {"id": user.id, "email": user.email, "name": user.name, "workspace_id": api_key.workspace_id, "capabilities": api_key.capabilities}
        workspace_id = request.session.get("workspace_id")
        if not workspace_id or not db.get(UserWorkspace, (workspace_id, user.id)):
            membership = db.scalar(select(UserWorkspace).where(UserWorkspace.user_id == user.id).limit(1))
            workspace_id = membership.workspace_id if membership else None
            if workspace_id:
                request.session["workspace_id"] = workspace_id
            else:
                request.session.pop("workspace_id", None)
        return {"id": user.id, "email": user.email, "name": user.name, "workspace_id": workspace_id}

    return await to_thread(work)


@router.patch("/account")
async def update_account(data: AccountUpdateInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        if db.scalar(select(User.id).where(User.email == data.email, User.id != user.id)):
            raise HTTPException(status_code=409, detail="Ya existe una cuenta con ese correo")
        user.name = data.name
        user.email = data.email
        db.commit()
        return {"id": user.id, "email": user.email, "name": user.name}

    return await to_thread(work)


@router.patch("/account/password", status_code=204)
async def update_password(data: PasswordUpdateInput, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        if not verify_password(data.current_password, user.password_hash):
            raise HTTPException(status_code=401, detail="La contraseña actual es incorrecta")
        user.password_hash = hash_password(data.new_password)
        db.commit()
        request.session.clear()
        return Response(status_code=204)

    return await to_thread(work)


def api_key_dict(key: ApiKey) -> dict:
    return {
        "id": key.id,
        "name": key.name,
        "workspace_id": key.workspace_id,
        "workspace_name": key.workspace.name,
        "token_hint": key.token_hint,
        "capabilities": key.capabilities,
        "expires_at": key.expires_at.isoformat() if key.expires_at else None,
        "last_used_at": key.last_used_at.isoformat() if key.last_used_at else None,
        "created_at": key.created_at.isoformat(),
    }


@router.get("/account/api-keys")
async def list_api_keys(db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        keys = db.scalars(select(ApiKey).where(ApiKey.user_id == user.id).options(joinedload(ApiKey.workspace)).order_by(ApiKey.id.desc()))
        return [api_key_dict(key) for key in keys]

    return await to_thread(work)


@router.post("/account/api-keys", status_code=201)
async def create_api_key(data: ApiKeyInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        if not db.get(UserWorkspace, (data.workspace_id, user.id)):
            raise HTTPException(status_code=404, detail="Workspace no encontrado")
        token = API_KEY_PREFIX + secrets.token_urlsafe(32)
        key = ApiKey(
            user_id=user.id,
            workspace_id=data.workspace_id,
            name=data.name,
            token_hash=hash_token(token),
            token_hint=token[: len(API_KEY_PREFIX) + 6],
            capabilities=[item for item in API_KEY_CAPABILITIES if item in data.capabilities],
            expires_at=datetime.now(timezone.utc) + timedelta(days=data.expires_in_days) if data.expires_in_days else None,
        )
        db.add(key)
        db.commit()
        return {**api_key_dict(key), "token": token}

    return await to_thread(work)


@router.delete("/account/api-keys/{key_id}", status_code=204)
async def revoke_api_key(key_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        key = db.scalar(select(ApiKey).where(ApiKey.id == key_id, ApiKey.user_id == user.id))
        if not key:
            raise HTTPException(status_code=404, detail="API key no encontrada")
        db.delete(key)
        db.commit()
        return Response(status_code=204)

    return await to_thread(work)


@router.delete("/account", status_code=204)
async def delete_account(data: AccountDeleteInput, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    def work():
        if data.confirmation != "ELIMINAR":
            raise HTTPException(status_code=400, detail="Escribe ELIMINAR para confirmar el borrado")
        try:
            keys = close_account(db, user)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        cleanup.commit_and_delete(db, keys)
        request.session.clear()
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/members")
async def list_members(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        members = db.scalars(
            select(User).join(UserWorkspace, UserWorkspace.user_id == User.id).where(UserWorkspace.workspace_id == workspace_id).order_by(User.name)
        ).all()
        return [{"id": member.id, "name": member.name, "email": member.email} for member in members]

    return await to_thread(work)


@router.get("/projects")
async def list_projects(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        projects = db.scalars(
            select(Project)
            .join(UserWorkspace, UserWorkspace.workspace_id == Project.workspace_id)
            .where(UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
            .order_by(Project.id.desc())
        ).all()
        return [project_dict(db, project) for project in projects]

    return await to_thread(work)


@router.post("/projects", status_code=201)
async def add_project(data: ProjectInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        require_admin(db, user, workspace_id)
        try:
            project = create_project(db, user, data, workspace_id)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return project_dict(db, project)

    return await to_thread(work)


@router.get("/projects/{project_id}")
async def get_project(project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        return {**project_dict(db, project), "jobs": job_dicts(db, project.jobs)}

    return await to_thread(work)


@router.patch("/projects/{project_id}/classes")
async def update_classes(
    project_id: int,
    data: ClassesUpdateInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        check_no_operations(db, project.id)
        try:
            return {"classes": update_project_classes(db, project, data)}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.patch("/projects/{project_id}/questions")
async def update_questions(
    project_id: int,
    data: QuestionsUpdateInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        try:
            return {"questions": update_project_questions(db, project, data)}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.get("/project-operations")
async def list_operations(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        items = db.scalars(select(ProjectOperation).where(ProjectOperation.workspace_id == workspace_id).order_by(ProjectOperation.created_at.desc()).limit(20))
        return [operations.operation_dict(item) for item in items]

    return await to_thread(work)


@router.post("/projects/{project_id}/merge", status_code=202)
async def merge_project(
    project_id: int,
    data: ProjectMergeInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        target = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        sources = [user_project(db, user, source_id, workspace_id) for source_id in dict.fromkeys(data.project_ids) if source_id != project_id]
        if not sources:
            raise HTTPException(status_code=422, detail="Selecciona al menos otro proyecto para fusionar")
        try:
            return operations.operation_dict(operations.enqueue_merge(db, user, target, sources))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.post("/projects/{project_id}/copy-labels", status_code=202)
async def copy_labels(
    project_id: int, data: LabelCopyInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        source = user_project(db, user, project_id, workspace_id)
        target = user_project(db, user, data.target_project_id, workspace_id)
        require_admin(db, user, workspace_id)
        try:
            return operations.operation_dict(operations.enqueue_copy(db, user, source, target, data))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.post("/workspaces/{workspace_id}/projects/{project_id}/labels", status_code=201)
async def upload_labels(
    workspace_id: UuidStr,
    project_id: int,
    labels: UploadFile = File(..., description="JSON con el esquema `LabelsInput`"),
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        raw = labels.file.read(MAX_LABELS_BYTES + 1)
        if len(raw) > MAX_LABELS_BYTES:
            raise HTTPException(status_code=413, detail=f"`labels` supera el límite de {MAX_LABELS_BYTES // (1024 * 1024)} MB")
        try:
            data = LabelsInput.model_validate_json(raw)
        except ValidationError as error:
            raise HTTPException(status_code=422, detail=error.errors(include_url=False, include_context=False, include_input=False)[:20]) from error
        images = {file.filename or "": file.file for file in files}
        try:
            check_files(data, images, len(files))
            job, added, skipped = import_labels(db, project, user, data, images)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        except (ClientError, BotoCoreError, OSError) as error:
            raise HTTPException(status_code=503, detail="Almacenamiento S3 no disponible") from error
        return {"job": job_dict(db, job), "imported": len(data.images) - skipped, "skipped": skipped, "added_classes": added}

    return await to_thread(work)


@router.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        check_no_operations(db, project.id)
        keys = prelabeling.delete_project_models(db, [project.id]) + service.delete_project_versions(db, project.id)
        db.delete(project)
        cleanup.commit_and_delete(db, keys)
        return Response(status_code=204)

    return await to_thread(work)


def version_or_404(db: Session, version_id: int) -> DatasetVersion:
    version = db.get(DatasetVersion, version_id)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada")
    return version


@router.get("/projects/{project_id}/versions")
async def list_versions(project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        versions = db.scalars(select(DatasetVersion).where(DatasetVersion.project_id == project.id).order_by(DatasetVersion.number))
        return version_dicts(db, list(versions))

    return await to_thread(work)


@router.post("/projects/{project_id}/augmentations/preview")
async def augmentation_preview(
    project_id: int,
    data: AugmentationPreviewInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        try:
            image = preview_augmentation(db, project, data)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        except ClientError as error:
            raise HTTPException(status_code=503, detail="Almacenamiento S3 no disponible") from error
        return Response(content=image, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    return await to_thread(work)


@router.post("/projects/{project_id}/versions", status_code=201)
async def add_version(
    project_id: int, data: VersionInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        try:
            version = create_version(db, project, user, data)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return {**version_dict(db, version), "token": version.token}

    return await to_thread(work)


@router.get("/versions/{version_id}")
async def get_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        items = [
            {
                "task_id": item.task_id,
                "split": item.split,
                "annotated": has_labels(item.data),
                "thumb_url": f"/api/versions/{version.id}/thumbs/{item.id}" if item.thumb else None,
                "augmented_thumb_url": f"/api/versions/{version.id}/thumbs/{item.id}?augmented=true" if item.augmented_thumb else None,
            }
            for item in version.items
        ]
        return {
            **version_dict(db, version),
            "token": version.token,
            "token_expires_at": version.token_expires_at.isoformat() if version.token_expires_at else None,
            "items": items,
        }

    return await to_thread(work)


@router.delete("/versions/{version_id}", status_code=204)
async def delete_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        cleanup.commit_and_delete(db, [service.delete_version(db, version)])
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/versions/{version_id}/thumbs/{item_id}")
async def version_thumb(
    version_id: int,
    item_id: int,
    request: Request,
    augmented: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        item = db.get(VersionItem, item_id)
        key = None
        if item is not None and item.version_id == version.id:
            key = item.augmented_thumb if augmented else item.thumb
        if not key:
            raise HTTPException(status_code=404, detail="Miniatura no encontrada")
        db.close()  # no retener la conexión mientras responde S3
        return redirect_to_s3(key, request) or stream_s3_image(key)

    return await to_thread(work)


@router.post("/versions/{version_id}/token")
async def rotate_version_token(
    version_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        version.token = str(uuid4())
        version.token_expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        db.commit()
        return {"token": version.token, "token_expires_at": version.token_expires_at.isoformat()}

    return await to_thread(work)


def requested_export(db: Session, version: DatasetVersion, export_format: str, compression: str, retry_failed: bool = False) -> VersionExport | None:
    """Archivo de descarga de la versión, o None si es de las antiguas, que ya guardan el suyo."""
    if version.status != "completed":
        raise HTTPException(status_code=409, detail="La versión falló al crearse" if version.status == "failed" else "La versión todavía se está creando")
    raw_version = exporters.is_raw_version(version.key)
    if export_format not in (exporters.available_formats(version.project.project_type) if raw_version else [version.export_format]):
        raise HTTPException(status_code=422, detail="Formato de descarga no soportado para esta versión")
    return exports.request_export(db, version, export_format, compression, retry_failed) if raw_version else None


@router.post("/versions/{version_id}/exports", status_code=202)
async def prepare_version_export(
    version_id: int,
    data: VersionExportInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        export = requested_export(db, version, data.export_format, data.compression, retry_failed=True)
        if export is None:
            return {"id": None, "status": "completed", **data.model_dump(), "processed": 0, "total": 0, "error": None, "expires_at": None}
        return exports.export_dict(export)

    return await to_thread(work)


@router.get("/versions/{version_id}/exports/{export_id}")
async def get_version_export(
    version_id: int, export_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        version = version_or_404(db, version_id)
        user_project(db, user, version.project_id, workspace_id)
        export = db.get(VersionExport, export_id)
        if export is None or export.version_id != version.id:
            raise HTTPException(status_code=404, detail="La descarga ya no existe; vuelve a prepararla")
        return exports.export_dict(export)

    return await to_thread(work)


def serve_download(key: str, filename: str, request: Request) -> Response:
    disposition = f'attachment; filename="{filename}"'
    if allows_direct(request):
        url = storage.signed_url(key, SIGNED_DOWNLOAD_SECONDS, "private, no-store", disposition)
        return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})
    etag = f'"{sha256(key.encode()).hexdigest()[:32]}"'
    # Con otro ETag el archivo se volvió a generar: se envía entero en lugar de continuar el anterior.
    requested_range = request.headers.get("range") if request.headers.get("if-range", etag) == etag else None
    response = stream_s3_range(key, requested_range)
    response.headers.update({"Content-Disposition": disposition, "ETag": etag, "Cache-Control": "private, no-store"})
    return response


@router.get("/versions/{version_id}/download")
async def download_version(
    version_id: int,
    request: Request,
    export_format: str | None = Query(default=None, max_length=20),
    compression: Literal["zip", "tgz"] = Query(default="zip"),
    token: str | None = None,
    db: Session = Depends(get_db),
):
    def work():
        version = version_or_404(db, version_id)
        expires_at = version.token_expires_at
        token_valid = token and expires_at and expires_at > datetime.now(timezone.utc) and hmac.compare_digest(token, version.token)
        if not token_valid:
            user = current_user(request=request, db=db)
            workspace_id = current_workspace_id(request=request, db=db, user=user)
            user_project(db, user, version.project_id, workspace_id)
        requested_format = export_format or version.export_format
        export = requested_export(db, version, requested_format, compression)
        name = storage.safe_name(Path(version.project.name).stem.replace(" ", "_")) or "dataset"
        if export is None:
            key = version.key
            filename = f"{name}-v{version.number}.{'tar.gz' if key.endswith('.tar.gz') else key.rsplit('.', 1)[-1]}"
        elif export.status == "completed":
            key = export.key
            filename = f"{name}-v{version.number}-{requested_format}.{'tar.gz' if compression == 'tgz' else 'zip'}"
        elif export.status == "failed":
            error = export.error
            db.delete(export)  # el fallo se informa una vez; la siguiente petición lo intenta de nuevo
            db.commit()
            raise HTTPException(status_code=409, detail=f"No se pudo preparar la descarga: {error}", headers={"Cache-Control": "no-store"})
        else:
            raise HTTPException(
                status_code=503,
                detail="Espera un momento: el archivo se está comprimiendo. Vuelve a intentarlo en unos segundos",
                headers={"Retry-After": str(DOWNLOAD_RETRY_SECONDS), "Cache-Control": "no-store"},
            )
        db.close()  # no retener la conexión mientras se envía el archivo
        return serve_download(key, filename, request)

    return await to_thread(work)


@router.post("/projects/{project_id}/jobs", status_code=201)
async def add_job(
    project_id: int, data: JobInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        job = LabelingJob(tag=data.tag.strip(), project_id=project.id, status=int(JobStatus.UNASSIGNED))
        db.add(job)
        db.commit()
        db.refresh(job)
        return job_dict(db, job)

    return await to_thread(work)


@router.get("/projects/{project_id}/tasks")
async def list_project_tasks(
    project_id: int,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=100, ge=1, le=100),
    class_id: int | None = None,
    split: Literal["train", "valid", "test", "none"] | None = None,
    assigned_id: UuidStr | None = None,
    name: str | None = Query(default=None, max_length=255),
    tag: TagStr | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        filters = [Task.project_id == project.id]
        if class_id is not None:
            filters.append(Task.data.contains({"annotations": [{"class_id": class_id}]}))
        if split is not None:
            filters.append(Task.split.is_(None) if split == "none" else Task.split == split)
        if assigned_id is not None:
            filters.append(Task.job.has(LabelingJob.assigned_id == assigned_id))
        if name:
            filters.append(Task.resource.has(Resource.name.icontains(name, autoescape=True)))
        if tag is not None:
            filters.append(Task.resource.has(Resource.tags.contains([tag])))
        total = db.scalar(select(func.count(Task.id)).where(*filters)) or 0
        tasks = db.scalars(
            select(Task).where(*filters).options(joinedload(Task.resource)).order_by(Task.resource_id).offset((page - 1) * page_size).limit(page_size)
        ).all()
        return {
            "tasks": [task_dict(task) for task in tasks],
            "total": total,
            "page": page,
            "page_size": page_size,
            "pages": max(1, (total + page_size - 1) // page_size),
        }

    return await to_thread(work)


@router.get("/projects/{project_id}/health")
async def get_project_health(
    project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        return health.project_health(db, user_project(db, user, project_id, workspace_id))

    return await to_thread(work)


@router.patch("/projects/{project_id}/tasks", status_code=204)
async def update_project_tasks(
    project_id: int,
    data: TasksUpdateInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        tasks = project_tasks(db, project, data.task_ids)
        if data.job_id is not None:
            target = user_job(db, user, data.job_id, workspace_id)
            if target.project_id != project.id:
                raise HTTPException(status_code=422, detail="El job destino pertenece a otro proyecto")
            try:
                move_tasks(tasks, target)
            except ValueError as error:
                raise HTTPException(status_code=409, detail=str(error)) from error
        if data.split is not None:
            for task in tasks:
                task.split = data.split
        db.commit()
        return Response(status_code=204)

    return await to_thread(work)


@router.delete("/projects/{project_id}/tasks", status_code=204)
async def delete_project_tasks(
    project_id: int,
    data: TaskSelectionInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        tasks = project_tasks(db, user_project(db, user, project_id, workspace_id), data.task_ids)
        cleanup.commit_and_delete(db, delete_tasks(db, tasks))
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/resources")
async def list_resources(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=100, ge=1, le=100),
    resource_type: ResourceType | None = None,
    project_id: int | None = Query(default=None, ge=1),
    orphans_only: bool = False,
    tag: TagStr | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        if project_id is not None and orphans_only:
            raise HTTPException(status_code=400, detail="Los filtros de proyecto son incompatibles")
        filters = [UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id]
        task_query = select(Task.id).where(Task.resource_id == Resource.id)
        if resource_type is not None:
            filters.append(Resource.type == int(resource_type))
        if project_id is not None:
            filters.append(task_query.where(Task.project_id == project_id).exists())
        if tag is not None:
            filters.append(Resource.tags.contains([tag]))
        if orphans_only:
            filters.append(~task_query.exists())
        total = db.scalar(select(func.count(Resource.id)).join(UserWorkspace, UserWorkspace.workspace_id == Resource.workspace_id).where(*filters)) or 0
        orphan_total = (
            db.scalar(
                select(func.count(Resource.id))
                .join(UserWorkspace, UserWorkspace.workspace_id == Resource.workspace_id)
                .where(UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id, ~task_query.exists())
            )
            or 0
        )
        resource_project_id = select(Task.project_id).where(Task.resource_id == Resource.id).order_by(Task.project_id).limit(1).scalar_subquery()
        if project_id is not None:
            resource_project_id = literal(project_id)  # en una imagen compartida se muestra el proyecto filtrado
        project_count = select(func.count(Task.id)).where(Task.resource_id == Resource.id).scalar_subquery()
        rows = db.execute(
            select(Resource, resource_project_id.label("project_id"), Project.name.label("project_name"), project_count.label("project_count"))
            .outerjoin(Project, Project.id == resource_project_id)
            .join(UserWorkspace, UserWorkspace.workspace_id == Resource.workspace_id)
            .where(*filters)
            .order_by(Resource.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = [
            {
                "id": resource.id,
                "name": resource.name,
                "created_at": resource.created_at.isoformat(),
                "project_id": resource_project,
                "project_name": project_name,
                "project_count": count,
                "tags": resource.tags,
                "resource_type": RESOURCE_TYPE_NAMES[ResourceType(resource.type)],
                "image_url": f"/api/resources/{resource.id}/image",
            }
            for resource, resource_project, project_name, count in rows
        ]
        return {
            "items": items,
            "total": total,
            "orphan_total": orphan_total,
            "page": page,
            "page_size": page_size,
            "pages": max(1, (total + page_size - 1) // page_size),
        }

    return await to_thread(work)


@router.get("/tags")
async def list_tags(
    project_id: int | None = Query(default=None, ge=1),
    job_id: int | None = Query(default=None, ge=1),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        filters = [Resource.workspace_id == workspace_id]
        if project_id is not None:
            project = user_project(db, user, project_id, workspace_id)
            filters.append(Resource.id.in_(select(Task.resource_id).where(Task.project_id == project.id)))
        if job_id is not None:
            job = user_job(db, user, job_id, workspace_id)
            filters.append(Resource.id.in_(select(Task.resource_id).where(Task.labeling_job_id == job.id)))
        tag = func.unnest(Resource.tags).column_valued("tag", joins_implicitly=True)
        rows = db.execute(select(tag, func.count(Resource.id)).where(*filters).group_by(tag).order_by(tag)).all()
        return [{"name": name, "count": count} for name, count in rows]

    return await to_thread(work)


@router.patch("/resources/tags")
async def update_tags(
    data: ResourceTagsInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        linked = select(Task.resource_id)
        if data.job_id is not None:
            condition = Resource.id.in_(linked.where(Task.labeling_job_id == user_job(db, user, data.job_id, workspace_id).id))
        elif data.task_ids is not None:
            ids = set(data.task_ids)
            in_workspace = Task.project_id.in_(select(Project.id).where(Project.workspace_id == workspace_id))
            if db.scalar(select(func.count(Task.id)).where(Task.id.in_(ids), in_workspace)) != len(ids):
                raise HTTPException(status_code=404, detail="Una o más imágenes no existen en este workspace")
            condition = Resource.id.in_(linked.where(Task.id.in_(ids)))
        else:
            condition = Resource.id.in_(set(data.resource_ids))
        updated = update_resource_tags(db, and_(condition, Resource.workspace_id == workspace_id), data.add, data.remove)
        if data.resource_ids is not None and updated != len(set(data.resource_ids)):
            db.rollback()
            raise HTTPException(status_code=404, detail="Uno o más recursos no existen en este workspace")
        db.commit()
        return {"updated": updated}

    return await to_thread(work)


@router.get("/resources/{resource_id}/image")
async def get_resource_image(
    resource_id: int,
    request: Request,
    thumb: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        resource = user_resource(db, user, resource_id, workspace_id)
        return stream_resource(db, resource, request, thumb)

    return await to_thread(work)


@router.delete("/resources")
async def delete_resources(
    data: ResourceDeleteInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        resource_ids = list(set(data.resource_ids))
        resources = list(
            db.scalars(
                select(Resource)
                .join(UserWorkspace, UserWorkspace.workspace_id == Resource.workspace_id)
                .where(Resource.id.in_(resource_ids), UserWorkspace.user_id == user.id, UserWorkspace.workspace_id == workspace_id)
            ).all()
        )
        if len(resources) != len(resource_ids):
            raise HTTPException(status_code=404, detail="Uno o más recursos no existen en este workspace")
        keys = delete_unlinked_resources(db, resource_ids)
        cleanup.commit_and_delete(db, keys)
        return {"deleted": len(keys), "skipped": len(resources) - len(keys)}

    return await to_thread(work)


@router.delete("/resources/orphans")
async def delete_orphan_resources(db: Session = Depends(get_db), workspace_id: str = Depends(current_workspace_id)):
    def work():
        deleted = 0
        for resource_ids in orphan_resource_batches(db, workspace_id):
            keys = delete_unlinked_resources(db, resource_ids)
            cleanup.commit_and_delete(db, keys)
            deleted += len(keys)
        return {"deleted": deleted}

    return await to_thread(work)


@router.delete("/resources/{resource_id}", status_code=204)
async def delete_resource(
    resource_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        resource = user_resource(db, user, resource_id, workspace_id)
        keys = delete_unlinked_resources(db, [resource.id])
        if not keys:
            raise HTTPException(status_code=409, detail="La imagen tiene tareas en uno o más proyectos")
        cleanup.commit_and_delete(db, keys)
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/jobs/{job_id}")
async def get_job(
    job_id: int,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=100, ge=1, le=100),
    done: bool | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        filters = [Task.labeling_job_id == job.id]
        if done is not None:
            filters.append(Task.done.is_(done))
        total = db.scalar(select(func.count(Task.id)).where(*filters)) or 0
        tasks = db.scalars(
            select(Task).where(*filters).options(joinedload(Task.resource)).order_by(Task.resource_id).offset((page - 1) * page_size).limit(page_size)
        ).all()
        return {
            **job_dict(db, job),
            "project": project_dict(db, job.project, include_class_counts=False),
            "project_id": job.project_id,
            "tasks": [task_dict(task) for task in tasks],
            "total": total,
            "page": page,
            "page_size": page_size,
            "pages": max(1, (total + page_size - 1) // page_size),
        }

    return await to_thread(work)


@router.patch("/jobs/{job_id}")
async def update_job(
    job_id: int, data: JobStatusInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        if data.tag is not None:
            job.tag = data.tag.strip()
        if data.status is not None:
            current = JobStatus(job.status)
            if data.status != current and data.status not in ALLOWED_JOB_TRANSITIONS[current]:
                raise HTTPException(status_code=409, detail=f"No se puede mover un job de {JOB_STATUS_NAMES[current]} a {JOB_STATUS_NAMES[data.status]}")
            if data.status == JobStatus.DATASET and current != JobStatus.DATASET:
                if not any(task.done for task in job.tasks):
                    raise HTTPException(status_code=409, detail="El job no tiene imágenes etiquetadas para agregar al dataset")
                if not job.assigned_id:
                    job.assigned_id = user.id
                move_unfinished_tasks(db, job, "rechazadas" if current == JobStatus.REVIEW else "sin etiquetar")
            job.status = int(data.status)
            if data.status in (JobStatus.REVIEW, JobStatus.DATASET) and not data.keep_splits:
                assign_task_splits(job.tasks, data.split_proportions)
            if data.status == JobStatus.UNASSIGNED:
                job.assigned_id = None
            elif not job.assigned_id:
                job.assigned_id = user.id
        db.commit()
        return job_dict(db, job)

    return await to_thread(work)


@router.post("/jobs/{job_id}/merge")
async def merge_jobs(
    job_id: int, data: JobMergeInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        target = user_job(db, user, job_id, workspace_id)
        sources = [user_job(db, user, source_id, workspace_id) for source_id in dict.fromkeys(data.job_ids) if source_id != job_id]
        if not sources:
            raise HTTPException(status_code=422, detail="Selecciona al menos otro job para fusionar")
        if any(source.project_id != target.project_id or source.status != target.status for source in sources):
            raise HTTPException(status_code=422, detail="Solo se pueden fusionar jobs del mismo proyecto y estado")
        for source in sources:
            db.execute(update(Task).where(Task.labeling_job_id == source.id).values(labeling_job_id=target.id))
        db.flush()
        for source in sources:
            db.expire(source, ["tasks"])
            db.delete(source)
        db.commit()
        db.expire(target, ["tasks"])
        return job_dict(db, target)

    return await to_thread(work)


@router.post("/jobs/{job_id}/assignment")
async def assign_job(
    job_id: int, data: AssignmentInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        if data.mode == "self":
            job.assigned_id = user.id
            job.status = int(JobStatus.IN_PROGRESS)
            db.commit()
            return [job_dict(db, job)]

        user_ids = list(dict.fromkeys(data.user_ids))
        if not user_ids:
            raise HTTPException(status_code=422, detail="Selecciona al menos una persona")
        members = list(
            db.scalars(
                select(User)
                .join(UserWorkspace, UserWorkspace.user_id == User.id)
                .where(User.id.in_(user_ids), UserWorkspace.workspace_id == job.project.workspace_id)
            ).all()
        )
        if len(members) != len(user_ids):
            raise HTTPException(status_code=422, detail="Todos los asignados deben pertenecer al workspace")
        members.sort(key=lambda member: user_ids.index(member.id))
        new_jobs = []
        for member in members:
            new_job = LabelingJob(
                tag=f"{job.tag} · {member.name}",
                project_id=job.project_id,
                status=int(JobStatus.IN_PROGRESS),
                assigned_id=member.id,
            )
            db.add(new_job)
            new_jobs.append(new_job)
        db.flush()
        for index, task in enumerate(job.tasks):
            db.execute(update(Task).where(Task.id == task.id).values(labeling_job_id=new_jobs[index % len(new_jobs)].id))
        db.flush()
        db.expire(job, ["tasks"])
        db.delete(job)
        db.commit()
        for new_job in new_jobs:
            db.expire(new_job, ["tasks"])
        return job_dicts(db, new_jobs)

    return await to_thread(work)


@router.delete("/jobs/{job_id}", status_code=204)
async def delete_job(job_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        cleanup.commit_and_delete(db, service.delete_job(db, job))
        return Response(status_code=204)

    return await to_thread(work)


@router.post("/jobs/{job_id}/tasks", status_code=201)
async def upload_tasks(
    job_id: int,
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        if JobStatus(job.status) in (JobStatus.REVIEW, JobStatus.DATASET):
            raise HTTPException(status_code=409, detail="No se pueden subir recursos a un job en revisión o dataset")
        if not files or len(files) > 100:
            raise HTTPException(status_code=422, detail="Selecciona entre 1 y 100 archivos")
        created = []
        uploaded: list[str] = []
        try:
            for index, file in enumerate(files):
                filename = Path(file.filename or "imagen").name[:255]
                try:
                    if video_type := video_content_type(file.file):
                        if ProjectType(job.project.project_type) not in VIDEO_PROJECT_TYPES:
                            raise ValueError("Este tipo de proyecto no admite videos completos; divídelo en imágenes")
                        resource = store_video(db, job.project, filename, file.file, video_type, uploaded)
                    else:
                        data, content_type = sanitize_image(file.file)
                        resource = store_image(db, job.project, filename, data, content_type, uploaded)
                except ValueError as error:
                    raise HTTPException(status_code=415, detail=f"{filename}: {error}") from error
                task = add_task(db, job, resource)
                if task is not None:
                    created.append({**task_dict(task), "file_index": index})
            if created:
                job.status = int(JobStatus.IN_PROGRESS)
                job.assigned_id = user.id
            db.commit()
        except BaseException as error:
            cleanup.rollback_and_delete(db, uploaded)
            if isinstance(error, (ClientError, BotoCoreError, OSError)):
                raise HTTPException(status_code=503, detail="Almacenamiento S3 no disponible") from error
            raise
        return created

    return await to_thread(work)


@router.get("/tasks/{task_id}")
async def get_task(task_id: UuidStr, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        task = user_task(db, user, task_id, workspace_id)
        siblings = db.execute(
            select(Task.id, Resource.type).join(Task.resource).where(Task.labeling_job_id == task.labeling_job_id).order_by(Task.resource_id)
        ).all()
        return {
            **task_dict(task),
            "job_id": task.labeling_job_id,
            "job_status": JOB_STATUS_NAMES[JobStatus(task.job.status)],
            "project_id": task.project_id,
            "project_type_id": task.job.project.project_type,
            "classes": task.job.project.project_metadata.get("classes", []),
            "questions": project_questions(task.job.project),
            "task_ids": [sibling_id for sibling_id, _ in siblings],
            "video_ids": [sibling_id for sibling_id, kind in siblings if kind == int(ResourceType.VIDEO)],
        }

    return await to_thread(work)


@router.post("/tasks/{task_id}/review")
async def review_task(
    task_id: UuidStr,
    data: TaskReviewInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        task = user_task(db, user, task_id, workspace_id)
        if task.job.status != int(JobStatus.REVIEW):
            raise HTTPException(status_code=409, detail="El job no está en revisión")
        task.done = data.approved
        db.commit()
        return task_dict(task)

    return await to_thread(work)


@router.post("/jobs/{job_id}/finish-review")
async def finish_review(job_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        job = user_job(db, user, job_id, workspace_id)
        if job.status != int(JobStatus.REVIEW):
            raise HTTPException(status_code=409, detail="El job no está en revisión")
        if any(task.done for task in job.tasks):
            move_unfinished_tasks(db, job, "rechazadas")
            job.status = int(JobStatus.DATASET)
        else:
            job.status = int(JobStatus.IN_PROGRESS)
        db.commit()
        return job_dict(db, job)

    return await to_thread(work)


@router.put("/tasks/{task_id}/annotations")
async def update_annotations(
    task_id: UuidStr,
    data: AnnotationsInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        task = user_task(db, user, task_id, workspace_id)
        try:
            save_annotations(db, task, data)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return task_dict(task)

    return await to_thread(work)


@router.get("/tasks/{task_id}/image")
async def get_image(
    task_id: UuidStr,
    request: Request,
    thumb: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        task = user_task(db, user, task_id, workspace_id)
        return stream_resource(db, task.resource, request, thumb)

    return await to_thread(work)


@router.post("/tasks/{task_id}/assisted")
async def assisted_segmentation(
    task_id: UuidStr,
    data: AssistedInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        if not assisted.enabled():
            raise HTTPException(status_code=422, detail="El etiquetado asistido está deshabilitado en este servidor")
        task = user_task(db, user, task_id, workspace_id)
        if ProjectType(task.job.project.project_type) not in assisted.ASSISTED_PROJECT_TYPES or task.resource.type != int(ResourceType.IMAGE):
            raise HTTPException(status_code=422, detail="El etiquetado asistido solo admite bounding boxes y segmentación")
        key = task.resource.prefix
        db.close()  # la inferencia puede tardar: no retiene la conexión mientras tanto
        return key

    key = await to_thread(work)
    try:
        return {"rings": await assisted.segment(key, [(point.x, point.y, point.include) for point in data.points])}
    except assisted.AssistedError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@router.get("/projects/{project_id}/models")
async def list_models(project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        models = db.scalars(select(ModelRecord).where(ModelRecord.project_id == project.id).order_by(ModelRecord.id)).all()
        return [prelabeling.model_dict(model) for model in models]

    return await to_thread(work)


@router.get("/model-options")
async def get_model_options(user: User = Depends(current_user)):
    return {**prelabeling.model_options(), "assisted": assisted.enabled()}


@router.post("/projects/{project_id}/models", status_code=201)
async def add_model(
    project_id: int, data: ModelInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        require_admin(db, user, workspace_id)
        model = ModelRecord(project_id=project.id, config={})
        try:
            prelabeling.apply_model_input(model, data, project)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        db.add(model)
        db.commit()
        return prelabeling.model_dict(model)

    return await to_thread(work)


@router.patch("/models/{model_id}")
async def update_model(
    model_id: int, data: ModelInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        try:
            prelabeling.apply_model_input(model, data, db.get(Project, model.project_id))
        except ValueError as error:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(error)) from error
        db.commit()
        return prelabeling.model_dict(model)

    return await to_thread(work)


@router.put("/models/{model_id}/weights")
async def upload_model_weights(
    model_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        if model.method != "yolo":
            raise HTTPException(status_code=422, detail="Solo los modelos YOLO usan pesos .pt")
        filename = Path(file.filename or "").name
        if not filename.lower().endswith(".pt"):
            raise HTTPException(status_code=415, detail="Sube un archivo de pesos .pt")
        file.file.seek(0, 2)
        size = file.file.tell()
        file.file.seek(0)
        if not size or size > prelabeling.MAX_WEIGHTS_BYTES:
            raise HTTPException(status_code=413, detail=f"Los pesos deben ocupar entre 1 byte y {prelabeling.MAX_WEIGHTS_BYTES // (1024 * 1024)} MB")
        try:
            class_names = inspect_weights(file.file)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        file.file.seek(0)
        key = f"models/{model.project_id}/{model.id}/{uuid4().hex}.pt"
        try:
            storage.upload_image(key, file.file, "application/octet-stream")
        except (ClientError, BotoCoreError, OSError) as error:
            raise HTTPException(status_code=503, detail="Almacenamiento S3 no disponible") from error
        previous = (model.config or {}).get("weights_key")
        model.config = {**(model.config or {}), "weights_key": key, "weights_name": filename[:255], "class_names": class_names}
        model.config.pop("keypoint_maps", None)  # otros pesos pueden ordenar los puntos de otra forma
        cleanup.commit_and_delete(db, [previous] if previous else [])
        return prelabeling.model_dict(model)

    return await to_thread(work)


@router.post("/models/{model_id}/classes")
async def add_classes_from_model(
    model_id: int, data: ModelClassesInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        check_no_operations(db, model.project_id)
        try:
            classes = prelabeling.add_model_classes(db, model, data.names)
        except ValueError as error:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(error)) from error
        db.commit()
        return {"classes": classes}

    return await to_thread(work)


@router.post("/models/{model_id}/calibration-samples", status_code=201)
async def add_calibration_sample(
    model_id: int,
    data: CalibrationSampleInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        task = user_task(db, user, data.task_id, workspace_id)
        try:
            return prelabeling.calibration_dict(db, prelabeling.create_calibration(db, model, task, user))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.get("/models/{model_id}/calibration-samples/{request_id}")
async def get_calibration_sample(
    model_id: int, request_id: UuidStr, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        sample = db.get(PredictionRequest, request_id)
        if sample is None or not sample.calibration or sample.model_id != model.id:
            raise HTTPException(status_code=404, detail="Muestra no encontrada")
        return prelabeling.calibration_dict(db, sample)

    return await to_thread(work)


@router.put("/models/{model_id}/calibration")
async def calibrate_model(
    model_id: int,
    data: KeypointCalibrationInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        check_no_operations(db, model.project_id)
        try:
            prelabeling.save_calibration(db, model, data)
        except ValueError as error:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(error)) from error
        db.commit()
        return prelabeling.model_dict(model)

    return await to_thread(work)


@router.delete("/models/{model_id}", status_code=204)
async def remove_model(model_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        model = user_model(db, user, model_id, workspace_id)
        require_admin(db, user, workspace_id)
        cleanup.commit_and_delete(db, prelabeling.delete_model(db, model))
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/projects/{project_id}/prediction-requests")
async def list_prediction_requests(
    project_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        project = user_project(db, user, project_id, workspace_id)
        requests = db.scalars(
            select(PredictionRequest)
            .where(PredictionRequest.project_id == project.id, PredictionRequest.calibration.is_(False))
            .options(joinedload(PredictionRequest.model))
            .order_by(PredictionRequest.created_at.desc())
            .limit(20)
        ).all()
        return [prelabeling.request_dict(db, item) for item in requests]

    return await to_thread(work)


def start_prelabel(
    db: Session, user: User, model: ModelRecord, job: LabelingJob, base_url: str, task: Task | None = None
) -> tuple[PredictionRequest, dict | None]:
    """Crea la solicitud; el método API se ejecuta en el acto y LLM/YOLO quedan en cola para el worker."""
    try:
        prediction_request, token, tasks = prelabeling.create_request(db, model, job, user, task)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if model.method != "api":
        return prediction_request, None
    payload = prelabeling.build_payload(model, prediction_request, token, job.project, tasks, base_url)
    return prediction_request, prelabeling.run_request(db, prediction_request, model, payload)


@router.post("/jobs/{job_id}/prelabel", status_code=201)
async def prelabel_job(
    job_id: int,
    data: PrelabelInput,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    base_url = PUBLIC_URL or str(request.base_url).rstrip("/")

    def work():
        job = user_job(db, user, job_id, workspace_id)
        model = user_model(db, user, data.model_id, workspace_id)
        prediction_request, summary = start_prelabel(db, user, model, job, base_url)
        return {**prelabeling.request_dict(db, prediction_request), "summary": summary}

    return await to_thread(work)


@router.post("/tasks/{task_id}/prelabel", status_code=201)
async def prelabel_task(
    task_id: UuidStr,
    data: PrelabelInput,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    workspace_id: str = Depends(current_workspace_id),
):
    base_url = PUBLIC_URL or str(request.base_url).rstrip("/")

    def work():
        task = user_task(db, user, task_id, workspace_id)
        model = user_model(db, user, data.model_id, workspace_id)
        prediction_request, summary = start_prelabel(db, user, model, task.job, base_url, task)
        return {**prelabeling.task_request_dict(db, prediction_request, task), "summary": summary}

    return await to_thread(work)


@router.get("/tasks/{task_id}/prelabel/{request_id}")
async def get_task_prelabel(
    task_id: UuidStr, request_id: UuidStr, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        task = user_task(db, user, task_id, workspace_id)
        prediction_request = db.get(PredictionRequest, request_id)
        if (
            prediction_request is None
            or prediction_request.calibration
            or prediction_request.project_id != task.project_id
            or task.id not in prediction_request.task_ids
        ):
            raise HTTPException(status_code=404, detail="Solicitud no encontrada")
        return prelabeling.task_request_dict(db, prediction_request, task)

    return await to_thread(work)


def prelabel_token(request: Request, token: str | None) -> str | None:
    authorization = request.headers.get("Authorization", "")
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return token


@router.get("/prelabel/{request_id}/tasks/{task_id}/image")
async def prelabel_image(
    request_id: UuidStr, task_id: UuidStr, request: Request, token: str | None = Query(default=None, max_length=128), db: Session = Depends(get_db)
):
    def work():
        prediction_request = prelabeling.authorize_request(db, request_id, prelabel_token(request, token))
        if prediction_request is None:
            raise HTTPException(status_code=401, detail="Token no válido o caducado")
        task = db.get(Task, task_id) if task_id in prediction_request.task_ids else None
        if task is None or task.project_id != prediction_request.project_id:
            raise HTTPException(status_code=404, detail="Imagen no encontrada")
        # Siempre por el backend: así el acceso termina al revocar el token de la solicitud.
        return stream_resource(db, task.resource, request, direct=False)

    return await to_thread(work)


@router.post("/prelabel/{request_id}/results")
async def prelabel_results(
    request_id: UuidStr, data: PredictionResultsInput, request: Request, token: str | None = Query(default=None, max_length=128), db: Session = Depends(get_db)
):
    def work():
        prediction_request = prelabeling.authorize_request(db, request_id, prelabel_token(request, token))
        if prediction_request is None:
            raise HTTPException(status_code=401, detail="Token no válido o caducado")
        summary = prelabeling.apply_results(db, prediction_request, data.results)
        return {**summary, "status": prediction_request.status}

    return await to_thread(work)


def user_credential(db: Session, user: User, credential_id: int, workspace_id: str) -> IntegrationCredential:
    require_admin(db, user, workspace_id)
    credential = db.scalar(select(IntegrationCredential).where(IntegrationCredential.id == credential_id, IntegrationCredential.workspace_id == workspace_id))
    if not credential:
        raise HTTPException(status_code=404, detail="Conexión de Roboflow no encontrada")
    return credential


def roboflow_http_error(error: roboflow.RoboflowError) -> HTTPException:
    if error.status in (401, 403):
        return HTTPException(status_code=422, detail=str(error))
    if error.status == 404:
        return HTTPException(status_code=404, detail=str(error))
    return HTTPException(status_code=502, detail=str(error))


@router.get("/integrations/roboflow")
async def list_roboflow_connections(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        require_admin(db, user, workspace_id)
        credentials = db.scalars(
            select(IntegrationCredential)
            .where(IntegrationCredential.workspace_id == workspace_id, IntegrationCredential.provider == "roboflow")
            .order_by(IntegrationCredential.name)
        )
        return [importers.credential_dict(credential) for credential in credentials]

    return await to_thread(work)


@router.post("/integrations/roboflow", status_code=201)
async def connect_roboflow(
    data: RoboflowConnectInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        require_admin(db, user, workspace_id)
        try:
            credential = importers.connect_roboflow(db, workspace_id, user, data.api_key)
        except roboflow.RoboflowError as error:
            raise roboflow_http_error(error) from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return importers.credential_dict(credential)

    return await to_thread(work)


@router.delete("/integrations/roboflow/{credential_id}", status_code=204)
async def disconnect_roboflow(
    credential_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        credential = user_credential(db, user, credential_id, workspace_id)
        db.delete(credential)
        db.commit()
        return Response(status_code=204)

    return await to_thread(work)


@router.get("/integrations/roboflow/{credential_id}/projects")
async def list_roboflow_projects(
    credential_id: int, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        credential = user_credential(db, user, credential_id, workspace_id)
        try:
            return importers.list_projects(credential)
        except roboflow.RoboflowError as error:
            raise roboflow_http_error(error) from error
        except importers.ImportFailure as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.get("/integrations/roboflow/{credential_id}/projects/{project}")
async def get_roboflow_project(
    credential_id: int, project: str, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        credential = user_credential(db, user, credential_id, workspace_id)
        try:
            return importers.project_detail(importers.credential_key(credential), credential.external_workspace, project)
        except roboflow.RoboflowError as error:
            raise roboflow_http_error(error) from error
        except (importers.ImportFailure, ValueError) as error:
            raise HTTPException(status_code=422, detail=str(error)) from error

    return await to_thread(work)


@router.post("/integrations/roboflow/universe/resolve")
async def resolve_universe_project(
    data: UniverseResolveInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        credential = user_credential(db, user, data.credential_id, workspace_id)
        try:
            workspace, project, version = importers.parse_universe_reference(data.reference)
            detail = importers.project_detail(importers.credential_key(credential), workspace, project)
        except roboflow.RoboflowError as error:
            raise roboflow_http_error(error) from error
        except (importers.ImportFailure, ValueError) as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return {**detail, "workspace": workspace, "requested_version": version}

    return await to_thread(work)


@router.get("/imports")
async def list_imports(db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)):
    def work():
        require_admin(db, user, workspace_id)
        jobs = db.scalars(select(ImportJob).where(ImportJob.workspace_id == workspace_id).order_by(ImportJob.created_at.desc()).limit(20))
        return [importers.import_dict(job) for job in jobs]

    return await to_thread(work)


@router.post("/imports", status_code=201)
async def create_import(
    data: ImportInput, db: Session = Depends(get_db), user: User = Depends(current_user), workspace_id: str = Depends(current_workspace_id)
):
    def work():
        credential = user_credential(db, user, data.credential_id, workspace_id)
        target = user_project(db, user, data.target_project_id, workspace_id) if data.target_project_id is not None else None
        try:
            job = importers.create_import(
                db, user, workspace_id, credential, data.source, data.mode, data.workspace, data.project, data.version, target, data.project_name
            )
        except roboflow.RoboflowError as error:
            raise roboflow_http_error(error) from error
        except (importers.ImportFailure, ValueError) as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        return importers.import_dict(job)

    return await to_thread(work)
