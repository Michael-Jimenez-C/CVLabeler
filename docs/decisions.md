# Decisiones registradas

## 2026-11-25 — SQLAlchemy síncrono con `asyncio.to_thread`, no `AsyncSession`

Los endpoints son `async def` y descargan el trabajo bloqueante con `asyncio.to_thread`, pero el engine de SQLAlchemy se mantiene síncrono. Motivos:

- `AsyncSession` exigiría un driver nuevo (`asyncpg`), y el lazy loading deja de funcionar en contexto async: habría que reescribir `service.py`, los helpers `user_*` y los `*_dict` con eager loading explícito.
- Las consultas del proyecto son ligeras y el cuello de botella real con carga (Pillow, boto3, scrypt, exports) sigue siendo código bloqueante que necesita hilos de todos modos; el patrón híbrido no desaparece.

Cuándo revisarla: si en despliegue con PostgreSQL y alta concurrencia un profiler muestra el threadpool saturado por esperas de base de datos (no por exports ni S3), migrar a `create_async_engine` + `AsyncSession`. Los endpoints ya son `async def`; el cambio queda acotado al interior de cada `work()`.

## 2026-11-25 — PostgreSQL como única base soportada (ejecutada el 2026-12-18)

Se eliminó el soporte de SQLite; PostgreSQL es la única base, tanto autoalojada como desplegada, por ser la mejor opción en ambos escenarios (concurrencia de escritura, tipos, paridad entre desarrollo y producción). `DATABASE_URL` es obligatoria y se valida al arrancar. Para desarrollar fuera de Compose, `compose.dev.yaml` publica la base solo en `127.0.0.1`, sin exponerla en el despliegue normal.

## 2026-11-26 — Documentación detallada en `docs/`, `AGENTS.md` como índice

`AGENTS.md` se reduce a reglas operativas e índice; el detalle de arquitectura, modelo de datos, API, frontend, configuración, desarrollo y decisiones vive en `docs/`. Los agentes consultan el archivo relevante según la tarea en lugar de cargar toda la documentación en cada sesión. Las actualizaciones documentales se hacen en el archivo de `docs/` correspondiente y solo se toca `AGENTS.md` cuando cambian las reglas operativas o el índice.

## 2026-12-01 — Raw canónico, streaming y caché temporal en S3

Las versiones nuevas no son un archivo comprimido persistido: `raw/annotations.json` y copias server-side de las imágenes forman el snapshot canónico bajo el prefijo de la versión. Raw, COCO y YOLO se derivan de ese documento y se escriben directamente a la respuesta como ZIP `ZIP_STORED` o TAR.GZ, usando `zipfile`/`tarfile` sobre un writer no seekable. No se agregan jobs de exportación ni una dependencia de streaming.

La primera descarga de cada combinación formato/contenedor alimenta a la vez la respuesta y una subida multipart a `cache/{formato}.{zip|tar.gz}` dentro del prefijo de la versión. El objeto completado guarda `expires-at` en su metadata y se reutiliza durante 5 horas; las descargas posteriores hacen `HEAD` y transmiten ese objeto. Una cancelación aborta la subida para no publicar un caché incompleto. Un objeto vencido nunca se sirve y se elimina al detectarlo en otro acceso; no hay una tarea programada para borrarlo en el minuto exacto. Esto evita columnas nuevas, Redis y archivos temporales, pero dos primeras descargas concurrentes pueden generar el mismo export antes de que una complete el caché.

Los campos de creación `export_format`/`compression` quedan solo por compatibilidad de clientes. Las versiones anteriores conservan su archivo, formato y contenedor originales, sin conversiones que exijan materializarlas en disco. Cuándo revisarla: si hace falta liberación física exacta al vencer, deduplicación de generaciones concurrentes, exports reanudables o formatos para clasificación/captioning con semántica YOLO definida.

## 2026-12-17 — Preetiquetado por API: token temporal por solicitud y aplicación no destructiva

Los modelos externos reciben un token aleatorio por solicitud (solo se persiste su hash SHA-256) limitado a las tasks enviadas y a `token_ttl_minutes`, en lugar de credenciales de usuario o URLs prefirmadas de S3: así las imágenes siguen sirviéndose desde la API y el acceso se revoca al completar, fallar o borrar el modelo. La llamada saliente usa `urllib` de la biblioteca estándar para no añadir dependencias y se ejecuta dentro del hilo de la petición; el modo diferido (`status: received` + `results_url`) cubre modelos lentos sin introducir colas ni workers.

