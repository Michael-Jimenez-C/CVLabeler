from enum import IntEnum


class ProjectType(IntEnum):
    BOUNDING_BOXES = 1
    CLASSIFICATION = 2


class JobStatus(IntEnum):
    UNASSIGNED = 0
    IN_PROGRESS = 1
    REVIEW = 2
    DATASET = 3


class ResourceType(IntEnum):
    IMAGE = 1


PROJECT_TYPE_NAMES = {
    ProjectType.BOUNDING_BOXES: "Bounding boxes",
    ProjectType.CLASSIFICATION: "Classification",
}

JOB_STATUS_NAMES = {
    JobStatus.UNASSIGNED: "unassigned",
    JobStatus.IN_PROGRESS: "in_progress",
    JobStatus.REVIEW: "review",
    JobStatus.DATASET: "dataset",
}

RESOURCE_TYPE_NAMES = {ResourceType.IMAGE: "image"}
