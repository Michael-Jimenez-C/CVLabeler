# Guía para agentes de CVLabeler

Este archivo es la referencia operativa obligatoria para trabajar en este repositorio. Describe la arquitectura real, los flujos principales, los comandos de desarrollo y las reglas que deben conservarse al modificar el proyecto.

## 1. Reglas no negociables

### Commits y operaciones de Git

- **No hagas commits sin permiso explícito del usuario.** Esto incluye `git commit`, commits automáticos, commits parciales y commits realizados mediante herramientas externas.
- La autorización para editar archivos, ejecutar pruebas o completar una tarea **no** implica autorización para confirmar cambios.
- No ejecutes `git push`, `git rebase`, `git reset`, `git restore`, `git clean`, `git checkout --`, `git merge`, `git tag` ni otras operaciones destructivas o con efectos externos sin autorización específica.
- No agregues tu nombre, alias, coautoría ni otra atribución de agente a los commits.
- No confirmes `.env`, credenciales, bases de datos locales, capturas de referencia marcadas como `*_no_commitear.png`, `RULES.md` ni artefactos generados.
- Antes de entregar trabajo, revisa `git status --short`. Distingue tus cambios de los archivos que ya existían y no borres ni sobrescribas trabajo ajeno.
- Si el usuario autoriza un commit, limita el alcance a los archivos acordados y muestra el resultado. Cualquier instrucción histórica de “commitear regularmente” queda subordinada a esta regla.

### Documentación viva

- **Mantén actualizada la documentación en el mismo cambio que modifica el comportamiento.** No dejes actualizaciones documentales para una tarea posterior.
- Actualiza este `AGENTS.md` cuando cambien la distribución de carpetas, responsabilidades de módulos, rutas, modelo de datos, variables de entorno, comandos, dependencias, flujos de trabajo o reglas operativas aquí descritos.
- Actualiza `README.md` cuando cambie la instalación, configuración, arranque, despliegue o uso visible para una persona desarrolladora o usuaria.
- Actualiza `database.sql` cuando cambien tablas, columnas, restricciones, catálogos o comentarios del esquema. Su fuente de ejecución actual es SQLAlchemy; no supongas que este archivo se aplica automáticamente.
- Actualiza `.env.example` al agregar, eliminar o cambiar variables de configuración, usando únicamente placeholders sin secretos.
- Actualiza comentarios y docstrings que describan comportamiento anterior. La documentación debe coincidir con el código entregado, no con una intención futura.
- Si una subcarpeta contiene otro `AGENTS.md`, sus instrucciones más específicas se aplican dentro de esa subcarpeta. Revisa su existencia antes de editar.

### Alcance y seguridad

- Haz cambios acotados y coherentes con el estilo existente. No refactorices módulos ni corrijas problemas ajenos a la tarea sin solicitarlo.
- No agregues dependencias por costumbre. Comprueba primero `pyproject.toml`, `uv.lock`, `frontend/package.json` y `frontend/package-lock.json`.
- No leas, copies, imprimas ni transmitas secretos. `.env` solo es configuración local; documenta ejemplos en `.env.example`.
- Conserva las comprobaciones de pertenencia al workspace en todos los accesos a proyectos, jobs, tareas e imágenes.
- No expongas claves S3, hashes de contraseñas, secretos de sesión ni datos privados en respuestas HTTP, logs o frontend.
- Valida entradas en el backend aunque el frontend también lo haga.
- Las eliminaciones de proyectos, jobs e imágenes tienen efectos diferentes y potencialmente irreversibles; consérvalos y hazlos explícitos al cambiar esas rutas.

## 2. Propósito y estado del producto

CVLabeler es una aplicación self-hosted para etiquetar imágenes con bounding boxes y polígonos. Permite autenticarse con usuario y contraseña, crear proyectos y clases, organizar labeling jobs, repartir imágenes entre miembros del workspace, dibujar y editar anotaciones, y mover trabajos por un flujo de revisión hasta dataset.

La interfaz es una SPA en React servida por Vite durante desarrollo y por FastAPI después de compilarla. El backend usa FastAPI, SQLAlchemy y almacenamiento compatible con S3. En desarrollo puede usar SQLite; Compose usa PostgreSQL y SILO como servicio S3 local.

El editor implementado actualmente se centra en bounding boxes y polígonos. `ProjectType.CLASSIFICATION` existe como valor de dominio, pero no implica que haya un editor de clasificación completo. `models` y `predictions` existen en el modelo relacional, pero no tienen un flujo HTTP completo. No documentes esas capacidades como terminadas.

## 3. Distribución del repositorio

