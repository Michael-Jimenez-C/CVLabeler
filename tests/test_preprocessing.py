import unittest
from unittest.mock import patch

from cvlabeler.application import exporters
from cvlabeler.application.exporters import ExportItem, encode_jpeg, store_raw_version
from cvlabeler.application.preprocessing import map_classes, preprocess_image, resolve_classes, validate_image_steps
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import Project
from cvlabeler.presentation.schemas import PreprocessingInput
from PIL import Image
from pydantic import ValidationError

CLASSES = [{"id": 1, "name": "a", "keypoints": ["p"]}, {"id": 2, "name": "b", "keypoints": ["p"]}, {"id": 3, "name": "c", "keypoints": ["q"]}]


def square(left, top, right, bottom):
    return [{"x": left, "y": top}, {"x": right, "y": top}, {"x": right, "y": bottom}, {"x": left, "y": bottom}]


def box(left, top, width, height, **extra):
    return {"class_id": 1, "type": "box", "x": left, "y": top, "width": width, "height": height, **extra}


def run(size, annotations, **steps):
    return list(preprocess_image(Image.new("RGB", size, "white"), {"annotations": annotations}, steps))


class ImagePreprocessingTest(unittest.TestCase):
    def assertBox(self, annotation, expected):
        for key, value in zip(("x", "y", "width", "height"), expected, strict=True):
            self.assertAlmostEqual(annotation[key], value)

    def test_stretch_keeps_normalized_coordinates(self):
        [(suffix, image, data)] = run((200, 100), [box(0.1, 0.2, 0.3, 0.4)], resize={"mode": "stretch", "width": 64, "height": 64})
        self.assertEqual((suffix, image.size), ("", (64, 64)))
        self.assertBox(data["annotations"][0], (0.1, 0.2, 0.3, 0.4))

    def test_letterbox_pads_and_moves_annotations(self):
        resize = {"mode": "letterbox", "width": 100, "height": 100, "color": "#ff0000"}
        [(_, image, data)] = run((200, 100), [box(0, 0, 1, 1)], resize=resize)
        self.assertEqual(image.size, (100, 100))
        self.assertEqual((image.getpixel((50, 10)), image.getpixel((50, 50))), ((255, 0, 0), (255, 255, 255)))
        self.assertBox(data["annotations"][0], (0, 0.25, 1, 0.5))

    def test_tiles_cut_boxes_and_drop_the_rest(self):
        tiles = run((101, 50), [box(0.25, 0, 0.5, 1)], tile={"columns": 2, "rows": 1})
        self.assertEqual([suffix for suffix, _, _ in tiles], ["_tile_01_01", "_tile_01_02"])
        self.assertEqual(sum(image.width for _, image, _ in tiles), 101)
        self.assertTrue(all(len(data["annotations"]) == 1 for _, _, data in tiles))
        tiles = run((100, 100), [box(0, 0, 0.505, 0.5)], tile={"columns": 2, "rows": 2})
        # El resto de medio píxel que entra en la segunda tesela no se conserva.
        self.assertEqual([len(data["annotations"]) for _, _, data in tiles], [1, 0, 0, 0])

    def test_tiles_need_complete_keypoints(self):
        annotation = box(0.2, 0, 0.5, 0.5, type="keypoints", keypoints=[{"x": 0.3, "y": 0.1}])
        tiles = run((100, 100), [annotation], tile={"columns": 2, "rows": 1})
        self.assertEqual([len(data["annotations"]) for _, _, data in tiles], [1, 0])
        self.assertAlmostEqual(tiles[0][2]["annotations"][0]["keypoints"][0]["x"], 0.6)

    def test_tiles_inside_a_hole_are_empty(self):
        mask = {"class_id": 1, "type": "mask", "rings": [square(0, 0, 1, 1), square(0, 0, 0.5, 1)]}
        tiles = run((100, 100), [mask], tile={"columns": 2, "rows": 1})
        self.assertEqual([len(data["annotations"]) for _, _, data in tiles], [0, 1])
        self.assertEqual(len(tiles[1][2]["annotations"][0]["rings"]), 1)

    def test_tiles_then_resize(self):
        polygon = {"class_id": 1, "type": "polygon", "points": square(0.25, 0.25, 0.75, 0.75)}
        tiles = run((80, 60), [polygon], tile={"columns": 2, "rows": 2}, resize={"mode": "stretch", "width": 32, "height": 32})
        self.assertEqual({image.size for _, image, _ in tiles}, {(32, 32)})
        xs = [point["x"] for point in tiles[0][2]["annotations"][0]["points"]]
        self.assertAlmostEqual(min(xs), 0.5)
        self.assertAlmostEqual(max(xs), 1)


