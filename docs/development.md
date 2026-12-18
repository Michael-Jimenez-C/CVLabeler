# Desarrollo, build y verificación

Requisitos: Python 3.12 o superior, `uv`, Node.js/npm y, para el flujo completo, un servicio S3 compatible. El despliegue local documentado usa Podman Compose.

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

Alternativa:

```bash
podman compose up --build
```

`start.sh` reconstruye `app`, lo recrea y espera hasta 30 segundos a que responda.

## Verificación mínima por tipo de cambio

- **Backend**: inicia la aplicación con configuración de prueba y ejercita las rutas afectadas con llamadas HTTP reales, incluyendo autenticación y pertenencia al workspace.
- **Frontend**: ejecuta `cd frontend && npm run build` y prueba el flujo visible afectado en navegador.
- **Editor**: comprueba dibujar, mover, redimensionar, cambiar clase, eliminar, guardar y recargar; valida que las coordenadas sigan normalizadas y dentro de límites.
- **Persistencia**: verifica el cambio tanto en SQLite como en PostgreSQL cuando dependas de tipos, constraints o comportamiento específico del motor.
- **S3**: verifica subida, lectura y borrado cuando modifiques recursos, jobs o almacenamiento.
- **Docker/Compose**: ejecuta el build o arranque correspondiente y comprueba la aplicación integrada.
- **Preetiquetado**: ejercita el método afectado contra un endpoint o proveedor de prueba (un mock HTTP basta para API, Claude vía `base_url` y compatibles con OpenAI) y comprueba estados de la solicitud, anotaciones aplicadas y que no se sobrescriben tasks con trabajo. Las pruebas contra proveedores reales tienen coste: pide permiso antes.

Actualmente no hay una suite de tests automatizados ni scripts `test`/lint configurados en los manifiestos. No afirmes que tales comandos existen o pasaron. Si agregas pruebas, sigue las convenciones del toolchain, documenta el comando en `README.md` y en `docs/development.md`, y ejecútalas antes de entregar.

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
- La base se crea con `create_all` y `ensure_schema_compatibility()` aplica adiciones idempotentes concretas como `tasks.split`; no hay un sistema general de migraciones configurado. Un cambio destructivo o de esquema existente requiere tratar explícitamente compatibilidad y migración, no solo modificar modelos.