```text
cvlabeler/
├── src/
│   ├── main.py                         # Aplicación FastAPI, lifespan, sesiones y SPA
│   └── cvlabeler/
│       ├── config.py                   # Configuración tipada y variables de entorno
│       ├── domain.py                   # Enums y catálogos de nombres del dominio
│       ├── security.py                 # Hash y verificación de contraseñas con scrypt
│       ├── application/
│       │   ├── service.py              # Inicialización, seed y operaciones de negocio
│       │   └── exporters.py            # Exportación de datasets (COCO) y detección de tamaño de imagen
│       ├── infrastructure/
│       │   ├── database.py             # Engine, sesión, modelos y relaciones SQLAlchemy
│       │   └── storage.py              # Bucket y operaciones de imágenes S3
│       └── presentation/
│           ├── api.py                  # Endpoints, autorización y composición de respuestas
│           └── schemas.py              # Contratos y validaciones Pydantic
├── frontend/
│   ├── src/
│   │   ├── main.tsx                    # Bootstrap de React
│   │   ├── App.tsx                     # Sesión, registro, login y enrutamiento de la SPA
│   │   ├── api.ts                      # Cliente fetch y manejo común de errores
│   │   ├── types.ts                    # Tipos compartidos del frontend
│   │   ├── styles.css                  # Estilos globales y tema visual
│   │   ├── components/
│   │   │   ├── Layout.tsx              # Marca, sidebar con navegación del proyecto y layout
│   │   │   ├── MergeModal.tsx          # Diálogo para fusionar jobs de una misma columna
│   │   │   ├── SplitModal.tsx          # Diálogo de reparto train/valid/test
│   │   │   └── SplitSlider.tsx         # Slider doble de splits y etiquetas (reutilizable)
│   │   └── pages/
│   │       ├── Projects.tsx            # Lista, búsqueda, creación y borrado de proyectos
│   │       ├── ProjectBoard.tsx        # Board de jobs, estados, carga y asignación
│   │       ├── Upload.tsx              # Subida de imágenes con drag & drop que crea un job nuevo
│   │       ├── VideoUpload.tsx         # Paso intermedio de video: dividir en frames o etiquetar con keyframes
│   │       ├── Versions.tsx            # Versiones de dataset, creación, descarga y borrado
│   │       ├── JobGrid.tsx             # Imágenes, progreso y filtros de un job
│   │       ├── Annotator.tsx           # Editor SVG de bounding boxes y polígonos
│   │       ├── Resources.tsx           # Imágenes del workspace y borrado de huérfanas
│   │       └── Organization.tsx        # Miembros e invitaciones temporales del workspace
│   ├── index.html                      # Documento base de Vite
│   ├── package.json                    # Scripts y dependencias del frontend
│   ├── package-lock.json               # Resolución bloqueada de npm
│   ├── tsconfig.json                   # TypeScript estricto
│   └── vite.config.ts                  # Vite, React y proxy de /api
├── compose.yaml                        # app, PostgreSQL y SILO con healthchecks
├── Dockerfile                          # Build del frontend e imagen final de FastAPI
├── start.sh                            # Build/arranque con Podman y espera de disponibilidad
├── pyproject.toml                      # Paquete Python y dependencias del backend
├── uv.lock                             # Resolución bloqueada de dependencias Python
├── database.sql                        # Referencia del esquema PostgreSQL y sus catálogos
├── .env.example                        # Variables requeridas con valores de ejemplo
├── .gitignore / .dockerignore          # Exclusiones de Git y del contexto de imagen
├── README.md                           # Guía pública de instalación y ejecución
├── RULES.md                            # Notas locales ignoradas por Git; no es fuente ejecutable
└── AGENTS.md                           # Esta guía operativa
```

### Archivos y carpetas generados que no definen la arquitectura

- `.venv/`, `__pycache__/`, `*.pyc` y `src/cvlabeler.egg-info/` son resultados del entorno o del empaquetado Python.
- `frontend/node_modules/`, `frontend/dist/`, `frontend/tsconfig.tsbuildinfo` y `dist/` son artefactos de instalación o compilación.
- `cvlabeler.db` es una base SQLite local y no debe versionarse.
- Los logs, capturas temporales y archivos de QA no forman parte del código fuente.

No edites manualmente artefactos generados para implementar una funcionalidad. Modifica su fuente y vuelve a generarlos con el comando correspondiente cuando sea necesario.

## 4. Arquitectura y límites entre capas

El backend sigue una separación inspirada en Clean Architecture:

1. **Dominio (`domain.py`)**: valores estables y catálogos. No debe depender de FastAPI, SQLAlchemy ni boto3.
2. **Aplicación (`application/service.py`)**: inicialización, seed, creación de proyectos, guardado de anotaciones y transformaciones de salida. Coordina reglas de negocio y modelos persistentes.
3. **Infraestructura (`infrastructure/`)**: detalles de PostgreSQL/SQLite y S3. Las demás capas no deben construir clientes ni engines duplicados.
4. **Presentación (`presentation/`)**: HTTP, autenticación de sesión, validación de entrada, traducción de errores y respuestas. No traslades reglas de negocio a componentes React.
5. **Arranque (`src/main.py`)**: crea la app, registra middleware y router, inicializa la base en `lifespan`, monta assets y resuelve el fallback de la SPA.

