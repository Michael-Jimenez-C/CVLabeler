import io
import unittest
from unittest.mock import patch

from botocore.exceptions import ClientError, EndpointConnectionError
from cvlabeler.infrastructure import storage
from cvlabeler.presentation.api import stream_s3_thumbnail
from PIL import Image

MISSING = ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")


class ThumbnailTest(unittest.TestCase):
    def test_generates_and_stores_when_missing(self):
        source = io.BytesIO()
        Image.new("RGB", (2000, 1000)).save(source, "PNG")
        with (
            patch.object(storage, "open_stream", side_effect=MISSING),
            patch.object(storage, "download_image", return_value=(source.getvalue(), "image/png")),
            patch.object(storage, "upload_bytes") as upload,
        ):
            response = stream_s3_thumbnail("projects/1/a")
        self.assertEqual(Image.open(io.BytesIO(response.body)).size, (512, 256))
        upload.assert_called_once_with("thumbs/projects/1/a", response.body)

    def test_deleting_an_image_deletes_its_thumbnail(self):
        with patch.object(storage, "client") as client:
            client.delete_objects.return_value = {}
            self.assertEqual(storage.delete_images(["projects/1/a"]), [])
        self.assertEqual(client.delete_objects.call_args.kwargs["Delete"]["Objects"], [{"Key": "projects/1/a"}, {"Key": "thumbs/projects/1/a"}])

    def test_a_rejected_key_keeps_only_its_image(self):
        with patch.object(storage, "client") as client, self.assertLogs(storage.logger, "ERROR"):
            client.delete_objects.return_value = {"Errors": [{"Key": "thumbs/projects/1/a", "Code": "InternalError"}]}
            self.assertEqual(storage.delete_images(["projects/1/a", "projects/1/b"]), ["projects/1/a"])

    def test_without_batch_support_deletes_one_by_one(self):
        with patch.object(storage, "client") as client, self.assertLogs(storage.logger, "ERROR"):
            client.delete_objects.side_effect = ClientError({"Error": {"Code": "NotImplemented"}}, "DeleteObjects")
            client.delete_object.side_effect = [MISSING, None, None, None]
            self.assertEqual(storage.delete_images(["projects/1/a", "projects/1/b"]), ["projects/1/a"])
        self.assertEqual(client.delete_object.call_count, 4)

    def test_without_connection_stops_after_one_attempt(self):
        with patch.object(storage, "client") as client, self.assertLogs(storage.logger, "ERROR"):
            client.delete_objects.side_effect = EndpointConnectionError(endpoint_url="http://s3")
            keys = [str(number) for number in range(1500)]
            self.assertEqual(storage.delete_objects(keys), keys)
        client.delete_objects.assert_called_once()


if __name__ == "__main__":
    unittest.main()
