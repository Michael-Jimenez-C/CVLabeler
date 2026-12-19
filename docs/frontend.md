# Frontend

No se usa React Router. `App.tsx` mantiene `window.location.pathname` como estado, usa `history.pushState`, escucha `popstate` y selecciona páginas mediante estas rutas:

| Ruta de UI | Componente |
| --- | --- |
| `/` | Login o `Projects` según la sesión |
| `/invite?token=...` | Enlace de invitación: sin sesión lleva al registro; con sesión, la SPA consume el token y agrega el workspace (`/register?token=...` sigue aceptándose por compatibilidad) |
| `/organization` | `Organization` |
| `/account` | `Account` |
| `/resources` | `Resources` |
| `/projects/{id}` | `ProjectBoard` |
| `/projects/{id}/classes` | `Classes` (edición, fusión y eliminación de clases, con confirmación y progreso para operaciones sobre anotaciones) |
| `/projects/{id}/versions` | `Versions` |
| `/projects/{id}/models` | `Models` (modelos de preetiquetado por método API, LLM o YOLO, solicitudes recientes con refresco automático mientras hay trabajo en cola y contrato API; solo admins crean, editan o eliminan, el rol se obtiene de `GET /api/organization`) |
| `/projects/{id}/upload` | `Upload` |
| `/jobs/{id}` | `JobGrid` |
| `/tasks/{uuid}` | `Annotator` |

Usa `frontend/src/api.ts` para solicitudes: agrega JSON `Content-Type` cuando corresponde, permite `FormData`, propaga `detail` como mensaje de error y trata respuestas 204 como vacías. Mantén sincronizados los contratos de `frontend/src/types.ts` con los esquemas y diccionarios de respuesta del backend.

El topbar de `Projects` muestra un botón con el workspace activo; su menú lista los workspaces del usuario (`GET /api/workspaces`, check en el activo, `POST /api/workspaces/switch` y recarga) y una fila "Crear workspace" (`POST /api/workspaces`, queda activo al crearse). El título usa el workspace activo que devuelve `GET /api/auth/me`. Si el usuario elimina su último workspace, `workspace_id` llega nulo y `Projects` muestra un formulario para crear uno nuevo sin volver a registrar la cuenta.

`AccountMenu` en `Layout.tsx` se comparte entre Proyectos, Recursos, Organización y Cuenta; abre `/account`, `/organization` o cierra sesión. `Account` separa perfil, contraseña, workspaces y Danger zone. El perfil usa `PATCH /api/account`; contraseña usa `PATCH /api/account/password` y vuelve al login porque el backend limpia la sesión. La sección Workspaces reutiliza listado, creación, cambio y Organización. El cierre usa `DELETE /api/account` y un modal que exige exactamente `ELIMINAR`.

`Organization` concentra la administración del workspace activo: edición de nombre, lista de miembros con selector de rol, eliminación de miembros, invitaciones y **Danger zone**. Los miembros sin rol admin solo consultan la lista. El borrado exige escribir exactamente `ELIMINAR`, advierte que se borran proyectos y archivos y recarga la SPA para adoptar otro workspace disponible o el estado sin workspace. En `Projects`, solo los admins ven las acciones para crear, eliminar, fusionar proyectos o copiar etiquetas; todos los miembros pueden abrirlos y etiquetar. El menú de cada tarjeta abre `ProjectMergeModal` (elige proyectos del mismo tipo para fusionarlos en el de la tarjeta, indica las clases que se crearán y recarga la lista) y, salvo en image captioning, `CopyLabelsModal` (proyecto destino del mismo tipo, clases a copiar con su clase destino —por defecto la homónima o “Crear”, y en keypoints solo las de igual número de puntos—, opción de incluir imágenes sin esas clases y nombre del job; al terminar navega al job creado).

## Convenciones de interfaz

