import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { KeypointAnnotation, LabelClass, Point } from "../types";
import { keypointColor } from "../types";

interface Props {
  /** Documento del editor: mide lo mismo que la imagen visible. */
  target: RefObject<HTMLDivElement | null>;
  annotation: KeypointAnnotation;
  label?: LabelClass;
  /** Índice del punto que se arrastra; sin él, se está colocando el siguiente. */
  dragged?: number;
}

const SIZE = 220;
const MAGNIFICATION = 4; // respecto a como se ve la imagen en pantalla

/** Lupa del punto que se coloca o arrastra, en el lateral del editor contrario al puntero. */
export default function KeypointMagnifier({ target, annotation, label, dragged }: Props) {
  const lens = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<Point>();
  const [side, setSide] = useState<"left" | "right">("right");

  // El puntero se sigue aquí y no en el editor, para no renderizarlo entero con cada movimiento.
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const move = (event: globalThis.PointerEvent) => {
      const bounds = element.getBoundingClientRect();
      setCursor({ x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height });
      const stage = element.closest(".annotation-stage")?.getBoundingClientRect();
      if (!stage) return;
      const position = (event.clientX - stage.left) / stage.width;
      // La franja central no cambia el lado: así la lupa no salta al trabajar cerca del medio.
      if (position < 0.45) setSide("right");
      else if (position > 0.55) setSide("left");
    };
    const leave = () => setCursor(undefined);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerdown", move, true);
    element.addEventListener("pointerleave", leave);
    return () => {
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerdown", move, true);
      element.removeEventListener("pointerleave", leave);
    };
  }, [target]);

  const index = dragged ?? annotation.keypoints.length;
  // Al arrastrar, el punto se detiene en el borde de la caja aunque el puntero siga.
  const center = dragged === undefined ? cursor : annotation.keypoints[dragged];

  useEffect(() => {
    const canvas = lens.current;
    const context = canvas?.getContext("2d");
    const image = target.current?.querySelector("img");
    if (!canvas || !context || !image || !center) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = canvas.height = SIZE * ratio;
    const bounds = image.getBoundingClientRect();
    const width = bounds.width * MAGNIFICATION;
    const height = bounds.height * MAGNIFICATION;
    const left = SIZE / 2 - center.x * width;
    const top = SIZE / 2 - center.y * height;
    context.scale(ratio, ratio);
    if (image.complete && image.naturalWidth) context.drawImage(image, left, top, width, height);
    context.strokeStyle = label?.color || "#a78bfa";
    context.lineWidth = 2;
    context.strokeRect(left + annotation.x * width, top + annotation.y * height, annotation.width * width, annotation.height * height);
    annotation.keypoints.forEach((point, position) => {
      if (position === dragged) return;
      context.beginPath();
      context.arc(left + point.x * width, top + point.y * height, 5, 0, Math.PI * 2);
      context.fillStyle = keypointColor(label, position);
      context.fill();
      context.strokeStyle = "#f5f7fa";
      context.stroke();
    });
    // Mira con el centro libre, para ver el píxel exacto; el borde oscuro la distingue sobre cualquier fondo.
    context.beginPath();
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      context.moveTo(SIZE / 2 + x * 6, SIZE / 2 + y * 6);
      context.lineTo(SIZE / 2 + x * 26, SIZE / 2 + y * 26);
    }
    for (const [color, lineWidth] of [["#000a", 4], [keypointColor(label, index), 2]] as const) {
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.stroke();
    }
  });

  if (!center) return null;
  return <div className={`keypoint-magnifier ${side}`} aria-hidden="true">
    <canvas ref={lens} />
    <span><i className="keypoint-swatch" style={{ background: keypointColor(label, index) }} />{label?.keypoints?.[index] || `Punto ${index + 1}`}</span>
  </div>;
}
