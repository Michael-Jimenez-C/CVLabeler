# CVLabeler

Herramienta open source de etiquetado de imágenes con bounding boxes, polígonos, segmentación de instancias y semántica, clasificación (de una o varias etiquetas), keypoints, captioning y preguntas y respuestas. Incluye autenticación, proyectos, jobs, carga de imágenes a almacenamiento S3 y un editor SVG con coordenadas normalizadas.

Las imágenes subidas se re-codifican en el servidor (solo PNG/JPG/WEBP reales, máximo 25 MB por archivo), con la orientación EXIF aplicada y una pérdida de calidad mínima, y se sirven con streaming y cabeceras de seguridad. El login bloquea tras 5 intentos fallidos durante 10 minutos, con bloqueos crecientes hasta 1 hora. Los enlaces de descarga de versiones usan un token con vigencia de 7 días, renovable desde el diálogo de descarga.

## Registro e invitaciones

Con `ALLOW_NEW_USERS=true`, cualquier persona puede crear una cuenta desde la pantalla de acceso; el registro crea un workspace nuevo y convierte a ese primer usuario en admin. Con `ALLOW_NEW_USERS=false` (valor predeterminado), el registro solo admite un enlace de invitación.

Los admins generan invitaciones desde el menú **Organización**, junto a la sesión del usuario. Cada enlace caduca en 7 días y es de un solo uso; al registrarse, la persona entra como miembro del workspace que la generó. Una invitación también funciona cuando el registro abierto está activo y, en ese caso, une al usuario al workspace existente en lugar de crear uno nuevo.

Desde **Organización**, los admins pueden editar el nombre del workspace, invitar o quitar miembros y cambiar su rol entre admin y miembro. Todos los miembros ven los proyectos y pueden etiquetar; solo los admins crean o eliminan proyectos y administran la organización. El sistema impide quitar o degradar al último admin.

La **Danger zone** permite eliminar el workspace escribiendo `ELIMINAR`. La acción borra permanentemente sus proyectos, jobs, anotaciones, versiones, imágenes y archivos S3, pero conserva las cuentas de usuario y sus otros workspaces. Si era el único workspace de la cuenta, esta puede crear uno nuevo al volver a proyectos.

## Cuenta y workspaces

El menú de usuario abre **Mi cuenta**, donde cada persona puede actualizar su nombre y correo, cambiar su contraseña confirmando la actual y revisar todos sus workspaces con su rol. Desde la sección **Workspaces** puede cambiar el activo, crear uno nuevo o abrir sus ajustes de Organización. Al cambiar la contraseña se cierra la sesión actual.

En **API keys** (también en el menú de usuario) se crean credenciales para scripts. Cada key sirve para un solo workspace, con permisos de **lectura**, **escritura** y/o **creación de versiones**, y puede caducar. Se muestra una única vez y se envía como `Authorization: Bearer cvl_…`:

```bash
curl -H "Authorization: Bearer $CVLABELER_API_KEY" http://localhost:8000/api/projects
```

Para integrar otra herramienta, importa en Insomnia `docs/insomnia/cvlabeler.insomnia.json`: incluye las operaciones disponibles con API key, ejemplos y la guía para convertir datasets COCO y YOLO.

La **Danger zone** de la cuenta exige escribir `ELIMINAR`. El cierre elimina los workspaces donde la persona es la única miembro, con todos sus datos y archivos; en workspaces compartidos quita su membresía, revoca las invitaciones que creó y deja sus jobs sin asignar. Si es la única admin de un workspace compartido, primero debe transferir ese rol o eliminar el workspace. La identidad se anonimiza para conservar la autoría de versiones compartidas sin conservar sus datos personales ni permitir iniciar sesión.

## Arranque con Podman

Copia el ejemplo de configuración y completa todos los placeholders en tu archivo local:

```bash
cp .env.example .env
```

Genera un `SESSION_SECRET` aleatorio y define credenciales propias para PostgreSQL, el usuario demo y SILO. Mantén sincronizados los valores `POSTGRES_*` con `DATABASE_URL`, y `S3_ACCESS_KEY`/`S3_SECRET_KEY` con las credenciales de SILO. Para Compose, `DATABASE_URL` debe usar el host `db` y `S3_ENDPOINT_URL` debe ser `http://silo:9000`.

