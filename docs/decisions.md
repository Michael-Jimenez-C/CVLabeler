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

## 2026-12-01 — Raw canónico, streaming y caché temporal en S3

Las versiones nuevas no son un archivo comprimido persistido: `raw/annotations.json` y copias server-side de las imágenes forman el snapshot canónico bajo el prefijo de la versión. Raw, COCO y YOLO se derivan de ese documento y se escriben directamente a la respuesta como ZIP `ZIP_STORED` o TAR.GZ, usando `zipfile`/`tarfile` sobre un writer no seekable. No se agregan jobs de exportación ni una dependencia de streaming.

La primera descarga de cada combinación formato/contenedor alimenta a la vez la respuesta y una subida multipart a `cache/{formato}.{zip|tar.gz}` dentro del prefijo de la versión. El objeto completado guarda `expires-at` en su metadata y se reutiliza durante 5 horas; las descargas posteriores hacen `HEAD` y transmiten ese objeto. Una cancelación aborta la subida para no publicar un caché incompleto. Un objeto vencido nunca se sirve y se elimina al detectarlo en otro acceso; no hay una tarea programada para borrarlo en el minuto exacto. Esto evita columnas nuevas, Redis y archivos temporales, pero dos primeras descargas concurrentes pueden generar el mismo export antes de que una complete el caché.

Los campos de creación `export_format`/`compression` quedan solo por compatibilidad de clientes. Las versiones anteriores conservan su archivo, formato y contenedor originales, sin conversiones que exijan materializarlas en disco. Cuándo revisarla: si hace falta liberación física exacta al vencer, deduplicación de generaciones concurrentes, exports reanudables o formatos para clasificación/captioning con semántica YOLO definida.

## 2026-12-17 — Preetiquetado por API: token temporal por solicitud y aplicación no destructiva

Los modelos externos reciben un token aleatorio por solicitud (solo se persiste su hash SHA-256) limitado a las tasks enviadas y a `token_ttl_minutes`, en lugar de credenciales de usuario o URLs prefirmadas de S3: así las imágenes siguen sirviéndose desde la API y el acceso se revoca al completar, fallar o borrar el modelo. La llamada saliente usa `urllib` de la biblioteca estándar para no añadir dependencias y se ejecuta dentro del hilo de la petición; el modo diferido (`status: received` + `results_url`) cubre modelos lentos sin introducir colas ni workers.

Las predicciones se guardan siempre en `predictions` pero solo se copian a `Task.data` en tasks vacías y sin terminar, para no sobrescribir trabajo humano. Cuándo revisarla: si se necesitan lotes de más de 1000 imágenes, reintentos automáticos, sugerencias visibles en el editor sin aplicarlas o restringir las URLs de modelos a una lista permitida.
