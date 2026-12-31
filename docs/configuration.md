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
| `S3_DIRECT_URLS` | `false`: los archivos pasan por el backend. `true`: tras comprobar el acceso, las imágenes, miniaturas y videos se redirigen a URLs firmadas de S3 (15 minutos; 1 hora en videos), y las descargas de versiones, a otras de 6 horas: así no pasan por el backend ni por la CDN o proxy que tenga delante, cuyos tiempos máximos pueden cortarlas. `S3_ENDPOINT_URL` debe ser accesible desde el navegador, así que no sirve con `http://silo:9000`, y usar HTTPS si la app lo usa. En AWS, la región de la firma debe ser la del bucket (`AWS_DEFAULT_REGION` como variable de entorno del proceso). El bucket sigue privado y no necesita CORS. Compensa cuando la conexión del backend es el cuello de botella; si no, la redirección añade una espera |
| `DOWNLOAD_TTL_HOURS` | Horas que se conserva en S3 el archivo de descarga de una versión desde la última vez que se pidió, de 1 a 720; por defecto `24`. Después el worker lo borra y se vuelve a generar si hace falta. Mientras existe ocupa aproximadamente lo mismo que la versión, y hay uno por formato y contenedor |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Configuran PostgreSQL en Compose |
| `FRONTEND_DIST` | `frontend/dist`; normalmente no necesita override |
| `PUBLIC_URL` | Opcional; URL base pública que se entrega a los modelos de preetiquetado para `image_url` y `results_url`. Sin valor se usa la URL base de la petición (puede ser incorrecta detrás de un proxy) |
| `BACK_URL` | Vacía o `none`: el frontend usa rutas relativas. Con valor (`https://api.example.com`), el frontend compilado llama a ese backend. Se fija al compilar: si cambia, hay que recompilar. En `compose.dist.yaml` es argumento de build de `front`; fuera, se pasa a `npm run build` |
| `FRONTEND_ORIGINS` | Vacía: sin CORS. Orígenes exactos separados por comas desde los que se sirve un frontend compilado con `BACK_URL`; no admite `*` |
| `FRONT_PORT` | `8080`; puerto local del servicio `front` de `compose.dist.yaml` |
| `YOLO_DEVICE` | `none` (predeterminado): oculta y rechaza el método YOLO en backend y frontend. `cpu` o `cuda`: lo habilita y elige el dispositivo de inferencia. En Compose es también el argumento de build que instala PyTorch CPU (`yolo-cpu`) o con CUDA (`yolo-cuda`). Pensado para instalaciones propias con usuarios de confianza: déjalo en `none` si el servidor está abierto a muchas personas |
| `SAM_MODEL` | `mobile_sam.pt`; modelo SAM del etiquetado asistido del editor, que corre en la app con el dispositivo de `YOLO_DEVICE` (deshabilitado si es `none`). Admite los nombres de Ultralytics, como `sam2.1_t.pt`; `none` lo deshabilita. Usa el archivo de la raíz del repo si existe; si no, lo descarga de GitHub a `MODEL_CACHE_DIR` en el primer uso |
| `MODEL_ALLOW_LOCAL_URLS` | `false`: el frontend y el backend rechazan los modelos API y LLM cuya URL sea, o resuelva a, una dirección no pública (loopback, red privada, link-local, servicios de Compose), y los ya guardados fallan al preetiquetar. `true` las permite, necesario para Ollama, vLLM o LM Studio en local. Debe ser igual en la app y en el worker |
| `EMBEDDED_WORKER` | `true`: la app arranca en un hilo el worker de preetiquetado, que también procesa las importaciones desde Roboflow, crea las versiones de dataset, fusiona proyectos, copia etiquetas y borra los archivos de S3. Con `false` hay que ejecutar `python -m cvlabeler.worker` aparte (Compose lo hace en el servicio `worker`) |
| `WORKER_CONCURRENCY` | Preetiquetados, importaciones y versiones que se procesan a la vez, de 1 a 32; por defecto `4`. Son procesos en el servicio `worker` e hilos con `EMBEDDED_WORKER=true`. Con 3 o más se reserva uno a cada cola (preetiquetado, importaciones y versiones) y el resto atiende cualquiera; con `2`, uno preetiqueta y el otro importa y crea versiones; con `1` todo va en serie. Preparar una descarga usa los slots de las versiones y pasa antes que ellas. Una versión ocupa un solo slot: subir el valor crea más versiones a la vez, no acelera una; cada una procesa ya hasta 8 imágenes en paralelo. Las fusiones, las copias de etiquetas y los borrados de S3 no ocupan slots. Cada proceso usa su propia memoria (más con YOLO, que carga el modelo en cada uno, también en la GPU) y cada importación de una versión puede necesitar hasta 10 GB de disco temporal |
| `MODEL_CACHE_DIR` | Carpeta local donde el worker cachea los pesos `.pt` descargados de S3 y la app, el modelo SAM; por defecto `<tmp>/cvlabeler-models` (volumen `model_cache` en Compose) |
| `ENCRIPTION_SECRET_KEY` | Clave de 32 bytes en base64 o hexadecimal (`openssl rand -base64 32`) con la que se cifran en reposo, con AES-256-GCM, las API keys de los modelos y las de Roboflow. Sin ella no se pueden guardar API keys y las cifradas no se pueden usar; un valor mal formado impide arrancar. Debe ser la misma en la app y en el worker, y si cambia hay que volver a introducir las API keys |