Para desplegar, inicia los servicios de `compose.yaml`:

```bash
podman compose up -d --build
```

Solo para desarrollo, `start.sh` levanta `compose.dev.yaml` y espera a que la aplicación responda. Su base de datos usa un volumen distinto del de `compose.yaml`:

```bash
./start.sh
```

Abre `http://localhost:8000`. La consola de SILO queda disponible en `http://localhost:9001`; utiliza las credenciales definidas en tu `.env`.

La aplicación usa PostgreSQL y SILO en este modo. Los datos quedan en volúmenes de Podman. El archivo `.env` está ignorado por Git: no lo compartas ni lo confirmes en el repositorio. Usa cookies seguras y credenciales robustas antes de exponer el servicio.

### Despliegue por partes

`compose.dist.yaml` levanta todo o solo los servicios que nombres (`front`, `app`, `worker`, `db` y `silo`), sin dependencias entre ellos. Tiene sus propios volúmenes, separados de los de `compose.yaml`:

```bash
podman compose -f compose.dist.yaml up -d            # todo; el frontend queda en http://localhost:8080
podman compose -f compose.dist.yaml up -d front      # solo el frontend
podman compose -f compose.dist.yaml up -d db silo    # solo los datos
```

### Frontend separado

Con `BACK_URL` el frontend compilado llama a ese backend; sin ella usa rutas relativas. Para obtener la carpeta lista para cualquier servidor estático (que debe devolver `index.html` en las rutas que no sean archivos):

```bash
podman build --target dist --build-arg BACK_URL=https://api.example.com --output type=local,dest=frontend/dist .
# o, con Node.js instalado:
cd frontend && BACK_URL=https://api.example.com npm run build
```

Define en el backend `FRONTEND_ORIGINS=https://app.example.com`. Ambos deben ser subdominios del mismo dominio para que funcione la sesión. En `docs/configuration.md` («Desplegar solo el frontend») están la configuración de Nginx y la alternativa con proxy, que no exige compartir dominio.

## Actualización

Al arrancar, la aplicación aplica sola las migraciones pendientes de la base de datos (Alembic). Haz una copia de seguridad antes de actualizar:

```bash
podman compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > respaldo.sql
podman compose up -d --build
```

Las bases creadas antes de incorporar Alembic, incluidas las de SQLite, no se pueden actualizar: hay que empezar con una base vacía.

## Desarrollo local

Requiere Python 3.12, Node.js, PostgreSQL y un servicio S3 compatible. Puedes levantar solo la base y SILO con Compose; `compose.dev.yaml` publica PostgreSQL en `127.0.0.1:5432` (cambia el puerto con `POSTGRES_PORT`):

```bash
podman compose -f compose.yaml -f compose.dev.yaml up -d db silo
```

Para ejecutar la aplicación fuera de Compose, en `.env` usa `localhost` en lugar de `db` en `DATABASE_URL` y `http://localhost:9000` en `S3_ENDPOINT_URL`.

```bash
uv sync
uv run uvicorn main:app --app-dir src --reload
```

En otra terminal:

```bash
cd frontend
npm install
npm run dev
```

Vite queda en `http://localhost:5173` y redirige `/api` a FastAPI.

Para compilar y servir todo desde FastAPI:

```bash
cd frontend && npm run build && cd ..
uv run uvicorn main:app --app-dir src
```

## Configuración

