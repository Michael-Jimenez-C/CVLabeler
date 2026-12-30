# Modelo de datos y formato de anotaciones

## Entidades principales

- **User**: identidad con email único y contraseña almacenada como hash scrypt con salt. Al cerrar una cuenta se eliminan sus membresías, invitaciones creadas y asignaciones; la fila queda anonimizada como `Cuenta eliminada`, con correo reservado en `.invalid` y sin hash de contraseña válido, para conservar la autoría de versiones compartidas sin mantener datos personales ni permitir el acceso; las sesiones existentes se rechazan al comprobar ese estado.
- **Workspace**: espacio de trabajo y frontera principal de autorización. Su borrado elimina proyectos, jobs, tasks, recursos, versiones, invitaciones y membresías asociadas, además de sus objetos S3; conserva las cuentas de usuario y sus otros workspaces. Al cerrar una cuenta se borran los workspaces donde es la única persona; no se puede cerrar si es la única admin de un workspace compartido.
- **UserWorkspace**: relación usuario-workspace con rol; puede haber varias por usuario. Todo registro crea una membresía `admin` en un workspace personal, y las invitaciones agregan además una membresía `member` en el workspace invitante. El workspace activo se guarda en la sesión. `admin` gestiona organización, miembros y creación/eliminación de proyectos; `member` ve todos los proyectos y participa en el etiquetado. Todo workspace debe conservar al menos un admin al cambiar roles o quitar miembros.
- **WorkspaceInvitation**: invitación de un solo uso para un workspace. Persiste únicamente el hash SHA-256 del token, su creador y `expires_at` (7 días); se elimina al completar el registro.
- **ApiKey** (`api_keys`): credencial de un usuario para un único workspace. Guarda nombre, hash SHA-256 del token, `token_hint` (primeros caracteres, para reconocerla), `capabilities` (`read`, `write`, `versions`; catálogo `API_KEY_CAPABILITIES` de `domain.py`), `expires_at` (nulo si no caduca) y `last_used_at`. El token completo solo se muestra al crearla.
- **Project**: pertenece a un workspace, tiene `project_type` y guarda clases, preguntas base (`questions`, solo en preguntas y respuestas) y configuración en la columna física `metadata`, expuesta en SQLAlchemy como `project_metadata`.
- **Resource**: imagen del workspace. Varios proyectos pueden compartirla, cada uno con su propia task. `prefix` es la clave única del objeto en S3, `projects/{workspace_id}/{AAAA-MM-DD}/{nombre}-{uuid}.{extensión}`: día de subida en UTC y nombre original reducido a ASCII y 100 caracteres (el completo queda en `name`). No depende del proyecto porque la imagen puede compartirse. Las imágenes anteriores al 2026-12-24 conservan su clave `projects/{project_id}/{uuid}`; el código siempre usa la guardada y nunca la deduce. `width` y `height` son sus píxeles, guardados al crearlo; en las imágenes anteriores a esas columnas son `NULL` hasta que el worker las mide, y `0` si no se pueden leer. `hash` es el SHA-256 del archivo guardado (ya saneado) e identifica copias exactas dentro del workspace; en las imágenes anteriores a la columna es `NULL` hasta que el worker lo calcula, y vacío si el archivo no existe. Su índice `(workspace_id, hash)` no es único, porque pueden quedar copias anteriores. `tags` (`TEXT[]`, índice GIN) son textos libres como `cliente:acme`, en minúsculas, sin repetir y de hasta 50 caracteres (`normalize_tag` en `schemas.py`). Pertenecen a la imagen, no a la task: se ven en todos los proyectos que la comparten. No hay catálogo, así que un tag existe mientras alguna imagen lo use. No confundir con `LabelingJob.tag`, que es el nombre del job.
- **LabelingJob**: lote de trabajo asociado a un proyecto, con estado y asignado opcional.
- **Task**: relación entre recurso, job y proyecto. Guarda anotaciones en `data`, el indicador `done` y el split opcional `train`, `valid` o `test`. La combinación `(resource_id, project_id)` es única.
- **ModelRecord** (`models`): modelo de preetiquetado de un proyecto con `name`, `method` (`api`, `llm` o `yolo`; catálogo `MODEL_METHODS` y tipos de proyecto admitidos en `MODEL_METHOD_PROJECT_TYPES` de `domain.py`), `url` (endpoint en `api`, URL base del proveedor en `llm`, vacía en `yolo`), `api_key` (secreto saliente opcional en `api`, token obligatorio en `llm`; se guarda cifrado con AES-256-GCM como `enc:v1:` + base64url(nonce + texto cifrado + tag) usando `ENCRIPTION_SECRET_KEY` y `models.api_key` como datos asociados, se descifra solo al llamar al modelo y nunca se expone: las respuestas solo indican `has_api_key`), `token_ttl_minutes` (5–1440) y `config` JSON: `body` en `api`; `preset` (`claude`, `gemini` u `openai`), `model`, `effort` e `instructions` en `llm`; `confidence`, `class_map` y la clave S3 de los pesos (`weights_key`, no expuesta) con `weights_name` y `class_names` (clases leídas del `.pt` al subirlo) en `yolo`. El método no cambia tras crear el modelo. Borrarlo elimina sus pesos, solicitudes y predicciones guardadas, no las anotaciones ya aplicadas.
- **PredictionRequest** (`prediction_requests`): solicitud de preetiquetado de un job. Guarda modelo, proyecto, `labeling_job_id` (sin FK, para conservar el historial), la lista `task_ids` enviada, el hash SHA-256 del token temporal, `expires_at`, `status`, `error` y `heartbeat_at`. Método API: `pending` → `received` | `completed` | `failed` (la API muestra `expired` si vence activa); el token solo autoriza esas tasks mientras está `pending`/`received` y vigente. LLM y YOLO: `queued` → `running` → `completed` | `failed`; `heartbeat_at` lo actualiza el worker por imagen.
- **Prediction** (`predictions`): resultado validado de un modelo para una task, con `request_id` y `data` en el formato de `Task.data`. Se conserva como historial; un reenvío de la misma task en la misma solicitud lo reemplaza.
- **IntegrationCredential** (`integration_credentials`): API key de otra app conectada a un workspace de CVLabeler. Hoy solo `provider=roboflow`; cada key de Roboflow pertenece a un único workspace suyo (`external_workspace`, con su `name`), así que hay una fila por workspace externo y conectar de nuevo el mismo reemplaza la key. `api_key` se guarda cifrada con AES-256-GCM como en `models.api_key`, con `integration_credentials.api_key` como datos asociados, y nunca se expone.
- **ImportJob** (`import_jobs`): importación en cola desde `roboflow` o `roboflow_universe` (`IMPORT_SOURCES` en `domain.py`). Guarda la conexión usada (`credential_id`, `SET NULL` al borrarla), `external` (`mode` `clone` o `version`, workspace, proyecto, versión (`null` al clonar), nombres, tipo y formato de export de Roboflow y `project_type` de CVLabeler), `project_name`, `target_project_id` (`SET NULL` si se borra el proyecto), `labeling_job_id` (sin FK; `NULL` al clonar, que crea varios jobs), progreso `total`/`processed`/`skipped`, `message` con avisos, `error`, `heartbeat_at` y `status` `queued` → `running` → `completed` | `failed`.
- **DatasetVersion**: snapshot inmutable de un dataset. Congela las anotaciones y el split de las tasks de los jobs en estado `dataset`. Las versiones nuevas guardan en S3 un raw canónico formado por `raw/annotations.json` (con tipo de proyecto, clases, splits y dimensiones) y las imágenes bajo `raw/images/` (sus bytes originales, o JPEG nuevos si la versión tiene preprocesado de imágenes); `key` apunta al JSON y `compression` queda en `zip` como valor de compatibilidad; el cliente elige ZIP o TAR.GZ en cada descarga. Los archivos de descarga van aparte, en `VersionExport`. `token` habilita la descarga sin sesión hasta `token_expires_at` (7 días, renovable con `POST /api/versions/{id}/token`; las versiones anteriores a esta columna tienen token sin fecha y deben rotarlo). Se numera secuencialmente por proyecto. La crea el worker: `status` `queued` → `running` → `completed` | `failed`, `processed` (ítems ya copiados, para la barra de progreso), `message` con las imágenes omitidas, `error`, `heartbeat_at` y `config` (nombre del proyecto, clases resueltas, augmentations y preprocesado, congelados al pedirla).
- **VersionItem**: fila del snapshot: referencia a la task origen (pasa a `NULL` si se elimina), split congelado, `data` copiada y `thumb` (miniatura propia de la versión en S3, que se asigna al terminar de crearla, para que el preview no dependa de la task viva) y `augmented_thumb` (la de su primera copia aumentada, o `NULL`). Las imágenes se copian dentro del prefijo de la versión, por lo que tampoco dependen del recurso original.
- **VersionExport** (`version_exports`): archivo de descarga de una versión, único por versión, `export_format` y `compression`. `key` es su clave en S3 (`downloads/` dentro del prefijo de la versión, distinta cada vez que se regenera), con progreso `total`/`processed`, `error`, `heartbeat_at` y `status` `queued` → `running` → `completed` | `failed`. Al llegar `expires_at` el worker borra la fila y el archivo. Se elimina en cascada con la versión.
- **ProjectOperation** (`project_operations`): fusión de proyectos (`kind=merge`) o copia de etiquetas (`copy_labels`) en cola. Guarda `target_project_id` y `source_project_ids` (sin FK, para conservar el historial) con sus nombres, `params` (los de la copia), progreso `total`/`processed`, `result` (`job_id`, `copied` y `skipped` en las copias), `error`, `heartbeat_at` y `status` `queued` → `running` → `completed` | `failed`.
- **PendingDeletion** (`pending_deletions`): objeto S3 por borrar, sin relación con otras tablas. `key` es la clave de una imagen (incluye su miniatura) o de unos pesos, o un prefijo completo si termina en `/`. Lo borra el worker y la fila se elimina cuando S3 lo confirma.
- **ProjectTypeRecord / StatusRecord / ResourceTypeRecord**: catálogos relacionados con los enums del dominio.