Al agregar una operación, ubica primero la regla en la capa que ya tenga responsabilidades equivalentes. Evita introducir abstracciones nuevas si una función o módulo existente resuelve el caso.

### Arranque y entrega del frontend

- `initialize_database()` ejecuta `Base.metadata.create_all`, aplica la adición idempotente de `tasks.split` en bases anteriores, inserta catálogos ausentes y, si `AUTO_SEED=true`, crea workspace, usuario demo y proyecto inicial cuando no existen.
- `SessionMiddleware` usa la cookie `cvlabeler_session`, `same_site="lax"` y el valor configurado de `SECURE_COOKIES`.
- En desarrollo, Vite escucha en `5173` y redirige `/api` a `localhost:8000`.
- En producción, FastAPI monta `frontend/dist/assets` y devuelve `frontend/dist/index.html` para rutas que no comienzan por `api/`.
- Si el frontend no está compilado, la ruta de la SPA responde 503. Compilar el frontend es requisito del modo integrado y de la imagen Docker.

## 5. Modelo de datos y conceptos

### Entidades principales

- **User**: identidad con email único y contraseña almacenada como hash scrypt con salt.
- **Workspace**: espacio de trabajo y frontera principal de autorización.
- **UserWorkspace**: relación usuario-workspace con rol; el seed y el registro abierto usan `admin`, y las invitaciones agregan miembros con rol `member`.
- **WorkspaceInvitation**: invitación de un solo uso para un workspace. Persiste únicamente el hash SHA-256 del token, su creador y `expires_at` (7 días); se elimina al completar el registro.
- **Project**: pertenece a un workspace, tiene `project_type` y guarda clases/configuración en la columna física `metadata`, expuesta en SQLAlchemy como `project_metadata`.
- **Resource**: imagen del workspace. `prefix` es la clave única del objeto en S3.
- **LabelingJob**: lote de trabajo asociado a un proyecto, con estado y asignado opcional.
- **Task**: relación entre recurso, job y proyecto. Guarda anotaciones en `data`, el indicador `done` y el split opcional `train`, `valid` o `test`. La combinación `(resource_id, project_id)` es única.
- **ModelRecord / Prediction**: estructuras persistentes reservadas para modelos y predicciones; no tienen flujo de aplicación completo.
- **DatasetVersion**: snapshot inmutable de un dataset. Congela las anotaciones y el split de las tasks de los jobs en estado `dataset`, guarda el formato/compresión elegidos y la clave S3 del archivo generado; `token` habilita la descarga sin sesión hasta `token_expires_at` (7 días, renovable con `POST /api/versions/{id}/token`; las versiones anteriores a esta columna tienen token sin fecha y deben rotarlo). Se numera secuencialmente por proyecto.
- **VersionItem**: fila del snapshot: referencia a la task origen (pasa a `NULL` si se elimina), split congelado, `data` copiada y `thumb` (miniatura propia de la versión en S3, para que el preview no dependa de la task viva). Las imágenes no se copian; el archivo de la versión ya las contiene.
- **ProjectTypeRecord / StatusRecord / ResourceTypeRecord**: catálogos relacionados con los enums del dominio.

Los identificadores de usuarios, workspaces y tasks son UUID almacenados como strings en SQLAlchemy. Proyectos, recursos y jobs usan identificadores enteros autoincrementales. Respeta estas diferencias en esquemas, URLs y tipos TypeScript.

### Enums y catálogos

La fuente de valores es `src/cvlabeler/domain.py`:

| Enum | Valores |
| --- | --- |
| `ProjectType` | `1 = BOUNDING_BOXES`, `2 = CLASSIFICATION` |
| `JobStatus` | `0 = UNASSIGNED`, `1 = IN_PROGRESS`, `2 = REVIEW`, `3 = DATASET` |
| `ResourceType` | `1 = IMAGE` |

Los diccionarios `*_NAMES` convierten estos valores a nombres de API/UI. `initialize_database()` inserta nombre y descripción en las tablas de catálogo. Al cambiar un enum, sincroniza como mínimo el enum, nombres, descripciones de seed, tipos TypeScript, lógica de transiciones y comentarios de `database.sql`. No reutilices IDs numéricos ya publicados.

### Formato de anotaciones

`Task.data` admite cajas y polígonos en la misma lista:

