import type { Point } from "./types";

/**
 * Las máscaras se guardan como contornos cerrados normalizados con relleno par-impar (un contorno dentro de otro
 * es un hueco). Para pintar o borrar se rasterizan sobre una rejilla con la proporción de la imagen, se aplica el
 * trazo y se vuelven a extraer los contornos.
 */
export interface Grid { width: number; height: number }
export interface Bounds { left: number; top: number; right: number; bottom: number }
type Region = (context: CanvasRenderingContext2D, grid: Grid) => void;

const MIN_GRID = 1024;
const MAX_GRID = 2048;
const TOLERANCE = 0.6; // píxeles de la rejilla: elimina la escalera de los bordes sin mover el contorno
const MIN_RING_AREA = 6; // px²; descarta motas del suavizado del lienzo
const MAX_RINGS = 500;
const MAX_POINTS = 20_000;

export function gridFor(width: number, height: number): Grid {
  const longest = Math.max(width, height);
  const scale = Math.min(MAX_GRID, Math.max(MIN_GRID, longest)) / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const ringsBounds = (rings: Point[][]): Bounds => {
  const bounds = { left: 1, top: 1, right: 0, bottom: 0 };
  for (const ring of rings) for (const { x, y } of ring) {
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.right = Math.max(bounds.right, x);
    bounds.bottom = Math.max(bounds.bottom, y);
  }
  return bounds;
};

const paths = new WeakMap<Point[][], string>();
export function ringsPath(rings: Point[][]): string {
  let path = paths.get(rings);
  if (path === undefined) {
    path = rings.map((ring) => `M${ring.map((point) => `${point.x} ${point.y}`).join("L")}Z`).join("");
    paths.set(rings, path);
  }
  return path;
}

export function ringsContain(rings: Point[][], { x, y }: Point): boolean {
  let inside = false;
  for (const ring of rings) for (let index = 0, before = ring.length - 1; index < ring.length; before = index++) {
    const a = ring[index];
    const b = ring[before];
    if (a.y > y !== b.y > y && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

export const ringsRegion = (rings: Point[][]): Region => (context, grid) => {
  context.beginPath();
  for (const ring of rings) {
    ring.forEach((point, index) => index ? context.lineTo(point.x * grid.width, point.y * grid.height) : context.moveTo(point.x * grid.width, point.y * grid.height));
    context.closePath();
  }
  context.fill("evenodd");
};

/** Trazo de pincel redondo; `radius` es una fracción del ancho de la imagen. */
export const strokeRegion = (points: Point[], radius: number): Region => (context, grid) => {
  context.lineCap = context.lineJoin = "round";
  context.lineWidth = radius * 2 * grid.width;
  context.beginPath();
  context.moveTo(points[0].x * grid.width, points[0].y * grid.height);
  // Un clic sin arrastrar también deja un punto redondo.
  for (const point of points.length > 1 ? points.slice(1) : points) context.lineTo(point.x * grid.width, point.y * grid.height);
  context.stroke();
};

/** Sigue los bordes entre píxeles dejando siempre el interior a la derecha; devuelve exteriores y huecos. */
function trace(filled: (x: number, y: number) => boolean, { width, height }: Grid): Point[][] {
  const visited = new Uint8Array(width * height);
  const rings: Point[][] = [];
  // Píxeles delante a la izquierda y a la derecha de un vértice, por dirección: este, sur, oeste, norte.
  const left = [[0, -1], [0, 0], [-1, 0], [-1, -1]];
  const right = [[0, 0], [-1, 0], [-1, -1], [0, -1]];
  const step = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  for (let startY = 0; startY < height; startY++) for (let startX = 0; startX < width; startX++) {
    if (visited[startY * width + startX] || !filled(startX, startY) || filled(startX, startY - 1)) continue;
    const ring: Point[] = [];
    let x = startX;
    let y = startY;
    let direction = 0;
    do {
      if (direction === 0) visited[y * width + x] = 1;
      x += step[direction][0];
      y += step[direction][1];
      // El punto medio de cada borde, y no su esquina, evita que las curvas queden onduladas al simplificar.
      ring.push({ x: x - step[direction][0] / 2, y: y - step[direction][1] / 2 });
      direction = !filled(x + right[direction][0], y + right[direction][1]) ? (direction + 1) % 4
        : filled(x + left[direction][0], y + left[direction][1]) ? (direction + 3) % 4 : direction;
    } while (x !== startX || y !== startY || direction !== 0);
    rings.push(ring);
  }
  return rings;
}

const ringArea = (ring: Point[]) => Math.abs(ring.reduce((sum, point, index) => {
  const next = ring[(index + 1) % ring.length];
  return sum + point.x * next.y - next.x * point.y;
}, 0)) / 2;

/** Douglas-Peucker sobre un contorno cerrado, partido por su vértice más lejano al primero. */
function simplify(ring: Point[], tolerance: number): Point[] {
  let far = 0;
  let distance = 0;
  ring.forEach((point, index) => {
    const current = Math.hypot(point.x - ring[0].x, point.y - ring[0].y);
    if (current > distance) { distance = current; far = index; }
  });
  const closed = [...ring, ring[0]];
  const keep = new Uint8Array(closed.length);
  keep[0] = keep[far] = 1;
  const pending: [number, number][] = [[0, far], [far, closed.length - 1]];
  while (pending.length) {
    const [from, to] = pending.pop()!;
    const a = closed[from];
    const b = closed[to];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let index = -1;
    let worst = tolerance;
    for (let current = from + 1; current < to; current++) {
      const point = closed[current];
      const offset = length ? Math.abs((b.x - a.x) * (a.y - point.y) - (a.x - point.x) * (b.y - a.y)) / length : Math.hypot(point.x - a.x, point.y - a.y);
      if (offset > worst) { worst = offset; index = current; }
    }
    if (index >= 0) {
      keep[index] = 1;
      pending.push([from, index], [index, to]);
    }
  }
  return ring.filter((_, index) => keep[index]);
}

let scratch: CanvasRenderingContext2D | undefined;

/** Une las regiones de `base` y les suma o resta `region`; devuelve los contornos resultantes, vacíos si no queda nada. */
export function combine(base: Region[], region: Region, erase: boolean, grid: Grid): Point[][] {
  scratch ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  // Cambiar el tamaño también limpia el lienzo y restablece su estado.
  scratch.canvas.width = grid.width;
  scratch.canvas.height = grid.height;
  for (const paint of base) paint(scratch, grid);
  scratch.globalCompositeOperation = erase ? "destination-out" : "source-over";
  region(scratch, grid);
  const { data } = scratch.getImageData(0, 0, grid.width, grid.height);
  const filled = (x: number, y: number) => x >= 0 && y >= 0 && x < grid.width && y < grid.height && data[(y * grid.width + x) * 4 + 3] > 127;
  const traced = trace(filled, grid)
    .map((ring) => ({ ring, area: ringArea(ring) }))
    .filter(({ area }) => area >= MIN_RING_AREA)
    .sort((a, b) => b.area - a.area)
    .slice(0, MAX_RINGS);
  let tolerance = TOLERANCE;
  let rings: Point[][];
  do {
    rings = traced.map(({ ring }) => simplify(ring, tolerance)).filter((ring) => ring.length >= 3);
    tolerance *= 2;
  } while (rings.reduce((total, ring) => total + ring.length, 0) > MAX_POINTS);
  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  return rings.map((ring) => ring.map((point) => ({ x: round(point.x / grid.width), y: round(point.y / grid.height) })));
}
