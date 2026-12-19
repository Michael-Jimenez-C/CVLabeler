import threading
from asyncio import to_thread
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import DataError
from starlette.middleware.sessions import SessionMiddleware

from cvlabeler.application.service import initialize_database
from cvlabeler.application.worker import run_worker
from cvlabeler.config import EMBEDDED_WORKER, FRONTEND_DIST, SECURE_COOKIES, SESSION_SECRET
from cvlabeler.presentation.api import router


@asynccontextmanager
async def lifespan(app: FastAPI):
    await to_thread(initialize_database)
    stop = threading.Event()
    worker = threading.Thread(target=run_worker, args=(stop,), name="prelabel-worker", daemon=True) if EMBEDDED_WORKER else None
    if worker:
        worker.start()
    yield
    stop.set()
    if worker:
        await to_thread(worker.join, 5)


app = FastAPI(title="CVLabeler", lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    session_cookie="cvlabeler_session",
    https_only=SECURE_COOKIES,
    same_site="lax",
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
