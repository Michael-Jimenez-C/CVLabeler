# API HTTP y reglas de flujo

Todas las rutas de backend tienen prefijo `/api`. Salvo login/logout, configuración de registro y registro, los endpoints de datos requieren una sesión válida. Las consultas de proyectos, recursos, jobs y tasks deben mantener joins o filtros por membresía del workspace.

La documentación interactiva de FastAPI está disponible en `/docs` cuando la aplicación está en ejecución.

## Endpoints

| Método y ruta | Responsabilidad |
| --- | --- |
| `POST /api/auth/login` | Valida credenciales y crea sesión |
| `POST /api/auth/logout` | Limpia la sesión |
| `GET /api/auth/me` | Devuelve el usuario autenticado y el workspace activo (`null` si ya no tiene ninguno) |
| `GET /api/auth/registration` | Indica públicamente si el registro abierto está habilitado |
| `POST /api/auth/register` | Crea una cuenta (siempre con workspace propio) e inicia sesión; con invitación también la agrega como `member` del workspace invitante |
| `PATCH /api/account` | Actualiza nombre y correo normalizado de la cuenta; 409 si el correo ya existe |
| `PATCH /api/account/password` | Verifica la contraseña actual, guarda el nuevo hash y cierra la sesión actual |
| `DELETE /api/account` | Cierra y anonimiza la cuenta con cuerpo `{"confirmation":"ELIMINAR"}`; elimina sus workspaces personales y exige transferir el rol si es la única admin de uno compartido |
| `GET /api/workspaces` | Lista los workspaces del usuario con su rol |
| `POST /api/workspaces` | Crea un workspace propio (rol `admin`) y lo deja activo; 409 si el nombre existe |
| `POST /api/workspaces/invitations/accept` | Acepta una invitación con la sesión activa: agrega al usuario como `member` y activa ese workspace; consume el token |
| `POST /api/workspaces/switch` | Cambia el workspace activo de la sesión; exige membresía |
| `GET /api/organization` | Detalle del workspace activo, rol y miembros |
| `PATCH /api/organization` | Renombra el workspace activo; solo admins y nombre único |
| `DELETE /api/organization` | Elimina el workspace activo y todos sus datos/archivos; solo admins y cuerpo `{"confirmation":"ELIMINAR"}`; conserva las cuentas |
| `POST /api/organization/invitations` | Genera una invitación temporal de un solo uso para el rol `member`; solo admins |
| `PATCH /api/organization/members/{user_id}` | Cambia el rol a `admin` o `member`; solo admins, conserva al menos un admin |
| `DELETE /api/organization/members/{user_id}` | Quita un miembro del workspace activo; solo admins, nunca a sí mismo ni al último admin |
| `GET /api/members` | Lista miembros del workspace activo |
| `GET /api/projects` | Lista proyectos visibles con progreso |
| `POST /api/projects` | Crea proyecto, clases y job inicial; solo admins |
| `GET /api/projects/{project_id}` | Detalle del proyecto y sus jobs |
| `PATCH /api/projects/{project_id}/classes` | Edita las clases del proyecto (renombrar, recolorear, añadir, eliminar o fusionar); solo admins |
| `DELETE /api/projects/{project_id}` | Elimina proyecto, jobs y tareas; conserva recursos/imágenes; solo admins |
| `POST /api/projects/{project_id}/versions` | Crea una versión: congela anotaciones y splits de las tasks en dataset, genera el archivo y lo sube a S3 |
| `GET /api/projects/{project_id}/versions` | Lista las versiones del proyecto con conteos por split |
| `GET /api/versions/{version_id}` | Detalle de la versión, incluidos sus ítems y token de descarga |
| `DELETE /api/versions/{version_id}` | Elimina la versión, sus ítems y su archivo S3 |
| `GET /api/versions/{version_id}/download` | Transmite el archivo de la versión como adjunto; admite sesión o `?token=` vigente |
| `POST /api/versions/{version_id}/token` | Rota el token de descarga y extiende su expiración 7 días |
| `POST /api/projects/{project_id}/jobs` | Crea un job sin asignar |
| `GET /api/resources` | Lista recursos del workspace activo con paginación (`page`, `page_size`, máximo 100) y filtros `resource_type`, `project_id` u `orphans_only`; devuelve `items`, totales y páginas |
| `DELETE /api/resources` | Elimina en lote los recursos indicados que no tengan tasks; conserva los anclados y devuelve conteos `deleted`/`skipped` |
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

## Reglas de flujo que deben conservarse

