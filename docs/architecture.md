# Arquitectura y estructura del repositorio

## Distribución del repositorio

```text
cvlabeler/
├── src/
│   ├── main.py                         # Aplicación FastAPI, lifespan, sesiones y SPA
│   └── cvlabeler/
│       ├── config.py                   # Configuración tipada y variables de entorno
│       ├── domain.py                   # Enums y catálogos de nombres del dominio
│       ├── security.py                 # Hash y verificación de contraseñas con scrypt
│       ├── worker.py                   # Entrada `python -m cvlabeler.worker`: supervisor y un proceso por slot
│       ├── application/
│       │   ├── service.py              # Inicialización, seed y operaciones de negocio
│       │   ├── assisted.py             # Etiquetado asistido: SAM en un proceso hijo de la app
│       │   ├── claims.py               # Reclamo, latido y avance de los trabajos repetibles del worker
│       │   ├── cleanup.py              # Borrado de objetos S3 en el worker, con registro en pending_deletions
│       │   ├── health.py               # Salud del dataset y medición de imágenes sin dimensiones o hash
│       │   ├── exporters.py            # Raw canónico, exports ZIP/TAR.GZ en streaming, caché y augmentations
│       │   ├── preprocessing.py        # Preprocesado de versiones: clases, tiling y resize
│       │   ├── keypoints.py            # Parejas izquierda/derecha de las plantillas de keypoints
│       │   ├── videos.py               # Comprobación, dimensiones y miniatura de los videos subidos
│       │   ├── label_import.py         # Alta de imágenes ya etiquetadas enviadas por «Subir datos» o clientes externos
│       │   ├── operations.py           # Fusiones de proyectos y copias de etiquetas en el worker
│       │   ├── prelabeling.py          # Modelos de preetiquetado: configuración por método, solicitudes, método API y resultados
│       │   ├── llm_prelabel.py         # Estrategias LLM (cajas y captions) con presets Claude y compatible con OpenAI
│       │   ├── masks.py                # Geometría de máscaras: huecos, área, rasterizado y recorte
│       │   ├── yolo_prelabel.py        # Inferencia con pesos YOLO (.pt) de Ultralytics
│       │   ├── importers.py            # Conexiones de Roboflow, solicitudes de importación y conversión de sus exports
│       │   ├── roboflow_clone.py       # Modo clone: copia jobs, batches y dataset de un proyecto de Roboflow
│       │   ├── versions.py             # Creación de versiones de dataset en el worker
│       │   ├── exports.py              # Archivos de descarga de las versiones: solicitud, generación en el worker y caducidad
│       │   └── worker.py               # Colas de preetiquetado, importaciones, versiones, descargas y operaciones de proyectos, borrados S3 pendientes y medición de imágenes, en background (hilo embebido o proceso aparte)
│       ├── infrastructure/
│       │   ├── database.py             # Engine, sesión, modelos y relaciones SQLAlchemy
│       │   ├── migrations/             # Entorno de Alembic y revisiones del esquema (`versions/`)
│       │   ├── secrets.py              # Cifrado AES-256-GCM de las API keys de modelos y de Roboflow
│       │   ├── outbound.py             # Validación de URLs de modelos (bloqueo de red interna) y peticiones sin redirecciones
│       │   ├── roboflow.py             # Cliente HTTP de la API REST de Roboflow (urllib)
│       │   └── storage.py              # Objetos S3, streams y subida multipart de los archivos de descarga
│       └── presentation/
│           ├── api.py                  # Endpoints, autorización y composición de respuestas
│           └── schemas.py              # Contratos y validaciones Pydantic
├── examples/
│   └── pt_server/                      # Servidor mínimo para preetiquetar con un .pt propio (método API)
├── frontend/
│   ├── src/
│   │   ├── main.tsx                    # Bootstrap de React
│   │   ├── App.tsx                     # Sesión, registro, login y enrutamiento de la SPA
│   │   ├── api.ts                      # Cliente fetch y manejo común de errores
│   │   ├── dataset.ts                  # Conversión de datasets COCO y YOLO al formato de `labels`
│   │   ├── imagePreload.ts             # Precarga en segundo plano de las imágenes cercanas en el editor
│   │   ├── modelUrl.ts                 # Detección de URLs locales en el formulario de modelos
│   │   ├── zip.ts                      # Lectura de ZIP en el navegador, sin dependencias
│   │   ├── mask.ts                     # Pintar y borrar máscaras: rasterizado en canvas y extracción de contornos
│   │   ├── types.ts                    # Tipos compartidos del frontend
│   │   ├── styles.css                  # Estilos globales y tema visual
│   │   ├── components/
│   │   │   ├── FileDropzone.tsx        # Zona de arrastrar y soltar común a los formularios que suben archivos
│   │   │   ├── ImportShared.tsx        # Layout de importación, selector de versión/destino e importaciones recientes
│   │   │   ├── Layout.tsx              # Marca, menú de cuenta, sidebar del proyecto y layout
│   │   │   ├── MergeModal.tsx          # Diálogo para fusionar jobs de una misma columna
│   │   │   ├── PrelabelModels.tsx      # Modelos utilizables del proyecto y su selector (job y editor)
│   │   │   ├── ToolHelp.tsx            # Barra de herramientas del editor con la ayuda de cada una y panel «?»
│   │   │   ├── SplitModal.tsx          # Diálogo de reparto train/valid/test
│   │   │   ├── SplitSlider.tsx         # Slider doble de splits y etiquetas (reutilizable)
│   │   │   ├── TaskCard.tsx            # Miniatura con anotaciones, compartida por JobGrid y Dataset
│   │   │   ├── VideoPlayer.tsx         # Reproducción por frames y controles de video, compartidos por el editor y VideoUpload
│   │   │   └── TaskPrelabelModal.tsx   # Preetiquetado de una sola imagen desde el editor
│   │   └── pages/
│   │       ├── Projects.tsx            # Lista, búsqueda, creación y borrado de proyectos
│   │       ├── ProjectBoard.tsx        # Board de jobs, estados, carga y asignación
│   │       ├── Dataset.tsx             # Imágenes de todo el proyecto, filtros y acciones en lote
│   │       ├── Questions.tsx           # Preguntas base y sus tipos de respuesta
│   │       ├── Health.tsx              # Balance de clases, mapa de calor, tamaños y anotaciones sospechosas
│   │       ├── Upload.tsx              # Subida de imágenes e importación de datasets COCO/YOLO a un job
│   │       ├── VideoUpload.tsx         # Paso intermedio de video: dividir en frames, etiquetar con keyframes o subirlo completo
│   │       ├── Processes.tsx           # Procesos en segundo plano: fusiones y copias de etiquetas
│   │       ├── Versions.tsx            # Versiones de dataset, creación, descarga y borrado
│   │       ├── Models.tsx              # Modelos de preetiquetado, solicitudes recientes y contrato de integración
│   │       ├── JobGrid.tsx             # Imágenes, progreso y filtros de un job
│   │       ├── Annotator.tsx           # Editores de cajas, polígonos, máscaras, keypoints, clasificación, captions y preguntas
│   │       ├── Resources.tsx           # Recursos paginados, filtros, selección y borrado de huérfanos
│   │       ├── Account.tsx             # Perfil, contraseña, workspaces y cierre de cuenta
│   │       ├── RoboflowImport.tsx      # Conexión de API keys de Roboflow e importación de proyectos de sus workspaces
│   │       ├── RoboflowUniverseImport.tsx # Clonado de proyectos públicos de Roboflow Universe
│   │       └── Organization.tsx        # Ajustes, miembros, roles, invitaciones y borrado del workspace
│   ├── Caddyfile                       # Servidor del servicio front: SPA y proxy de /api
│   ├── index.html                      # Documento base de Vite
│   ├── package.json                    # Scripts y dependencias del frontend
│   ├── package-lock.json               # Resolución bloqueada de npm
│   ├── tsconfig.json                   # TypeScript estricto
│   └── vite.config.ts                  # Vite, React y proxy de /api
├── compose.yaml                        # app, worker, PostgreSQL y SILO con healthchecks
├── compose.dist.yaml                   # Despliegue por partes: añade front y no usa depends_on
├── Dockerfile                          # Build del frontend; targets dist (solo archivos), front (Caddy) e imagen final de FastAPI
├── start.sh                            # Solo desarrollo: build/arranque de compose.dev.yaml con Podman y espera
├── pyproject.toml                      # Paquete Python y dependencias del backend
├── uv.lock                             # Resolución bloqueada de dependencias Python
├── compose.dev.yaml                    # Añadido de desarrollo: publica PostgreSQL en 127.0.0.1
├── database.sql                        # Referencia del esquema PostgreSQL y sus catálogos
├── .env.example                        # Variables requeridas con valores de ejemplo
├── .gitignore / .dockerignore          # Exclusiones de Git y del contexto de imagen
├── README.md                           # Guía pública de instalación y ejecución
├── RULES.md                            # Notas locales ignoradas por Git; no es fuente ejecutable
├── docs/                               # Documentación detallada referenciada por AGENTS.md
└── AGENTS.md                           # Guía operativa e índice de documentación
```

