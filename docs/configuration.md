# Configuración y servicios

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
| `PUBLIC_URL` | Opcional; URL base pública que se entrega a los modelos de preetiquetado para `image_url` y `results_url`. Sin valor se usa la URL base de la petición (puede ser incorrecta detrás de un proxy) |

En Compose, `DATABASE_URL` debe usar el host `db` y credenciales coherentes con `POSTGRES_*`. No reutilices placeholders en un entorno expuesto.

## Servicios en Podman Compose

- Aplicación: `http://localhost:8000`.
- SILO S3: puerto `9000`.
- Consola SILO: `http://localhost:9001`.
- PostgreSQL: servicio interno `db`, con volumen persistente.

Los datos de PostgreSQL y SILO usan volúmenes `postgres_data` y `silo_data`; no los elimines como parte de una prueba ordinaria.