Los identificadores de usuarios, workspaces y tasks son `UUID` nativos en PostgreSQL y strings en Python y en la API (`Uuid(as_uuid=False)`); en las entradas HTTP usa `UuidStr` (`schemas.py`), que responde 422 si están mal formados. Proyectos, recursos (`BIGINT`) y jobs usan identificadores enteros autoincrementales. Los datos estructurados se guardan como `JSONB`, que no conserva el orden de las claves ni admite el carácter nulo, y todas las fechas como `TIMESTAMPTZ`. Respeta estas diferencias en esquemas, URLs y tipos TypeScript.

## Enums y catálogos

La fuente de valores es `src/cvlabeler/domain.py`:

| Enum | Valores |
| --- | --- |
| `ProjectType` | `1 = BOUNDING_BOXES`, `2 = CLASSIFICATION`, `3 = KEYPOINTS`, `4 = IMAGE_CAPTIONING`, `5 = INSTANCE_SEGMENTATION`, `6 = SEMANTIC_SEGMENTATION`, `7 = MULTILABEL_CLASSIFICATION`, `8 = VISUAL_QA` |
| `JobStatus` | `0 = UNASSIGNED`, `1 = IN_PROGRESS`, `2 = REVIEW`, `3 = DATASET` |
| `ResourceType` | `1 = IMAGE`, `2 = VIDEO` (solo en `VIDEO_PROJECT_TYPES`: captioning y preguntas y respuestas; una descripción o unas respuestas para el video entero) |

