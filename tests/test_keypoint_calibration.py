"""Calibración de los puntos de un modelo pose y su conversión a anotaciones de keypoints."""

import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock

from cvlabeler.application.prelabeling import save_calibration
from cvlabeler.application.yolo_prelabel import YoloPredictor, keypoints_shape
from cvlabeler.domain import ProjectType
from cvlabeler.presentation.schemas import AnnotationInput, KeypointCalibrationInput

REQUEST_ID = "11111111-1111-4111-8111-111111111111"


def tensor(value):
    return SimpleNamespace(tolist=lambda: value)


class SaveCalibrationTest(unittest.TestCase):
    def setUp(self):
        self.project = SimpleNamespace(project_metadata={"classes": [{"id": 3, "name": "pieza", "color": "#ffffff", "keypoints": ["punta", "base"]}]})
        self.model = SimpleNamespace(id=7, project_id=1, config={"weights_key": "w"})
        self.sample = {"weights_key": "w", "detections": [{"model_class": "part", "points": [None, None, None]}]}

    def save(self, **data):
        db = MagicMock()
        db.get.side_effect = [self.project, SimpleNamespace(id=REQUEST_ID, calibration=True, model_id=7)]
        db.scalar.return_value = self.sample
        save_calibration(db, self.model, KeypointCalibrationInput(request_id=REQUEST_ID, model_class="part", **data))

    def test_existing_class_follows_its_template_order(self):
        self.save(class_id=3, points=["base", None, "punta"])
        self.assertEqual(self.model.config["keypoint_maps"], {"part": {"class_id": 3, "points": [2, 0]}})

    def test_new_class_uses_the_named_points(self):
        self.save(class_name="brazo", points=["codo", "", "mano"])
        created = self.project.project_metadata["classes"][1]
        self.assertEqual((created["id"], created["name"], created["keypoints"]), (4, "brazo", ["codo", "mano"]))
        self.assertEqual(self.model.config["keypoint_maps"], {"part": {"class_id": 4, "points": [0, 2]}})

    def test_rejects_incomplete_or_ambiguous_assignments(self):
        for data in (
            {"class_id": 3, "points": ["base", None, None]},
            {"class_id": 3, "points": ["base", "base", "punta"]},
            {"class_id": 3, "points": ["base", "punta"]},
            {"class_id": 3, "points": ["base", "punta", "otro"]},
            {"class_id": 9, "points": ["base", "punta", None]},
            {"class_name": "Pieza", "points": ["a", "b", None]},
            {"class_name": "nueva", "points": [None, None, None]},
        ):
            with self.subTest(data), self.assertRaises(ValueError):
                self.save(**data)
        self.assertNotIn("keypoint_maps", self.model.config)

    def test_rejects_a_sample_from_other_weights(self):
        self.model.config["weights_key"] = "w2"
        with self.assertRaisesRegex(ValueError, "pesos actuales"):
            self.save(class_id=3, points=["base", None, "punta"])


class PoseTest(unittest.TestCase):
    def test_points_are_reordered_and_unmapped_classes_dropped(self):
        predictor = YoloPredictor.__new__(YoloPredictor)
        predictor.project_type, predictor.keypoint_maps = ProjectType.KEYPOINTS, {1: {"class_id": 3, "points": [2, 0]}}
        points = [[0.2, 0.2], [0.3, 0.3], [0.4, 0.45]]
        result = SimpleNamespace(
            boxes=SimpleNamespace(xyxyn=tensor([[0.1, 0.1, 0.5, 0.5]] * 2), cls=tensor([0.0, 1.0]), conf=tensor([0.9, 0.6])),
            keypoints=SimpleNamespace(xyn=tensor([points, points])),
        )
        [found] = predictor.poses(result)
        self.assertEqual((found["class_id"], found["confidence"]), (3, 0.6))
        self.assertEqual(found["keypoints"], [{"x": 0.4, "y": 0.45}, {"x": 0.2, "y": 0.2}])

    def test_box_grows_and_missing_points_go_to_its_center(self):
        shape = keypoints_shape([0.2, 0.2, 0.4, 0.4], [(0.1, 0.3), None])
        self.assertAlmostEqual(shape["x"], 0.1)
        self.assertAlmostEqual(shape["width"], 0.3)
        self.assertAlmostEqual(shape["keypoints"][1]["x"], 0.3)

    def test_shapes_pass_validation_despite_rounding(self):
        for step in range(1, 400):
            low, high = step / 977, min(step / 977 + step / 613, 1)
            shape = keypoints_shape([low, low, high, high], [(high, high), (low, low), (1.0, 1.0)])
            AnnotationInput.model_validate({"class_id": 0, "type": "keypoints", **shape})


if __name__ == "__main__":
    unittest.main()