```json
{
  "annotations": [
    {
      "id": "uuid",
      "class_id": 0,
      "type": "box",
      "x": 0.1,
      "y": 0.2,
      "width": 0.3,
      "height": 0.4
    },
    {
      "id": "uuid",
      "class_id": 0,
      "type": "polygon",
      "points": [
        { "x": 0.1, "y": 0.2 },
        { "x": 0.3, "y": 0.2 },
        { "x": 0.2, "y": 0.4 }
      ]
    }
  ]
}
```

- Todas las coordenadas y dimensiones están normalizadas respecto al ancho/alto de la imagen, no en píxeles.
- En las cajas, `x` e `y` representan la esquina superior izquierda. Las cajas guardadas antes de incorporar polígonos no tienen `type` y se siguen interpretando como `box`.
- El backend exige valores dentro de `[0, 1]`, ancho/alto positivos y que cada caja permanezca dentro de la imagen.
- Cada polígono tiene entre 3 y 1000 vértices `{x, y}` normalizados y no incluye dimensiones de caja.
- `class_id` debe existir en `project_metadata.classes`; no es el ID del proyecto ni un índice arbitrario del cliente.
- `Task.done` se persiste junto con las anotaciones y alimenta los contadores de progreso. Una imagen nula (sin detecciones relevantes) es una task con `done=true` y lista `annotations` vacía: cuenta como etiquetada y el export COCO la incluye como imagen de fondo sin anotaciones.
- El editor usa SVG `viewBox="0 0 1 1"` y `preserveAspectRatio="none"`; conserva la misma normalización al convertir coordenadas o exportar datos.

## 6. API HTTP y autorización

Todas las rutas de backend tienen prefijo `/api`. Salvo login/logout, configuración de registro y registro, los endpoints de datos requieren una sesión válida. Las consultas de proyectos, recursos, jobs y tasks deben mantener joins o filtros por membresía del workspace.

| Método y ruta | Responsabilidad |
| --- | --- |
| `POST /api/auth/login` | Valida credenciales y crea sesión |
| `POST /api/auth/logout` | Limpia la sesión |
| `GET /api/auth/me` | Devuelve el usuario autenticado |
| `GET /api/auth/registration` | Indica públicamente si el registro abierto está habilitado |
| `POST /api/auth/register` | Crea una cuenta con workspace nuevo o mediante invitación e inicia sesión |
| `GET /api/organization` | Detalle del workspace actual, rol y miembros |
| `POST /api/organization/invitations` | Genera una invitación temporal de un solo uso; solo admins |
| `GET /api/members` | Lista miembros de los workspaces del usuario |
| `GET /api/projects` | Lista proyectos visibles con progreso |
| `POST /api/projects` | Crea proyecto, clases y job inicial |
| `GET /api/projects/{project_id}` | Detalle del proyecto y sus jobs |
| `DELETE /api/projects/{project_id}` | Elimina proyecto, jobs y tareas; conserva recursos/imágenes |
| `POST /api/projects/{project_id}/versions` | Crea una versión: congela anotaciones y splits de las tasks en dataset, genera el archivo y lo sube a S3 |
| `GET /api/projects/{project_id}/versions` | Lista las versiones del proyecto con conteos por split |
| `GET /api/versions/{version_id}` | Detalle de la versión, incluidos sus ítems y token de descarga |
| `DELETE /api/versions/{version_id}` | Elimina la versión, sus ítems y su archivo S3 |
| `GET /api/versions/{version_id}/download` | Transmite el archivo de la versión como adjunto; admite sesión o `?token=` vigente |
| `POST /api/versions/{version_id}/token` | Rota el token de descarga y extiende su expiración 7 días |
| `POST /api/projects/{project_id}/jobs` | Crea un job sin asignar |
| `GET /api/resources` | Lista imágenes del workspace y su proyecto, si aplica |
| `GET /api/resources/{resource_id}/image` | Descarga una imagen desde S3 |
| `DELETE /api/resources/{resource_id}` | Elimina recurso y objeto S3 solo si no pertenece a un proyecto |
| `GET /api/jobs/{job_id}` | Detalle del job, proyecto y tareas |
| `PATCH /api/jobs/{job_id}` | Renombra (`tag`) y/o cambia estado y asignación; al entrar en review/dataset acepta proporciones y reparte los splits, o `keep_splits=true` para conservar los actuales |
| `POST /api/jobs/{job_id}/merge` | Fusiona otros jobs del mismo proyecto y estado dentro del job destino: mueve sus tasks y elimina los jobs vacíos |
| `POST /api/jobs/{job_id}/assignment` | Autoasigna o divide el job entre miembros |
| `DELETE /api/jobs/{job_id}` | Elimina job, tareas, recursos asociados y objetos S3 |
| `POST /api/jobs/{job_id}/tasks` | Sube de 1 a 100 imágenes y crea recursos/tasks; rechaza con 409 si el job está en `review` o `dataset` |
| `GET /api/tasks/{task_id}` | Detalle, clases, estado del job y orden de navegación |
| `PUT /api/tasks/{task_id}/annotations` | Valida y guarda anotaciones y `done` |
| `POST /api/tasks/{task_id}/review` | Aprueba (`done=true`) o rechaza (`done=false`) una task; solo con el job en `review`, conserva las anotaciones |
| `POST /api/jobs/{job_id}/finish-review` | Cierra la revisión: las rechazadas pasan a un job nuevo `· rechazadas` en `in_progress` con el mismo asignado y el original va a `dataset`; si todas fueron rechazadas, el job completo vuelve a `in_progress` |
| `GET /api/tasks/{task_id}/image` | Descarga la imagen de una task desde S3 |