- `POST /api/auth/login` limita a 5 intentos fallidos por correo; luego bloquea 10 minutos y el bloqueo se duplica en reincidencias hasta 1 hora (en memoria del proceso).
- `ALLOW_NEW_USERS=false` (predeterminado) cierra `POST /api/auth/register` salvo que reciba una invitación válida. Todo registro crea un workspace personal (`Espacio de {email}`, rol `admin`); si hay token de invitación, además agrega al usuario como `member` del workspace invitante. El token se compara mediante su hash, caduca en 7 días y se consume en la misma transacción del registro o de la aceptación (`POST /api/workspaces/invitations/accept`, para usuarios ya registrados con sesión activa), por lo que no puede reutilizarse.
- El workspace activo se guarda en la sesión (`workspace_id`). Las consultas de proyectos, recursos, jobs, tasks y miembros se acotan a ese workspace; si la sesión no lo tiene, se resuelve a la primera membresía del usuario y se persiste. `POST /api/workspaces/switch` cambia el activo y exige membresía del usuario en el workspace destino. Tras borrar el workspace activo se adopta otra membresía disponible; si no queda ninguna, `GET /api/auth/me` devuelve `workspace_id: null` y el usuario puede crear un workspace nuevo.
- El menú Organización (`/organization`) permite a los admins renombrar el workspace, generar enlaces `/invite?token=...`, cambiar roles y eliminar miembros (no a sí mismos ni al último admin). Tampoco se puede degradar al último admin. Las invitaciones siempre agregan el rol `member`; no hay historial ni revocación de invitaciones.
- Todos los miembros ven todos los proyectos del workspace y conservan el flujo de jobs, carga, anotación, revisión y versiones. Solo los admins pueden crear o eliminar proyectos. El rol no restringe proyectos individuales.
- `DELETE /api/organization` exige el cuerpo `confirmation=ELIMINAR` y rol admin. Elimina membresías, invitaciones, proyectos, jobs, tasks, recursos, modelos/predicciones y versiones del workspace, junto con imágenes, exports y miniaturas de S3. No elimina usuarios ni sus otros workspaces. La confirmación es una protección adicional: la acción sigue siendo irreversible.
- `PATCH /api/account` normaliza nombre/correo con las mismas validaciones del registro y rechaza correos duplicados. `PATCH /api/account/password` exige la contraseña actual y una nueva de 8 a 128 caracteres; limpia la sesión actual. Las demás sesiones firmadas existentes no se revocan centralmente porque la sesión se guarda en cookies sin estado en servidor.
- `DELETE /api/account` exige `confirmation=ELIMINAR`. Borra por completo los workspaces donde el usuario es la única persona y sus archivos S3, reutilizando la misma operación del borrado de Organización. En workspaces compartidos elimina solo su membresía, quita sus asignaciones y elimina las invitaciones que creó; responde 409 si es la única admin de un workspace con otras personas. La fila de usuario se anonimiza y queda sin hash de contraseña válido para preservar referencias de versiones sin datos personales; `current_user` rechaza ese estado, por lo que ninguna sesión anterior conserva acceso. La sesión actual se limpia y el correo original vuelve a quedar disponible.
- Las imágenes subidas se re-codifican con Pillow (`sanitize_image` en `application/service.py`): solo PNG/JPG/WEBP reales, máximo 25 MB, y el Content-Type lo decide el servidor. Las imágenes se sirven con streaming desde S3 y cabeceras `nosniff` + CSP sin scripts.
- Crear un proyecto exige al menos una clase y crea el job `Lote inicial` sin asignar.
- Las clases se editan en la vista "Clases" del proyecto (`/projects/{id}/classes`, `PATCH /api/projects/{id}/classes`, solo admins) con la lista completa deseada: las entradas con `id` existente se renombran/recolorean sin tocar las anotaciones (que solo guardan `class_id`); las entradas sin `id` reciben el siguiente id libre y los ids eliminados nunca se reutilizan. No se pueden repetir nombres. Para eliminar una clase usada hay que indicar explícitamente `merges: {id_origen: id_destino}` (reasigna sus anotaciones) o incluir su id en `delete_annotations` (las borra y marca como pendientes las imágenes que queden vacías); sin una de esas instrucciones responde 422. Estos cambios solo afectan las tasks actuales, nunca las versiones congeladas. `project_dict` incluye `class_counts` con el número de anotaciones por clase.
- Subir imágenes a un job lo asigna al usuario actual y lo pasa a `in_progress`.
- Solo se pueden subir imágenes a jobs `unassigned` o `in_progress`: el backend rechaza la subida con 409 si el job está en `review` o `dataset`, y el frontend oculta los botones de subida en esos estados.
- El menú "Subir datos" del sidebar (`/projects/{id}/upload`, página `Upload.tsx`) crea un job nuevo con nombre e imágenes (`createJobWithImages` en `api.ts`, que sube en lotes de 100 por el límite del endpoint) y navega al job creado; admite arrastrar y soltar.
- Al soltar un video (MIME `video/*` o extensión mp4/webm/mov/m4v/mkv; uno a la vez), `VideoUpload.tsx` muestra un paso intermedio con dos opciones, ambas con extracción de frames en el cliente (`<video>` + `<canvas>`, JPEG) y muestreo cada N segundos o cada N frames (fps estimado con `requestVideoFrameCallback` durante la reproducción): (1) "Dividir en frames" convierte el video en imágenes de la lista normal; (2) "Etiquetar video y dividir" reutiliza el shell del etiquetador (clases `.annotator`: panel de clases/objetos, stage con SVG, tool rail, atajos B/V/Supr/Espacio) para dibujar cajas y polígonos con keyframes por objeto (herramientas B/P como el etiquetador), interpola linealmente entre keyframes (`shapeAt`; la forma existe desde su primer keyframe "on" en adelante y tras el último conserva la última posición; los polígonos solo interpolan punto a punto cuando ambos keyframes tienen el mismo número de vértices, si no, la forma persiste hasta el siguiente keyframe); el timeline tiene una pista por objeto y sus marcadores se pueden seleccionar para saltar al tiempo exacto y editar ese keyframe sin crear uno nuevo; el menú contextual de cada marcador (clic derecho o botón de la barra) permite cambiar su tiempo o eliminarlo; "Exportar timeline" descarga un JSON con tracks, keyframes y frames interpolados sin crear un job; arrastrar la forma, redimensionar con los anchors o mover vértices (`.resize-handle`, mismo patrón del etiquetador) crea/actualiza el keyframe del tiempo actual, y eliminar (`Supr` o el rail) inserta un keyframe `off` que hace desaparecer el objeto desde ese instante sin borrar su historia (dibujar de nuevo con el objeto seleccionado lo revive; el trash de la lista de objetos sí elimina el track completo); al finalizar sube los frames y guarda las formas interpoladas de cada frame (`type: "box"` o `"polygon"`) con `PUT /api/tasks/{id}/annotations` (`done=true` solo en frames con formas). Todo ocurre en el frontend; el backend no tiene endpoints de video.
- Mover un job a `unassigned` elimina su asignación; moverlo a otro estado asigna al usuario actual si no tenía asignado.
- Las transiciones de estado están restringidas por `ALLOWED_JOB_TRANSITIONS` en `domain.py`: `unassigned` solo pasa a `in_progress`; `in_progress` puede volver a `unassigned` o pasar a `review`/`dataset`; `review` vuelve a `in_progress` o avanza a `dataset`; `dataset` solo vuelve a `unassigned` o `review`. `PATCH /api/jobs/{id}` rechaza el resto con 409 y el board, el menú del job y el selector de `JobGrid` solo ofrecen los destinos permitidos.
- Al mover un job a `review` o `dataset`, se solicitan proporciones enteras `train`/`valid`/`test` que sumen 100 (70/20/10 por defecto) y se reasignan aleatoriamente todas sus tasks con conteos lo más próximos posible a esas proporciones; con `keep_splits=true` se conservan los splits existentes y solo cambia el estado.
- La autoasignación conserva el job y lo pasa a `in_progress`.
- Los jobs se pueden renombrar (`PATCH` con `tag`) y fusionar dentro de la misma columna (`POST /api/jobs/{id}/merge`): el board ofrece el modal de fusión, que conserva el job seleccionado con más imágenes, mueve todas las tasks (con anotaciones y splits) al destino y elimina los jobs origen.
- En un job en `review`, el editor entra en modo revisión: solo lectura con un panel flotante para aprobar o rechazar cada imagen (`POST /api/tasks/{id}/review` cambia `done` sin tocar las anotaciones). Desde `JobGrid`, "Finalizar revisión" (`POST /api/jobs/{id}/finish-review`) manda las aprobadas a `dataset` y las rechazadas a un job `· rechazadas` en `in_progress` con el mismo asignado; si todas se rechazan, el job entero vuelve a `in_progress`.
- La asignación de equipo crea un job por persona, reparte las tasks en orden cíclico conservando sus anotaciones y splits, y elimina el job original.
- Eliminar un proyecto conserva sus imágenes como recursos sin proyecto; eliminar un job sí elimina sus recursos y archivos S3. No unifiques estos comportamientos sin una migración y una decisión explícita de producto.
- Solo se pueden borrar desde Resources las imágenes que no estén asociadas a ninguna task. El borrado múltiple conserva las ancladas y devuelve cuántas se eliminaron y cuántas se omitieron.
- Exportar un proyecto se hace mediante **versiones** (`POST /api/projects/{id}/versions`): toma únicamente las tasks de los jobs en estado `dataset`, congela sus anotaciones y un reparto train/valid/test (nuevo con el slider o `keep_splits=true`), genera un ZIP o TAR.GZ (COCO v1.0; el registro `EXPORTERS` en `application/exporters.py` es el punto de extensión para otros formatos como YOLO), lo sube a `exports/{project_id}/versions/v{n}` y crea las filas snapshot en `dataset_versions`/`version_items`. `GET /api/versions/{id}/download` retransmite el archivo desde S3 con sesión o con el `token` de la versión. Eliminar una versión borra también su objeto S3; los exports ya no se sobreescriben entre sí. Las imágenes cuyas dimensiones no se puedan leer se omiten y se reportan en `skipped`. Cada versión copia hasta 12 miniaturas JPEG (máximo 256 px) bajo su propio prefijo S3; el detalle las sirve mediante `/api/versions/{version_id}/thumbs/{item_id}`, por lo que siguen disponibles aunque se elimine la task o el recurso original.