| Variable | Uso |
| --- | --- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Base de datos y credenciales del contenedor PostgreSQL. |
| `DATABASE_URL` | Obligatoria: URL de PostgreSQL con el formato `postgresql+psycopg://usuario:clave@host:5432/base`; en Compose debe apuntar al servicio `db`. |
| `SESSION_SECRET` | Secreto aleatorio para firmar sesiones. |
| `SECURE_COOKIES` | Activa cookies exclusivas de HTTPS cuando el despliegue lo permita. |
| `ALLOW_NEW_USERS` | `false` por defecto: exige invitación; `true` permite crear cuentas y workspaces nuevos. |
| `AUTO_SEED` | Controla la creación de datos de demostración. |
| `DEMO_EMAIL`, `DEMO_NAME`, `DEMO_PASSWORD` | Configuración local asociada al usuario de demostración. |
| `S3_ENDPOINT_URL` | Endpoint del almacenamiento; en Compose usa el servicio `silo`. |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Credenciales de acceso a S3 y SILO. |
| `S3_BUCKET` | Bucket utilizado por la aplicación. |
| `S3_DIRECT_URLS` | `false` por defecto; `true` hace que el navegador descargue imágenes, videos y versiones directamente de S3 con URLs firmadas. Útil con un S3 remoto o si una CDN corta las descargas largas. |
| `DOWNLOAD_TTL_HOURS` | Horas que se conserva en S3 el ZIP o TAR.GZ preparado para descargar una versión (`24` por defecto); después se borra solo. |
| `PUBLIC_URL` | Opcional: URL pública con la que los modelos de preetiquetado descargan imágenes y envían resultados. |
| `BACK_URL` | Opcional: URL del backend que se fija al compilar el frontend; vacía o `none` usa rutas relativas. |
| `FRONTEND_ORIGINS` | Opcional: orígenes permitidos (CORS) de un frontend servido aparte, separados por comas. |
| `FRONT_PORT` | Puerto local del servicio `front` de `compose.dist.yaml`; `8080` por defecto. |
| `YOLO_DEVICE` | `none`, `cpu` o `cuda`: habilita el preetiquetado con pesos YOLO y, en Compose, la variante de PyTorch de la imagen. |
| `SAM_MODEL` | Modelo SAM del etiquetado asistido (`mobile_sam.pt` por defecto; `none` lo deshabilita). Requiere `YOLO_DEVICE=cpu` o `cuda`. |
| `ENCRIPTION_SECRET_KEY` | Clave de 32 bytes (`openssl rand -base64 32`) para cifrar con AES-256-GCM las API keys de los modelos y de Roboflow. Necesaria para guardarlas; guárdala bien, sin ella no se pueden descifrar. |
| `MODEL_ALLOW_LOCAL_URLS` | `false` rechaza modelos con URL local o de red interna; `true` los permite (por ejemplo Ollama o vLLM en la misma máquina). |
| `EMBEDDED_WORKER` | `true` ejecuta el worker de preetiquetado, importaciones y limpieza de S3 dentro de la app, junto con la creación de versiones, las fusiones y las copias de etiquetas; Compose usa el servicio `worker`. |
| `WORKER_CONCURRENCY` | Preetiquetados, importaciones, versiones y descargas simultáneos del worker (`4` por defecto). Bájalo si el servidor tiene poca memoria. |

Consulta `.env.example` para ver la lista completa y sus placeholders. No incluye credenciales utilizables.

## Estructura

- `src/cvlabeler/domain.py`: estados y tipos documentados.
- `src/cvlabeler/application/`: inicialización y operaciones de negocio.
- `src/cvlabeler/infrastructure/`: SQLAlchemy y almacenamiento S3.
- `src/cvlabeler/presentation/`: API HTTP y contratos de datos.
- `frontend/src/`: aplicación React compilada con Vite.
- `compose.yaml`: FastAPI, PostgreSQL y SILO.
- `compose.dist.yaml`: las mismas partes y el frontend, para levantarlas por separado.