La documentación interactiva de FastAPI está disponible en `/docs` cuando la aplicación está en ejecución.

### Reglas de flujo que deben conservarse

- `POST /api/auth/login` limita a 5 intentos fallidos por correo; luego bloquea 10 minutos y el bloqueo se duplica en reincidencias hasta 1 hora (en memoria del proceso).
- `ALLOW_NEW_USERS=false` (predeterminado) cierra `POST /api/auth/register` salvo que reciba una invitación válida. Con `ALLOW_NEW_USERS=true`, el registro sin token crea un workspace nuevo y asigna el rol `admin`; con token, en ambos modos, agrega al usuario como `member` del workspace invitante. El token se compara mediante su hash, caduca en 7 días y se consume en la misma transacción del registro, por lo que no puede reutilizarse.
- El menú Organización (`/organization`) muestra los miembros del workspace actual. Solo sus admins pueden generar y copiar enlaces `/register?token=...`; no hay historial ni revocación de invitaciones.
- Las imágenes subidas se re-codifican con Pillow (`sanitize_image` en `application/service.py`): solo PNG/JPG/WEBP reales, máximo 25 MB, y el Content-Type lo decide el servidor. Las imágenes se sirven con streaming desde S3 y cabeceras `nosniff` + CSP sin scripts.
- Crear un proyecto exige al menos una clase y crea el job `Lote inicial` sin asignar.
- Subir imágenes a un job lo asigna al usuario actual y lo pasa a `in_progress`.
- Solo se pueden subir imágenes a jobs `unassigned` o `in_progress`: el backend rechaza la subida con 409 si el job está en `review` o `dataset`, y el frontend oculta los botones de subida en esos estados.
- El menú "Subir datos" del sidebar (`/projects/{id}/upload`, página `Upload.tsx`) crea un job nuevo con nombre e imágenes (`createJobWithImages` en `api.ts`, que sube en lotes de 100 por el límite del endpoint) y navega al job creado; admite arrastrar y soltar.
- Al soltar un video (MIME `video/*` o extensión mp4/webm/mov/m4v/mkv; uno a la vez), `VideoUpload.tsx` muestra un paso intermedio con dos opciones, ambas con extracción de frames en el cliente (`<video>` + `<canvas>`, JPEG) y muestreo cada N segundos o cada N frames (fps estimado con `requestVideoFrameCallback` durante la reproducción): (1) "Dividir en frames" convierte el video en imágenes de la lista normal; (2) "Etiquetar video y dividir" reutiliza el shell del etiquetador (clases `.annotator`: panel de clases/objetos, stage con SVG, tool rail, atajos B/V/Supr/Espacio) para dibujar cajas y polígonos con keyframes por objeto (herramientas B/P como el etiquetador), interpola linealmente entre keyframes (`shapeAt`; la forma existe desde su primer keyframe "on" en adelante y tras el último conserva la última posición; los polígonos solo interpolan punto a punto cuando ambos keyframes tienen el mismo número de vértices, si no, la forma persiste hasta el siguiente keyframe); arrastrar la forma, redimensionar con los anchors o mover vértices (`.resize-handle`, mismo patrón del etiquetador) crea/actualiza el keyframe del tiempo actual, y eliminar (`Supr` o el rail) inserta un keyframe `off` que hace desaparecer el objeto desde ese instante sin borrar su historia (dibujar de nuevo con el objeto seleccionado lo revive; el trash de la lista de objetos sí elimina el track completo); al finalizar sube los frames y guarda las formas interpoladas de cada frame (`type: "box"` o `"polygon"`) con `PUT /api/tasks/{id}/annotations` (`done=true` solo en frames con formas). Todo ocurre en el frontend; el backend no tiene endpoints de video.
- Mover un job a `unassigned` elimina su asignación; moverlo a otro estado asigna al usuario actual si no tenía asignado.
- Las transiciones de estado están restringidas por `ALLOWED_JOB_TRANSITIONS` en `domain.py`: `unassigned` solo pasa a `in_progress`; `in_progress` puede volver a `unassigned` o pasar a `review`/`dataset`; `review` vuelve a `in_progress` o avanza a `dataset`; `dataset` solo vuelve a `unassigned` o `review`. `PATCH /api/jobs/{id}` rechaza el resto con 409 y el board, el menú del job y el selector de `JobGrid` solo ofrecen los destinos permitidos.
- Al mover un job a `review` o `dataset`, se solicitan proporciones enteras `train`/`valid`/`test` que sumen 100 (70/20/10 por defecto) y se reasignan aleatoriamente todas sus tasks con conteos lo más próximos posible a esas proporciones; con `keep_splits=true` se conservan los splits existentes y solo cambia el estado.
- La autoasignación conserva el job y lo pasa a `in_progress`.
- Los jobs se pueden renombrar (`PATCH` con `tag`) y fusionar dentro de la misma columna (`POST /api/jobs/{id}/merge`): el board ofrece el modal de fusión, que conserva el job seleccionado con más imágenes, mueve todas las tasks (con anotaciones y splits) al destino y elimina los jobs origen.
- En un job en `review`, el editor entra en modo revisión: solo lectura con un panel flotante para aprobar o rechazar cada imagen (`POST /api/tasks/{id}/review` cambia `done` sin tocar las anotaciones). Desde `JobGrid`, "Finalizar revisión" (`POST /api/jobs/{id}/finish-review`) manda las aprobadas a `dataset` y las rechazadas a un job `· rechazadas` en `in_progress` con el mismo asignado; si todas se rechazan, el job entero vuelve a `in_progress`.
- La asignación de equipo crea un job por persona, reparte las tasks en orden cíclico conservando sus anotaciones y splits, y elimina el job original.
- Eliminar un proyecto conserva sus imágenes como recursos sin proyecto; eliminar un job sí elimina sus recursos y archivos S3. No unifiques estos comportamientos sin una migración y una decisión explícita de producto.
- Solo se pueden borrar desde Resources las imágenes que no estén asociadas a ninguna task.
- Exportar un proyecto se hace mediante **versiones** (`POST /api/projects/{id}/versions`): toma únicamente las tasks de los jobs en estado `dataset`, congela sus anotaciones y un reparto train/valid/test (nuevo con el slider o `keep_splits=true`), genera un ZIP o TAR.GZ (COCO v1.0; el registro `EXPORTERS` en `application/exporters.py` es el punto de extensión para otros formatos como YOLO), lo sube a `exports/{project_id}/versions/v{n}` y crea las filas snapshot en `dataset_versions`/`version_items`. `GET /api/versions/{id}/download` retransmite el archivo desde S3 con sesión o con el `token` de la versión. Eliminar una versión borra también su objeto S3; los exports ya no se sobreescriben entre sí. Las imágenes cuyas dimensiones no se puedan leer se omiten y se reportan en `skipped`.

