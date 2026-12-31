import io
import json
import tarfile
import unittest
import zipfile
from unittest.mock import patch

from botocore.response import StreamingBody
from cvlabeler.application import exporters
from cvlabeler.application.exporters import augment_image, available_formats, class_folders
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Project
from PIL import Image

HEXAGON = [(0.1, 0.3), (0.17, 0.2), (0.25, 0.25), (0.3, 0.4), (0.25, 0.55), (0.15, 0.6)]


def polygon(points):
    return {"class_id": 0, "type": "polygon", "points": [{"x": x, "y": y} for x, y in points]}


def area(points):
    return abs(sum(a["x"] * b["y"] - b["x"] * a["y"] for a, b in zip(points, points[1:] + points[:1], strict=True))) / 2


class PolygonAugmentationTest(unittest.TestCase):
    def augment(self, points, step, seed=1):
        _, data, _, _ = augment_image(Image.new("RGB", (200, 100)), {"annotations": [polygon(points)]}, [{"probability": 1, **step}], seed)
        return [annotation["points"] for annotation in data["annotations"]]

    def test_polygons_outside_the_crop_are_dropped(self):
        results = [self.augment(HEXAGON, {"type": "crop", "min_zoom": 50, "max_zoom": 50}, seed) for seed in range(60)]
        self.assertIn([], results)
        kept = [points for result in results for points in result]
        self.assertTrue(kept)
        self.assertTrue(all(area(points) > 1e-9 and all(0 <= value <= 1 for point in points for value in point.values()) for points in kept))

    def test_flip_is_exact(self):
        [points] = self.augment([(0.1, 0.2), (0.3, 0.2), (0.3, 0.6)], {"type": "horizontal_flip"})
        self.assertEqual([(round(point["x"], 5), round(point["y"], 5)) for point in points], [(0.9, 0.2), (0.7, 0.2), (0.7, 0.6)])