Las anotaciones se guardan en `task.data` con coordenadas normalizadas entre 0 y 1. Al crear un proyecto eliges **Bounding boxes**, **Clasificación**, **Clasificación multietiqueta**, **Keypoints**, **Captioning**, **Preguntas y respuestas**, **Instance segmentation** o **Semantic segmentation**. Las cajas usan `x`, `y`, `width` y `height`; los polígonos usan `type: "polygon"` y `points`; las máscaras, `type: "mask"` y `rings`. Para segmentar, pulsa `M` y pinta el área del objeto: al soltar aparece una caja fantasma a su alrededor. Sigue pintando para ampliarla, corrige con el borrador (`E`), ajusta el grosor con `+`/`-` y empieza otro objeto con `Escape`. El pincel está en bounding boxes y en los dos tipos de segmentación; en semántica cada píxel tiene una sola clase y pintar encima sustituye la anterior. En keypoints defines nombres por clase (por ejemplo `lt, rt, rb, lb`), dibujas la caja con `B` y colocas cada punto dentro con clics; `K` retoma los puntos y puedes arrastrarlos, mover o redimensionar la caja completa. Clasificación asigna una clase a toda la imagen, y la multietiqueta, todas las que correspondan o ninguna (`N`). Captioning ofrece un texto de hasta 2000 caracteres. En preguntas y respuestas defines en la pestaña **Preguntas** las que aparecen en todas las imágenes y puedes añadir otras en cada una. Cada pregunta base se responde con texto libre, **una opción** o **varias opciones** de una lista (por ejemplo, Sí o No), para que todas las respuestas usen los mismos valores; la imagen se completa cuando todas tienen respuesta. El editor permite seleccionar, eliminar, cambiar de clase, navegar entre imágenes y guardar con `Ctrl+S`. Para cerrar un polígono, pulsa su primer vértice; `Escape` cancela el borrador y `Backspace` elimina su último vértice. Con `N` (o el botón de prohibido del rail) los proyectos espaciales marcan la imagen como nula —sin detecciones relevantes—: sus anotaciones se borran previa confirmación y la imagen cuenta como etiquetada.

Al mover un job a revisión o dataset, la aplicación solicita las proporciones para `train`, `valid` y `test` (70/20/10 por defecto). Las imágenes se reparten aleatoriamente con los conteos más próximos posible a esos porcentajes, y el split asignado aparece en cada imagen del job. Las proporciones deben sumar 100. Si el job ya tiene splits asignados, el diálogo ofrece la opción "Dejar splits actuales" para conservar ese reparto y solo cambiar de estado.

Con el job en revisión, el editor pasa a modo revisión de solo lectura: un panel flotante permite aprobar o rechazar cada imagen (rechazar la desmarca como etiquetada pero conserva sus anotaciones). Desde la vista del job, "Finalizar revisión" envía las imágenes aprobadas al dataset y crea un job "· rechazadas" en etiquetado con el mismo asignado; si todo se rechazó, el job completo vuelve a etiquetado.

Desde el menú de cada tarjeta del board se pueden renombrar los jobs y fusionarlos con otros de la misma columna: el job seleccionado con más imágenes se conserva y recibe todas las imágenes (con sus anotaciones y splits), y los demás desaparecen del board.

La pestaña **Dataset** reúne las imágenes de todos los jobs del proyecto. Se filtran por nombre, clase, split, tag o etiquetador (la persona asignada al job) y, al seleccionar varias, se les puede cambiar el split o los tags, moverlas a otro job o eliminarlas de forma permanente.

Los **tags** clasifican imágenes con texto libre, por ejemplo `cliente:acme`. Se marcan o crean con **Añadir tag…** en el menú de cada job del tablero (se aplica a todas sus imágenes) y con el botón **Tags** dentro del job, en la selección de Dataset y Recursos y en el editor. Un tag pertenece a la imagen, así que se ve en todos los proyectos que la usan.

Subir una imagen que ya existe en el workspace no la duplica: se reutiliza el archivo guardado. Si además ya está en ese proyecto, se omite y se avisa. Solo se reconocen copias exactas y nunca se comparten imágenes entre workspaces.

La pestaña **Salud** analiza las imágenes etiquetadas: balance de clases y splits, imágenes nulas, tamaños, un mapa de calor de posiciones y las anotaciones sospechosas (diminutas, repetidas, que cubren toda la imagen o con clases en conflicto), con acceso directo a cada imagen para corregirlas.

