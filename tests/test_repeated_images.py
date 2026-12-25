import unittest
from unittest.mock import MagicMock

from cvlabeler.application.service import add_task
from cvlabeler.domain import JobStatus
from cvlabeler.infrastructure.database import LabelingJob, Resource, Task

LABELS = {"annotations": [{"class_id": 0}]}


class AddTaskTest(unittest.TestCase):
    def add(self, existing, *args):
        db = MagicMock()
        db.scalar.return_value = existing
        return add_task(db, LabelingJob(id=1, project_id=1), Resource(id=1), *args)

    def existing(self, data=None, done=False, status=JobStatus.IN_PROGRESS):
        return Task(data=data or {"annotations": []}, done=done, split="valid", job=LabelingJob(status=int(status)))

    def test_creates_the_task(self):
        task = self.add(None, LABELS, True, "train")
        self.assertEqual((task.data, task.done, task.split), (LABELS, True, "train"))

    def test_labels_fill_an_empty_task(self):
        existing = self.existing()
        self.assertIs(self.add(existing, LABELS, True), existing)
        self.assertEqual((existing.data, existing.done, existing.split), (LABELS, True, "valid"))

    def test_skips_without_touching_previous_work(self):
        null_image = self.existing(done=True)
        for existing in (null_image, self.existing(LABELS), self.existing(status=JobStatus.REVIEW)):
            before = (existing.data, existing.done)
            self.assertIsNone(self.add(existing, {"annotations": [{"class_id": 1}]}, True))
            self.assertEqual((existing.data, existing.done), before)
        self.assertIsNone(self.add(self.existing()))


if __name__ == "__main__":
    unittest.main()
