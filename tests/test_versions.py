import json
import threading
import time
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError
from cvlabeler.application import claims, exporters, versions
from cvlabeler.application.exporters import ExportItem, encode_jpeg, store_raw_version
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import DatasetVersion, Project
from PIL import Image


class ProcessVersionTest(unittest.TestCase):
    def process(self, error, *, exists=True, updated=1):
        db = MagicMock()
        db.execute.return_value.rowcount = updated
        db.scalar.return_value = 1 if exists else None
        version = DatasetVersion(id=1, key="exports/1/versions/v1-a/raw/annotations.json", heartbeat_at=datetime.now(timezone.utc))
        with patch.object(versions, "build", side_effect=error), patch.object(versions.cleanup, "commit_and_delete") as clean:
            versions.process_version(db, version, threading.Event())
        statuses = [call.args[0].compile().params.get("status") for call in db.execute.call_args_list]
        return statuses, [call.args[1] for call in clean.call_args_list]

    def test_failure_deletes_what_was_uploaded(self):
        self.assertEqual(self.process(ValueError("x")), (["failed"], [["exports/1/versions/v1-a/"]]))

    def test_stopping_the_worker_requeues_and_keeps_files(self):
        self.assertEqual(self.process(claims.Interrupted()), (["queued"], []))

    def test_version_deleted_meanwhile_leaves_no_files(self):
        self.assertEqual(self.process(claims.Lost(), exists=False), ([], [["exports/1/versions/v1-a/"]]))

    def test_never_deletes_files_of_a_version_claimed_by_another_worker(self):
        for error in (claims.Lost(), ValueError("x")):
            with self.subTest(error):
                self.assertEqual(self.process(error, updated=0)[1], [])


JPEG = encode_jpeg(Image.new("RGB", (4, 4)))


class StoreProgressTest(unittest.TestCase):
    def missing(self):
        raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")

    def test_reports_progress_and_skips_deleted_images(self):
        project = Project(name="p", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": []})
        items = [ExportItem(name, f"{name}.png", name, "train", {"annotations": []}) for name in ("a", "b")]
        progress = []
        with patch.object(exporters, "storage") as storage:
            storage.is_missing.return_value = True
            storage.download_image.side_effect = lambda key: self.missing() if key == "a" else (JPEG, "image/jpeg")
            _, skipped, _ = store_raw_version(project, items, "raw/", on_progress=progress.append)
        self.assertEqual((progress, skipped), ([0, 1, 2], ["a.png"]))

    def store(self, storage, count, **options):
        project = Project(name="p", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": []})
        items = [ExportItem(str(n), f"{n}.jpg", str(n), "train", {"annotations": []}, width=4, height=4) for n in range(count)]
        storage.download_image.return_value = (JPEG, "image/jpeg")
        return store_raw_version(project, items, "raw/", **options)

    def test_keeps_order_and_only_downloads_for_thumbnails(self):
        with patch.object(exporters, "storage") as storage:
            storage.copy_image.side_effect = lambda source, _: time.sleep(0.02 if int(source) % 8 == 0 else 0)
            _, skipped, thumbs = self.store(storage, 100)
        document = json.loads(storage.upload_bytes.call_args_list[0].args[1])
        self.assertEqual([image["file_name"] for image in document["images"]], [f"images/train/{n + 1:05d}_{n}.jpg" for n in range(100)])
        self.assertEqual([task_id for task_id, *_ in thumbs], [str(n) for n in range(exporters.THUMB_LIMIT)])
        self.assertEqual((skipped, storage.copy_image.call_count), ([], 100))
        self.assertLess(storage.download_image.call_count, exporters.THUMB_LIMIT + exporters.VERSION_WORKERS * 2)

    def test_thumbnails_include_an_augmented_copy(self):
        with patch.object(exporters, "storage") as storage:
            _, _, thumbs = self.store(storage, 1, augmentations=[{"type": "horizontal_flip", "probability": 1}], augmentation_copies=2)
        [(_, original, augmented)] = thumbs
        self.assertTrue(original and augmented)

    def test_generated_count_matches_the_stored_files(self):
        steps = [{"type": "horizontal_flip", "probability": 1}]
        tile = {"image": {"tile": {"columns": 2, "rows": 1}}}
        for config in (
            {"augmentations": [], "augmentation_copies": 3, "preprocessing": {}},
            {"augmentations": steps, "augmentation_copies": 2, "preprocessing": {}},
            {"augmentations": steps, "augmentation_copies": 2, "preprocessing": tile},
        ):
            with self.subTest(config), patch.object(exporters, "storage") as storage:
                self.store(storage, 3, **config)
                document = json.loads(next(call.args[1] for call in storage.upload_bytes.call_args_list if call.args[0] == "raw/annotations.json"))
                self.assertEqual(exporters.generated_count(config, "train", 3, 0), len(document["images"]))
        self.assertEqual(exporters.generated_count(config, "valid", 3, 1), 7)
        self.assertEqual(exporters.generated_count({}, "train", 3, 0), 3)

    def test_skips_an_image_deleted_before_copying_it(self):
        with patch.object(exporters, "storage") as storage:
            storage.copy_image.side_effect = lambda source, _: self.missing() if source == "50" else None
            _, skipped, _ = self.store(storage, 60)
        self.assertEqual(skipped, ["50.jpg"])

    def test_copies_several_images_at_once(self):
        barrier = threading.Barrier(exporters.VERSION_WORKERS, timeout=5)
        with patch.object(exporters, "storage") as storage:
            storage.copy_image.side_effect = lambda *_: barrier.wait()
            self.store(storage, exporters.VERSION_WORKERS)

    def test_uploads_nothing_after_being_interrupted(self):
        def stop(processed):
            if processed == 3:
                raise claims.Interrupted()

        finished = []

        def copy(source, _):
            time.sleep(0.02)
            finished.append(source)

        with patch.object(exporters, "storage") as storage:
            storage.copy_image.side_effect = copy
            with self.assertRaises(claims.Interrupted):
                self.store(storage, 100, on_progress=stop)
            self.assertEqual(len(finished), storage.copy_image.call_count)
            self.assertLess(len(finished), 100)
            storage.upload_bytes.assert_not_called()


if __name__ == "__main__":
    unittest.main()