Los admins tienen dos acciones más en el menú de cada tarjeta de proyecto. **Fusionar proyectos** trae a ese proyecto los jobs, imágenes, anotaciones, versiones y modelos de otros proyectos del mismo tipo; las clases se emparejan por nombre (las que faltan se crean) y los proyectos de origen se eliminan. **Copiar etiquetas** crea en otro proyecto del mismo tipo un job con las mismas imágenes y solo las anotaciones de las clases que elijas, asignando cada una a una clase del destino o creándola; el proyecto de origen no cambia. Ambas se hacen en segundo plano y su avance aparece en **Procesos**, desde la página de proyectos; durante una fusión, los proyectos implicados se pueden ver pero no modificar. Las imágenes se comparten entre proyectos sin ocupar más espacio: las que ya estén en el destino se omiten y, al borrar un job, solo se elimina el archivo si ningún otro proyecto lo usa. Eliminar un proyecto borra también sus versiones, pero conserva sus imágenes en **Recursos**, donde **Eliminar recursos sin proyecto** borra de una vez todas las imágenes y videos que no usa ningún proyecto para liberar almacenamiento.

Al dataset solo pasan las imágenes etiquetadas, incluidas las marcadas como nulas. Las que falten se mueven a un job nuevo "· sin etiquetar" para que puedas terminarlas después.

Con `YOLO_DEVICE=cpu` o `cuda`, el editor ofrece **etiquetado asistido** (`A`) en bounding boxes y segmentación: haz clic en un objeto y, un segundo después del último clic, aparece su caja o máscara. Más clics la amplían, y el clic derecho (o `Shift` + clic) excluye zonas; `Escape` empieza otro objeto.

Para saber qué hace cada herramienta, pasa el ratón por su icono o pulsa `?` en el editor para verlas todas con sus atajos y gestos.

En el editor puedes acercar o alejar la imagen con `Ctrl` + rueda o pellizcando en el touchpad, deshacer y rehacer (`Ctrl+Z` / `Ctrl+Y`), copiar anotaciones de una imagen y pegarlas en otra (`Ctrl+C` / `Ctrl+V`), seleccionar varias arrastrando un recuadro (o con `Shift` + clic) para copiarlas, moverlas, borrarlas o cambiarles la clase a la vez, preetiquetar solo la imagen actual con un modelo del proyecto y omitirla (`S`), que la deja pendiente y pasa a la siguiente. Lo que propone un modelo no cuenta como etiquetado hasta que lo edites o lo confirmes. Si borras todas las anotaciones, la imagen queda pendiente; para marcarla como nula usa `N`.

El menú **Subir datos** del panel lateral del proyecto abre una vista para crear un lote nuevo: escribes el nombre del job, arrastras las imágenes (o las seleccionas) y se crea el job con todo cargado, asignado a ti en etiquetado. Las imágenes solo se pueden subir a jobs sin asignar o en etiquetado; un job en revisión o dataset no admite nuevas imágenes.

En esa misma vista los admins pueden importar un dataset **COCO** o **YOLO** ya anotado: suelta la carpeta, el ZIP o los archivos con las imágenes y sus etiquetas (el JSON de COCO, o los `.txt` de YOLO con su `data.yaml` o `classes.txt`). Antes de subir nada se muestra un resumen con las imágenes, las anotaciones, el reparto, las clases que se crearán y lo que no se puede importar. YOLO admite cajas, polígonos y keypoints; COCO, además, clasificación, captions y preguntas y respuestas (con el formato del export de CVLabeler). En proyectos de bounding boxes puedes elegir entre importar los polígonos como cajas o conservarlos.

Si sueltas un video en un proyecto de bounding boxes (MP4/WebM, uno a la vez), aparece un paso intermedio con dos caminos, ambos con extracción de frames en el propio navegador. En los demás tipos se ofrece dividir en frames y, en captioning y preguntas y respuestas, también **Subir video completo**: el video (MP4 o WebM, hasta 500 MB) se guarda sin dividir y se describe o responde entero, con un reproductor en el editor. Las versiones lo incluyen tal cual en `videos/`. **Dividir en frames** (preview con controles, muestreo cada N segundos o cada N frames y contador en vivo de imágenes; los frames pasan a la lista normal) o **Etiquetar video y dividir** (una vista con el mismo layout del etiquetador: dibujas cajas o polígonos sobre el video marcando keyframes; cada forma se mantiene desde que la creas, se interpola linealmente entre keyframes al mover la línea de tiempo —los polígonos interpolan vértice a vértice cuando ambos keyframes tienen el mismo número de vértices—, arrastrarla, redimensionarla con los anchors o mover sus vértices crea un keyframe nuevo en ese instante, y eliminarla la hace desaparecer desde ese momento sin perder su historia y fija como posición final la que tenía al borrarla, interpolando hasta ella; la barra de tiempo permite retroceder o avanzar 5 segundos o 1 frame; al finalizar cada frame muestreado queda como imagen del job con sus anotaciones ya guardadas).

