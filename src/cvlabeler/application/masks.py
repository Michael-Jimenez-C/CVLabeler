"""Geometría de las máscaras de segmentación.

Una máscara es una lista de contornos cerrados (`rings`) en coordenadas normalizadas con relleno
par-impar: un contorno dentro de otro es un hueco, y puede haber varias partes separadas.
"""

import cv2
import numpy as np

Rings = list[list[dict]]
FULL_AREA = 1 - 1e-9


def ring_arrays(rings: Rings, width: float = 1, height: float = 1) -> list[np.ndarray]:
    return [np.array([(point["x"] * width, point["y"] * height) for point in ring]) for ring in rings]


def signed_area(ring: np.ndarray) -> float:
    x, y = ring[:, 0], ring[:, 1]
    return float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y) / 2)


def contains(ring: np.ndarray, points: np.ndarray) -> bool:
    """Indica si la mayoría de `points` queda dentro de `ring`; tolera contornos que se tocan."""
    if (points.max(axis=0) < ring.min(axis=0)).any() or (points.min(axis=0) > ring.max(axis=0)).any():
        return False
    start, end = ring, np.roll(ring, -1, axis=0)
    x, y = points[:, :1], points[:, 1:]
    crosses = (start[:, 1] > y) != (end[:, 1] > y)
    rise = np.where(end[:, 1] == start[:, 1], 1, end[:, 1] - start[:, 1])
    at = start[:, 0] + (y - start[:, 1]) * (end[:, 0] - start[:, 0]) / rise
    inside = np.sum(crosses & (x < at), axis=1) % 2 == 1
    return int(inside.sum()) * 2 > len(points)