### Archivos y carpetas generados que no definen la arquitectura

- `.venv/`, `__pycache__/`, `*.pyc` y `src/cvlabeler.egg-info/` son resultados del entorno o del empaquetado Python.
- `frontend/node_modules/`, `frontend/dist/`, `frontend/tsconfig.tsbuildinfo` y `dist/` son artefactos de instalación o compilación.
- Los logs, capturas temporales y archivos de QA no forman parte del código fuente.

No edites manualmente artefactos generados para implementar una funcionalidad. Modifica su fuente y vuelve a generarlos con el comando correspondiente cuando sea necesario.

## Capas del backend

El backend sigue una separación inspirada en Clean Architecture:

1. **Dominio (`domain.py`)**: valores estables y catálogos. No debe depender de FastAPI, SQLAlchemy ni boto3.
2. **Aplicación (`application/service.py`)**: inicialización, seed, creación de proyectos, guardado de anotaciones y transformaciones de salida. Coordina reglas de negocio y modelos persistentes.
3. **Infraestructura (`infrastructure/`)**: detalles de PostgreSQL, sus migraciones y S3. Las demás capas no deben construir clientes ni engines duplicados.
4. **Presentación (`presentation/`)**: HTTP, autenticación de sesión, validación de entrada, traducción de errores y respuestas. No traslades reglas de negocio a componentes React.
5. **Arranque (`src/main.py`)**: crea la app, registra middleware y router, inicializa la base en `lifespan`, monta assets y resuelve el fallback de la SPA.