## 7. Frontend

No se usa React Router. `App.tsx` mantiene `window.location.pathname` como estado, usa `history.pushState`, escucha `popstate` y selecciona páginas mediante estas rutas:

| Ruta de UI | Componente |
| --- | --- |
| `/` | Login o `Projects` según la sesión |
| `/register?token=...` | Registro mediante invitación; sin token aparece si el registro abierto está activo |
| `/organization` | `Organization` |
| `/resources` | `Resources` |
| `/projects/{id}` | `ProjectBoard` |
| `/projects/{id}/versions` | `Versions` |
| `/projects/{id}/upload` | `Upload` |
| `/jobs/{id}` | `JobGrid` |
| `/tasks/{uuid}` | `Annotator` |

Usa `frontend/src/api.ts` para solicitudes: agrega JSON `Content-Type` cuando corresponde, permite `FormData`, propaga `detail` como mensaje de error y trata respuestas 204 como vacías. Mantén sincronizados los contratos de `frontend/src/types.ts` con los esquemas y diccionarios de respuesta del backend.

### Editor de bounding boxes y polígonos

`Annotator.tsx` concentra el estado y las interacciones del editor:

- Dibujo de cajas mediante pointer events y captura del puntero; dibujo de polígonos agregando vértices con clics y cierre sobre el primer vértice.
- Selección y movimiento de ambas formas; redimensionado de cajas por esquinas y bordes y edición de vértices individuales en polígonos.
- Tamaño mínimo normalizado `0.005` para cajas y límites de imagen para ambas formas.
- Zoom entre 50 % y 300 %.
- Cambio de clase, lista de objetos, borrado y navegación entre tasks del mismo job.
- Confirmación antes de navegar con cambios sin guardar o con un polígono incompleto.
- Guardado con `Ctrl+S` o `Cmd+S`; caja con `B`, polígono con `P`, seleccionar con `V` o `Ctrl`, eliminar con `Delete`/`Backspace`, clases con teclas numéricas y cierre del selector con `Escape`.
- Marcado de imagen nula (sin detecciones relevantes) con `N` o el botón del rail: guarda la lista de anotaciones vacía con `done=true`, por lo que cuenta como etiquetada en los contadores. Si la imagen ya tiene anotaciones, un modal confirma que se borrarán antes de marcarla.
- Durante el dibujo de un polígono, `Backspace` elimina el último vértice y `Escape` cancela el borrador; no se puede guardar hasta cerrarlo o cancelarlo.

