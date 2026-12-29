FROM node:24-alpine AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Vacía: rutas relativas. Con valor, el frontend llama a ese backend (queda fijado en la compilación).
ARG BACK_URL=
RUN BACK_URL="$BACK_URL" npm run build

# Solo los archivos compilados: podman build --target dist --output type=local,dest=frontend/dist .
FROM scratch AS dist
COPY --from=frontend /build/dist/ /

FROM docker.io/library/caddy:2-alpine AS front
COPY frontend/Caddyfile /etc/caddy/Caddyfile
COPY --from=frontend /build/dist/ /srv/

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /usr/local/bin/uv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/src PATH="/app/.venv/bin:$PATH" \
    UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# YOLO_DEVICE=none instala solo la app; cpu instala PyTorch CPU (~200 MB) y cuda el PyTorch con CUDA 12.6.
ARG YOLO_DEVICE=none
RUN case "$YOLO_DEVICE" in \
        none) ;; \
        cpu|cuda) apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/* ;; \
        *) echo "YOLO_DEVICE debe ser none, cpu o cuda" >&2; exit 1 ;; \
    esac
# Las dependencias van antes que src/ para que un cambio de código no las reinstale.
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    if [ "$YOLO_DEVICE" = "none" ]; then set --; else set -- --extra "yolo-$YOLO_DEVICE"; fi \
    && uv sync --locked --no-dev --no-install-project "$@"
COPY src/ ./src/
COPY --from=frontend /build/dist/ ./frontend/dist/
EXPOSE 8000
CMD ["uvicorn", "main:app", "--app-dir", "src", "--host", "0.0.0.0", "--port", "8000"]
