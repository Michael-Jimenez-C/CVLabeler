from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, Field, model_validator

from cvlabeler.domain import JobStatus, ProjectType


class LoginInput(BaseModel):
    email: str = Field(max_length=100)
    password: str = Field(min_length=8, max_length=128)


class ProjectInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    project_type: ProjectType = ProjectType.BOUNDING_BOXES
    classes: list[str] = Field(min_length=1, max_length=30)


class JobInput(BaseModel):
    tag: str = Field(min_length=1, max_length=100)


class JobStatusInput(BaseModel):
    status: JobStatus


class AssignmentInput(BaseModel):
    mode: Literal["self", "team"]
    user_ids: list[str] = Field(default_factory=list, max_length=50)


class AnnotationInput(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    class_id: int = Field(ge=0)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def fits_image(self):
        if self.x + self.width > 1 or self.y + self.height > 1:
            raise ValueError("La anotación excede los límites de la imagen")
        return self


class AnnotationsInput(BaseModel):
    annotations: list[AnnotationInput] = Field(max_length=2000)
    done: bool
