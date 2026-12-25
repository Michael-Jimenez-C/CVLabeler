# Frontend

No se usa React Router. `App.tsx` mantiene `window.location.pathname` como estado, usa `history.pushState`, escucha `popstate` y selecciona páginas mediante estas rutas:

| Ruta de UI | Componente |
| --- | --- |
| `/` | Login o `Projects` según la sesión |
| `/invite?token=...` | Enlace de invitación: sin sesión lleva al registro; con sesión, la SPA consume el token y agrega el workspace (`/register?token=...` sigue aceptándose por compatibilidad) |
| `/organization` | `Organization` |
| `/account`, `/account/{password,workspaces,api-keys,danger}` | `Account`, con una sección por ruta |
| `/resources` | `Resources` |
| `/import/roboflow` | `RoboflowImport` (conexión de API keys de Roboflow, workspaces conectados, proyectos y versiones a importar; solo admins) |
| `/import/roboflow-universe` | `RoboflowUniverseImport` (clonado de un proyecto público de Roboflow Universe por URL o `workspace/proyecto`; solo admins) |
| `/projects/{id}` | `ProjectBoard` |
| `/projects/{id}/dataset` | `Dataset` (imágenes de todos los jobs con filtros y acciones en lote) |
| `/projects/{id}/health` | `Health` (balance de clases, mapa de calor, tamaños y anotaciones sospechosas) |
| `/projects/{id}/classes` | `Classes` (edición, fusión y eliminación de clases, con confirmación y progreso para operaciones sobre anotaciones) |
| `/projects/{id}/versions` | `Versions` |
| `/projects/{id}/models` | `Models` (modelos de preetiquetado por método API, LLM o YOLO, solicitudes recientes con refresco automático mientras hay trabajo en cola y contrato API; solo admins crean, editan o eliminan, el rol se obtiene de `GET /api/organization`) |
| `/projects/{id}/upload` | `Upload` |
| `/jobs/{id}` | `JobGrid` |
| `/tasks/{uuid}` | `Annotator` |

Usa `frontend/src/api.ts` para solicitudes: agrega JSON `Content-Type` cuando corresponde, permite `FormData`, propaga `detail` como mensaje de error y trata respuestas 204 como vacías. Mantén sincronizados los contratos de `frontend/src/types.ts` con los esquemas y diccionarios de respuesta del backend.

El topbar de `Projects` muestra un botón con el workspace activo; su menú lista los workspaces del usuario (`GET /api/workspaces`, check en el activo, `POST /api/workspaces/switch` y recarga) y una fila "Crear workspace" (`POST /api/workspaces`, queda activo al crearse). El título usa el workspace activo que devuelve `GET /api/auth/me`. Si el usuario elimina su último workspace, `workspace_id` llega nulo y `Projects` muestra un formulario para crear uno nuevo sin volver a registrar la cuenta.

`AccountMenu` en `Layout.tsx` se comparte entre Proyectos, Recursos, Organización y Cuenta; abre `/account`, `/account/api-keys`, `/organization` o cierra sesión. `Account` separa perfil, contraseña, workspaces, API keys y Danger zone. API keys (`components/ApiKeys.tsx`) lista, crea y revoca las keys propias, y muestra el token una sola vez al crearlo. El perfil usa `PATCH /api/account`; contraseña usa `PATCH /api/account/password` y vuelve al login porque el backend limpia la sesión. La sección Workspaces reutiliza listado, creación, cambio y Organización. El cierre usa `DELETE /api/account` y un modal que exige exactamente `ELIMINAR`.

