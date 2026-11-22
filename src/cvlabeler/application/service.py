from random import shuffle
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from cvlabeler.config import AUTO_SEED, DEMO_EMAIL, DEMO_NAME, DEMO_PASSWORD
from cvlabeler.domain import (
    JOB_STATUS_NAMES,
    PROJECT_TYPE_NAMES,
    RESOURCE_TYPE_NAMES,
    JobStatus,
    ProjectType,
    ResourceType,
)
from cvlabeler.infrastructure.database import (
    Base,
    LabelingJob,
    Project,
    ProjectTypeRecord,
    ResourceTypeRecord,
    StatusRecord,
    Task,
    User,
    UserWorkspace,
    Workspace,
    engine,
    ensure_schema_compatibility,
)
from cvlabeler.presentation.schemas import AnnotationsInput, ProjectInput, SplitProportionsInput
from cvlabeler.security import hash_password

CLASS_COLORS = ["#a78bfa", "#38bdf8", "#fb7185", "#fbbf24", "#34d399", "#f97316"]


def initialize_database() -> None:
    Base.metadata.create_all(engine)
    ensure_schema_compatibility()
    with Session(bind=engine) as db:
        descriptions = {
            ProjectTypeRecord: {
                ProjectType.BOUNDING_BOXES: "Localiza objetos mediante rectángulos",
                ProjectType.CLASSIFICATION: "Asigna clases a la imagen completa",
            },
            StatusRecord: {
                JobStatus.UNASSIGNED: "Sin asignar",
                JobStatus.IN_PROGRESS: "En etiquetado",
                JobStatus.REVIEW: "Pendiente de revisión",
                JobStatus.DATASET: "Aprobado para el dataset",
            },
            ResourceTypeRecord: {ResourceType.IMAGE: "Imagen estática"},
        }
        names = {
            ProjectTypeRecord: PROJECT_TYPE_NAMES,
            StatusRecord: JOB_STATUS_NAMES,
            ResourceTypeRecord: RESOURCE_TYPE_NAMES,
        }
        for model, values in descriptions.items():
            for enum_value, description in values.items():
                if not db.get(model, int(enum_value)):
                    db.add(model(id=int(enum_value), name=names[model][enum_value], description=description))
        db.commit()
        if AUTO_SEED:
            workspace = db.scalar(select(Workspace).where(Workspace.name == "Mi espacio"))
            if not workspace:
                workspace = Workspace(id=str(uuid4()), name="Mi espacio")
                db.add(workspace)
                db.flush()
            members = [(DEMO_EMAIL, DEMO_NAME, DEMO_PASSWORD)]
            users = []
            for email, name, password in members:
                user = db.scalar(select(User).where(User.email == email))
                if not user:
                    user = User(id=str(uuid4()), email=email, name=name, password_hash=hash_password(password))
                    db.add(user)
                    db.flush()
                if not db.get(UserWorkspace, (workspace.id, user.id)):
                    db.add(UserWorkspace(workspace_id=workspace.id, user_id=user.id))
                users.append(user)
            db.commit()
            if not db.scalar(select(Project).where(Project.workspace_id == workspace.id).limit(1)):
                create_project(
                    db,
                    users[0],
                    ProjectInput(name="Detección de daños", classes=["Flexural", "Shear", "Corrosión"]),
                )


def create_project(db: Session, user: User, data: ProjectInput) -> Project:
    membership = db.scalar(select(UserWorkspace).where(UserWorkspace.user_id == user.id).limit(1))
    if not membership:
        raise ValueError("El usuario no pertenece a un workspace")
    classes = [
        {"id": index, "name": name.strip(), "color": CLASS_COLORS[index % len(CLASS_COLORS)]}
        for index, name in enumerate(data.classes)
        if name.strip()
    ]
    if not classes:
        raise ValueError("Agrega al menos una clase")
    project = Project(
        workspace_id=membership.workspace_id,
        name=data.name.strip(),
        project_type=int(data.project_type),
        project_metadata={"classes": classes},
    )
    db.add(project)
    db.flush()
    db.add(LabelingJob(tag="Lote inicial", project_id=project.id, status=int(JobStatus.UNASSIGNED)))
    db.commit()
    db.refresh(project)
    return project


def assign_task_splits(tasks: list[Task], proportions: SplitProportionsInput) -> None:
    shuffled = list(tasks)
    shuffle(shuffled)
    weights = [proportions.train, proportions.valid, proportions.test]
    exact_counts = [len(tasks) * weight / 100 for weight in weights]
    counts = [int(count) for count in exact_counts]
    remaining = len(tasks) - sum(counts)
    by_remainder = sorted(range(3), key=lambda index: exact_counts[index] - counts[index], reverse=True)
    for index in by_remainder[:remaining]:
        counts[index] += 1
    offset = 0
    for split, count in zip(("train", "valid", "test"), counts, strict=True):
        for task in shuffled[offset:offset + count]:
            task.split = split
        offset += count


def save_annotations(db: Session, task: Task, data: AnnotationsInput) -> None:
    class_ids = {item["id"] for item in task.job.project.project_metadata.get("classes", [])}
    if any(annotation.class_id not in class_ids for annotation in data.annotations):
        raise ValueError("La clase no pertenece al proyecto")
    task.data = {"annotations": [annotation.model_dump(exclude_none=True) for annotation in data.annotations]}
    task.done = data.done
    db.commit()


def project_dict(db: Session, project: Project) -> dict:
    tasks = list(db.scalars(select(Task).where(Task.project_id == project.id)))
    return {
        "id": project.id,
        "name": project.name,
        "project_type": PROJECT_TYPE_NAMES[ProjectType(project.project_type)],
        "classes": project.project_metadata.get("classes", []),
        "image_count": len(tasks),
        "annotated_count": sum(task.done for task in tasks),
        "thumbnail_task_id": tasks[0].id if tasks else None,
    }


def job_dict(job: LabelingJob) -> dict:
    return {
        "id": job.id,
        "tag": job.tag,
        "status": JOB_STATUS_NAMES[JobStatus(job.status)],
        "status_id": job.status,
        "assigned_id": job.assigned_id,
        "image_count": len(job.tasks),
        "annotated_count": sum(task.done for task in job.tasks),
        "has_splits": any(task.split is not None for task in job.tasks),
    }


def task_dict(task: Task) -> dict:
    return {
        "id": task.id,
        "name": task.resource.name,
        "done": task.done,
        "split": task.split,
        "annotations": task.data.get("annotations", []),
        "image_url": f"/api/tasks/{task.id}/image",
    }