Las predicciones se guardan siempre en `predictions` pero solo se copian a `Task.data` en tasks vacías y sin terminar, para no sobrescribir trabajo humano. Cuándo revisarla: si se necesitan lotes de más de 1000 imágenes, reintentos automáticos, sugerencias visibles en el editor sin aplicarlas o restringir las URLs de modelos a una lista permitida.

## 2026-12-17 — Preetiquetado LLM y YOLO: cola en base de datos, worker embebido o separado y extras de PyTorch

Las solicitudes LLM y YOLO tardan una llamada o inferencia por imagen, así que no se procesan en la petición HTTP: quedan en `prediction_requests` como `queued` y las reclama un worker con un `UPDATE` condicional y un latido (`heartbeat_at`). Esto evita añadir Redis o Celery. El worker corre por defecto en un hilo de la app (cero configuración en desarrollo) y también como `python -m cvlabeler.worker` para separarlo; Compose usa esa segunda forma con un servicio `worker`.

`ultralytics` y PyTorch son extras opcionales (`yolo-cpu` con el índice CPU de PyTorch, `yolo-cuda` con CUDA 12.6), elegidos con `YOLO_DEVICE`, que también deshabilita el método con `none`; la imagen base no crece si no se usa YOLO. El preset Claude usa el SDK oficial `anthropic` (dependencia nueva) en lugar de HTTP manual; el preset compatible con OpenAI usa `urllib` para no añadir otro SDK. Cuándo revisarla: si el volumen de solicitudes exige paralelismo dentro de una solicitud, reintentos por imagen o una cola con prioridades.

## 2026-12-17 — API keys de modelos cifradas en reposo con AES-256-GCM

Las API keys salientes no se pueden guardar como hash porque hay que enviarlas al proveedor, así que se cifran con AES-256-GCM (`cryptography`, dependencia nueva) con una clave dedicada, `ENCRIPTION_SECRET_KEY`, separada de `SESSION_SECRET` para poder rotar la sesión sin perderlas. Cada valor lleva nonce aleatorio de 12 bytes y el nombre de la columna como datos asociados; un prefijo de versión (`enc:v1:`) permite cambiar el esquema más adelante. Al arrancar se cifran las claves heredadas en texto plano. Protege frente a fugas de la base de datos o de backups, no frente a quien tenga además el entorno del servidor. Cuándo revisarla: si hace falta rotar la clave sin reintroducir secretos (añadir `enc:v2` con id de clave) o delegar en un gestor de secretos externo.

## 2026-12-18 — Migraciones con Alembic aplicadas al arrancar

Alembic (dependencia nueva) sustituye a `create_all` y a la lista manual de `ALTER TABLE`. Las revisiones viven dentro del paquete (`infrastructure/migrations/`) y la app ejecuta `upgrade head` al iniciar, así que actualizar sigue sin requerir pasos manuales. Cada actualización va en una transacción, con un bloqueo consultivo para que varias instancias no migren a la vez.

La revisión `0001` parte de una base vacía. No se adoptan bases anteriores porque el proyecto aún no estaba desplegado, y así se corrigieron los tipos reales, que no coincidían con `database.sql`: `UUID` en lugar de `VARCHAR(36)`, `JSONB` en lugar de `JSON`, `BIGINT` para recursos y `TIMESTAMPTZ` en todas las fechas. Cuándo revisarla: si una migración tarda tanto que no conviene ejecutarla en el arranque, o si un despliegue con varias réplicas necesita migrar en un paso previo.

## 2026-12-19 — Solo las imágenes etiquetadas entran al dataset

Al pasar un job a `dataset`, las tasks con `done=false` se separan en un job nuevo en etiquetado, igual que hacía «Finalizar revisión» con las rechazadas, en lugar de bloquear la transición o dejarlas dentro sin exportar: así se puede entregar lo terminado sin perder el resto. Omitir no añade un estado a la base: una imagen omitida es una pendiente. Para que esto sea fiable, vaciar una imagen en el editor ya no la marca como nula; hay que hacerlo con `N`.

El preetiquetado de una sola imagen devuelve el resultado al editor, que lo aplica como un paso reversible, y mantiene la regla de que el servidor nunca sobrescribe trabajo humano. Cuándo revisarla: si hace falta filtrar las omitidas aparte de las pendientes, o si las solicitudes de una imagen esperan demasiado detrás de lotes grandes en la cola.

## 2026-12-19 — Importar etiquetas: formato propio en el servidor, conversión en el cliente

El servidor recibe imágenes etiquetadas solo en su formato normalizado, con las clases por nombre, y no interpreta COCO ni YOLO: esa conversión corresponde a un CLI/SDK posterior. Así no hay que descomprimir ZIP ajenos en el servidor ni procesarlos en segundo plano, y admitir otro formato no cambia la API. Los lotes de hasta 100 imágenes se agrupan por el nombre del job, sin guardar estado de importación.

