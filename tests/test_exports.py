import io
import json
import tarfile
import threading
import unittest
import zipfile
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from botocore.response import StreamingBody
from cvlabeler.application import claims, exporters, exports
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import VersionExport
from cvlabeler.presentation import api

FILES = {f"images/train/{index:05d}.jpg": bytes([index]) * (700 * 1024 if index == 3 else 1000) for index in range(1, 21)}
DOCUMENT = {
    "info": {"description": "p", "project_type": int(ProjectType.BOUNDING_BOXES)},
    "images": [{"id": index, "file_name": name, "width": 4, "height": 4} for index, name in enumerate(FILES, start=1)],
    "annotations": [],
    "categories": [],
}


def open_stream(key: str):
    data = FILES[key.removeprefix("v/raw/")]
    return {"Body": StreamingBody(io.BytesIO(data), len(data)), "ContentLength": len(data)}


class ExportChunksTest(unittest.TestCase):
    def export(self, compression, on_progress=lambda *_: None):
        with (
            patch.object(storage, "download_image", return_value=(json.dumps(DOCUMENT).encode(), "")),
            patch.object(storage, "open_stream", side_effect=open_stream),
        ):
            return b"".join(exporters.export_chunks("v/raw/annotations.json", "raw", compression, on_progress))

    def test_contains_every_file_also_those_read_in_parts(self):
        for prefetch in (exporters.PREFETCH_BYTES, 2000):
            with self.subTest(prefetch), patch.object(exporters, "PREFETCH_BYTES", prefetch):
                with zipfile.ZipFile(io.BytesIO(self.export("zip"))) as archive:
                    self.assertIsNone(archive.testzip())
                    self.assertEqual({name: archive.read(name) for name in FILES}, FILES)
                    self.assertIn("annotations.json", archive.namelist())
                with tarfile.open(fileobj=io.BytesIO(self.export("tgz"))) as archive:
                    self.assertEqual({name: archive.extractfile(name).read() for name in FILES}, FILES)

    def test_is_reproducible_so_a_partial_download_can_continue(self):
        self.assertEqual(self.export("zip"), self.export("zip"))

    def test_reports_progress_and_can_be_interrupted(self):
        progress = []
        self.export("zip", lambda *values: progress.append(values))
        self.assertEqual((progress[0], progress[-1]), ((0, 20), (20, 20)))
        with self.assertRaises(claims.Interrupted):
            self.export("zip", MagicMock(side_effect=claims.Interrupted()))


class UploadStreamTest(unittest.TestCase):
    def test_splits_in_equal_parts_and_aborts_on_error(self):
        with patch.object(storage, "client") as client, patch.object(storage, "ensure_bucket"), patch.object(storage, "PART_SIZE", 10):
            storage.upload_stream("k", (chunk for chunk in (b"a" * 25, b"b")), "application/zip")
            self.assertEqual([len(call.kwargs["Body"]) for call in client.upload_part.call_args_list], [10, 10, 6])
            client.abort_multipart_upload.assert_not_called()

            def broken():
                yield b"a"
                raise claims.Interrupted()

            with self.assertRaises(claims.Interrupted):
                storage.upload_stream("k", broken(), "application/zip")
            client.abort_multipart_upload.assert_called_once()


class ProcessExportTest(unittest.TestCase):
    def process(self, error=None, *, exists=True, updated=1):
        db = MagicMock()
        db.execute.return_value.rowcount = updated
        db.scalar.side_effect = ["v/raw/annotations.json", 1 if exists else None]
        export = VersionExport(id=1, version_id=1, key="v/downloads/raw-a.zip", export_format="raw", compression="zip", heartbeat_at=datetime.now(timezone.utc))
        with patch.object(storage, "upload_stream", side_effect=error), patch.object(exports.cleanup, "commit_and_delete") as clean:
            exports.process_export(db, export, threading.Event())
        statuses = [call.args[0].compile().params.get("status") for call in db.execute.call_args_list]
        return statuses, [call.args[1] for call in clean.call_args_list]

    def test_final_status(self):
        for error, status in ((None, "completed"), (claims.Interrupted(), "queued"), (ValueError("x"), "failed"), (RuntimeError(), "failed")):
            with self.subTest(status):
                self.assertEqual(self.process(error), ([status], []))

    def test_only_deletes_the_file_if_the_version_no_longer_exists(self):
        self.assertEqual(self.process(updated=0, exists=False)[1], [["v/downloads/raw-a.zip"]])
        self.assertEqual(self.process(updated=0)[1], [])


class ServeDownloadTest(unittest.TestCase):
    def serve(self, direct, **headers):
        body = {"Body": io.BytesIO(b"x"), "ContentLength": 1}
        request = MagicMock(headers=headers, query_params={})
        with patch.object(api, "S3_DIRECT_URLS", direct), patch.object(storage, "open_stream", return_value=body) as opened:
            return api.serve_download("v/downloads/a.zip", "p-v1.zip", request), opened

    def test_redirects_to_s3_except_with_an_api_key(self):
        response, _ = self.serve(True)
        self.assertEqual((response.status_code, response.headers["cache-control"]), (307, "no-store"))
        self.assertIn("response-content-disposition=attachment", response.headers["location"])
        self.assertEqual(self.serve(True, authorization="Bearer cvl_x")[0].status_code, 200)

    def test_only_continues_the_same_file(self):
        etag = self.serve(False)[0].headers["etag"]
        for if_range, expected in ((etag, "bytes=5-"), ('"otro"', None)):
            _, opened = self.serve(False, **{"range": "bytes=5-", "if-range": if_range})
            opened.assert_called_once_with("v/downloads/a.zip", expected)


if __name__ == "__main__":
    unittest.main()
