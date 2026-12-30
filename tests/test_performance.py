import io
import threading
import unittest
from unittest.mock import MagicMock, patch

from botocore.exceptions import EndpointConnectionError
from cvlabeler.application import worker
from cvlabeler.application.service import upload_image_with_thumbnail
from cvlabeler.infrastructure import storage
from cvlabeler.infrastructure.database import Resource
from cvlabeler.presentation import api
from PIL import Image


def png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (1000, 500)).save(buffer, "PNG")
    return buffer.getvalue()


class ImageResponseTest(unittest.TestCase):
    def request(self, **headers):
        return MagicMock(headers=headers)

    def test_releases_the_connection_before_calling_s3_and_revalidates_without_it(self):
        db = MagicMock()
        body = {"Body": io.BytesIO(b"x"), "ContentType": "image/png"}

        def open_stream(key):
            db.close.assert_called_once()
            return body

        resource = Resource(prefix="projects/1/a", type=1)
        with patch.object(storage, "open_stream", side_effect=open_stream) as opened:
            response = api.stream_resource(db, resource, self.request())
            self.assertIn("private", response.headers["cache-control"])
            cached = api.stream_resource(MagicMock(), resource, self.request(**{"if-none-match": response.headers["etag"]}))
        self.assertEqual(cached.status_code, 304)
        opened.assert_called_once()


class DirectUrlTest(unittest.TestCase):
    def serve(self, headers=None, query=None, enabled=True, **options):
        request = MagicMock(headers=headers or {}, query_params=query or {})
        body = {"Body": io.BytesIO(b"x"), "ContentType": "image/png"}
        with patch.object(api, "S3_DIRECT_URLS", enabled), patch.object(storage, "open_stream", return_value=body):
            return api.stream_resource(MagicMock(), Resource(prefix="projects/1/a", type=1), request, **options)

    def test_redirects_to_a_signed_url_that_outlives_the_cached_redirect(self):
        response = self.serve(thumb=True)
        self.assertEqual(response.status_code, 307)
        self.assertIn("/thumbs/projects/1/a?", response.headers["location"])
        self.assertIn("X-Amz-Expires=900", response.headers["location"])
        self.assertEqual(response.headers["cache-control"], "private, max-age=600")

    def test_uses_the_backend_when_a_redirect_is_not_suitable(self):
        cases = ({"enabled": False}, {"headers": {"authorization": "Bearer cvl_x"}}, {"query": {"direct": "false"}}, {"direct": False})
        for case in cases:
            with self.subTest(case):
                self.assertEqual(self.serve(**case).status_code, 200)


class UploadTest(unittest.TestCase):
    def test_wait_finishes_every_upload_before_raising(self):
        release, finished = threading.Event(), []

        def slow():
            release.wait(5)
            finished.append(True)

        def fail():
            release.set()
            raise ValueError("fallo")

        with storage.UploadQueue(2) as uploads:
            uploads.submit(slow)
            uploads.submit(fail)
            with self.assertRaises(ValueError):
                uploads.wait()
            self.assertEqual(finished, [True])
            uploads.wait()  # el error no se arrastra al lote siguiente

    def test_an_image_survives_a_failed_thumbnail(self):
        error = EndpointConnectionError(endpoint_url="http://s3")
        with patch.object(storage, "upload_image") as image, patch.object(storage, "upload_bytes", side_effect=error) as thumb:
            with self.assertLogs("cvlabeler.application.service", "WARNING"):
                upload_image_with_thumbnail("projects/1/a", png(), "image/png")
        image.assert_called_once()
        self.assertEqual(thumb.call_args.args[0], "thumbs/projects/1/a")

    def test_the_bucket_is_checked_once_but_failures_are_retried(self):
        storage.ensure_bucket.cache_clear()
        self.addCleanup(storage.ensure_bucket.cache_clear)
        with patch.object(storage, "client") as client:
            client.head_bucket.side_effect = [EndpointConnectionError(endpoint_url="http://s3"), None]
            with self.assertRaises(EndpointConnectionError):
                storage.ensure_bucket()
            storage.ensure_bucket()
            storage.ensure_bucket()
        self.assertEqual(client.head_bucket.call_count, 2)


class MissingThumbnailsTest(unittest.TestCase):
    def test_only_creates_the_missing_ones(self):
        with (
            patch.object(worker, "SessionLocal") as session,
            patch.object(storage, "list_keys", return_value=["thumbs/a"]),
            patch.object(storage, "download_image", return_value=(png(), "image/png")),
            patch.object(storage, "upload_bytes") as upload,
        ):
            session.return_value.__enter__.return_value.scalars.return_value.all.return_value = ["a", "b"]
            worker.create_missing_thumbnails(threading.Event())
        self.assertEqual([call.args[0] for call in upload.call_args_list], ["thumbs/b"])


class WorkerSlotsTest(unittest.TestCase):
    def kinds(self, slot, slots):
        """Colas que atiende un slot: (preetiquetado, importaciones, versiones, mantenimiento)."""
        stop = threading.Event()

        def run_once(_, **kinds):
            stop.set()
            return True

        with (
            patch.object(worker, "run_once", side_effect=run_once) as run,
            patch.object(worker, "clean_storage") as clean,
            patch.object(worker, "create_missing_thumbnails"),
            patch.object(worker, "run_operations"),
        ):
            worker.run_worker(stop, slot, slots)
        return *(run.call_args.kwargs[kind] for kind in ("prelabels", "imports", "dataset_versions")), clean.called

    def test_no_queue_can_take_every_slot(self):
        self.assertEqual(self.kinds(0, 1), (True, True, True, True))
        self.assertEqual([self.kinds(slot, 2) for slot in range(2)], [(True, False, False, True), (False, True, True, False)])
        self.assertEqual(
            [self.kinds(slot, 4) for slot in range(4)],
            [(True, False, False, True), (False, True, False, False), (False, False, True, False), (True, True, True, False)],
        )


if __name__ == "__main__":
    unittest.main()