Los diccionarios `*_NAMES` convierten estos valores a nombres de API/UI. `initialize_database()` inserta nombre y descripción en las tablas de catálogo. Al cambiar un enum, sincroniza como mínimo el enum, nombres, descripciones de seed, tipos TypeScript, lógica de transiciones y comentarios de `database.sql`. No reutilices IDs numéricos ya publicados.

El preetiquetado admite el método `api` en todos los tipos de proyecto, `llm` en bounding boxes (cajas) y captioning, y `yolo` en bounding boxes (cajas o polígonos de segmentación), segmentación de instancias y semántica (solo pesos `-seg`, polígonos) y clasificación.

## Formato de anotaciones

`Task.data` guarda una lista `annotations` para cajas, polígonos, máscaras, keypoints y clasificación; captioning añade `caption` y preguntas y respuestas `qa`, ambos con la lista vacía:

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

- Las anotaciones aplicadas por un modelo llevan `source: "model"`, `model_id` (sin FK: puede apuntar a un modelo borrado, y no se copia a otros proyectos) y, si el modelo la informa, `confidence` (0–1). Las humanas no tienen estos campos. El editor los quita al modificar la forma o la clase; confirmar la imagen sin editarla los conserva. Sin `source`, el backend descarta los otros dos. El caption no guarda procedencia, ni tampoco lo aplicado antes del 2026-12-27.
- En keypoints, cada anotación usa `type: "keypoints"`, las mismas dimensiones de una caja y `keypoints: [{x, y}]`. La cantidad y el orden deben coincidir con `classes[].keypoints`; cada punto debe quedar dentro de la caja. `classes[].skeleton` guarda las conexiones como pares de índices 1-based sobre esa plantilla, admite grafos y ciclos, y se usa tanto al dibujar como en el skeleton COCO; si falta, se conserva la cadena secuencial por compatibilidad. `classes[].skeleton_positions` guarda la disposición visual de los nodos del editor como pares porcentuales `[x, y]` entre 0 y 100, sin afectar las anotaciones ni el export COCO. `classes[].keypoint_colors` guarda un color `#rrggbb` o `null` por punto, en el mismo orden que `keypoints`; `null`, o la ausencia del campo, usa el color de la clase. Solo afecta a la interfaz: el raw de las versiones lo conserva con las clases, COCO y YOLO no lo incluyen.
- En clasificación, la lista contiene exactamente una anotación `{id, class_id, type: "classification"}` al marcar la imagen como terminada; no tiene coordenadas.
- En clasificación multietiqueta, la lista contiene una anotación `{id, class_id, type: "classification"}` por clase, sin repetirlas. Con `done=true` puede estar vacía: ninguna clase corresponde a la imagen.
- En preguntas y respuestas no hay clases: `Task.data` contiene `annotations: []` y `qa: [{id, question, answer}]`, con hasta 100 pares, preguntas de 500 caracteres y respuestas de 2000. `answer` es un texto, o una lista de textos en las preguntas de varias opciones; sin responder es siempre `""`. Con `done=true` hay al menos un par y todos tienen pregunta y respuesta; con `done=false` se admiten incompletos. Cada par guarda el texto de su pregunta, así que cambiar `project_metadata.questions` no altera lo respondido. Esa lista (hasta 100, sin textos repetidos) contiene `{text, type, options}`: `type` es `text` (respuesta libre, `options` vacío), `single` (una opción) o `multiple` (varias), y los dos últimos llevan de 2 a 50 opciones de hasta 200 caracteres, distintas sin contar mayúsculas. Las guardadas como texto suelto, anteriores a los tipos, se leen como `text` (`project_questions`). Las respuestas a preguntas cerradas usan la escritura y el orden de las opciones; las preguntas propias de una imagen no tienen opciones. `qa` no guarda procedencia de modelo.
- En captioning no hay clases ni anotaciones espaciales: `Task.data` contiene `annotations: []` y `caption` (texto no vacío, hasta 2000 caracteres, cuando `done=true`).
- Todas las coordenadas y dimensiones están normalizadas respecto al ancho/alto de la imagen, no en píxeles.
- En las cajas, `x` e `y` representan la esquina superior izquierda. Las cajas guardadas antes de incorporar polígonos no tienen `type` y se siguen interpretando como `box`.
- El backend exige valores dentro de `[0, 1]`, ancho/alto positivos y que cada caja permanezca dentro de la imagen.
- Cada polígono tiene entre 3 y 1000 vértices `{x, y}` normalizados y no incluye dimensiones de caja.
- Las máscaras usan `type: "mask"` y `rings: [[{x, y}, …], …]`: contornos cerrados normalizados con relleno par-impar, así que un contorno dentro de otro es un hueco y puede haber varias partes separadas. Admiten de 1 a 500 contornos de al menos 3 vértices y 20 000 vértices en total. La caja que las envuelve (la «caja fantasma» del editor) se deriva de los contornos y no se guarda.
- Bounding boxes admite `box`, `polygon` y `mask`; los dos tipos de segmentación, `polygon` y `mask`. En segmentación de instancias cada anotación es un objeto y pueden solaparse. En segmentación semántica cada píxel tiene una sola clase: el editor mantiene una máscara por clase sin solapes, pero el backend no lo exige (un modelo o una importación pueden enviar varias formas por clase) y, si dos se solapan, en el export manda la última de la lista.
- `class_id` debe existir en `project_metadata.classes`; no es el ID del proyecto ni un índice arbitrario del cliente. Las clases se gestionan como mapeo del proyecto (nombre y color editables sin tocar anotaciones); los ids de clase eliminados no se reutilizan. Una clase usada solo puede eliminarse fusionándola explícitamente con otra o autorizando el borrado de sus anotaciones; las versiones conservan sus propios datos.
- `Task.done` se persiste junto con las anotaciones y alimenta los contadores de progreso. En bounding boxes, keypoints, segmentación y clasificación multietiqueta, una imagen nula (sin detecciones relevantes o sin ninguna clase) es una task con `done=true` y lista `annotations` vacía: cuenta como etiquetada y el export COCO la incluye como imagen de fondo sin anotaciones. Solo las tasks con `done=true` entran al dataset y a sus versiones; omitir una imagen en el editor la deja con `done=false`, sin un estado propio.
- El editor usa SVG `viewBox="0 0 1 1"` y `preserveAspectRatio="none"`; conserva la misma normalización al convertir coordenadas o exportar datos.

## Exportación JSON del timeline de video

El botón "Exportar timeline" del etiquetador de video descarga localmente un JSON (`version: 1`) sin llamar al backend. Incluye `video` (nombre, duración y fps), `coordinate_system: "normalized_0_1"`, `sampling` (modo, intervalo y tiempos), `classes`, `tracks` y `frames`.

Cada track guarda `id`, `class_id`, `shape` y sus `keyframes` con `time`, `visible`, caja `x`/`y`/`width`/`height` y, para polígonos, `points`. Un keyframe con `visible: false` marca el instante en que desaparece el objeto y su forma es la posición final hasta la que se interpola. Cada entrada de `frames` contiene `index`, `time` y las `annotations` interpoladas en ese instante, usando el mismo formato de cajas y polígonos de `Task.data`. Las coordenadas permanecen normalizadas entre 0 y 1.
