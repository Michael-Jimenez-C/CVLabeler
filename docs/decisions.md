# Decisiones registradas

## 2026-11-25 — SQLAlchemy síncrono con `asyncio.to_thread`, no `AsyncSession`

Los endpoints son `async def` y descargan el trabajo bloqueante con `asyncio.to_thread`, pero el engine de SQLAlchemy se mantiene síncrono. Motivos:

- `AsyncSession` exigiría drivers nuevos (`asyncpg` para PostgreSQL, `aiosqlite` para desarrollo local), y el lazy loading deja de funcionar en contexto async: habría que reescribir `service.py`, los helpers `user_*` y los `*_dict` con eager loading explícito.
- Las consultas del proyecto son ligeras y el cuello de botella real con carga (Pillow, boto3, scrypt, exports) sigue siendo código bloqueante que necesita hilos de todos modos; el patrón híbrido no desaparece.
- SQLite serializa las escrituras de todos modos, así que la ganancia de concurrencia sería mínima en desarrollo.

Cuándo revisarla: si en despliegue con PostgreSQL y alta concurrencia un profiler muestra el threadpool saturado por esperas de base de datos (no por exports ni S3), migrar a `create_async_engine` + `AsyncSession`. Los endpoints ya son `async def`; el cambio queda acotado al interior de cada `work()`.

## 2026-11-25 — Se eliminará el soporte de SQLite (pendiente de ejecutar)

Decisión: borrar cualquier referencia a SQLite; PostgreSQL pasa a ser la única base soportada, tanto autoalojada como desplegada, por ser la mejor opción en ambos escenarios (concurrencia de escritura, tipos, paridad entre desarrollo y producción). SQLite no aporta valor real frente a Postgres.

Al ejecutarla hay que tocar como mínimo: el default de `DATABASE_URL` y `connect_args` en `config.py`/`database.py`, `.env.example`, `README.md`, `database.sql`, `docs/configuration.md`, `docs/development.md` (incluida la guía de verificación "Persistencia") y la descripción del estado en `AGENTS.md`. Mientras esta entrada exista sin ejecutar, el código aún acepta SQLite y la documentación describe ese estado.

## 2026-11-26 — Documentación detallada en `docs/`, `AGENTS.md` como índice

`AGENTS.md` se reduce a reglas operativas e índice; el detalle de arquitectura, modelo de datos, API, frontend, configuración, desarrollo y decisiones vive en `docs/`. Los agentes consultan el archivo relevante según la tarea en lugar de cargar toda la documentación en cada sesión. Las actualizaciones documentales se hacen en el archivo de `docs/` correspondiente y solo se toca `AGENTS.md` cuando cambian las reglas operativas o el índice.

## 2026-12-01 — Raw canónico como objetos S3 y exports ZIP en streaming

Las versiones nuevas no son un archivo comprimido persistido: `raw/annotations.json` y copias server-side de las imágenes forman el snapshot canónico bajo el prefijo de la versión. Raw, COCO y YOLO se derivan de ese documento en cada descarga y se escriben directamente a la respuesta como ZIP `ZIP_STORED`, usando `zipfile` sobre un writer no seekable. No se agregan jobs de exportación, caché ni una dependencia de streaming: el mismo endpoint de descarga ya autenticado cubre la generación bajo demanda sin cargar todas las imágenes ni el archivo final en memoria.

Se elimina la elección ZIP/TAR.GZ para versiones nuevas; los campos de creación quedan solo por compatibilidad de clientes. Las versiones anteriores conservan su archivo y formato original, sin conversiones que exijan materializarlas en disco. Cuándo revisarla: si se necesita otro contenedor, exports reanudables o formatos para clasificación/captioning con semántica YOLO definida.