class ConfigurationTest(unittest.TestCase):
    def test_maps_and_omits_classes(self):
        data = {"annotations": [{"class_id": 1}, {"class_id": 2}, {"class_id": 3}]}
        self.assertEqual(map_classes(data, {1: 2, 3: None})["annotations"], [{"class_id": 2}, {"class_id": 2}])

    def resolve(self, changes, project_type=ProjectType.BOUNDING_BOXES):
        classes, mapping = resolve_classes(project_type, CLASSES, changes)
        return [(klass["id"], klass["name"]) for klass in classes], mapping

    def test_renames_omits_and_joins_classes(self):
        self.assertEqual(self.resolve({1: "x", 2: "", 3: None}), ([(1, "x"), (2, "b")], {3: None}))
        # Se unen en la clase que ya tenía el nombre, o en la primera si es nuevo.
        self.assertEqual(self.resolve({1: "B"}), ([(2, "b"), (3, "c")], {1: 2}))
        self.assertEqual(self.resolve({2: "x", 3: "X"}), ([(1, "a"), (2, "x")], {3: 2}))
        self.assertEqual(self.resolve({1: "b", 2: "a"}), ([(1, "b"), (2, "a"), (3, "c")], {}))
        self.assertEqual(CLASSES[0]["name"], "a")

    def test_rejects_invalid_configurations(self):
        for project_type, changes in (
            (ProjectType.BOUNDING_BOXES, {9: None}),
            (ProjectType.BOUNDING_BOXES, {1: None, 2: None, 3: None}),
            (ProjectType.KEYPOINTS, {1: "c"}),
        ):
            with self.subTest(changes), self.assertRaises(ValueError):
                resolve_classes(project_type, CLASSES, changes)
        self.assertEqual(self.resolve({1: "b"}, ProjectType.KEYPOINTS)[1], {1: 2})
        with self.assertRaises(ValueError):
            validate_image_steps(ProjectType.CLASSIFICATION, {"tile": {"columns": 2, "rows": 2}})

    def test_schema(self):
        self.assertEqual(PreprocessingInput.model_validate({"classes": {"1": None, "2": " x "}}).classes, {1: None, 2: "x"})
        for data in (
            {"audio": {}},
            {"classes": {"1": "x" * 51}},
            {"image": {}},
            {"image": {"tile": {"columns": 1, "rows": 1}}},
            {"image": {"resize": {"mode": "stretch", "width": 1}}},
        ):
            with self.subTest(data), self.assertRaises(ValidationError):
                PreprocessingInput.model_validate(data)


class StoreVersionTest(unittest.TestCase):
    def store(self, **options):
        project = Project(name="p", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": CLASSES})
        items = [ExportItem(split, "foto.png", split, split, {"annotations": [box(0, 0, 1, 1)]}) for split in ("train", "valid")]
        with patch.object(exporters, "storage") as storage:
            storage.download_image.return_value = (encode_jpeg(Image.new("RGB", (40, 40))), "image/jpeg")
            store_raw_version(project, items, "raw/", **options)
        uploaded = [call.args[0] for call in storage.upload_bytes.call_args_list]
        return uploaded, storage.copy_image.call_count

    def test_copies_originals_without_preprocessing(self):
        uploaded, copied = self.store()
        self.assertEqual((uploaded, copied), (["raw/annotations.json"], 2))

    def test_preprocesses_every_split_and_augments_train(self):
        uploaded, copied = self.store(
            preprocessing={"image": {"tile": {"columns": 2, "rows": 1}}}, augmentations=[{"type": "horizontal_flip", "probability": 1}]
        )
        self.assertEqual(copied, 0)
        # Las imágenes se procesan en paralelo: solo es fijo que los JSON van al final.
        self.assertEqual(
            sorted(uploaded[:-3]) + uploaded[-3:],
            [
                "raw/images/train/00001_foto_tile_01_01.jpg",
                "raw/images/train/00001_foto_tile_01_01_aug_01.jpg",
                "raw/images/train/00001_foto_tile_01_02.jpg",
                "raw/images/train/00001_foto_tile_01_02_aug_01.jpg",
                "raw/images/valid/00002_foto_tile_01_01.jpg",
                "raw/images/valid/00002_foto_tile_01_02.jpg",
                "raw/annotations.json",
                "raw/preprocessing.json",
                "raw/augmentations.json",
            ],
        )


if __name__ == "__main__":
    unittest.main()