def components(rings: list[np.ndarray]) -> list[tuple[np.ndarray, list[np.ndarray]]]:
    """Agrupa los contornos en partes (exterior, huecos), con los huecos en sentido opuesto al exterior."""
    areas = [abs(signed_area(ring)) for ring in rings]
    order = sorted(range(len(rings)), key=lambda index: -areas[index])
    parents: dict[int, list[int]] = {}
    parts: dict[int, tuple[np.ndarray, list[np.ndarray]]] = {}
    for position, index in enumerate(order):
        ring = rings[index]
        middles = (ring + np.roll(ring, -1, axis=0)) / 2
        samples = middles[:: max(1, len(middles) // 9)]
        # De mayor a menor: el último que lo contiene es su padre directo.
        parents[index] = [other for other in order[:position] if contains(rings[other], samples)]
        outer = len(parents[index]) % 2 == 0
        oriented = ring if (signed_area(ring) > 0) == outer else ring[::-1]
        if outer:
            parts[index] = (oriented, [])
        else:
            parent = next((other for other in reversed(parents[index]) if other in parts), None)
            if parent is not None:
                parts[parent][1].append(oriented)
    return list(parts.values())


def splice(base: np.ndarray, ring: np.ndarray) -> np.ndarray:
    """Une `ring` a `base` con un puente de ida y vuelta entre sus vértices más próximos; el puente no tiene área."""
    best = (np.inf, 0, 0)
    for start in range(0, len(ring), 256):
        distances = ((base[:, None, :] - ring[None, start : start + 256, :]) ** 2).sum(axis=2)
        flat = int(distances.argmin())
        row, column = divmod(flat, distances.shape[1])
        if distances[row, column] < best[0]:
            best = (distances[row, column], row, start + column)
    _, at, to = best
    return np.concatenate([base[: at + 1], ring[to:], ring[: to + 1], base[at:]])


def mask_polygons(rings: Rings, width: float = 1, height: float = 1) -> list[np.ndarray]:
    """Un polígono por parte, con los huecos unidos por un puente: COCO y YOLO no representan huecos en sus polígonos."""
    polygons = []
    for outer, holes in components(ring_arrays(rings, width, height)):
        for hole in holes:
            outer = splice(outer, hole)
        polygons.append(outer)
    return polygons


def single_polygon(rings: Rings) -> np.ndarray:
    """Toda la máscara como un único polígono, porque YOLO admite uno por objeto."""
    polygon, *others = mask_polygons(rings)
    for other in others:
        polygon = splice(polygon, other)
    return polygon


def mask_area(rings: Rings, width: float, height: float) -> float:
    return sum(abs(signed_area(outer)) - sum(abs(signed_area(hole)) for hole in holes) for outer, holes in components(ring_arrays(rings, width, height)))


def oriented_box(rings: Rings, width: int, height: int) -> np.ndarray:
    """Las 4 esquinas normalizadas del rectángulo girado de menor área que contiene la forma.

    Se ajusta en píxeles: en coordenadas normalizadas los ángulos se deforman si la imagen no es cuadrada. Las esquinas
    que salen de la imagen se llevan a su borde, porque YOLO espera valores entre 0 y 1.
    """
    points = np.concatenate(ring_arrays(rings, width, height)).astype(np.float32)
    return np.clip(cv2.boxPoints(cv2.minAreaRect(points)) / (width, height), 0, 1)


def rasterize(rings: Rings, width: int, height: int) -> np.ndarray:
    """Matriz booleana (alto, ancho) con los píxeles cuyo centro cae dentro de la máscara."""
    arrays = ring_arrays(rings, width, height)
    start = np.concatenate(arrays)
    end = np.concatenate([np.roll(ring, -1, axis=0) for ring in arrays])
    first = np.clip(np.ceil(np.minimum(start[:, 1], end[:, 1]) - 0.5), 0, height).astype(int)
    last = np.clip(np.ceil(np.maximum(start[:, 1], end[:, 1]) - 0.5), 0, height).astype(int)
    counts = last - first
    edges = np.repeat(np.arange(len(start)), counts)
    rows = np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts) + first[edges]
    slope = (end[edges, 0] - start[edges, 0]) / (end[edges, 1] - start[edges, 1])
    x = start[edges, 0] + (rows + 0.5 - start[edges, 1]) * slope
    columns = np.clip(np.ceil(x - 0.5), 0, width).astype(int)
    # Cada cruce invierte el estado del resto de su fila; el desbordamiento de uint8 conserva la paridad.
    toggles = np.zeros((height, width + 1), dtype=np.uint8)
    np.add.at(toggles, (rows, columns), 1)
    return np.bitwise_xor.accumulate(toggles[:, :width] & 1, axis=1).astype(bool)


def clip_ring(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Recorta un contorno al cuadrado [0, 1] (Sutherland-Hodgman); los bordes degenerados se anulan con el relleno par-impar."""
    for axis, limit, sign in ((0, 0, 1), (0, 1, -1), (1, 0, 1), (1, 1, -1)):
        output = []
        for index, current in enumerate(ring):
            previous = ring[index - 1]
            current_in = (current[axis] - limit) * sign >= 0
            previous_in = (previous[axis] - limit) * sign >= 0
            if current_in != previous_in:
                ratio = (limit - previous[axis]) / (current[axis] - previous[axis])
                crossing = [previous[0] + ratio * (current[0] - previous[0]), previous[1] + ratio * (current[1] - previous[1])]
                crossing[axis] = limit
                output.append(tuple(crossing))
            if current_in:
                output.append(current)
        ring = output
    return [(min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)) for x, y in ring]


def clip_rings(rings: list[list[tuple[float, float]]]) -> Rings:
    """Recorta los contornos de una forma a la imagen y descarta los que quedan fuera o sin área."""
    output, covering = [], []
    for ring in rings:
        points = clip_ring(ring)
        clipped = [{"x": x, "y": y} for index, (x, y) in enumerate(points) if (x, y) != points[index - 1]]
        if len(clipped) < 3:
            continue
        area = abs(signed_area(ring_arrays([clipped])[0]))
        if area >= FULL_AREA:
            covering.append(clipped)
        elif area > 1e-12:
            output.append(clipped)
    # Relleno par-impar: dos contornos que cubren toda la imagen (parte y hueco) se anulan.
    return output + covering[: len(covering) % 2]