Se eliminó el máximo de 30 clases por proyecto en toda la aplicación, porque un dataset externo puede traer más y, con el límite, esos proyectos no podrían volver a guardar sus clases. Cuándo revisarla: si hacen falta reintentos idempotentes o etiquetar imágenes ya subidas.

Desde el 2026-12-22 la página «Subir datos» también convierte COCO y YOLO, en el navegador y con el mismo endpoint. Se mantiene así la decisión: el servidor sigue sin interpretar esos formatos ni abrir ZIP ajenos, y el resumen se ve antes de subir nada. No se añadieron dependencias: el ZIP se lee con `DecompressionStream` y del `data.yaml` solo se interpretan `names` y `kpt_shape`.

## 2026-12-19 — API keys por usuario y workspace, con lista cerrada de operaciones

Las API keys pertenecen a una persona y a un workspace, no al workspace en sí: heredan su rol y dejan de servir si pierde la membresía. Los tres permisos (`read`, `write`, `versions`) se asignan por operación en una lista explícita, de modo que un endpoint nuevo queda cerrado a las keys por defecto. Los borrados y las fusiones quedan fuera de `write` por ser irreversibles. Como el token es aleatorio de 256 bits basta guardar su hash SHA-256, sin scrypt. Cuándo revisarla: si se necesitan keys limitadas a un proyecto, cuentas de servicio o permisos para modelos y borrados.

## 2026-12-22 — Importación desde Roboflow en la cola del worker, con una API key por workspace

Roboflow asocia cada API key a un único workspace, así que una conexión es una key cifrada por workspace de Roboflow (`integration_credentials`) y la página lista las conexiones como «workspaces del usuario». Las keys reutilizan el cifrado AES-256-GCM y `ENCRIPTION_SECRET_KEY` de los modelos, con otros datos asociados para que un valor no sirva en la otra columna, y viajan en la cabecera `Authorization: Bearer` como recomienda Roboflow. Roboflow Universe no tiene una API aparte: se usan los mismos endpoints con la key de una conexión, que devuelven los proyectos públicos de workspaces ajenos.

Roboflow solo exporta versiones, por lo que se importa una versión con su preprocesado, aumentos y splits. Generar y descargar el export puede tardar minutos y pesar gigas, así que la importación no corre en la petición HTTP: queda en `import_jobs` y la procesa el worker existente, sin Redis ni dependencias nuevas (`urllib` para la API y la descarga, `zipfile` para leer el export desde un archivo temporal). El tipo de proyecto de CVLabeler sale del tipo de Roboflow; lo que no tiene equivalente (multietiqueta, segmentación semántica) se rechaza en lugar de importarse a medias. A diferencia del preetiquetado, una importación interrumpida no se repite, porque volver a empezar duplicaría las imágenes ya subidas; queda `failed` conservando lo importado. Cuándo revisarla: si hace falta reanudar importaciones, sincronizar cambios posteriores o añadir otras apps de origen.

## 2026-12-22 — Dos modos de importar de Roboflow: clonar el proyecto o traer una versión

Una versión es un dataset ya generado: pierde los jobs, incluye preprocesado y aumentos y no existe si nadie la creó. Clonar copia el trabajo en curso con las imágenes originales y su posición en el tablero, a cambio de varias peticiones y una lectura por imagen. Se ofrecen los dos porque responden a necesidades distintas: seguir etiquetando en CVLabeler o partir de un dataset cerrado. Manda la pertenencia real al dataset, no el estado del job, porque en Roboflow un job puede haber entregado solo parte de sus imágenes. Las anotaciones se leen antes de crear nada: así un fallo en esa fase, la más larga en peticiones, no deja un proyecto a medias. En keypoints el clonado sí consulta los exports de las versiones, porque la API de imágenes omite puntos etiquetados; se exige coincidencia geométrica para no copiar puntos de una copia aumentada. Cuándo revisarla: si Roboflow ofrece un export con jobs, si su API de imágenes devuelve todos los keypoints, o si hay que clonar captioning.

## 2026-12-22 — Máscaras de segmentación como contornos vectoriales, no como RLE ni imágenes

Lo pintado se guarda como contornos normalizados con relleno par-impar (`rings`) dentro de `Task.data`. Un RLE o un PNG serían exactos al píxel, pero romperían la regla de coordenadas normalizadas y obligarían a tratar aparte el dibujo SVG, mover, copiar entre imágenes de distinto tamaño, los aumentos y el export YOLO. A cambio, los bordes se simplifican con una tolerancia de 0,6 px de la rejilla del editor (hasta 2048 px), por lo que entre dos clases contiguas puede quedar una diferencia inferior a un píxel. La caja envolvente se deriva siempre para que no pueda contradecir a la máscara.