- **Formularios que suben archivos:** usan siempre el diseño de la página «Subir datos» mediante `components/FileDropzone.tsx` (zona de arrastrar y soltar con icono, título, formatos aceptados y botón «Seleccionar archivo(s)»), seguido de la lista `.upload-list` con los archivos elegidos y la opción de quitarlos. No se usan `<input type="file">` visibles. Lo aplican `Upload` y los pesos `.pt` de `Models`. Los botones de cabecera que abren el selector directamente (por ejemplo «Subir imágenes» en un job) no son formularios y no llevan zona de arrastre.

## Recursos del workspace

`Resources` muestra únicamente los recursos del workspace activo, en páginas de 100 obtenidas del backend. Permite filtrar por tipo de recurso, proyecto o recursos sin proyecto. La selección conserva los recursos elegidos al cambiar de página; “Seleccionar todo en esta página” agrega o quita solo los visibles y el contador incluye todas las páginas. El borrado individual o múltiple exige confirmación y solo elimina recursos sin tasks: si la selección incluye recursos anclados, el diálogo indica cuántos se conservarán.

Los repartos train/valid/test usan `SplitModeSelector` para alternar entre conservar los splits actuales y definir unos nuevos; solo esta segunda opción despliega `SplitSlider`, cuyos dos límites se pueden arrastrar o ajustar con las flechas del teclado. El mismo comportamiento aplica al modal de transición de jobs y al de creación de versiones.

El modal de creación de versiones usa tarjetas para elegir **Sin augmentation** o **Con augmentation**. Esta segunda opción permite generar de 1 a 10 copias por imagen de entrenamiento y muestra las aumentaciones disponibles como tarjetas: Crop, Rotation, Shear, Hue, Horizontal/Vertical Flip, Brightness/Contrast, Gaussian Blur, Gaussian Noise y Grayscale. Elegir una abre directamente su configuración con la imagen original junto a la transformada; los cambios actualizan la preview y solo se agregan al pulsar **Agregar**. Cada tipo desaparece del selector mientras esté en la secuencia y reaparece si se elimina su paso. Los pasos agregados muestran su orden y un botón **Configurar** para volver a abrir la preview y editarlos. La preview permite cambiar la muestra con `seed`, envía únicamente ese paso a `POST /api/projects/{id}/augmentations/preview` y el parámetro `original=true` devuelve el JPEG original para la comparación. El envío de la versión usa `augmentations` y `augmentation_copies` en `POST /api/projects/{id}/versions`. Las versiones nuevas se almacenan como raw canónico y el modal de descarga permite elegir Raw, COCO o YOLO (este último para bounding boxes/polígonos/keypoints) tanto para descarga directa como para la URL con token. Para estas versiones también se elige el contenedor ZIP sin compresión o TAR.GZ. Ambos se generan en streaming y reutilizan durante 5 horas la copia temporal del mismo formato/contenedor guardada en S3 por la primera descarga. Las versiones antiguas conservan su contenedor original y no muestran ese selector.

## Imágenes de un job

`JobGrid` solicita las imágenes en páginas de 100 mediante `GET /api/jobs/{id}?page=N&page_size=100`. Los filtros Todas, Sin etiquetar y Etiquetadas se aplican en el backend con `done`, reinician la página y muestran los totales globales del job. La navegación Anterior/Siguiente cambia de página sin cargar el resto de las tasks; los contadores de progreso y de cierre de revisión no dependen de la página visible.

`JobGrid` muestra **Preetiquetar** cuando el proyecto tiene modelos utilizables (método habilitado en `GET /api/model-options` y, en YOLO, con pesos) y el job admite cambios (`unassigned`/`in_progress`). El modal muestra los modelos como una lista de opciones seleccionables (nombre, método y modelo, pesos o URL) y llama a `POST /api/jobs/{id}/prelabel`. En API espera la respuesta con una barra de progreso y resume resultados aceptados, aplicados y rechazados, o indica que el modelo los enviará después. En LLM y YOLO informa que la solicitud quedó en cola para el worker. Al terminar recarga las tasks.