class OrientedBoxTest(unittest.TestCase):
    WIDTH, HEIGHT = 400, 200

    def corners(self, annotation):
        project = Project(name="p", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": [{"id": 0, "name": "a"}]})
        entry = {"task_id": "1", "file_name": "images/train/a.jpg", "width": self.WIDTH, "height": self.HEIGHT}
        files = exporters.EXPORTERS["yolo-obb"](project, [entry], {"1": {"annotations": [annotation]}})
        index, *values = files["labels/train/a.txt"].split()
        self.assertEqual((index, len(values)), ("0", 8))
        return [(float(x), float(y)) for x, y in zip(values[::2], values[1::2], strict=True)]

    def normalized(self, points):
        return [(x / self.WIDTH, y / self.HEIGHT) for x, y in points]

    def assert_corners(self, corners, expected):
        for corner, point in zip(sorted(corners), sorted(expected), strict=True):
            for value, target in zip(corner, point, strict=True):
                self.assertAlmostEqual(value, target, places=4)

    def test_recovers_a_rotated_rectangle(self):
        # Rectángulo de lados (80, 60) y (-30, 40) px, con vértices de más sobre sus lados.
        rectangle = [(100, 50), (180, 110), (150, 150), (70, 90)]
        outline = [(100, 50), (140, 80), (180, 110), (165, 130), (150, 150), (70, 90)]
        ring = [{"x": x, "y": y} for x, y in self.normalized(outline)]
        for shape in (polygon(self.normalized(outline)), {"class_id": 0, "type": "mask", "rings": [ring]}):
            with self.subTest(shape["type"]):
                self.assert_corners(self.corners(shape), self.normalized(rectangle))

    def test_plain_boxes_are_not_rotated(self):
        box = {"class_id": 0, "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4}
        self.assert_corners(self.corners(box), [(0.1, 0.2), (0.4, 0.2), (0.4, 0.6), (0.1, 0.6)])

    def test_corners_stay_inside_the_image(self):
        corners = self.corners(polygon(self.normalized([(0, 20), (0, 60), (100, 140), (125, 110)])))
        self.assertTrue(all(0 <= value <= 1 for corner in corners for value in corner))

    def test_only_for_bounding_boxes(self):
        self.assertEqual([kind for kind in ProjectType if "yolo-obb" in available_formats(kind)], [ProjectType.BOUNDING_BOXES])


class ArchiveTest(unittest.TestCase):
    def export(self, export_format, project_type, labels, classes, compression="zip"):
        """`labels`: (split, clase o `None`) de cada imagen."""
        names = [f"images/{split}/{index:05d}_a.jpg" for index, (split, _) in enumerate(labels, start=1)]
        document = {
            "info": {"description": "p", "project_type": int(project_type)},
            "images": [{"id": index, "file_name": name, "width": 200, "height": 100} for index, name in enumerate(names, start=1)],
            "annotations": [
                {"image_id": index, "data": {"annotations": [] if klass is None else [{"class_id": klass, "type": "classification"}]}}
                for index, (_, klass) in enumerate(labels, start=1)
            ],
            "categories": [{"id": index, "name": name} for index, name in enumerate(classes)],
        }

        def open_stream(key):
            data = key.encode()
            return {"Body": StreamingBody(io.BytesIO(data), len(data)), "ContentLength": len(data)}

        with (
            patch.object(storage, "download_image", return_value=(json.dumps(document).encode(), "")),
            patch.object(storage, "open_stream", side_effect=open_stream),
        ):
            data = io.BytesIO(b"".join(exporters.export_chunks("v/raw/annotations.json", export_format, compression, lambda *_: None)))
        if compression == "zip":
            with zipfile.ZipFile(data) as archive:
                return {name: archive.read(name) for name in archive.namelist()}
        with tarfile.open(fileobj=data) as archive:
            return {item.name + "/" * item.isdir(): b"" if item.isdir() else archive.extractfile(item).read() for item in archive}

    def test_coco_has_one_document_per_split(self):
        for compression in ("zip", "tgz"):
            files = self.export("coco", ProjectType.CLASSIFICATION, [("train", 0), ("valid", 1), ("train", 1)], ["a", "b"], compression)
            self.assertEqual(
                set(files),
                {"train/00001_a.jpg", "train/00003_a.jpg", "valid/00002_a.jpg", "train/_annotations.coco.json", "valid/_annotations.coco.json"},
            )
            self.assertEqual(files["valid/00002_a.jpg"], b"v/raw/images/valid/00002_a.jpg")
            train, valid = (json.loads(files[f"{split}/_annotations.coco.json"]) for split in ("train", "valid"))
            self.assertEqual([(image["id"], image["file_name"]) for image in train["images"]], [(1, "00001_a.jpg"), (2, "00003_a.jpg")])
            self.assertEqual([(item["image_id"], item["category_id"]) for item in train["annotations"]], [(1, 0), (2, 1)])
            self.assertEqual([(item["image_id"], item["category_id"]) for item in valid["annotations"]], [(1, 1)])
            self.assertEqual(train["categories"], valid["categories"])

    def test_folder_places_images_by_class(self):
        labels = [("train", 0), ("train", 1), ("valid", 1), ("train", None)]
        for compression in ("zip", "tgz"):
            files = self.export("folder", ProjectType.CLASSIFICATION, labels, ["gato", "perro", "sin usar"], compression)
            self.assertEqual(set(files), {"train/gato/00001_a.jpg", "train/perro/00002_a.jpg", "valid/perro/00003_a.jpg", "valid/gato/"})
            self.assertEqual(files["train/perro/00002_a.jpg"], b"v/raw/images/train/00002_a.jpg")

    def test_folder_needs_some_class(self):
        with self.assertRaises(ValueError):
            self.export("folder", ProjectType.CLASSIFICATION, [("train", None)], ["a"])

    def test_folder_is_only_for_single_label_classification(self):
        self.assertEqual([kind for kind in ProjectType if "folder" in available_formats(kind)], [ProjectType.CLASSIFICATION])

    def test_class_folders_are_safe_and_unique(self):
        names = ["../x", "a/b", "a:b", "..", "Ñandú"]
        self.assertEqual(
            list(class_folders([{"id": index, "name": name} for index, name in enumerate(names)]).values()), ["_x", "a_b", "a_b_2", "class", "Ñandú"]
        )


if __name__ == "__main__":
    unittest.main()
