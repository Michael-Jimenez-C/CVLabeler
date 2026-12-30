# Desarrollo, build y verificación

Requisitos: Python 3.12 o superior, `uv`, Node.js/npm, PostgreSQL y, para el flujo completo, un servicio S3 compatible. El despliegue local documentado usa Podman Compose.

## Preparación

```bash
cp .env.example .env
# Completa los placeholders localmente; no confirmes .env.
uv sync
cd frontend
npm ci
cd ..
```

## Desarrollo con recarga

Base de datos y SILO, con PostgreSQL publicado en `127.0.0.1:5432`:

```bash
podman compose -f compose.yaml -f compose.dev.yaml up -d db silo
```

Fuera de Compose, `.env` debe usar `localhost` como host de `DATABASE_URL` y `S3_ENDPOINT_URL`.

Backend, desde la raíz:

```bash
uv run uvicorn main:app --app-dir src --reload
```

Frontend, en otra terminal:

```bash
cd frontend
npm run dev
```

Abre `http://localhost:5173`. El backend queda en `http://localhost:8000` y Vite redirige `/api`.

El worker de preetiquetado (LLM y YOLO) corre en un hilo del backend mientras `EMBEDDED_WORKER=true`. Para ejecutarlo como proceso aparte, pon `EMBEDDED_WORKER=false` y lanza en otra terminal:

```bash
uv run python -m cvlabeler.worker
```

Lanza `WORKER_CONCURRENCY` procesos y necesita Linux (`signal.sigtimedwait`); con `1` trabaja en un solo proceso.

Para habilitar YOLO instala uno de los extras (son excluyentes) y define `YOLO_DEVICE` igual:

```bash
uv sync --extra yolo-cpu    # PyTorch CPU (~200 MB), YOLO_DEVICE=cpu
uv sync --extra yolo-cuda   # PyTorch con CUDA 12.6 (varios GB), YOLO_DEVICE=cuda
```

## Build integrado

```bash
cd frontend
npm run build
cd ..
uv run uvicorn main:app --app-dir src
```

Abre `http://localhost:8000`. `npm run build` ejecuta `tsc -b && vite build`, por lo que también es la comprobación estándar de TypeScript.

## Podman Compose

```bash
./start.sh
```

Despliegue con `compose.yaml`:

```bash
podman compose up -d --build
```

`start.sh` es solo para desarrollo: usa `compose.dev.yaml`, reconstruye `app` y `worker`, los recrea y espera hasta 30 segundos a que responda. Para desplegar por partes está `compose.dist.yaml` (ver `docs/configuration.md`).

La imagen instala las dependencias desde `uv.lock` en una capa anterior a `COPY src/`, así que un cambio de código no las reinstala. El paquete no se instala: se importa desde `/app/src` con `PYTHONPATH`. Si cambias `pyproject.toml`, ejecuta `uv lock`: el build usa `--locked` y falla si el lock no coincide.

## Migraciones de base de datos

Alembic es la única vía para cambiar el esquema; la app ejecuta `upgrade head` al arrancar. Tras modificar un modelo en `infrastructure/database.py`:

```bash
uv run alembic revision --autogenerate --rev-id 0006 -m "descripcion corta"
uv run alembic upgrade head
uv run alembic check      # falla si los modelos y la base no coinciden
```

- Numera las revisiones de forma consecutiva. Si dos ramas crearon el mismo número, renumera la que se integra después (archivo, `revision` y `down_revision`): una base que ya tenga ese número da la migración por aplicada y sus tablas nunca se crean. Revisa siempre el archivo generado: el autogenerado no detecta renombrados (los convierte en borrar y crear) ni migra datos. Las columnas `NOT NULL` nuevas necesitan un valor para las filas existentes.
- No edites una revisión ya publicada; crea otra. Actualiza `database.sql` en el mismo cambio.
- `0001` crea el esquema completo sobre una base vacía; las bases anteriores a Alembic no se adoptan. No admite `downgrade`, porque borraría todos los datos.
- La CLI usa el `DATABASE_URL` de `.env`: comprueba a qué base apunta antes de ejecutarla.

## Verificación mínima por tipo de cambio

