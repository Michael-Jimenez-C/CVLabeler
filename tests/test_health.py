import unittest

from cvlabeler.application.health import bounds, class_warnings, find_issues
from cvlabeler.domain import ProjectType


def box(x, y, width, height, class_id=0):
    return {"class_id": class_id, "type": "box", "x": x, "y": y, "width": width, "height": height}


def issues(annotations, size=(1000, 1000), project_type=ProjectType.BOUNDING_BOXES):
    found = find_issues(annotations, [bounds(item) for item in annotations], size, project_type)
    return {issue: indexes for issue, indexes in found.items() if indexes}


class HealthTest(unittest.TestCase):
    def test_bounds(self):
        self.assertEqual(bounds({"x": 0.25, "y": 0.5, "width": 0.25, "height": 0.25}), (0.25, 0.5, 0.5, 0.75))
        ring = [{"x": 0.1, "y": 0.2}, {"x": 0.4, "y": 0.2}, {"x": 0.3, "y": 0.6}]
        self.assertEqual(bounds({"type": "polygon", "points": ring}), (0.1, 0.2, 0.4, 0.6))
        self.assertEqual(bounds({"type": "mask", "rings": [ring, [{"x": 0.9, "y": 0.9}]]}), (0.1, 0.2, 0.9, 0.9))
        self.assertIsNone(bounds({"type": "classification"}))

    def test_overlaps_depend_on_the_class(self):
        self.assertEqual(issues([box(0.1, 0.1, 0.3, 0.3), box(0.1, 0.1, 0.3, 0.301)]), {"duplicate": {1}})
        self.assertEqual(issues([box(0.1, 0.1, 0.3, 0.3), box(0.1, 0.1, 0.3, 0.301, 1)]), {"class_conflict": {0, 1}})
        self.assertEqual(issues([box(0.1, 0.1, 0.3, 0.3), box(0.2, 0.1, 0.3, 0.3)]), {})

    def test_tiny_needs_the_image_size(self):
        self.assertEqual(issues([box(0.1, 0.1, 0.003, 0.3)]), {"tiny": {0}})
        self.assertEqual(issues([box(0.1, 0.1, 0.003, 0.3)], size=None), {})

    def test_full_image_is_normal_in_semantic_segmentation(self):
        self.assertEqual(issues([box(0, 0, 1, 1)]), {"full_image": {0}})
        self.assertEqual(issues([box(0, 0, 1, 1)], project_type=ProjectType.SEMANTIC_SEGMENTATION), {})

    def test_class_warnings(self):
        totals = {"train": 5, "valid": 2, "test": 0}
        self.assertEqual(class_warnings({"annotations": 0, "splits": {}}, 100, totals), ["empty"])
        self.assertEqual(class_warnings({"annotations": 9, "splits": {"train": 5, "valid": 0, "test": 0}}, 100, totals), ["scarce", "missing_valid"])
        self.assertEqual(class_warnings({"annotations": 10, "splits": {"train": 5, "valid": 1, "test": 0}}, 100, totals), [])


if __name__ == "__main__":
    unittest.main()
