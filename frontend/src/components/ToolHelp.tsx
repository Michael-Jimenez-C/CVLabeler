import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";

export type ToolId = "select" | "draw" | "polygon" | "keypoints" | "brush" | "eraser" | "assist";
interface Help { name: string; shortcut: string; summary: string; gestures: [string, string][] }

/** Única fuente de la ayuda de cada herramienta: la usan la tarjeta de la barra y el panel «?». */
function helpFor(tool: ToolId, semantic: boolean): Help {
  switch (tool) {
    case "select": return {
      name: "Seleccionar", shortcut: "V", summary: semantic ? "Elige regiones para cambiarles la clase o borrarlas." : "Elige objetos para moverlos, ajustarlos, cambiarles la clase o borrarlos.",
      gestures: [["Clic", "Selecciona"], ["Arrastrar en vacío", "Selecciona varios con un recuadro"], ["Shift + clic", "Suma o quita de la selección"], ["Mantener Ctrl", "Selecciona sin cambiar de herramienta"], ["Supr", "Elimina la selección"]],
    };
    case "draw": return { name: "Caja", shortcut: "B", summary: "Dibuja un rectángulo alrededor del objeto.", gestures: [["Arrastrar", "Dibuja la caja"]] };
    case "polygon": return {
      name: "Polígono", shortcut: "P", summary: "Traza el contorno del objeto punto a punto.",
      gestures: [["Clic", "Agrega un vértice"], ["Clic en el primero", "Cierra el polígono"], ["Retroceso", "Quita el último vértice"], ["Escape", "Cancela el polígono"]],
    };
    case "keypoints": return {
      name: "Keypoints", shortcut: "K", summary: "Coloca los puntos de la clase, en orden, dentro de su caja.",
      gestures: [["Clic en la caja", "Coloca el siguiente punto"], ["Arrastrar un punto", "Corrige su posición"]],
    };
    case "brush": return {
      name: "Pincel", shortcut: "M", summary: semantic ? "Pinta el área de la clase activa." : "Pinta el área del objeto. Con uno seleccionado, lo continúa.",
      gestures: [["Arrastrar", "Pinta"], ["+ / -", "Cambia el grosor"], ...(semantic ? [] : [["Escape", "Empieza otro objeto"] as [string, string]])],
    };
    case "eraser": return {
      name: "Borrador", shortcut: "E", summary: semantic ? "Borra el área pintada de cualquier clase." : "Recorta la máscara seleccionada o la que esté debajo.",
      gestures: [["Arrastrar", "Borra"], ["+ / -", "Cambia el grosor"]],
    };
    case "assist": return {
      name: "Etiquetado asistido", shortcut: "A", summary: "Marca puntos y el modelo propone la forma del objeto un segundo después del último clic.",
      gestures: [["Clic", "Incluye esa zona (punto verde)"], ["Clic derecho", "Excluye esa zona (punto rojo)"], ["Shift + clic", "También excluye"], ["Escape", "Empieza otro objeto"], ["Ctrl + Z", "Deshace el último resultado"]],
    };
  }
}

function HelpCard({ help }: { help: Help }) {
  return <><strong>{help.name} <kbd>{help.shortcut}</kbd></strong><p>{help.summary}</p><dl>{help.gestures.map(([gesture, action]) => <div key={gesture}><dt>{gesture}</dt><dd>{action}</dd></div>)}</dl></>;
}

/** Barra de herramientas: muestra la ayuda del botón con `data-tool` que tenga el puntero o el foco del teclado. */
export function ToolRail({ semantic, children }: { semantic: boolean; children: ReactNode }) {
  const [tip, setTip] = useState<{ tool: ToolId; right: number; top?: number; bottom?: number }>();
  const show = (target: EventTarget, keyboard = false) => {
    const button = (target as Element).closest<HTMLElement>("[data-tool]");
    if (!button || (keyboard && !button.matches(":focus-visible"))) { setTip(undefined); return; }
    const bounds = button.getBoundingClientRect();
    // La barra tiene scroll y recortaría la tarjeta: se coloca respecto a la ventana.
    const vertical = bounds.top < window.innerHeight / 2 ? { top: bounds.top } : { bottom: window.innerHeight - bounds.bottom };
    setTip({ tool: button.dataset.tool as ToolId, right: window.innerWidth - bounds.left + 10, ...vertical });
  };
  const hide = () => setTip(undefined);
  return <>
    <aside className="tool-rail" onPointerOver={(event) => { if (event.pointerType !== "touch") show(event.target); }} onPointerLeave={hide} onClick={hide} onScroll={hide} onFocus={(event) => show(event.target, true)} onBlur={hide}>{children}</aside>
    {tip && <div key={tip.tool} className="tool-help tool-tip" role="tooltip" style={{ right: tip.right, top: tip.top, bottom: tip.bottom }}><HelpCard help={helpFor(tip.tool, semantic)} /></div>}
  </>;
}

export function ToolHelpModal({ tools, semantic, onClose }: { tools: ToolId[]; semantic: boolean; onClose: () => void }) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal tool-help-modal" role="dialog" aria-modal="true" aria-labelledby="tool-help-title">
      <button className="modal-close icon-button" aria-label="Cerrar" autoFocus onClick={onClose}><X size={18} /></button>
      <span className="eyebrow">AYUDA</span><h2 id="tool-help-title">Herramientas</h2>
      <div className="tool-help-grid">{tools.map((tool) => <article key={tool} className="tool-help"><HelpCard help={helpFor(tool, semantic)} /></article>)}</div>
    </section>
  </div>;
}