## Modelos y preetiquetado

La pestaña **Modelos** del proyecto permite a los admins registrar modelos para preetiquetar las imágenes pendientes de un job (botón **Preetiquetar** en su vista). Las predicciones se validan con las mismas reglas del editor y solo se aplican a imágenes sin anotaciones ni terminadas. En el editor aparecen con borde discontinuo y su confianza (si el modelo la informa) hasta que las editas. Hay tres métodos:

- **API externa** (todos los tipos de proyecto): CVLabeler llama a tu endpoint con las tareas, un token temporal para descargar las imágenes, las etiquetas que acepta (`accepted_labels`) y un body JSON personalizado opcional. El modelo devuelve las anotaciones en la misma respuesta o contesta `{"status": "received"}` y las envía después a `results_url`: lo primero es más simple pero bloquea la espera (máximo 2 minutos) y lo segundo conviene con muchas imágenes o modelos lentos. Es la opción con más control. En [`examples/pt_server`](examples/pt_server/README.md) hay un servidor mínimo para usar así un `.pt` propio.
- **LLM de visión** (bounding boxes y captioning): preset principal **Claude** (SDK oficial de Anthropic, `claude-opus-5-5` por defecto), **Gemini** (`gemini-3.6-flash` por defecto, con su formato de cajas nativo) o cualquier API **compatible con OpenAI**. Las API keys se guardan cifradas con `ENCRIPTION_SECRET_KEY`; el uso de la API de cada proveedor se factura aparte de sus suscripciones de chat. CVLabeler fija el prompt y el formato JSON de cada tipo de proyecto; puedes añadir instrucciones.
- **Pesos YOLO `.pt`** (bounding boxes, segmentación, clasificación y keypoints): subes un modelo de Ultralytics y un worker lo ejecuta en background. Al subirlo se muestran las clases que reconoce y las que selecciones se agregan al proyecto. En keypoints se usan modelos pose y, antes de preetiquetar, se **calibran**: eliges una imagen, ves los puntos numerados del modelo e indicas qué es cada uno. Requiere `YOLO_DEVICE=cpu` o `cuda` (ver configuración); con `none` la opción no aparece. Solo se admiten modelos estándar de Ultralytics.

> [!WARNING]
> **Usa los pesos `.pt` solo en entornos de confianza.** Un `.pt` puede contener código. CVLabeler rechaza los que no reconoce y carga el resto en modo restringido, pero eso reduce el riesgo, no lo elimina. Habilita YOLO solo en instalaciones propias, con usuarios de confianza y archivos de origen conocido; en un servidor abierto a muchas personas deja `YOLO_DEVICE=none`. El servidor de `examples/pt_server` no aplica esa restricción: ejecuta el código que traiga el archivo.

LLM y YOLO se procesan en una cola: el worker corre dentro de la app en desarrollo (`EMBEDDED_WORKER=true`) y como servicio `worker` en Compose. Para usar YOLO fuera de Docker instala `uv sync --extra yolo-cpu` (o `yolo-cuda`).

## Importar desde Roboflow

El botón **Importar** de la lista de proyectos (solo admins) abre dos páginas:

- **Roboflow**: pegas la API key privada de un workspace de Roboflow (Settings → API Keys). Se guarda cifrada con `ENCRIPTION_SECRET_KEY` y no se vuelve a mostrar. Cada key da acceso a un solo workspace, así que conectas una por cada workspace que quieras ver. Al elegir un workspace aparecen sus proyectos; eliges uno, qué importar (clonarlo o una de sus versiones) y el destino: un proyecto nuevo del tipo equivalente o uno existente del mismo tipo.
- **Roboflow Universe**: pegas la URL de un proyecto público (`https://universe.roboflow.com/workspace/proyecto`) para clonarlo aunque no sea de tus workspaces. Roboflow exige una API key también para descargar proyectos públicos, por lo que se usa la de un workspace ya conectado.

