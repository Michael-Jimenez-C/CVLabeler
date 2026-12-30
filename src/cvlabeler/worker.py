"""Punto de entrada del worker como servicio independiente: python -m cvlabeler.worker

Con WORKER_CONCURRENCY > 1 este proceso solo supervisa: lanza un proceso hijo por slot
(`python -m cvlabeler.worker <slot>`), reinicia el que termine y los detiene a todos al recibir una señal.
"""

import logging
import os
import signal
import subprocess
import sys
import threading

from cvlabeler.config import WORKER_CONCURRENCY

logger = logging.getLogger("cvlabeler.worker")

SIGNALS = {signal.SIGINT, signal.SIGTERM}
CHECK_SECONDS = 5


def run_slot(slot: int, slots: int, parent: int | None = None) -> None:
    # Importar tarda varios segundos y aún no hay nada reclamado: mientras tanto SIGTERM termina el proceso sin más.
    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})
    from cvlabeler.application.worker import run_worker

    # Las señales se atienden con sigtimedwait en el hilo principal: llamar a Event.set() desde un
    # manejador de señales puede bloquearse si interrumpe al hilo dentro del lock del evento.
    signal.pthread_sigmask(signal.SIG_BLOCK, SIGNALS)
    stop = threading.Event()
    worker = threading.Thread(target=run_worker, args=(stop, slot, slots), name=f"worker-{slot}")
    worker.start()
    # Si el supervisor muere sin avisar, el hijo cambia de padre y también se detiene.
    while signal.sigtimedwait(SIGNALS, CHECK_SECONDS) is None and parent in (None, os.getppid()):
        pass
    stop.set()
    worker.join()


def supervise(slots: int) -> None:
    def start(slot: int) -> subprocess.Popen:
        return subprocess.Popen([sys.executable, "-m", "cvlabeler.worker", str(slot), str(os.getpid())])

    signal.pthread_sigmask(signal.SIG_BLOCK, SIGNALS)
    children = [start(slot) for slot in range(slots)]
    while signal.sigtimedwait(SIGNALS, CHECK_SECONDS) is None:
        for slot, child in enumerate(children):
            if child.poll() is not None:
                logger.error("El proceso del slot %s terminó con código %s; se reinicia", slot + 1, child.returncode)
                children[slot] = start(slot)
    for child in children:
        child.terminate()
    for child in children:
        child.wait()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(process)d %(name)s: %(message)s")
    if len(sys.argv) > 1:
        run_slot(int(sys.argv[1]), WORKER_CONCURRENCY, int(sys.argv[2]))
    elif WORKER_CONCURRENCY == 1:
        run_slot(0, 1)
    else:
        supervise(WORKER_CONCURRENCY)


if __name__ == "__main__":
    main()