Al modificar el editor, verifica tanto las coordenadas guardadas como las interacciones con ratón/puntero, atajos, cambio de imagen y estados sucio/guardando/error. No conviertas coordenadas a píxeles en la API ni persistas borradores locales como si ya estuvieran guardados.

## 8. Configuración y servicios

Las variables se cargan con `pydantic-settings` desde `.env` en la raíz. `SESSION_SECRET`, `S3_ACCESS_KEY` y `S3_SECRET_KEY` son obligatorias. Con `AUTO_SEED=true`, también son obligatorias `DEMO_EMAIL`, `DEMO_NAME` y `DEMO_PASSWORD`.

| Variable | Valor predeterminado o función |
| --- | --- |
| `DATABASE_URL` | `sqlite:///cvlabeler.db` bajo la raíz; en Compose usa PostgreSQL del servicio `db` |
| `SESSION_SECRET` | Obligatoria; firma cookies de sesión |
| `SECURE_COOKIES` | `false`; activa cookies solo HTTPS cuando el despliegue lo permita |
| `ALLOW_NEW_USERS` | `false`; con `true` permite registro público y creación de workspaces, con `false` exige invitación |
| `AUTO_SEED` | `true`; habilita datos demo |
| `DEMO_EMAIL`, `DEMO_NAME`, `DEMO_PASSWORD` | Credenciales demo requeridas si el seed está activo |
| `S3_ENDPOINT_URL` | `http://localhost:9000`; en Compose `http://silo:9000` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Obligatorias; deben coincidir con SILO |
| `S3_BUCKET` | `cvlabeler`; se crea si no existe al subir |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Configuran PostgreSQL en Compose |
| `FRONTEND_DIST` | `frontend/dist`; normalmente no necesita override |

En Compose, `DATABASE_URL` debe usar el host `db` y credenciales coherentes con `POSTGRES_*`. No reutilices placeholders en un entorno expuesto.

## 9. Desarrollo, build y verificación

Requisitos: Python 3.12 o superior, `uv`, Node.js/npm y, para el flujo completo, un servicio S3 compatible. El despliegue local documentado usa Podman Compose.

### Preparación

```bash
cp .env.example .env
# Completa los placeholders localmente; no confirmes .env.
uv sync
cd frontend
npm ci
cd ..
```

### Desarrollo con recarga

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

### Build integrado

```bash
cd frontend
npm run build
cd ..
uv run uvicorn main:app --app-dir src
```

Abre `http://localhost:8000`. `npm run build` ejecuta `tsc -b && vite build`, por lo que también es la comprobación estándar de TypeScript.

### Podman Compose

```bash
./start.sh
```

Alternativa:

```bash
podman compose up --build
```

Servicios:

- Aplicación: `http://localhost:8000`.
- SILO S3: puerto `9000`.
- Consola SILO: `http://localhost:9001`.
- PostgreSQL: servicio interno `db`, con volumen persistente.

`start.sh` reconstruye `app`, lo recrea y espera hasta 30 segundos a que responda. Los datos de PostgreSQL y SILO usan volúmenes `postgres_data` y `silo_data`; no los elimines como parte de una prueba ordinaria.

### Verificación mínima por tipo de cambio

- **Backend**: inicia la aplicación con configuración de prueba y ejercita las rutas afectadas con llamadas HTTP reales, incluyendo autenticación y pertenencia al workspace.
- **Frontend**: ejecuta `cd frontend && npm run build` y prueba el flujo visible afectado en navegador.
- **Editor**: comprueba dibujar, mover, redimensionar, cambiar clase, eliminar, guardar y recargar; valida que las coordenadas sigan normalizadas y dentro de límites.
- **Persistencia**: verifica el cambio tanto en SQLite como en PostgreSQL cuando dependas de tipos, constraints o comportamiento específico del motor.
- **S3**: verifica subida, lectura y borrado cuando modifiques recursos, jobs o almacenamiento.
- **Docker/Compose**: ejecuta el build o arranque correspondiente y comprueba la aplicación integrada.

Actualmente no hay una suite de tests automatizados ni scripts `test`/lint configurados en los manifiestos. No afirmes que tales comandos existen o pasaron. Si agregas pruebas, sigue las convenciones del toolchain, documenta el comando en `README.md` y en este archivo, y ejecútalas antes de entregar.

Después de verificar, ejecuta `git status --short` y elimina únicamente artefactos temporales creados por tus propias pruebas que no pertenezcan al entregable. Conserva archivos preexistentes o de origen incierto y menciónalos si afectan el resultado.