La herramienta también está en bounding boxes, donde guarda la máscara y no solo su caja: COCO exporta ambas, y descartar lo pintado sería irreversible. Instancias y semántica son tipos distintos porque responden a reglas opuestas: objetos que pueden solaparse frente a una clase por píxel. No se añadieron dependencias. La importación de Roboflow lleva `instance-segmentation` al tipo local de segmentación de instancias, por lo que ya no puede añadirse a proyectos de bounding boxes; la segmentación semántica no se importa. Cuándo revisarla: si hacen falta máscaras exactas al píxel, segmentación asistida por un modelo o importar segmentación semántica de Roboflow.

## 2026-12-23 — Ediciones simultáneas: mostrar el asignado en vez de detectar conflictos

El flujo previsto es un job por persona, así que el tablero muestra el nombre del asignado para evitar que dos personas editen lo mismo. No se bloquea a quien no está asignado ni se comprueba si la imagen cambió desde que se abrió: si dos sesiones guardan la misma imagen, prevalece el último guardado, por ahora no es prioridad implementar un mensaje para este evento ya que no se deberia hacer.

## 2026-12-23 — Borrados de S3 pendientes en la base de datos

PostgreSQL y S3 no comparten transacción, así que un fallo de S3 tras confirmar un borrado dejaba archivos huérfanos. Las claves se guardan en `pending_deletions` en la misma transacción que elimina las filas, no solo cuando S3 falla: así también se cubre una caída del proceso entre ambos pasos. El worker existente hace el borrado (desde 2026-12-30 la petición ya no lo intenta), sin otro servicio ni dependencias. Repetir un borrado es inocuo, por lo que varios workers no necesitan coordinarse.

Esto exige que una clave borrada no se reutilice nunca. Las imágenes ya usaban UUID; el prefijo de las versiones lleva ahora un sufijo aleatorio, porque el número se repite al borrar la última versión y un borrado pendiente habría eliminado la nueva. No se compara el contenido de S3 con la base: listar todo el bucket es costoso y podría borrar subidas aún sin confirmar. Cuándo revisarla: si aparecen huérfanos por otras vías, como una caída del proceso a mitad de una subida.

## 2026-12-23 — Salud del dataset: cálculo al consultar y dimensiones guardadas en `resources`

Las estadísticas se calculan en cada petición, sin tablas ni caché: así no quedan desfasadas al editar. Con 20 000 imágenes y 200 000 cajas la respuesta tardó unos 2,5 s. Lo que sí se guarda es el ancho y el alto de cada imagen, porque obtenerlos exigiría leerlas todas de S3; las anteriores las mide el worker por lotes cuando no tiene otro trabajo, en lugar de alargar la migración del arranque. Las repeticiones se detectan con el rectángulo envolvente también en polígonos y máscaras: es más barato, y como son indicios que revisa una persona se acepta algún falso positivo. Cuándo revisarla: si los proyectos crecen hasta que la espera moleste, o si los umbrales deben configurarse por proyecto.

## 2026-12-24 — Imágenes compartidas entre proyectos

Copiar etiquetas duplicaba cada imagen en S3 para que borrar la copia no afectara al origen. Ahora ambos proyectos enlazan el mismo recurso y la protección está en el borrado: la imagen solo se elimina cuando no le queda ninguna task. No se guarda un contador de referencias, porque las propias tasks lo son y no puede desfasarse; el recurso se bloquea antes de comprobarlas para que dos borrados simultáneos, o un borrado y una copia, no se crucen. Las versiones siguen copiando sus imágenes, porque deben sobrevivir al borrado del original.

Se mantiene una sola task por imagen y proyecto, así que copiar omite las imágenes que ya están en el destino en lugar de mezclar anotaciones con trabajo ya revisado. Fusionar proyectos sí las une, porque el proyecto origen desaparece y su trabajo se perdería. Por lo mismo, la clave S3 de las imágenes nuevas se organiza bajo `projects/` por workspace y día de subida, no por proyecto; las existentes no se mueven, porque su clave está guardada en la base. Las copias hechas antes de este cambio siguen siendo archivos independientes. Cuándo revisarla: si hace falta añadir clases a imágenes ya copiadas.

## 2026-12-24 — Imágenes repetidas: hash por workspace

