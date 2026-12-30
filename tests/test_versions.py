import threading
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError
from cvlabeler.application import exporters, versions
from cvlabeler.application.exporters import ExportItem, encode_jpeg, store_raw_version
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import Project
from PIL import Image


class ProcessVersionTest(unittest.TestCase):
    def process(self, error, *, exists=True, updated=1):
        db = MagicMock()
        db.execute.return_value.rowcount = updated
        db.scalar.return_value = 1 if exists else None
        version = SimpleNamespace(id=1, key="exports/1/versions/v1-a/raw/annotations.json", heartbeat_at=datetime.now(timezone.utc))
        with patch.object(versions, "build", side_effect=error), patch.object(versions.cleanup, "commit_and_delete") as clean:
            versions.process_version(db, version, threading.Event())
        statuses = [call.args[0].compile().params.get("status") for call in db.execute.call_args_list]
        return statuses, [call.args[1] for call in clean.call_args_list]

    def test_failure_deletes_what_was_uploaded(self):
        self.assertEqual(self.process(ValueError("x")), (["failed"], [["exports/1/versions/v1-a/"]]))

    def test_stopping_the_worker_requeues_and_keeps_files(self):
        self.assertEqual(self.process(versions.VersionInterrupted()), (["queued"], []))

    def test_version_deleted_meanwhile_leaves_no_files(self):
        self.assertEqual(self.process(versions.VersionLost(), exists=False), ([], [["exports/1/versions/v1-a/"]]))

    def test_never_deletes_files_of_a_version_claimed_by_another_worker(self):
        for error in (versions.VersionLost(), ValueError("x")):
            with self.subTest(error):
                self.assertEqual(self.process(error, updated=0)[1], [])


class StoreProgressTest(unittest.TestCase):
    def test_reports_progress_and_skips_deleted_images(self):
        project = Project(name="p", project_type=int(ProjectType.BOUNDING_BOXES), project_metadata={"classes": []})
        items = [ExportItem(name, f"{name}.png", name, "train", {"annotations": []}) for name in ("a", "b")]
        progress = []
        with patch.object(exporters, "storage") as storage:
            storage.is_missing.return_value = True
            storage.download_image.side_effect = [
                ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject"),
                (encode_jpeg(Image.new("RGB", (4, 4))), "image/jpeg"),
            ]
            _, skipped, _ = store_raw_version(project, items, "raw/", on_progress=progress.append)
        self.assertEqual((progress, skipped), ([0, 1, 2], ["a.png"]))


if __name__ == "__main__":
    unittest.main()
