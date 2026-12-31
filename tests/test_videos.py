import json
import tempfile
import unittest
from io import BytesIO
from unittest.mock import patch

import cv2
import numpy as np
from cvlabeler.application.exporters import ExportItem, coco_files, store_raw_version
from cvlabeler.application.videos import read_video, video_content_type
from cvlabeler.domain import ProjectType, ResourceType
from cvlabeler.infrastructure.database import Project
from PIL import Image


class VideoFileTest(unittest.TestCase):
    def test_type_comes_from_the_header(self):
        cases = {
            b"\x00\x00\x00\x20ftypisom": "video/mp4",
            b"\x1aE\xdf\xa3\x9fB\x82\x84webm": "video/webm",
            b"\x1aE\xdf\xa3\x9fB\x82\x88matroska": None,
            b"\x00\x00\x00\x20ftypavif": None,
            b"#EXTM3U\nhttp://127.0.0.1/": None,
            b"": None,
        }
        for header, expected in cases.items():
            stream = BytesIO(header)
            self.assertEqual(video_content_type(stream), expected)
            self.assertEqual(stream.tell(), 0)

    def test_reads_size_and_thumbnail(self):
        with tempfile.NamedTemporaryFile(suffix=".mp4") as file:
            writer = cv2.VideoWriter(file.name, cv2.VideoWriter_fourcc(*"mp4v"), 10, (64, 48))
            for _ in range(5):
                writer.write(np.full((48, 64, 3), 200, np.uint8))
            writer.release()
            width, height, thumbnail = read_video(file.name)
        self.assertEqual((width, height), (64, 48))
        self.assertEqual(Image.open(BytesIO(thumbnail)).size, (64, 48))

    def test_rejects_a_broken_video(self):
        with tempfile.NamedTemporaryFile(suffix=".mp4") as file:
            file.write(b"\x00\x00\x00\x20ftypisom" + b"\x00" * 100)
            file.flush()
            with self.assertRaises(ValueError):
                read_video(file.name)


class VideoExportTest(unittest.TestCase):
    def test_videos_are_copied_without_image_steps(self):
        project = Project(name="p", project_type=int(ProjectType.IMAGE_CAPTIONING), project_metadata={"classes": []})
        item = ExportItem("t", "a.mp4", "clave", "train", {"annotations": [], "caption": "un puente"}, ResourceType.VIDEO, 640, 480)
        with patch("cvlabeler.application.exporters.storage") as storage:
            storage.thumb_key.return_value = "miniatura"
            storage.download_image.return_value = (b"jpg", "image/jpeg")
            _, skipped, thumbs = store_raw_version(project, [item], "v/raw/", [{"type": "horizontal_flip", "probability": 1}], 2, {"image": {"tile": None}})
        storage.copy_image.assert_called_once_with("clave", "v/raw/videos/train/00001_a.mp4")
        storage.download_image.assert_called_once_with("miniatura")
        self.assertEqual((skipped, thumbs), ([], [("t", b"jpg", None)]))

    def test_coco_separates_videos_from_images(self):
        project = Project(name="p", project_type=int(ProjectType.IMAGE_CAPTIONING), project_metadata={"classes": []})
        entries = [{"task_id": name, "file_name": f"{name}/train/a", "width": 4, "height": 3} for name in ("images", "videos")]
        document = json.loads(coco_files(project, entries, {"images": {"caption": "a"}, "videos": {"caption": "b"}})["train/_annotations.coco.json"])
        self.assertEqual([[item["id"] for item in document[key]] for key in ("images", "videos")], [[1], [2]])
        self.assertEqual([item.get("video_id") for item in document["annotations"]], [None, 2])
