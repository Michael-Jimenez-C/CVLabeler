import unittest
from unittest.mock import MagicMock, patch

from cvlabeler.application import cleanup


class PurgeTest(unittest.TestCase):
    def purge(self, keys, failed_images=(), prefix_deleted=True):
        db = MagicMock()
        with (
            patch.object(cleanup.storage, "delete_images", side_effect=lambda images: [key for key in images if key in failed_images]) as images,
            patch.object(cleanup.storage, "delete_prefix", return_value=prefix_deleted) as prefix,
        ):
            cleanup.purge(db, keys)
        removed = [key for call in db.execute.call_args_list for key in call.args[0].compile().params["key_1"]]
        return removed, images, prefix

    def test_keeps_only_the_failed_keys_pending(self):
        removed, images, prefix = self.purge(["a", "b", "v1/"], failed_images={"a"})
        self.assertEqual(removed, ["b", "v1/"])
        images.assert_called_once_with(["a", "b"])
        prefix.assert_called_once_with("v1/")

    def test_keeps_a_failed_prefix_pending(self):
        self.assertEqual(self.purge(["a", "v1/"], prefix_deleted=False)[0], ["a"])

    def test_stops_when_a_whole_batch_fails(self):
        keys = [str(number) for number in range(cleanup.BATCH_SIZE * 3)]
        removed, images, _ = self.purge(keys, failed_images=set(keys))
        self.assertEqual(removed, [])
        images.assert_called_once()


if __name__ == "__main__":
    unittest.main()
