from asyncio import to_thread
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from cvlabeler.application.service import initialize_database
from cvlabeler.config import FRONTEND_DIST, SECURE_COOKIES, SESSION_SECRET
from cvlabeler.presentation.api import router


@asynccontextmanager
async def lifespan(app: FastAPI):
    await to_thread(initialize_database)
    yield


app = FastAPI(title="CVLabeler", lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    session_cookie="cvlabeler_session",
    https_only=SECURE_COOKIES,
    same_site="lax",
)
app.include_router(router)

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
