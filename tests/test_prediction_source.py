import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock

from cvlabeler.application.prelabeling import apply_results
from cvlabeler.application.service import combine_task_work, validated_task_data
from cvlabeler.application.yolo_prelabel import YoloPredictor
from cvlabeler.domain import JobStatus, ProjectType
from cvlabeler.presentation.schemas import AnnotationsInput, PredictionResultInput

BOX = {"id": "a", "class_id": 0, "type": "box", "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4}
PROJECT = SimpleNamespace(project_type=1, project_metadata={"classes": [{"id": 0, "name": "car"}]})


class PredictionSourceTest(unittest.TestCase):
    def test_apply_results_marks_annotations(self):
        task = SimpleNamespace(id="t", data={"annotations": []}, done=False, job=SimpleNamespace(project=PROJECT, status=int(JobStatus.IN_PROGRESS)))
        db = MagicMock()
        db.scalars.return_value.unique.return_value = [task]
        request = SimpleNamespace(id="r", model_id=7, project_id=1, task_ids=["t"], status="running")
        # Un modelo externo no puede atribuir el resultado a otro modelo.
        result = PredictionResultInput.model_validate({"task_id": "t", "annotations": [{**BOX, "confidence": 0.87, "model_id": 99}]})
        summary = apply_results(db, request, [result], update_status=False)
        self.assertEqual(summary["applied"], 1)
        self.assertEqual(task.data["annotations"], [{**BOX, "source": "model", "model_id": 7, "confidence": 0.87}])
        self.assertFalse(task.done)

    def test_human_annotations_have_no_provenance(self):
        data = AnnotationsInput.model_validate({"annotations": [{**BOX, "model_id": 7, "confidence": 0.5}], "done": True})
        self.assertEqual(validated_task_data(PROJECT, data)["annotations"], [BOX])

    def test_confidence_out_of_range(self):
        with self.assertRaises(ValueError):
            PredictionResultInput.model_validate({"task_id": "t", "annotations": [{**BOX, "confidence": 87}]})

    def test_merge_ignores_provenance_when_comparing(self):
        kept = SimpleNamespace(data={"annotations": [BOX]}, done=True)
        other = SimpleNamespace(data={"annotations": [{**BOX, "id": "b", "source": "model", "confidence": 0.9}]}, done=False)
        self.assertEqual(combine_task_work(kept, other, ProjectType.BOUNDING_BOXES)[0]["annotations"], [BOX])

    def test_yolo_confidence_follows_its_detection(self):
        def tensor(value):
            return SimpleNamespace(tolist=lambda: value)

        predictor = YoloPredictor.__new__(YoloPredictor)
        predictor.project_type, predictor.classes = ProjectType.BOUNDING_BOXES, {0: None, 1: 4}
        boxes = SimpleNamespace(xyxyn=tensor([[0, 0, 0.5, 0.5], [0.1, 0.1, 0.4, 0.4]]), cls=tensor([0.0, 1.0]), conf=tensor([0.9, 0.6]))
        found = predictor.detections(SimpleNamespace(boxes=boxes, masks=None))
        self.assertEqual([(item["class_id"], item["confidence"]) for item in found], [(4, 0.6)])


if __name__ == "__main__":
    unittest.main()
