import unittest

from cvlabeler.presentation.schemas import ResourceTagsInput
from pydantic import ValidationError


class ResourceTagsInputTest(unittest.TestCase):
    def test_normalizes_tags(self):
        self.assertEqual(ResourceTagsInput(add=["  Cliente:ACME   Sur "], job_id=1).add, ["cliente:acme sur"])

    def test_rejects_invalid_requests(self):
        for data in (
            {"add": ["a"]},
            {"add": ["a"], "job_id": 1, "resource_ids": [1]},
            {"job_id": 1},
            {"add": ["A"], "remove": ["a"], "job_id": 1},
            {"add": ["  "], "job_id": 1},
            {"add": ["a" * 51], "job_id": 1},
        ):
            with self.subTest(data), self.assertRaises(ValidationError):
                ResourceTagsInput(**data)


if __name__ == "__main__":
    unittest.main()