En Compose, `DATABASE_URL` debe usar el host `db` y credenciales coherentes con `POSTGRES_*`. No reutilices placeholders en un entorno expuesto.

## Servicios en Podman Compose

- Aplicación: `http://localhost:8000`.
- SILO S3: puerto `9000`.
- Consola SILO: `http://localhost:9001`.
- PostgreSQL: servicio interno `db`, con volumen persistente. No se publica al anfitrión salvo que se añada `compose.dev.yaml` (solo en `127.0.0.1`), pensado para desarrollo.
- Worker de preetiquetado, importaciones y versiones: servicio `worker` (misma imagen, `python -m cvlabeler.worker`); la app se arranca con `EMBEDDED_WORKER=false`. Con `YOLO_DEVICE=cuda` el contenedor, y también el de `app` para el etiquetado asistido, necesita además acceso a la GPU (por ejemplo CDI en Podman), que no se configura en `compose.yaml`.

Los datos de PostgreSQL y SILO usan volúmenes `postgres_data` y `silo_data` (el caché de pesos usa `model_cache`); no los elimines como parte de una prueba ordinaria.

## Despliegue por partes (`compose.dist.yaml`)

`podman compose -f compose.dist.yaml up -d` levanta todo; añade `front`, `app`, `worker`, `db` o `silo` (uno o varios) para levantar solo esas partes. No hay `depends_on`: la app termina si PostgreSQL no responde y `restart: unless-stopped` la reinicia hasta que lo haga; el worker registra errores y reintenta hasta que la app aplica las migraciones.

- `front` sirve los archivos compilados con Caddy en `http://localhost:8080` y reenvía `/api` al servicio `app` de la misma red, que es lo que usan las rutas relativas.
- `app` también sirve el frontend en `http://localhost:8000`, siempre con rutas relativas.
- Usa el proyecto `cvlabeler-dist`, con contenedores y volúmenes propios: no comparte datos con `compose.yaml`. Publica los mismos puertos, así que no pueden correr a la vez en una máquina.

### Partes en máquinas distintas

- **Frontend:** ver «Desplegar solo el frontend».
- **App y worker:** ajusta `DATABASE_URL` y `S3_ENDPOINT_URL`, y usa los mismos valores de base, S3, `ENCRIPTION_SECRET_KEY`, `YOLO_DEVICE` y `MODEL_ALLOW_LOCAL_URLS`.
- **PostgreSQL:** `compose.dist.yaml` no lo publica; para usarlo desde otra máquina añade `ports` a `db` en una red privada, nunca en internet.

### Desplegar solo el frontend

`dist` son archivos estáticos: sirve en cualquier sistema o servidor web, sin Node.js ni contenedores. Los comandos para generarlo están en `README.md`. Debe servirse en la raíz del dominio, no en una subcarpeta, y devolver `index.html` en las rutas que no sean archivos.

**Opción A: el navegador llama directamente al backend**

1. Compila con `BACK_URL=https://api.example.com`, una URL accesible desde el navegador.
2. Define `FRONTEND_ORIGINS=https://app.example.com` en el backend y reinícialo.
3. Usa subdominios del mismo dominio y el mismo esquema en ambos. La cookie de sesión es `SameSite=Lax`: con dominios distintos, o con IP distintas, el login no se conserva. Con HTTPS, activa `SECURE_COOKIES=true`.

```nginx
server {
    listen 80;
    server_name app.example.com;
    root /var/www/cvlabeler;
    location / { try_files $uri /index.html; }
}
```

**Opción B: el servidor del frontend reenvía `/api`**

Compila sin `BACK_URL` y añade este bloque al `server` anterior. Para el navegador es un solo origen, así que no hacen falta `FRONTEND_ORIGINS` ni compartir dominio, y el mismo `dist` vale para cualquier backend:

```nginx
    location /api/ {
        proxy_pass https://api.example.com;
        proxy_ssl_server_name on;
        client_max_body_size 0;
    }
```

En ambos casos, si usas modelos externos de preetiquetado, define `PUBLIC_URL` en el backend con su URL pública.
