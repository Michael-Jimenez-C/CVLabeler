export default function OmittedNote({ count }: { count: number }) {
  return <div className="distribution-note board-error" role="status">{count.toLocaleString()} {count === 1 ? "imagen se omitió porque ya estaba" : "imágenes se omitieron porque ya estaban"} en el proyecto. Su trabajo anterior no cambió.</div>;
}