`Organization` concentra la administración del workspace activo: edición de nombre, lista de miembros con selector de rol, eliminación de miembros, invitaciones y **Danger zone**. Los miembros sin rol admin solo consultan la lista. El borrado exige escribir exactamente `ELIMINAR`, advierte que se borran proyectos y archivos y recarga la SPA para adoptar otro workspace disponible o el estado sin workspace. En `Projects`, solo los admins ven las acciones para crear, eliminar, fusionar proyectos o copiar etiquetas; todos los miembros pueden abrirlos y etiquetar. El menú de cada tarjeta abre `ProjectMergeModal` (elige proyectos del mismo tipo para fusionarlos en el de la tarjeta, indica las clases que se crearán y recarga la lista) y, salvo en image captioning, `CopyLabelsModal` (proyecto destino del mismo tipo, clases a copiar con su clase destino —por defecto la homónima o “Crear”, y en keypoints solo las de igual número de puntos—, opción de incluir imágenes sin esas clases y nombre del job; al terminar navega al job creado, tras avisar de las imágenes omitidas por estar ya en el destino, si las hay).

## Importación desde Roboflow

En `Projects`, los admins ven **Importar**, que abre `/import/roboflow`. Las dos páginas de importación comparten `components/ImportShared.tsx`: cabecera con pestañas Roboflow / Roboflow Universe, `ImportForm` (modo «Clonar proyecto» o «Desde una versión» con la lista de versiones listas para exportar, destino «Crear un proyecto nuevo» o un proyecto existente del mismo tipo y nombre del proyecto nuevo) e «Importaciones recientes» (`GET /api/imports`, que se refresca cada 3 s mientras hay alguna en cola o en curso, con barra de progreso, avisos, errores y un botón al job creado o, al clonar, al proyecto).

`RoboflowImport` permite pegar una API key (campo de contraseña con botón para mostrarla; nunca se vuelve a leer del servidor), lista los workspaces conectados con la opción de desconectarlos y, al elegir uno, sus proyectos: los de tipo sin equivalente aparecen deshabilitados con el motivo. Al elegir un proyecto carga sus versiones y muestra `ImportForm`. `RoboflowUniverseImport` pide una URL de Universe o `workspace/proyecto`, elige con qué workspace conectado descargar si hay varios (sin ninguno remite a la otra página), resuelve el proyecto con `POST /api/integrations/roboflow/universe/resolve` y preselecciona la versión de la URL si la tenía.

## Importación de datasets COCO y YOLO

`Upload` acepta archivos sueltos, carpetas (`folders` en `FileDropzone`) y ZIP, incluido ZIP64 (`zip.ts`); no admite `.tar.gz`. Si hay algún `.json`, `.txt`, `.yaml` o `.names`, `parseDataset` (`dataset.ts`) convierte el dataset en el navegador y muestra un resumen; `uploadDataset` (`api.ts`) lo envía a `POST /api/workspaces/{id}/projects/{id}/labels` en lotes de hasta 100 imágenes o 200 MB. Si un lote falla se bloquean los cambios y «Continuar importación» sigue desde el último confirmado, sin duplicar imágenes.

- **Emparejado:** COCO por `file_name` relativo al JSON; YOLO por ruta (`images` → `labels`) o por el mismo nombre. Si la ruta no coincide se busca por nombre, solo cuando no es ambiguo. El split sale de las carpetas (`train`, `val`/`valid`, `test`) o del nombre del JSON. Si hay ambos formatos se usa COCO.
- **Clases:** solo se crean las que tienen anotaciones. YOLO necesita `names` en `data.yaml`, `classes.txt` o `*.names`; sin ellos no se importa.
- **Bounding boxes:** los contornos se importan como cajas salvo que se marque «Conservar los polígonos».
- **Segmentación:** varias partes forman una `mask` en instancias y polígonos separados en semántica. Un contorno de más de 1000 vértices se guarda como `mask`. Los objetos sin polígono, incluidas las máscaras RLE, se importan como su rectángulo.
- **Keypoints:** la cantidad debe coincidir con la clase del proyecto. Los puntos sin etiquetar quedan en el centro de la caja y se descartan los objetos sin ningún punto etiquetado.
- **Clasificación y captioning:** solo COCO; se toma la primera etiqueta o caption de cada imagen.
- **Pendientes y nulas:** una imagen sin anotaciones queda pendiente, salvo con un `.txt` de YOLO vacío, que la marca como nula.

## Convenciones de interfaz

