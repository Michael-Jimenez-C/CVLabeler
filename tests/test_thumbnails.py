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
            storage.delete_images(["projects/1/a"])
        self.assertEqual([call.kwargs["Key"] for call in client.delete_object.call_args_list], ["projects/1/a", "thumbs/projects/1/a"])

    def test_a_rejected_key_is_logged_and_does_not_stop_the_rest(self):
        with patch.object(storage, "client") as client, self.assertLogs(storage.logger, "ERROR") as logs:
            client.delete_object.side_effect = [MISSING, None, None, None]
            storage.delete_images(["projects/1/a", "projects/1/b"])
        self.assertEqual(client.delete_object.call_count, 4)
        self.assertTrue(logs.output[0].endswith(": projects/1/a"))

    def test_without_connection_logs_every_key_after_one_attempt(self):
        with patch.object(storage, "client") as client, self.assertLogs(storage.logger, "ERROR") as logs:
            client.delete_object.side_effect = EndpointConnectionError(endpoint_url="http://s3")
            storage.delete_images(["projects/1/a", "projects/1/b"])
        client.delete_object.assert_called_once()
        self.assertTrue(logs.output[0].endswith(": projects/1/a, thumbs/projects/1/a, projects/1/b, thumbs/projects/1/b"))


if __name__ == "__main__":
    unittest.main()
