interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export default function ConfirmModal({ title, message, confirmLabel = "Eliminar", danger = true, busy, onConfirm, onClose }: Props) {
  return <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <section className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
      <h2 id="confirm-title">{title}</h2>
      <p>{message}</p>
      <div className="modal-actions">
        <button className="secondary" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className={danger ? "danger-button" : "primary"} onClick={onConfirm} disabled={busy}>{confirmLabel}</button>
      </div>
    </section>
  </div>;
}