- **Formularios que suben archivos:** usan siempre el diseño de la página «Subir datos» mediante `components/FileDropzone.tsx` (zona de arrastrar y soltar con icono, título, formatos aceptados y botón «Seleccionar archivo(s)»), seguido de la lista `.upload-list` con los archivos elegidos y la opción de quitarlos. No se usan `<input type="file">` visibles. Lo aplican `Upload` y los pesos `.pt` de `Models`. Los botones de cabecera que abren el selector directamente (por ejemplo «Subir imágenes» en un job) no son formularios y no llevan zona de arrastre.

## Imágenes repetidas

Las subidas avisan con `OmittedNote` de cuántas imágenes se omitieron por estar ya en el proyecto; al crear un job, `Upload` pasa el número en `/jobs/{id}?omitted=N`. `createJobWithImages` devuelve las tasks por posición del archivo, para que el etiquetado de video no guarde las formas en otro frame; las de los frames omitidos no se guardan.

## Recursos del workspace

`Resources` muestra únicamente los recursos del workspace activo, en páginas de 100 obtenidas del backend. Permite filtrar por tipo de recurso, tag, proyecto o recursos sin proyecto. La selección conserva los recursos elegidos al cambiar de página; “Seleccionar todo en esta página” agrega o quita solo los visibles y el contador incluye todas las páginas. El borrado individual o múltiple exige confirmación y solo elimina recursos sin tasks: si la selección incluye recursos anclados, el diálogo indica cuántos se conservarán. Una imagen compartida muestra un proyecto y `+N` por los demás.

Los repartos train/valid/test usan `SplitModeSelector` para alternar entre conservar los splits actuales y definir unos nuevos; solo esta segunda opción despliega `SplitSlider`, cuyos dos límites se pueden arrastrar o ajustar con las flechas del teclado. El mismo comportamiento aplica al modal de transición de jobs y al de creación de versiones. Al pasar a dataset, `SplitModal` cuenta solo las imágenes etiquetadas, avisa de cuántas pasarán a un job aparte y bloquea la acción si no hay ninguna.

El modal de creación de versiones usa tarjetas para elegir **Sin augmentation** o **Con augmentation**. Esta segunda opción permite generar de 1 a 10 copias por imagen de entrenamiento y muestra las aumentaciones disponibles como tarjetas: Crop, Rotation, Shear, Hue, Horizontal/Vertical Flip, Brightness/Contrast, Gaussian Blur, Gaussian Noise y Grayscale. Elegir una abre directamente su configuración con la imagen original junto a la transformada; los cambios actualizan la preview y solo se agregan al pulsar **Agregar**. Cada tipo desaparece del selector mientras esté en la secuencia y reaparece si se elimina su paso. Los pasos agregados muestran su orden y un botón **Configurar** para volver a abrir la preview y editarlos. La preview permite cambiar la muestra con `seed`, envía únicamente ese paso a `POST /api/projects/{id}/augmentations/preview` y el parámetro `original=true` devuelve el JPEG original para la comparación. El envío de la versión usa `augmentations` y `augmentation_copies` en `POST /api/projects/{id}/versions`. Las versiones nuevas se almacenan como raw canónico y el modal de descarga permite elegir Raw, COCO, YOLO (bounding boxes, segmentación de instancias y keypoints) o Máscaras PNG (segmentación semántica) tanto para descarga directa como para la URL con token. Para estas versiones también se elige el contenedor ZIP sin compresión o TAR.GZ. Ambos se generan en streaming y reutilizan durante 5 horas la copia temporal del mismo formato/contenedor guardada en S3 por la primera descarga. Las versiones antiguas conservan su contenedor original y no muestran ese selector.

## Imágenes de un job

Las cuadrículas de `JobGrid` y `Resources` y las portadas de proyecto piden las imágenes con `?thumb=true`; el editor usa siempre la original. Durante la carga, `JobGrid` y `ProjectBoard` muestran tarjetas de relleno con la clase `.placeholder` (las clases `skeleton-*` son del esqueleto de keypoints).

