"""Parejas izquierda/derecha de una plantilla de keypoints, deducidas de los nombres de sus puntos."""

import re
import unicodedata

LEFT = {"left", "l", "izquierda", "izquierdo", "izq"}
RIGHT = {"right", "r", "derecha", "derecho", "der", "dcha", "dcho"}
# Esquinas abreviadas, como las de la plantilla por defecto (lt, rt, rb, lb): (lado, resto del nombre).
CORNERS = {
    "lt": ("left", "top"),
    "tl": ("left", "top"),
    "lb": ("left", "bottom"),
    "bl": ("left", "bottom"),
    "rt": ("right", "top"),
    "tr": ("right", "top"),
    "rb": ("right", "bottom"),
    "br": ("right", "bottom"),
}


def split_side(name: str) -> tuple[str, tuple[str, ...]] | None:
    """Separa `left_eye` en su lado y el nombre sin él; `None` si no indica un único lado."""
    plain = "".join(char for char in unicodedata.normalize("NFD", name) if not unicodedata.combining(char))
    side, rest = None, []
    for word in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", plain):
        word = word.lower()
        found, replacement = CORNERS.get(word, ("left" if word in LEFT else "right" if word in RIGHT else None, "*"))
        if found and side:
            return None
        side = side or found
        rest.append(replacement if found else word)
    return (side, tuple(rest)) if side else None


def flip_indexes(names: list[str]) -> list[int]:
    """Índice del punto que ocupa cada posición al reflejar el objeto; los que no tienen pareja clara se quedan en su sitio."""
    groups: dict[tuple[str, ...], dict[str, list[int]]] = {}
    for index, name in enumerate(names):
        if parts := split_side(name):
            groups.setdefault(parts[1], {"left": [], "right": []})[parts[0]].append(index)
    indexes = list(range(len(names)))
    for group in groups.values():
        if len(group["left"]) == len(group["right"]) == 1:
            left, right = group["left"][0], group["right"][0]
            indexes[left], indexes[right] = right, left
    return indexes