- **Backend**: inicia la aplicación con configuración de prueba y ejercita las rutas afectadas con llamadas HTTP reales, incluyendo autenticación y pertenencia al workspace.
- **Frontend**: ejecuta `cd frontend && npm run build` y prueba el flujo visible afectado en navegador.
- **Editor**: comprueba dibujar, mover, redimensionar, cambiar clase, eliminar, guardar y recargar; valida que las coordenadas sigan normalizadas y dentro de límites.
- **Persistencia**: aplica las migraciones sobre una base PostgreSQL vacía y sobre una con el esquema anterior y datos, y comprueba que `uv run alembic check` no detecta diferencias. Usa una base desechable, nunca la de trabajo.
- **S3**: verifica subida, lectura y borrado cuando modifiques recursos, jobs o almacenamiento.
- **Docker/Compose**: ejecuta el build o arranque correspondiente y comprueba la aplicación integrada.
- **Preetiquetado**: ejercita el método afectado contra un endpoint o proveedor de prueba (un mock HTTP basta para API, Claude vía `base_url` y compatibles con OpenAI) y comprueba estados de la solicitud, anotaciones aplicadas y que no se sobrescriben tasks con trabajo. Las pruebas contra proveedores reales tienen coste: pide permiso antes.

Los pocos tests automatizados están en `tests/` y usan `unittest`: `uv run python -m unittest discover tests` (necesita un `.env` válido, pero no conecta con PostgreSQL ni S3). No sustituyen las verificaciones anteriores. Si agregas pruebas, sigue las convenciones del toolchain, documenta el comando en `README.md` y en `docs/development.md`, y ejecútalas antes de entregar.

`tests/test_seguridad.py` reúne las pruebas de regresión de los tres hallazgos más graves de la revisión de seguridad (subida de pesos YOLO con pickle, SSRF por la URL del modelo y conservación de la API key al cambiar de host): `uv run python -m unittest discover tests -p "test_seguridad.py" -v`. Mientras una vulnerabilidad siga presente, su prueba falla con un mensaje que empieza por «VULNERABLE»; al corregirla, pasa. Usan mocks y servidores en `127.0.0.1`, sin servicios reales.

Después de verificar, ejecuta `git status --short` y elimina únicamente artefactos temporales creados por tus propias pruebas que no pertenezcan al entregable. Conserva archivos preexistentes o de origen incierto y menciónalos si afectan el resultado.

## Convenciones de cambio

- Escribe código y nombres técnicos siguiendo los idiomas y estilos ya presentes: Python tipado, SQLAlchemy 2, Pydantic v2, React con hooks y TypeScript estricto.
- Usa imports relativos dentro del frontend y imports absolutos desde `cvlabeler` en backend, como en los módulos actuales.
- Mantén los endpoints como `async def` y ejecuta el trabajo bloqueante (SQLAlchemy, boto3, Pillow, scrypt) con `asyncio.to_thread` usando el patrón `def work(): ...` + `return await to_thread(work)`; los módulos de aplicación e infraestructura permanecen síncronos y las dependencias sync (`get_db`, `current_user`) ya las ejecuta FastAPI en su threadpool.
- Reutiliza `get_db`, `current_user`, `user_workspace`, `user_project`, `user_job`, `user_task`, `user_resource` y `api<T>` en lugar de duplicar sesiones, autorización o clientes HTTP.
- Mantén `noUnusedLocals`, `noUnusedParameters` y demás reglas estrictas de TypeScript.
- No agregues comentarios que repitan lo evidente. Actualiza los que documenten decisiones o comportamiento cuando cambien.
- No edites `uv.lock` ni `package-lock.json` manualmente; se actualizan mediante el gestor correspondiente cuando una dependencia autorizada cambia.
- No ejecutes el backend como `python src/main.py` para validación de producción: ese entrypoint activa recarga. Usa el comando Uvicorn documentado o la imagen.
- Los cambios de esquema se hacen con una revisión de Alembic (ver "Migraciones de base de datos"); no uses `create_all` ni `ALTER TABLE` manuales al arrancar. Un cambio destructivo requiere tratar explícitamente los datos existentes.
