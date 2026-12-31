"""Etiquetado asistido: conversión de la máscara de SAM en contornos y validación de los puntos."""

import unittest

import numpy as np
from cvlabeler.application.assisted import mask_rings
from cvlabeler.application.masks import rasterize
from cvlabeler.presentation.schemas import AnnotationInput, AssistedInput
from pydantic import ValidationError


class MaskRingsTest(unittest.TestCase):
    def test_keeps_parts_and_holes_and_drops_specks(self):
        mask = np.zeros((200, 400), dtype=bool)
        mask[20:180, 20:200] = True
        mask[60:120, 60:120] = False
        mask[50:150, 260:360] = True
        clean = mask.copy()
        mask[5:8, 380:383] = True
        rings = mask_rings(mask)
        self.assertEqual(len(rings), 3)
        AnnotationInput(class_id=1, type="mask", rings=rings)
        drawn = rasterize(rings, 400, 200)
        self.assertLess(np.logical_xor(drawn, clean).sum() / clean.sum(), 0.05)

    def test_full_and_empty_masks(self):
        self.assertEqual(mask_rings(np.zeros((10, 10), dtype=bool)), [])
        (ring,) = mask_rings(np.ones((10, 10), dtype=bool))
        self.assertTrue(all(0 <= point[axis] <= 1 for point in ring for axis in "xy"))


class AssistedInputTest(unittest.TestCase):
    def test_points(self):
        self.assertTrue(AssistedInput(points=[{"x": 0.5, "y": 1}]).points[0].include)
        self.assertEqual(AssistedInput().points, [])
        for points in ([{"x": 1.2, "y": 0}], [{"x": 0, "y": 0}] * 101):
            with self.assertRaises(ValidationError):
                AssistedInput(points=points)


if __name__ == "__main__":
    unittest.main()