El formulario de `Models` cambia según el método: API (URL, API key, vigencia del token y body JSON personalizado), LLM (proveedor con Claude como preset principal, Gemini o compatible con OpenAI, URL base, modelo, token, esfuerzo e instrucciones adicionales) y YOLO (pesos `.pt` subidos con `PUT /api/models/{id}/weights`, confianza mínima, mapeo de clases `nombre_yolo = clase` y una nota que recomienda el método API para un control más personalizado). Los métodos que el tipo de proyecto no admite aparecen deshabilitados y YOLO no aparece con `YOLO_DEVICE=none`. Tras subir unos pesos, `ModelClassesModal` muestra las clases del modelo (`config.class_names`), marca las que ya están en el proyecto y agrega las seleccionadas con `POST /api/models/{id}/classes`; el botón de etiquetas de cada modelo lo vuelve a abrir.

## Editor de anotaciones

`Annotator.tsx` concentra el estado y las interacciones de los cuatro tipos de proyecto. El modal de creación en `Projects.tsx` permite elegir Bounding boxes, Clasificación, Keypoints o Image captioning; keypoints solicita una plantilla inicial común y captioning omite las clases.

- Dibujo de cajas mediante pointer events y captura del puntero; dibujo de polígonos agregando vértices con clics y cierre sobre el primer vértice.
- En proyectos keypoints, cada clase define una plantilla de nombres y un esqueleto editable desde la vista Clases. El panel Esqueleto muestra un grafo visual cuyos nodos se pueden arrastrar para acomodar y conservar su disposición; pulsar dos nodos alterna su conexión y pulsar una arista la elimina, sin limitarse a una cadena o árbol. Dibujar la caja activa la colocación secuencial de puntos dentro de ella; las aristas siguen el esqueleto configurado, se pueden arrastrar individualmente y acompañan los movimientos/redimensionados de la caja. No se puede guardar ni cambiar de imagen con una plantilla incompleta. `K` activa los puntos.
- Clasificación presenta las clases como opciones de selección única para toda la imagen; image captioning presenta un textarea de hasta 2000 caracteres. Ambos conservan autoguardado, navegación, atajo `Ctrl+S` y el flujo de revisión.
- Selección y movimiento de formas espaciales; redimensionado de cajas por esquinas y bordes y edición de vértices individuales en polígonos.
- Tamaño mínimo normalizado `0.005` para cajas y límites de imagen para ambas formas.
- Zoom entre 50 % y 300 %.
- Cambio de clase, lista de objetos, borrado y navegación entre tasks del mismo job.
- Autoguardado: 2 s después del último cambio en las anotaciones, y también al navegar a otra imagen del job (si el guardado falla, la navegación se cancela y se muestra el error). Un polígono sin cerrar bloquea el guardado automático y la navegación.
- Indicador de estado junto al nombre de la imagen ("Guardando…", "Guardado", "Cambios sin guardar").
- Guardado con `Ctrl+S` o `Cmd+S`; caja con `B`, polígono con `P`, seleccionar con `V` o `Ctrl`, eliminar con `Delete`/`Backspace`, clases con teclas numéricas y cierre del selector con `Escape`.
- Navegación entre imágenes del job con `←` (anterior) y `→` (siguiente), también en revisión, con el mismo guardado y validación que los botones del encabezado. Las flechas no navegan mientras se escribe en un campo de texto (caption), se arrastra una forma, se guarda, se carga otra imagen o está abierto el modal de imagen nula.
- Marcado de imagen nula (sin detecciones relevantes) con `N` o el botón del rail: guarda la lista de anotaciones vacía con `done=true`, por lo que cuenta como etiquetada en los contadores. Si la imagen ya tiene anotaciones, un modal confirma que se borrarán antes de marcarla.
- Durante el dibujo de un polígono, `Backspace` elimina el último vértice y `Escape` cancela el borrador; no se puede guardar hasta cerrarlo o cancelarlo.

Al modificar el editor, verifica tanto las coordenadas guardadas como las interacciones con ratón/puntero, atajos, cambio de imagen y estados sucio/guardando/error. No conviertas coordenadas a píxeles en la API ni persistas borradores locales como si ya estuvieran guardados.
