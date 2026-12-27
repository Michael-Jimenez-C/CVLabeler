# Guía para agentes de CVLabeler

Este archivo contiene únicamente las reglas operativas no negociables y un índice de la documentación detallada. **No agregues contenido nuevo a este archivo**: las actualizaciones documentales van en el archivo de `docs/` correspondiente; aquí solo se modifica lo estrictamente necesario (reglas operativas, índice o estado general del producto).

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
- La documentación detallada vive en `docs/` (ver índice en la sección 2). Actualiza el archivo correspondiente cuando cambien arquitectura, modelo de datos, endpoints, rutas del frontend, variables de entorno, comandos o decisiones.
- **No amplíes este `AGENTS.md` con texto nuevo.** Agrega o modifica contenido en `docs/` y, si acaso, ajusta una referencia del índice.
- Actualiza `README.md` cuando cambie la instalación, configuración, arranque, despliegue o uso visible para una persona desarrolladora o usuaria.
- Actualiza `database.sql` cuando cambien tablas, columnas, restricciones, catálogos o comentarios del esquema. La fuente de ejecución son las migraciones de Alembic (ver `docs/development.md`); no supongas que este archivo se aplica automáticamente.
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

## 2. Documentación detallada (consúltala según la tarea)

No cargues toda la documentación por defecto: lee solo el archivo relevante para el cambio que vas a hacer.

| Archivo | Contenido | Consúltalo cuando... |
| --- | --- | --- |
| `docs/architecture.md` | Distribución del repo, capas del backend, arranque y entrega del frontend | Ubiques dónde va un cambio o muevas módulos |
| `docs/data-model.md` | Entidades, enums/catálogos y formato de anotaciones | Toques modelos, esquemas, tipos TypeScript o anotaciones |
| `docs/api.md` | Tabla de endpoints y reglas de flujo de negocio | Agregues o modifiques endpoints, estados de jobs, versiones o exports |
| `docs/insomnia/` | Colección de Insomnia con los endpoints que aceptan API key y la guía para construir el CLI/SDK externo | Cambies un endpoint accesible con API key o su contrato |
| `docs/frontend.md` | Rutas de la SPA, cliente `api.ts` y editor Annotator | Trabajes en páginas, enrutamiento o el editor |
| `docs/configuration.md` | Variables de entorno y servicios de Compose | Cambies configuración, despliegue o servicios |
| `docs/development.md` | Setup, comandos de desarrollo/build, verificación por tipo de cambio y convenciones de código | Antes de verificar o entregar cualquier cambio |
| `docs/decisions.md` | Decisiones de diseño registradas y su estado | Propongas cambios estructurales o migres algo ya decidido |

## 3. Estado del producto

CVLabeler es una aplicación self-hosted para etiquetar imágenes con bounding boxes, polígonos, máscaras de segmentación (de instancias y semántica), clasificación (de una o varias etiquetas), keypoints, image captioning y preguntas y respuestas: autenticación con usuario y contraseña, proyectos y clases, labeling jobs repartidos entre miembros del workspace, editor de anotaciones y flujo de revisión hasta dataset versionado/exportado (COCO).

La interfaz es una SPA en React servida por Vite durante desarrollo y por FastAPI después de compilarla. El backend usa FastAPI, SQLAlchemy y almacenamiento compatible con S3. La base de datos es PostgreSQL; Compose la incluye junto a SILO como servicio S3 local.

Capacidades **no terminadas** (no las documentes como completas): ninguna registrada actualmente. El preetiquetado con modelos admite los métodos `api`, `llm` y `yolo` (ver `docs/api.md`).

## 4. Lista de comprobación antes de entregar

1. El cambio responde exactamente a lo solicitado y no incluye refactors o archivos ajenos.
2. La autorización por workspace y la validación backend siguen intactas.
3. Los contratos API, tipos TypeScript, enums y catálogos están sincronizados.
4. Las coordenadas y el formato de anotaciones conservan sus invariantes.
5. No se agregaron secretos, bases locales, artefactos generados ni archivos ignorados.
6. Se actualizaron `docs/`, `README.md`, `.env.example` y/o `database.sql` cuando corresponde, **sin ampliar este archivo**.
7. Se ejecutaron las comprobaciones disponibles (ver `docs/development.md`) y el flujo real afectado; cualquier parte no verificada se declara explícitamente.
8. `git status --short` fue revisado y los cambios propios están identificados.
9. **No se hizo ningún commit ni push sin permiso explícito.**
10. El resumen final indica qué cambió, qué se verificó y qué queda pendiente, si algo queda.