`JobGrid` solicita las imágenes en páginas de 100 mediante `GET /api/jobs/{id}?page=N&page_size=100`. Los filtros Todas, Sin etiquetar y Etiquetadas se aplican en el backend con `done`, reinician la página y muestran los totales globales del job. La navegación Anterior/Siguiente cambia de página sin cargar el resto de las tasks; los contadores de progreso y de cierre de revisión no dependen de la página visible.

`JobGrid` muestra **Preetiquetar** cuando el proyecto tiene modelos utilizables (método habilitado en `GET /api/model-options` y, en YOLO, con pesos) y el job admite cambios (`unassigned`/`in_progress`). El modal muestra los modelos como una lista de opciones seleccionables (nombre, método y modelo, pesos o URL) y llama a `POST /api/jobs/{id}/prelabel`. En API espera la respuesta con una barra de progreso y resume resultados aceptados, aplicados y rechazados, o indica que el modelo los enviará después. En LLM y YOLO informa que la solicitud quedó en cola para el worker. Al terminar recarga las tasks.

El formulario de `Models` cambia según el método: API (URL, API key, vigencia del token y body JSON personalizado), LLM (proveedor con Claude como preset principal, Gemini o compatible con OpenAI, URL base, modelo, token, esfuerzo e instrucciones adicionales) y YOLO (pesos `.pt` subidos con `PUT /api/models/{id}/weights`, confianza mínima, mapeo de clases `nombre_yolo = clase` y una nota que recomienda el método API para un control más personalizado). Los métodos que el tipo de proyecto no admite aparecen deshabilitados y YOLO no aparece con `YOLO_DEVICE=none`. Tras subir unos pesos, `ModelClassesModal` muestra las clases del modelo (`config.class_names`), marca las que ya están en el proyecto y agrega las seleccionadas con `POST /api/models/{id}/classes`; el botón de etiquetas de cada modelo lo vuelve a abrir.

## Tags de imágenes

`TagsModal` muestra los tags del workspace como checkboxes, con un campo para buscarlos o crear otros: marcar añade el tag a todas las imágenes y desmarcar lo quita; el estado intermedio indica que solo lo tiene una parte, que no cambia si no se toca. Se abre con **Añadir tag…** en el menú de cada job de `ProjectBoard` y con **Tags** en `JobGrid` (todas las imágenes del job), desde la selección de `Dataset` y `Resources`, y con el icono junto al nombre en `Annotator` (solo esa imagen). `Dataset` y `Resources` filtran por tag con `TagFilter`; las tarjetas los muestran con `TagList`. En la interfaz se llaman «tags» para no confundirlos con las etiquetas de anotación.

## Vista Dataset

`Dataset` muestra las imágenes de todos los jobs del proyecto, etiquetadas o no, en páginas de 100 (`GET /api/projects/{id}/tasks`) y con la misma tarjeta que `JobGrid` (`TaskCard`). Filtra por nombre, clase, split, tag y etiquetador, que es el asignado del job: no se registra quién dibujó cada anotación. La selección se conserva al cambiar de página y se vacía al cambiar un filtro, para no borrar imágenes que ya no se ven. Permite cambiar el split y los tags, mover a otro job y eliminar con confirmación, en lotes de 1000; si un lote falla, los anteriores ya están aplicados y sus imágenes salen de la selección. Las pestañas del proyecto están en `ProjectTabs` (`Layout.tsx`).

## Vista Salud

`Health` muestra `GET /api/projects/{id}/health` (criterios en `docs/api.md`) y oculta lo que no aplica: sin mapa de calor, objetos ni sospechosas en clasificación y captioning, y sin balance de clases en captioning. El mapa de calor se filtra por clase en el navegador, porque la respuesta trae una rejilla por clase. Las anotaciones sospechosas usan `TaskCard` con solo las señaladas y abren la imagen en el editor. Los gráficos son HTML y CSS, sin librería.

## Editor de anotaciones

