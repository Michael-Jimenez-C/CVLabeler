import threading
import time
from asyncio import to_thread
from contextlib import asynccontextmanager

import uvicorn
from cvlabeler.application.service import initialize_database
from cvlabeler.application.worker import run_worker
from cvlabeler.config import EMBEDDED_WORKER, FRONTEND_DIST, FRONTEND_ORIGINS, SECURE_COOKIES, SESSION_SECRET, WORKER_CONCURRENCY
from cvlabeler.presentation.api import router
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import DataError
from starlette.middleware.sessions import SessionMiddleware


@asynccontextmanager
async def lifespan(app: FastAPI):
    await to_thread(initialize_database)
    stop = threading.Event()
    slots = WORKER_CONCURRENCY if EMBEDDED_WORKER else 0
    workers = [threading.Thread(target=run_worker, args=(stop, slot, slots), name=f"worker-{slot}", daemon=True) for slot in range(slots)]
    for worker in workers:
        worker.start()
    yield
    stop.set()
    deadline = time.monotonic() + 5
    for worker in workers:
        await to_thread(worker.join, max(0, deadline - time.monotonic()))


app = FastAPI(title="CVLabeler", lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    session_cookie="cvlabeler_session",
    https_only=SECURE_COOKIES,
    same_site="lax",
)
if FRONTEND_ORIGINS:  # frontend compilado con BACK_URL y servido desde otro origen
    app.add_middleware(
        CORSMiddleware,
        allow_origins=FRONTEND_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type"],
    )
app.include_router(router)


@app.exception_handler(DataError)
async def invalid_data(request, error):
    """Valores que PostgreSQL no puede almacenar, como enteros fuera de rango o texto con caracteres nulos."""
    return JSONResponse(status_code=422, content={"detail": "Hay valores no válidos en la solicitud"})


if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")


@app.get("/{path:path}", include_in_schema=False)
def frontend(path: str):
    if path.startswith("api/"):
        raise HTTPException(status_code=404)
    index = FRONTEND_DIST / "index.html"
    if not index.exists():
        raise HTTPException(status_code=503, detail="Compila el frontend con npm run build")
    return FileResponse(index)


def main():
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)


if __name__ == "__main__":
    main()
