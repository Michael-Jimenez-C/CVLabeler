import unittest

from cvlabeler.application.service import move_tasks
from cvlabeler.domain import JobStatus
from cvlabeler.infrastructure.database import LabelingJob, Task


class MoveTasksTest(unittest.TestCase):
    def move(self, source: JobStatus, target: JobStatus, done: bool):
        task = Task(done=done, job=LabelingJob(status=int(source)))
        job = LabelingJob(status=int(target))
        move_tasks([task], job)
        self.assertIs(task.job, job)

    def test_moves_when_the_transition_is_allowed(self):
        self.move(JobStatus.IN_PROGRESS, JobStatus.IN_PROGRESS, False)
        self.move(JobStatus.IN_PROGRESS, JobStatus.DATASET, True)

    def test_rejects_forbidden_transitions(self):
        with self.assertRaises(ValueError):
            self.move(JobStatus.UNASSIGNED, JobStatus.DATASET, True)

    def test_rejects_unlabeled_images_in_dataset(self):
        with self.assertRaises(ValueError):
            self.move(JobStatus.REVIEW, JobStatus.DATASET, False)


if __name__ == "__main__":
    unittest.main()
