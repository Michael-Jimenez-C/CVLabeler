"""Punto de entrada del worker de preetiquetado como proceso independiente: python -m cvlabeler.worker"""

import logging
import signal
import threading

from cvlabeler.application.worker import run_worker


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    stop = threading.Event()
    # Las señales se atienden con sigwait en el hilo principal: llamar a Event.set() desde un
    # manejador de señales puede bloquearse si interrumpe al hilo dentro del lock del evento.
    signals = {signal.SIGINT, signal.SIGTERM}
    signal.pthread_sigmask(signal.SIG_BLOCK, signals)
    worker = threading.Thread(target=run_worker, args=(stop,), name="prelabel-worker")
    worker.start()
    signal.sigwait(signals)
    stop.set()
    worker.join()


if __name__ == "__main__":
    main()