Al agregar una operación, ubica primero la regla en la capa que ya tenga responsabilidades equivalentes. Evita introducir abstracciones nuevas si una función o módulo existente resuelve el caso.

## Arranque y entrega del frontend

- `initialize_database()` aplica las migraciones de Alembic pendientes (`run_migrations()`, en una transacción y con un bloqueo de PostgreSQL que serializa arranques simultáneos), inserta catálogos ausentes y, si `AUTO_SEED=true`, crea workspace, usuario demo y proyecto inicial cuando no existen.
- Si `EMBEDDED_WORKER=true`, `lifespan` arranca el worker de preetiquetado, importaciones y versiones en `WORKER_CONCURRENCY` hilos daemon y los detiene al cerrar; el servicio aparte (`python -m cvlabeler.worker`) usa en su lugar un proceso por slot y un supervisor que reinicia el que termine. En ambos casos, las solicitudes de preetiquetado, las versiones y las descargas que queden a medias vuelven a la cola, y las importaciones vuelven a la cola si aún no habían creado nada (si no, quedan `failed` conservando lo importado).
- `SessionMiddleware` usa la cookie `cvlabeler_session`, `same_site="lax"` y el valor configurado de `SECURE_COOKIES`.
- En desarrollo, Vite escucha en `5173` y redirige `/api` a `localhost:8000`.
- En producción, FastAPI monta `frontend/dist/assets` y devuelve `frontend/dist/index.html` para rutas que no comienzan por `api/`.
- El frontend también puede servirse aparte: el servicio `front` de `compose.dist.yaml` reenvía `/api` a la app, o se compila con `BACK_URL` para llamar a un backend en otro origen, que debe autorizarlo con `FRONTEND_ORIGINS` (`CORSMiddleware`, con credenciales).
- Si el frontend no está compilado, la ruta de la SPA responde 503. Compilar el frontend es requisito del modo integrado y de la imagen Docker.