`Annotator.tsx` concentra el estado y las interacciones de todos los tipos de proyecto. El modal de creación en `Projects.tsx` permite elegir Bounding boxes, Clasificación, Keypoints, Image captioning, Instance segmentation o Semantic segmentation; keypoints solicita una plantilla inicial común y captioning omite las clases.

- Dibujo de cajas mediante pointer events y captura del puntero; dibujo de polígonos agregando vértices con clics y cierre sobre el primer vértice.
- Segmentación con pincel (`M`) y borrador (`E`), en bounding boxes y en los dos tipos de segmentación (donde el pincel es la herramienta inicial y no hay cajas). Se pinta el área y, al soltar, queda una máscara rodeada por una caja fantasma discontinua que crece con el trazo; no es editable ni se guarda. El grosor (2–200 px de pantalla, por lo que ampliar el zoom da más precisión) se cambia en el panel superior o con `+`/`-` y `[`/`]`. Cada trazo es un paso del historial.
  - Bounding boxes e instancias: el pincel continúa la máscara o polígono seleccionado; `Escape`, **Nuevo objeto** o elegir una clase empiezan otro. El borrador actúa sobre la selección o, sin ella, sobre la máscara donde empieza el trazo; borrarla entera la elimina. Editar un polígono lo convierte en máscara.
  - Semántica: hay una máscara por clase. Pintar, cerrar un polígono, pegar o cambiar de clase suma el área a esa clase y la resta de las demás; el borrador quita cualquier clase. Las regiones no se mueven, y la caja fantasma solo aparece en la seleccionada.
  - `mask.ts` rasteriza la máscara en un canvas de 1024 a 2048 px de lado mayor, aplica el trazo y vuelve a extraer los contornos simplificados. El trazo en curso se dibuja en un canvas aparte sin pasar por React.
