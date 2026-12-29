# Configuración y servicios

Las variables se cargan con `pydantic-settings` desde `.env` en la raíz. `DATABASE_URL`, `SESSION_SECRET`, `S3_ACCESS_KEY` y `S3_SECRET_KEY` son obligatorias. Con `AUTO_SEED=true`, también son obligatorias `DEMO_EMAIL`, `DEMO_NAME` y `DEMO_PASSWORD`.

| Variable | Valor predeterminado o función |
| --- | --- |
| `DATABASE_URL` | Obligatoria; solo PostgreSQL con psycopg (`postgresql+psycopg://…`), cualquier otro valor impide arrancar. En Compose usa el host `db`; fuera de Compose, `localhost` |
| `POSTGRES_PORT` | `5432`; puerto local en el que `compose.dev.yaml` publica PostgreSQL |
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
| `PUBLIC_URL` | Opcional; URL base pública que se entrega a los modelos de preetiquetado para `image_url` y `results_url`. Sin valor se usa la URL base de la petición (puede ser incorrecta detrás de un proxy) |
| `BACK_URL` | Vacía o `none`: el frontend usa rutas relativas. Con valor (`https://api.example.com`), el frontend compilado llama a ese backend. Se fija al compilar: si cambia, hay que recompilar. En `compose.dist.yaml` es argumento de build de `front`; fuera, se pasa a `npm run build` |
| `FRONTEND_ORIGINS` | Vacía: sin CORS. Orígenes exactos separados por comas desde los que se sirve un frontend compilado con `BACK_URL`; no admite `*` |
| `FRONT_PORT` | `8080`; puerto local del servicio `front` de `compose.dist.yaml` |
| `YOLO_DEVICE` | `none` (predeterminado): oculta y rechaza el método YOLO en backend y frontend. `cpu` o `cuda`: lo habilita y elige el dispositivo de inferencia. En Compose es también el argumento de build que instala PyTorch CPU (`yolo-cpu`) o con CUDA (`yolo-cuda`). Pensado para instalaciones propias con usuarios de confianza: déjalo en `none` si el servidor está abierto a muchas personas |
| `MODEL_ALLOW_LOCAL_URLS` | `false`: el frontend y el backend rechazan los modelos API y LLM cuya URL sea, o resuelva a, una dirección no pública (loopback, red privada, link-local, servicios de Compose), y los ya guardados fallan al preetiquetar. `true` las permite, necesario para Ollama, vLLM o LM Studio en local. Debe ser igual en la app y en el worker |
| `EMBEDDED_WORKER` | `true`: la app arranca en un hilo el worker de preetiquetado, que también procesa las importaciones desde Roboflow y reintenta los borrados de S3 pendientes. Con `false` hay que ejecutar `python -m cvlabeler.worker` aparte (Compose lo hace en el servicio `worker`) |
| `MODEL_CACHE_DIR` | Carpeta local del worker para cachear pesos `.pt` descargados de S3; por defecto `<tmp>/cvlabeler-models` (volumen `model_cache` en Compose) |
| `ENCRIPTION_SECRET_KEY` | Clave de 32 bytes en base64 o hexadecimal (`openssl rand -base64 32`) con la que se cifran en reposo, con AES-256-GCM, las API keys de los modelos y las de Roboflow. Sin ella no se pueden guardar API keys y las cifradas no se pueden usar; un valor mal formado impide arrancar. Debe ser la misma en la app y en el worker, y si cambia hay que volver a introducir las API keys |

En Compose, `DATABASE_URL` debe usar el host `db` y credenciales coherentes con `POSTGRES_*`. No reutilices placeholders en un entorno expuesto.

## Servicios en Podman Compose

- Aplicación: `http://localhost:8000`.
- SILO S3: puerto `9000`.
- Consola SILO: `http://localhost:9001`.
- PostgreSQL: servicio interno `db`, con volumen persistente. No se publica al anfitrión salvo que se añada `compose.dev.yaml` (solo en `127.0.0.1`), pensado para desarrollo.
- Worker de preetiquetado e importaciones: servicio `worker` (misma imagen, `python -m cvlabeler.worker`); la app se arranca con `EMBEDDED_WORKER=false`. Con `YOLO_DEVICE=cuda` el contenedor necesita además acceso a la GPU (por ejemplo CDI en Podman), que no se configura en `compose.yaml`.

Los datos de PostgreSQL y SILO usan volúmenes `postgres_data` y `silo_data` (el caché de pesos usa `model_cache`); no los elimines como parte de una prueba ordinaria.

## Despliegue por partes (`compose.dist.yaml`)

`podman compose -f compose.dist.yaml up -d` levanta todo; añade `front`, `app`, `worker`, `db` o `silo` (uno o varios) para levantar solo esas partes. No hay `depends_on`: la app termina si PostgreSQL no responde y `restart: unless-stopped` la reinicia hasta que lo haga; el worker registra errores y reintenta hasta que la app aplica las migraciones.

- `front` sirve los archivos compilados con Caddy en `http://localhost:8080` y reenvía `/api` al servicio `app` de la misma red, que es lo que usan las rutas relativas.
- `app` también sirve el frontend en `http://localhost:8000`, siempre con rutas relativas.
- Usa el proyecto `cvlabeler-dist`, con contenedores y volúmenes propios: no comparte datos con `compose.yaml`. Publica los mismos puertos, así que no pueden correr a la vez en una máquina.

### Partes en máquinas distintas

- **Frontend:** define `BACK_URL` al construir `front` y `FRONTEND_ORIGINS` en la app. La cookie de sesión es `SameSite=Lax`, así que ambos deben ser subdominios del mismo dominio (`app.example.com` y `api.example.com`) y usar el mismo esquema; con dominios distintos el login no se conserva.
- **App y worker:** ajusta `DATABASE_URL` y `S3_ENDPOINT_URL`, y usa los mismos valores de base, S3, `ENCRIPTION_SECRET_KEY`, `YOLO_DEVICE` y `MODEL_ALLOW_LOCAL_URLS`.
- **PostgreSQL:** `compose.dist.yaml` no lo publica; para usarlo desde otra máquina añade `ports` a `db` en una red privada, nunca en internet.