Subir dos veces la misma imagen guardaba dos archivos. Ahora se calcula el SHA-256 de la imagen saneada y, si el workspace ya la tiene, se enlaza el recurso existente. Se usa el archivo guardado y no el original para poder calcularlo también en las imágenes anteriores, y porque así no cuentan las diferencias de metadatos. La búsqueda se limita al workspace: compartir recursos entre workspaces mezclaría permisos y borrados, y avisar de la coincidencia revelaría que otro tiene esa imagen.

El índice no es único porque ya podía haber copias, que no se unifican solas; un bloqueo por workspace y hash evita que dos subidas simultáneas creen otra. Como hay una sola task por imagen y proyecto, una repetida se omite y se avisa; si trae etiquetas y la task sigue vacía, las recibe, para poder importar anotaciones de imágenes ya subidas. Tras actualizar, el worker lee una vez cada imagen existente para calcular su hash. Si una versión nueva de Pillow codifica distinto, las imágenes subidas antes podrían no reconocerse. Cuándo revisarla: si hacen falta similitudes aproximadas (hash perceptual) o unificar las copias antiguas.

## 2026-12-24 — Tags de imágenes: lista en `resources`, sin catálogo

Los tags (por ejemplo, de qué cliente es una imagen) se guardan como `TEXT[]` en `resources`, con índice GIN, y no en tablas `tags` y `resource_tags`. Describen la imagen, así que valen para todos los proyectos que la comparten; asignarlos desde una task o un job solo es una forma de elegir imágenes. Con la lista no hacen falta joins para filtrar ni limpieza al borrar imágenes, y añadir o quitar es un único `UPDATE`.

Como no hay catálogo, un tag desaparece con su último uso y renombrarlo exige actualizar todas sus imágenes. Guardarlos en minúsculas y sugerir los existentes evita la mayoría de duplicados. Las API keys no pueden cambiarlos por ahora, solo leerlos en las imágenes y filtrar por ellos. Cuándo revisarla: si los tags necesitan color, descripción, permisos o datos propios (como una ficha de cliente), pasar a tablas relacionadas.

## 2026-12-24 — Preprocesado de versiones: configuración por tipo de recurso, aplicada al crear

`preprocessing` separa `classes`, que solo cambia anotaciones y vale para cualquier recurso, de una clave por tipo (`image`). Hoy solo hay imágenes; un tipo nuevo añade su propia clave y su función, sin mezclar pasos incompatibles en una misma lista. Las claves desconocidas se rechazan para no ignorar en silencio un paso que el servidor no aplica.

Los pasos se ejecutan al crear la versión y no al descargar, para que siga siendo un snapshot inmutable y las descargas no repitan el trabajo. El orden es fijo (clases, tiling, resize) porque el tamaño final debe ser el del resize. La configuración se guarda junto al raw en S3, como la de augmentations, sin columnas nuevas. Cuándo revisarla: la creación ya pasó a la cola del worker (ver 2026-12-30); si el detalle de la versión debe mostrar o filtrar la configuración, guardarla en `dataset_versions`.

## 2026-12-27 — Pesos YOLO: carga restringida en lugar de un administrador de la instancia

Un `.pt` puede ejecutar código al cargarse y cualquier usuario es admin de su propio workspace, así que el rol no protege al worker. En vez de crear un administrador del servidor que gestione los pesos de todos, cada admin sigue subiendo los suyos, pero solo se aceptan modelos estándar: la app rechaza al subir lo que no reconoce y el worker carga siempre con la lista de clases permitidas de Ultralytics, sin alternativa insegura. A cambio, los modelos con capas propias deben usar el método API.

Reduce el riesgo, no lo elimina: un fallo de PyTorch o Ultralytics, o un modelo que agote la memoria, siguen afectando al worker. Por eso YOLO se considera una opción para instalaciones propias con usuarios de confianza. Cuándo revisarla: si se ofrece a muchas personas, aislar la inferencia en un proceso sin credenciales o admitir solo un formato sin pickle, como ONNX.

## 2026-12-27 — Preguntas y respuestas: el texto de la pregunta se guarda en cada imagen

Las preguntas base del proyecto (`project_metadata.questions`) son una plantilla del editor, no una entidad con id a la que apunten las respuestas. Cada par guarda su pregunta completa, lo que permite mezclar preguntas comunes y propias de cada imagen, y que las versiones y exports se entiendan solos. A cambio, corregir una pregunta base no cambia las imágenes ya respondidas. Cuándo revisarla: si hacen falta estadísticas por pregunta o renombrar preguntas u opciones en lo ya etiquetado.

## 2026-12-27 — Preguntas cerradas: las opciones viven en el proyecto y la respuesta guarda su texto

