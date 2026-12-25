import re
import unittest

from cvlabeler.infrastructure.storage import image_key


class ImageKeyTest(unittest.TestCase):
    def name(self, filename):
        root, workspace, day, name = image_key("ws", filename).split("/")
        self.assertEqual((root, workspace), ("projects", "ws"))
        self.assertRegex(day, r"^\d{4}-\d{2}-\d{2}$")
        return re.sub(r"[0-9a-f]{32}", "UUID", name)

    def test_cleans_the_name(self):
        self.assertEqual(self.name("carpeta/Señal vial (2).PNG"), "Senal-vial-2-UUID.png")
        self.assertEqual(self.name("C:\\fotos\\a.jpg"), "a-UUID.jpg")

    def test_unusable_names(self):
        self.assertEqual(self.name("图片.webp"), "imagen-UUID.webp")
        self.assertEqual(self.name("../.."), "imagen-UUID")

    def test_fits_the_column_and_never_repeats(self):
        self.assertLessEqual(len(image_key("w" * 36, "x" * 300 + ".jpeg")), 255)
        self.assertNotEqual(image_key("ws", "a.png"), image_key("ws", "a.png"))


if __name__ == "__main__":
    unittest.main()
