import unittest
from unittest.mock import MagicMock

from cvlabeler.application.service import combine_task_work, delete_unlinked_resources
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import Resource, Task


def task(*annotations, done=False, **data):
    return Task(data={"annotations": list(annotations), **data}, done=done)


def box(identifier, class_id=0, x=0.1):
    return {"id": identifier, "class_id": class_id, "type": "box", "x": x, "y": 0.1, "width": 0.2, "height": 0.2}


class CombineTaskWorkTest(unittest.TestCase):
    def test_joins_annotations_without_repeating_identical_ones(self):
        data, done = combine_task_work(task(box("a")), task(box("b"), box("c", class_id=1), done=True), ProjectType.BOUNDING_BOXES)
        self.assertEqual([item["id"] for item in data["annotations"]], ["a", "c"])
        self.assertTrue(done)

    def test_classification_keeps_a_single_class(self):
        kept, other = {"id": "a", "class_id": 0, "type": "classification"}, {"id": "b", "class_id": 1, "type": "classification"}
        self.assertEqual(combine_task_work(task(kept, done=True), task(other, done=True), ProjectType.CLASSIFICATION), ({"annotations": [kept]}, True))
        self.assertEqual(combine_task_work(task(), task(other, done=True), ProjectType.CLASSIFICATION), ({"annotations": [other]}, True))

    def test_captioning_uses_the_other_text_when_empty(self):
        data, done = combine_task_work(task(), task(caption="puente", done=True), ProjectType.IMAGE_CAPTIONING)
        self.assertEqual((data["caption"], done), ("puente", True))


class DeleteUnlinkedResourcesTest(unittest.TestCase):
    def test_keeps_resources_with_tasks(self):
        shared, unlinked = Resource(id=1, prefix="images/a"), Resource(id=2, prefix="images/b")
        db = MagicMock()
        db.scalars.side_effect = [MagicMock(all=lambda: [shared, unlinked]), [1]]
        self.assertEqual(delete_unlinked_resources(db, [1, 2]), ["images/b"])
        db.delete.assert_called_once_with(unlinked)


if __name__ == "__main__":
    unittest.main()