Las preguntas de una o varias opciones existen para normalizar respuestas, así que el servidor rechaza lo que no esté en la lista en lugar de confiar en el editor, y unifica mayúsculas. La respuesta guarda el texto de la opción y no un id, por el mismo motivo que la pregunta: versiones y exports se entienden solos. A cambio, renombrar una opción no cambia lo ya respondido, que se sigue admitiendo solo donde estaba. Solo las preguntas base pueden ser cerradas; una pregunta propia de una imagen no se repite, así que no hay nada que normalizar. Cuándo revisarla: si hace falta renombrar opciones en lo etiquetado, o preguntas que dependan de la respuesta a otra.

## 2026-12-27 — Video como tipo de recurso, no como tipo de proyecto

Captioning y preguntas y respuestas describen el archivo entero, así que admiten videos con el mismo formato de datos y pueden mezclarlos con imágenes. El video es un `ResourceType` más; los tipos con geometría o clases siguen dividiéndolo en frames. No se recodifica: evita colas y uso de CPU, a cambio de aceptar solo MP4 y WebM y depender de los códecs del navegador. La comprobación usa el FFmpeg de OpenCV, ya instalado con albumentations. Cuándo revisarla: si hacen falta descripciones por tramos de tiempo, que necesitan otro formato de anotación, o convertir formatos no compatibles.

## 2026-12-29 — Rendimiento con S3 remoto: conexiones, caché e importaciones

Con un S3 externo cada operación tarda unos 100 ms o más. Las peticiones de imágenes retenían su conexión a PostgreSQL durante la descarga y agotaban el pool (errores 500 tras 30 s). Ahora la sueltan antes de llamar a S3 y el pool admite 10 conexiones y 20 adicionales por proceso; app y worker juntos caben en las 100 que PostgreSQL permite por defecto.

El navegador conserva las imágenes una hora en caché privada. A cambio, quien pierda el acceso puede seguir viendo en su navegador durante ese tiempo las que ya había descargado.

Las importaciones suben hasta 8 imágenes a la vez y esperan a que terminen antes de cada commit, de modo que ninguna fila confirmada apunta a un archivo sin subir. Las miniaturas que faltan se buscan comparando el listado de `thumbs/` con la base, sin columna de estado. Cuándo revisarla: si ese listado se vuelve lento con millones de imágenes, guardar el estado en `resources`.

## 2026-12-29 — Worker concurrente con slots reservados

Con un solo proceso secuencial, una importación larga detenía el preetiquetado y viceversa. `WORKER_CONCURRENCY` reparte el trabajo en slots: procesos en el servicio `worker` (aprovechan varios núcleos y un fallo de memoria solo tumba uno, que se reinicia) e hilos en el worker embebido. Se reserva un slot por cola (desde 2026-12-30 también para las versiones) en lugar de usar prioridades, que solo cambian quién espera. La cola sigue en PostgreSQL, sin Redis ni Celery.

Al correr a la vez, cada lote de importación bloquea los hashes de sus imágenes en orden, para que dos importaciones con las mismas imágenes no se interbloqueen, y las clases del proyecto destino se amplían con su fila bloqueada. En CPU, YOLO limita sus hilos según los slots. A cambio, cada proceso carga sus librerías y sus modelos, y varias importaciones suman disco temporal. Cuándo revisarla: si una sola solicitud grande sigue siendo lenta, paralelizar sus imágenes; si la memoria aprieta, separar la inferencia YOLO en un proceso compartido.

## 2026-12-29 — Despliegue por partes: `compose.dist.yaml` sin dependencias

`compose.yaml` sigue siendo el entorno local completo. `compose.dist.yaml` no usa `depends_on`, para que `up -d <servicio>` levante solo esa parte y no arrastre las demás. A cambio, el orden de arranque se resuelve con reinicios y reintentos, y los primeros logs pueden mostrar errores de conexión. La app sigue sirviendo el frontend para no romper las instalaciones de un solo proceso.

`BACK_URL` se fija al compilar, sin un archivo de configuración en tiempo de ejecución: cada `dist` pertenece a un backend. La cookie sigue siendo `SameSite=Lax`, por lo que frontend y backend deben compartir dominio; `SameSite=None` debilitaría la protección CSRF y varios navegadores bloquean esas cookies. Cuándo revisarla: si hace falta un mismo `dist` para varios backends o dominios distintos.

## 2026-12-29 — URLs firmadas de S3: redirección opcional

