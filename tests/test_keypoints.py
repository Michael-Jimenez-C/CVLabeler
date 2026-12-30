import json
import unittest

from cvlabeler.application.exporters import augment_image, yolo_files
from cvlabeler.application.keypoints import flip_indexes
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import Project
from PIL import Image

HORIZONTAL = {"type": "horizontal_flip", "probability": 1}
VERTICAL = {"type": "vertical_flip", "probability": 1}
POINTS = [{"x": 0.2, "y": 0.3}, {"x": 0.4, "y": 0.3}, {"x": 0.3, "y": 0.5}]


def annotation(class_id=5, points=POINTS):
    return {"class_id": class_id, "type": "keypoints", "x": 0.1, "y": 0.2, "width": 0.4, "height": 0.4, "keypoints": points}


class FlipIndexesTest(unittest.TestCase):
    def test_pairs_by_name(self):
        cases = {
            ("lt", "rt", "rb", "lb"): [1, 0, 3, 2],
            ("tl", "tr", "br", "bl"): [1, 0, 3, 2],
            ("nose", "left_eye", "right_eye"): [0, 2, 1],
            ("ojo izquierdo", "ojo derecho", "oreja_izq", "oreja_der"): [1, 0, 3, 2],
            ("leftEye", "rightEye", "LShoulder", "RShoulder"): [1, 0, 3, 2],
            ("eye_l1", "eye_l2", "eye_r1", "eye_r2"): [2, 3, 0, 1],
            ("p1", "p2", "left_eye", "right_ear"): [0, 1, 2, 3],
            ("left_eye", "left eye", "right_eye"): [0, 1, 2],
        }
        for names, expected in cases.items():
            with self.subTest(names):
                self.assertEqual(flip_indexes(list(names)), expected)


class AugmentationTest(unittest.TestCase):
    def augment(self, *steps):
        flips = {5: flip_indexes(["left_eye", "right_eye", "mouth"])}
        _, data, _, _ = augment_image(Image.new("RGB", (200, 100)), {"annotations": [annotation()]}, list(steps), 1, flips)
        return [(round(point["x"], 4), round(point["y"], 4)) for point in data["annotations"][0]["keypoints"]]

    def test_swaps_sides_only_when_mirrored(self):
        self.assertEqual(self.augment(HORIZONTAL), [(0.6, 0.3), (0.8, 0.3), (0.7, 0.5)])
        self.assertEqual(self.augment(VERTICAL), [(0.4, 0.7), (0.2, 0.7), (0.3, 0.5)])
        self.assertEqual(self.augment(HORIZONTAL, VERTICAL), [(0.8, 0.7), (0.6, 0.7), (0.7, 0.5)])
        self.assertEqual(self.augment({"type": "grayscale", "probability": 1}), [(0.2, 0.3), (0.4, 0.3), (0.3, 0.5)])


class YoloConfigTest(unittest.TestCase):
    def export(self, project_type, *templates, annotations=()):
        classes = [{"id": index, "name": str(index), "keypoints": names} for index, names in enumerate(templates)]
        project = Project(name="p", project_type=int(project_type), project_metadata={"classes": classes})
        entry = {"task_id": "a", "file_name": "images/train/a.jpg", "width": 200, "height": 100}
        files = yolo_files(project, [entry], {"a": {"annotations": list(annotations)}})
        return json.loads(files["data.yaml"]), files["labels/train/a.txt"].splitlines()

    def test_keypoints_config(self):
        config, _ = self.export(ProjectType.KEYPOINTS, ["lt", "rt", "rb", "lb"])
        self.assertEqual((config["kpt_shape"], config["flip_idx"]), ([4, 3], [1, 0, 3, 2]))
        self.assertNotIn("path", config)

    def test_different_templates_are_padded(self):
        config, lines = self.export(ProjectType.KEYPOINTS, ["left", "right", "top"], ["a", "b"], annotations=[annotation(0), annotation(1, POINTS[:2])])
        self.assertEqual(config["kpt_shape"], [3, 3])
        self.assertNotIn("flip_idx", config)
        self.assertEqual([len(line.split()) for line in lines], [14, 14])
        self.assertEqual([float(value) for value in lines[1].split()[-3:]], [0, 0, 0])

    def test_other_types_have_no_keypoint_fields(self):
        config, _ = self.export(ProjectType.BOUNDING_BOXES, [])
        self.assertEqual(set(config), {"train", "val", "test", "names"})


if __name__ == "__main__":
    unittest.main()
