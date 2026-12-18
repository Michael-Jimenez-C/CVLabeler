FROM node:24-alpine AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml README.md ./
COPY src/ ./src/
# YOLO_DEVICE=none instala solo la app; cpu instala PyTorch CPU (~200 MB) y cuda el PyTorch de PyPI con CUDA.
ARG YOLO_DEVICE=none
RUN if [ "$YOLO_DEVICE" != "none" ]; then \
        apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*; \
    fi \
    && pip install --no-cache-dir --upgrade pip \
    && case "$YOLO_DEVICE" in \
        cpu) pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
             && pip install --no-cache-dir ".[yolo-cpu]" ;; \
        cuda) pip install --no-cache-dir ".[yolo-cuda]" ;; \
        none) pip install --no-cache-dir . ;; \
        *) echo "YOLO_DEVICE debe ser none, cpu o cuda" >&2; exit 1 ;; \
    esac
COPY --from=frontend /build/dist/ ./frontend/dist/
EXPOSE 8000
CMD ["uvicorn", "main:app", "--app-dir", "src", "--host", "0.0.0.0", "--port", "8000"]