Con un S3 remoto, cada archivo pasa dos veces por la conexión del backend. `S3_DIRECT_URLS` responde una redirección a una URL firmada en lugar de incluirla en el JSON: el permiso se sigue comprobando en cada imagen, las URLs no caducan con la página abierta y el navegador conserva su caché. Está apagada por defecto porque SILO no es accesible desde el navegador en Compose.

En una simulación con 100 ms hasta S3 y 40 ms hasta el backend, sin límite de ancho de banda ir directo fue algo más lento, por el salto adicional. Con el backend a 50 Mbps, 10 originales de 1,7 MB pasaron de 2,9 s a 0,5 s y las miniaturas quedaron igual. Cuándo revisarla: si se añade una CDN, firmar sus URLs en lugar de las de S3.

## 2026-12-30 — Creación de versiones en la cola del worker

Crear una versión copia cada imagen en S3, así que con más de 10 000 la petición HTTP caducaba. Ahora la petición solo valida y congela los ítems, y el worker hace las copias. Los ítems se guardan al pedirla y no al procesarla, para que la espera en cola no cambie el contenido. La cola son columnas de `dataset_versions` en lugar de una tabla aparte: la versión existe desde el principio y el avance se muestra en su propia lista.

A diferencia de una importación, una versión interrumpida se puede repetir sin duplicar nada, porque escribe los mismos archivos bajo su prefijo; por eso vuelve a la cola en vez de fallar. Empieza desde el principio: reanudarla exigiría guardar el resultado de cada imagen. El último latido identifica al worker que la reclamó, para que uno que se quedó colgado no borre ni cierre la versión que ya continúa otro.

A cambio, la API ya no devuelve `skipped` al crearla y los clientes deben consultar `status` antes de descargar.

## 2026-12-30 — Borrados de S3, fusiones y copias de etiquetas en el worker

Eliminar una versión de 12 000 imágenes esperaba a S3 objeto por objeto dentro de la petición. Como las claves ya quedaban en `pending_deletions`, la petición ahora solo elimina las filas. A cambio, el espacio de S3 se libera unos segundos después y depende de que haya un worker en marcha.

Las fusiones y copias son una sola transacción, así que repetirlas es seguro y un fallo no deja proyectos a medias; el avance se escribe desde otra conexión para que se vea antes de confirmar. Durante una fusión se rechazan los cambios en sus proyectos con 409, porque se perderían al reescribir las tasks. No ocupan slots ni reservan uno: apenas usan memoria y una fusión en espera bloquea a quienes etiquetan, por lo que no debe hacer cola detrás de un preetiquetado.

El preetiquetado por API sigue llamando al modelo dentro de la petición. Quien implementa la API elige entre responder al momento o contestar `received` y enviar los resultados después, y la interfaz lo explica al elegir ese método. Cuándo revisarla: si muchas fusiones con imágenes repetidas (unas 75 por segundo) bloquean demasiado tiempo los proyectos.

## 2026-12-30 — Varias imágenes a la vez dentro de cada versión

S3 no tiene una petición que devuelva varios objetos, pero sí admite muchas simultáneas. Cada versión procesa 8 imágenes a la vez en hilos y recoge los resultados en orden, así que los nombres, el `annotations.json` y las miniaturas no dependen de cuál termine antes. Solo el hilo principal usa la base de datos, y ante un error o una parada se espera a los demás para que nada se suba después de borrar el prefijo.

Cuando la versión solo copia, las dimensiones salen de `resources` y la imagen no se descarga. A cambio, un archivo dañado después de medirlo se copia en lugar de omitirse. Con preprocesado o aumentos hay hasta 8 imágenes decodificadas en memoria por versión. Cuándo revisarla: si los aumentos siguen siendo lentos, usar procesos, porque dependen de la CPU y los hilos apenas los aceleran.

## 2026-12-30 — Descargas de versiones preparadas en el worker

El ZIP se generaba dentro de la petición de descarga. No tenía tamaño ni se podía reanudar, un corte de la CDN o del proxy obligaba a empezar de cero y la copia en S3 solo se guardaba si alguien lo descargaba completo de una vez. Además, esa copia caducaba a las 5 horas pero solo se borraba al volver a pedirla. Ahora el worker deja el archivo en S3, la descarga admite `Range` (o va directa a S3 con `S3_DIRECT_URLS`) y otro proceso lo borra al caducar.

La cola es una tabla propia, no columnas de `dataset_versions`, porque cada versión tiene un archivo por formato y contenedor. Cada generación usa una clave nueva para que el borrado de una caducada no afecte a la siguiente.

A cambio, la primera descarga espera a que termine la compresión y `GET /download` puede responder 503 con `Retry-After`: los clientes deben reintentar, como hace `curl --retry`. Cuándo revisarla: si las descargas esperan mucho detrás de la creación de versiones, darles un hilo propio como a las operaciones de proyectos.