## 10. Convenciones de cambio

- Escribe código y nombres técnicos siguiendo los idiomas y estilos ya presentes: Python tipado, SQLAlchemy 2, Pydantic v2, React con hooks y TypeScript estricto.
- Usa imports relativos dentro del frontend y imports absolutos desde `cvlabeler` en backend, como en los módulos actuales.
- Mantén los endpoints como `async def` y ejecuta el trabajo bloqueante (SQLAlchemy, boto3, Pillow, scrypt) con `asyncio.to_thread` usando el patrón `def work(): ...` + `return await to_thread(work)`; los módulos de aplicación e infraestructura permanecen síncronos y las dependencias sync (`get_db`, `current_user`) ya las ejecuta FastAPI en su threadpool.
- Reutiliza `get_db`, `current_user`, `user_workspace`, `user_project`, `user_job`, `user_task`, `user_resource` y `api<T>` en lugar de duplicar sesiones, autorización o clientes HTTP.
- Mantén `noUnusedLocals`, `noUnusedParameters` y demás reglas estrictas de TypeScript.
- No agregues comentarios que repitan lo evidente. Actualiza los que documenten decisiones o comportamiento cuando cambien.
- No edites `uv.lock` ni `package-lock.json` manualmente; se actualizan mediante el gestor correspondiente cuando una dependencia autorizada cambia.
- No ejecutes el backend como `python src/main.py` para validar producción: ese entrypoint activa recarga. Usa el comando Uvicorn documentado o la imagen.
- La base se crea con `create_all` y `ensure_schema_compatibility()` aplica adiciones idempotentes concretas como `tasks.split`; no hay un sistema general de migraciones configurado. Un cambio destructivo o de esquema existente requiere tratar explícitamente compatibilidad y migración, no solo modificar modelos.

## 11. Lista de comprobación antes de entregar

1. El cambio responde exactamente a lo solicitado y no incluye refactors o archivos ajenos.
2. La autorización por workspace y la validación backend siguen intactas.
3. Los contratos API, tipos TypeScript, enums y catálogos están sincronizados.
4. Las coordenadas y el formato de anotaciones conservan sus invariantes.
5. No se agregaron secretos, bases locales, artefactos generados ni archivos ignorados.
6. `README.md`, `.env.example`, `database.sql` y/o `AGENTS.md` se actualizaron cuando corresponde.
7. Se ejecutaron las comprobaciones disponibles y el flujo real afectado; cualquier parte no verificada se declara explícitamente.
8. `git status --short` fue revisado y los cambios propios están identificados.
9. **No se hizo ningún commit ni push sin permiso explícito.**
10. El resumen final indica qué cambió, qué se verificó y qué queda pendiente, si algo queda.

## 12. Decisiones registradas

### 2026-11-25 — SQLAlchemy síncrono con `asyncio.to_thread`, no `AsyncSession`

Los endpoints son `async def` y descargan el trabajo bloqueante con `asyncio.to_thread`, pero el engine de SQLAlchemy se mantiene síncrono. Motivos:

- `AsyncSession` exigiría drivers nuevos (`asyncpg` para PostgreSQL, `aiosqlite` para desarrollo local), y el lazy loading deja de funcionar en contexto async: habría que reescribir `service.py`, los helpers `user_*` y los `*_dict` con eager loading explícito.
- Las consultas del proyecto son ligeras y el cuello de botella real con carga (Pillow, boto3, scrypt, exports) sigue siendo código bloqueante que necesita hilos de todos modos; el patrón híbrido no desaparece.
- SQLite serializa las escrituras de todos modos, así que la ganancia de concurrencia sería mínima en desarrollo.

Cuándo revisarla: si en despliegue con PostgreSQL y alta concurrencia un profiler muestra el threadpool saturado por esperas de base de datos (no por exports ni S3), migrar a `create_async_engine` + `AsyncSession`. Los endpoints ya son `async def`; el cambio queda acotado al interior de cada `work()`.

### 2026-11-25 — Se eliminará el soporte de SQLite (pendiente de ejecutar)

Decisión: borrar cualquier referencia a SQLite; PostgreSQL pasa a ser la única base soportada, tanto autoalojada como desplegada, por ser la mejor opción en ambos escenarios (concurrencia de escritura, tipos, paridad entre desarrollo y producción). SQLite no aporta valor real frente a Postgres.

Al ejecutarla hay que tocar como mínimo: el default de `DATABASE_URL` y `connect_args` en `config.py`/`database.py`, `.env.example`, `README.md`, `database.sql`, las secciones 2, 8 y 9 de este archivo y la guía de verificación "Persistencia". Mientras esta entrada exista sin ejecutar, el código aún acepta SQLite y la documentación describe ese estado.