- En proyectos keypoints, cada clase define una plantilla de nombres y un esqueleto editable desde la vista Clases. El panel Esqueleto muestra un grafo visual cuyos nodos se pueden arrastrar para acomodar y conservar su disposición; pulsar dos nodos alterna su conexión y pulsar una arista la elimina, sin limitarse a una cadena o árbol. Debajo del grafo cada nodo tiene un selector de color y un botón para volver al color de la clase; ese color se usa en los puntos del editor, el indicador del siguiente punto y las miniaturas del job, mientras que la caja y las aristas mantienen el de la clase. Dibujar la caja activa la colocación secuencial de puntos dentro de ella; las aristas siguen el esqueleto configurado, se pueden arrastrar individualmente y acompañan los movimientos/redimensionados de la caja. No se puede guardar ni cambiar de imagen con una plantilla incompleta. `K` activa los puntos.
- Clasificación presenta las clases como opciones de selección única para toda la imagen; image captioning presenta un textarea de hasta 2000 caracteres. Ambos conservan autoguardado, navegación, atajo `Ctrl+S` y el flujo de revisión.
- Selección y movimiento de formas espaciales; redimensionado de cajas por esquinas y bordes y edición de vértices individuales en polígonos.
- Tamaño mínimo normalizado `0.005` para cajas y límites de imagen para ambas formas.
- Zoom entre 50 % y 300 %; al 100 % la imagen cabe entera en la ventana. `.canvas-document` debe medir exactamente lo mismo que la imagen visible, porque las coordenadas se dibujan y se leen respecto a él: su ancho sale de la proporción real de la imagen, y no se debe limitar el `<img>` con `max-height` u `object-fit`.
- Cambio de clase, lista de objetos, borrado y navegación entre tasks del mismo job.
- Historial de hasta 100 pasos por imagen (`remember()` antes de cada cambio, `restore()` para moverse): `Ctrl+Z` deshace y `Ctrl+Y`/`Ctrl+Shift+Z` rehace en todos los tipos de proyecto. Un arrastre o una ráfaga de escritura cuentan como un paso, y también se deshacen vértices, keypoints, pegados, preetiquetados y la marca de nula. Se reinicia al cambiar de imagen.
- Selección múltiple (`selectedIds`): con la herramienta de selección (`V`, o `Ctrl` mantenido), arrastrar desde una zona vacía dibuja un recuadro que selecciona las formas cuyo rectángulo envolvente toca. `Shift` suma a la selección, permite empezar el recuadro encima de una forma y, sin arrastrar, agrega o quita la pulsada (también en la lista de objetos); `Ctrl+A` selecciona todas. Copiar, eliminar, mover y cambiar de clase con las teclas numéricas actúan sobre todo el grupo como un único paso del historial; al mover, el grupo se detiene entero en el borde. Redimensionar, editar vértices o keypoints y el selector de etiqueta requieren una sola forma. En keypoints, el cambio de clase en grupo omite las que no comparten plantilla.
- Copiar y pegar entre imágenes del mismo proyecto: `Ctrl+C` copia las anotaciones seleccionadas, o todas si no hay ninguna (`Escape` quita la selección); el botón copia siempre todas. `Ctrl+V` agrega lo copiado con ids nuevos y en la misma posición, lo deja seleccionado, omitiendo las formas idénticas ya presentes; en clasificación y captioning reemplaza la clase o el texto. En el textarea de captioning `Ctrl+C`/`Ctrl+V` son los del navegador y se usan los botones. El portapapeles vive en memoria y se pierde al recargar.
- **Preetiquetar** (robot) abre `TaskPrelabelModal`, que usa los mismos modelos que el job (`components/PrelabelModels.tsx`) para la imagen actual y consulta la solicitud hasta tener respuesta. El resultado reemplaza el contenido, se puede deshacer y queda «Sin confirmar». Al cerrar el modal sin esperar, el servidor solo lo aplica si la imagen sigue vacía y pendiente. Aparece en jobs `unassigned`/`in_progress` con modelos utilizables.
- **Omitir** (`S`) guarda la imagen con `done=false`, conservando las anotaciones completas y descartando polígonos o keypoints a medias, y pasa a la siguiente (o vuelve al job tras la última). Aparece en jobs `unassigned`/`in_progress`.
- Qué cuenta como etiquetada lo decide `mark`: con una edición manual, `done=true` si la imagen tiene contenido y `false` si quedó vacía; `null` es la marca explícita de nula; `pending` es contenido sin confirmar (preetiquetado u omitido), que pasa a etiquetado al editarlo o con Guardar/Confirmar. Borrar o deshacer todas las anotaciones deja la imagen pendiente, no nula.
- Autoguardado: 2 s después del último cambio en las anotaciones, y también al navegar a otra imagen del job si hay cambios (si el guardado falla, la navegación se cancela y se muestra el error). Un polígono sin cerrar bloquea el guardado automático y la navegación.
- Indicador de estado junto al nombre de la imagen ("Guardando…", "Guardado", "Cambios sin guardar", "Sin confirmar", "Pendiente").
- Guardado con `Ctrl+S` o `Cmd+S`; caja con `B`, polígono con `P`, pincel con `M`, borrador con `E`, seleccionar con `V` o `Ctrl`, eliminar con `Delete`/`Backspace`, clases con teclas numéricas y cierre del selector con `Escape`.
- Navegación entre imágenes del job con `←` (anterior) y `→` (siguiente), también en revisión, con el mismo guardado y validación que los botones del encabezado. Las flechas no navegan mientras se escribe en un campo de texto (caption), se arrastra una forma, se guarda, se carga otra imagen o está abierto el modal de imagen nula.
- Marcado de imagen nula (sin detecciones relevantes) con `N` o el botón del rail: guarda la lista de anotaciones vacía con `done=true`, por lo que cuenta como etiquetada en los contadores. Si la imagen ya tiene anotaciones, un modal confirma que se borrarán antes de marcarla.
- Durante el dibujo de un polígono, `Backspace` elimina el último vértice y `Escape` cancela el borrador; no se puede guardar hasta cerrarlo o cancelarlo.

Al modificar el editor, verifica tanto las coordenadas guardadas como las interacciones con ratón/puntero, atajos, cambio de imagen y estados sucio/guardando/error. No conviertas coordenadas a píxeles en la API ni persistas borradores locales como si ya estuvieran guardados.