## 2026-12-30 — Parejas izquierda/derecha de keypoints deducidas del nombre

Al reflejar una imagen, el ojo izquierdo pasa a verse como el derecho, así que los aumentos deben intercambiar esos puntos y YOLO necesita `flip_idx`. Las parejas se deducen de los nombres de la plantilla en lugar de guardarse en la clase: funciona con los proyectos existentes, sin configurar nada ni cambiar el esquema. Se intercambian solo si la copia final queda reflejada, sea por un flip horizontal, vertical o un shear extremo; dos flips equivalen a un giro y no cambian nada.

A cambio, los nombres que no indican el lado (`p1`, `p2`) no se intercambian. Las versiones ya creadas conservan sus copias aumentadas sin corregir. Cuándo revisarla: si hacen falta plantillas simétricas con nombres libres, guardar las parejas en la clase y editarlas en el panel del esqueleto.

## 2026-12-30 — COCO por split y clasificación en carpetas

COCO usaba un único `annotations.json` con todos los splits, así que cargarlo entero mezclaba validación y test con el entrenamiento. Ahora usa la distribución de Roboflow (`train/_annotations.coco.json` junto a sus imágenes), que otras herramientas ya leen y que el importador de CVLabeler reconoce. Reemplaza al anterior en lugar de ofrecer los dos: el raw sigue siendo un documento único con todos los splits. Rompe los scripts que leían `annotations.json` en la raíz de esta descarga.

COCO no define clasificación, por lo que las herramientas esperan `{split}/{clase}/`. El formato `folder` lo ofrece solo con una etiqueta por imagen: en multietiqueta habría que duplicar archivos y se perdería la relación entre etiquetas. Cuándo revisarla: si se necesita multietiqueta fuera de COCO, exportar un CSV por split.

## 2026-12-30 — YOLO-OBB derivado de polígonos y máscaras

Las cajas giradas no son un tipo de anotación nuevo: se etiqueta con polígono o pincel y la descarga `yolo-obb` calcula el rectángulo de menor área que contiene cada forma (`cv2.minAreaRect`, de OpenCV, que ya instala albumentations). Es el mismo ajuste que hace Ultralytics al leer las etiquetas, funciona con las versiones ya creadas y no cambia el esquema ni el editor.

A cambio, un trazo suelto del pincel agranda la caja, y el ángulo no distingue el frente del objeto de su parte trasera. Cuándo revisarla: si hace falta corregir el ángulo a mano o ver la caja mientras se etiqueta, añadir la caja girada al editor.

## 2026-12-30 — Calibrar los puntos de los modelos pose sobre una muestra

Un `.pt` pose devuelve los puntos en el orden de su entrenamiento, y sus nombres faltan a menudo. Suponer que coinciden con la plantilla daría anotaciones con los nombres cambiados sin ningún error visible, así que preetiquetar exige que un admin indique antes, sobre una imagen real, qué es cada punto. También permite usar solo parte de los puntos y crear la clase con sus nombres. La inferencia va por el worker, el único que tiene PyTorch en Compose, y reutiliza `prediction_requests` con una marca en lugar de otra cola.

A cambio, hay que calibrar cada clase del modelo por separado y repetirlo al cambiar los pesos, aunque conserven el orden. Un keypoint sin equivalente en el modelo impide usarlo con esa clase. Cuándo revisarla: si se reentrenan modelos a menudo, conservar la calibración cuando coincidan el número y los nombres de los puntos.

## 2026-12-30 — Etiquetado asistido con MobileSAM en un proceso hijo de la app

La máscara es un punto de partida que una persona corrige, así que se prioriza la rapidez: MobileSAM por defecto, configurable con `SAM_MODEL`. Usa Ultralytics, que ya era un extra opcional, sin dependencias nuevas. En CPU, preparar una imagen tarda alrededor de 1 s y cada consulta posterior, menos de 0,1 s, porque el proceso guarda el embedding de las últimas 16 imágenes.

No pasa por la cola del worker, que se consulta por sondeo y puede estar ocupada con un preetiquetado largo. Corre en un proceso hijo de la app para que un fallo de PyTorch no detenga la API; si muere, la siguiente consulta arranca otro. A cambio, la app carga PyTorch en ese proceso y, con `cuda`, su contenedor también necesita la GPU. El editor espera un segundo desde el último clic para enviar todos los puntos en una sola petición. Las consultas de todos los usuarios van en serie. Cuándo revisarla: si varias personas a la vez notan esperas, moverlo a un servicio propio.
