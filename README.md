# CVLabeler

Herramienta open source de etiquetado de imágenes con bounding boxes. Incluye autenticación, proyectos, jobs, carga de imágenes a almacenamiento S3 y un editor SVG con coordenadas normalizadas.

## Arranque con Podman

```bash
podman compose up --build
```

Abre `http://localhost:8000`.

- Usuario demo: `demo@cvlabeler.local`
- Contraseña: `demo1234`
- Consola SILO: `http://localhost:9001` (`cvlabeler` / `cvlabeler-secret`)

La aplicación usa PostgreSQL y SILO en este modo. Los datos quedan en volúmenes de Podman. Cambia las credenciales y `SESSION_SECRET` antes de exponer el servicio.

## Desarrollo local

Requiere Python 3.12, Node.js y un servicio S3 compatible para cargar imágenes.

```bash
uv sync
uv run uvicorn main:app --app-dir src --reload
```

En otra terminal:

```bash
cd frontend
npm install
npm run dev
```

Vite queda en `http://localhost:5173` y redirige `/api` a FastAPI. Sin configuración se usa SQLite y SILO en `localhost:9000`.

Para compilar y servir todo desde FastAPI:

```bash
cd frontend && npm run build && cd ..
uv run uvicorn main:app --app-dir src
```

## Configuración

| Variable | Valor local |
| --- | --- |
| `DATABASE_URL` | `sqlite:///./cvlabeler.db` |
| `SESSION_SECRET` | secreto de desarrollo |
| `SECURE_COOKIES` | `false` |
| `AUTO_SEED` | `true` |
| `S3_ENDPOINT_URL` | `http://localhost:9000` |
| `S3_ACCESS_KEY` | `cvlabeler` |
| `S3_SECRET_KEY` | `cvlabeler-secret` |
| `S3_BUCKET` | `cvlabeler` |

Usa `AUTO_SEED=false` para omitir el usuario y proyecto demo. Para PostgreSQL, usa una URL como `postgresql+psycopg://usuario:clave@host:5432/cvlabeler`.

## Estructura

- `src/cvlabeler/domain.py`: estados y tipos documentados.
- `src/cvlabeler/application/`: inicialización y operaciones de negocio.
- `src/cvlabeler/infrastructure/`: SQLAlchemy y almacenamiento S3.
- `src/cvlabeler/presentation/`: API HTTP y contratos de datos.
- `frontend/src/`: aplicación React compilada con Vite.
- `compose.yaml`: FastAPI, PostgreSQL y SILO.

Las anotaciones se guardan en `task.data` con `x`, `y`, `width` y `height` normalizados entre 0 y 1. El editor permite dibujar, seleccionar, eliminar, cambiar de clase, navegar entre imágenes y guardar con `Ctrl+S`.