Detección de objetos se importa como bounding boxes, segmentación de instancias como instance segmentation, clasificación como clasificación y detección de keypoints como keypoints; la clasificación multietiqueta y la segmentación semántica no se pueden importar. Hay dos modos:

- **Clonar proyecto**: copia el estado actual con las imágenes originales. Los batches quedan sin asignar, los jobs en etiquetado o revisión y lo que ya está en el dataset, en el dataset con su split. No necesita versiones, pero lee imagen por imagen y tarda más. En keypoints conviene que haya una versión reciente: la API de Roboflow omite algunos puntos y se recuperan de ahí; los que falten quedan en el centro de su caja y la importación indica qué imágenes revisar. En Universe normalmente solo se obtiene el dataset, porque Roboflow no muestra los jobs de proyectos ajenos.
- **Desde una versión**: descarga el export de una versión generada, con sus splits, su preprocesado y sus aumentos, y lo deja en un único job en etiquetado.

La importación corre en el worker de background; su avance aparece en **Importaciones recientes**.

## Versiones y exportación del dataset

La pestaña **Versiones** del proyecto (junto al Board) congela las imágenes en estado dataset como versiones inmutables estilo Roboflow. Al crear una versión eliges su nombre y el reparto train/valid/test (con el slider, o conservando los splits actuales); la aplicación copia las imágenes originales a S3 junto al `annotations.json` raw canónico, sin recomprimirlas. El **preprocesado** opcional se aplica a todos los splits: redimensionar (estirar o letterbox), dividir en teselas y omitir, renombrar o unir clases; las imágenes procesadas se guardan como JPEG y la configuración queda en `preprocessing.json`. Raw, COCO (una carpeta y un JSON por split), YOLO, YOLO-OBB, máscaras PNG o carpetas por clase se eligen al descargar y se generan bajo demanda como ZIP sin compresión o TAR.GZ, en streaming y sin archivos temporales, apto para datasets de varios GB. La primera descarga guarda simultáneamente una copia en S3 mediante subida multipart; las descargas del mismo formato y contenedor reutilizan esa copia durante 5 horas. Al vencer se borra cuando se detecta en un nuevo acceso y se genera otra si hace falta. YOLO está disponible para bounding boxes, segmentación de instancias y keypoints; YOLO-OBB (cajas giradas), para bounding boxes: etiqueta los objetos con polígono o pincel y al descargar se calcula la caja orientada que mejor se ajusta a cada uno; las máscaras PNG, para segmentación semántica, y las carpetas por clase, para clasificación de una etiqueta. Opcionalmente puedes generar de 1 a 10 copias augmentadas por imagen de entrenamiento con pasos parametrizables Crop, Rotation, Shear, Hue, flips, brillo/contraste, desenfoque, ruido y escala de grises. El modal muestra una preview real antes de exportar; las anotaciones se transforman junto con la imagen y la configuración queda en `augmentations.json`.

La versión se crea en segundo plano en el worker: puedes salir de la página, y la lista muestra una barra con su avance. Se puede cancelar mientras tanto y descargar cuando termina.

Cada versión se lista con su número (v1, v2…), autor y conteos por split. Desde el detalle puedes **Descargar dataset**: directo al equipo, o mediante **código de descarga** — un snippet de terminal con `curl` o una URL con token que permite descargarla sin iniciar sesión. La primera vez, el worker comprime el archivo y la interfaz muestra su avance; el comando `curl` espera solo y, si la descarga se corta, repetirlo la continúa. El archivo se borra de S3 a las 24 horas sin usarse (`DOWNLOAD_TTL_HOURS`) y se vuelve a preparar al pedirlo. Eliminar una versión borra también sus imágenes, etiquetas y miniaturas de S3. Las versiones creadas antes de este cambio conservan su archivo y formato original.
