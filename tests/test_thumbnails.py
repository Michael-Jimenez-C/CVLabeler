import io
import unittest
from unittest.mock import patch

from botocore.exceptions import ClientError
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


if __name__ == "__main__":
    unittest.main()
