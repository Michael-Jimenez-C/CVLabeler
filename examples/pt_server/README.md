# Servidor mínimo para un `.pt` propio

CVLabeler solo carga modelos estándar de Ultralytics. Si el tuyo tiene capas o código propios, o no es YOLO, ejecútalo con este servidor y conéctalo con el método **API externa**. El `.pt` se queda en tu servidor: no se sube a CVLabeler.

> Cargar un `.pt` puede ejecutar código. Usa solo archivos de confianza y no pongas credenciales de CVLabeler en el entorno de este servidor.

## Arrancar

```bash
pip install ultralytics pillow
MODEL_API_KEY=una-clave-larga python server.py mis_pesos.pt
```

Desde este repositorio también puedes usar `MODEL_API_KEY=... uv run --extra yolo-cpu python examples/pt_server/server.py mis_pesos.pt`.

| Variable | Uso |
| --- | --- |
| `MODEL_API_KEY` | Obligatoria; la misma que escribas en CVLabeler |
| `HOST` | `127.0.0.1`; usa `0.0.0.0` si CVLabeler está en un contenedor u otra máquina |
| `PORT` | `9100` |

## Conectar con CVLabeler

1. En **Modelos → Agregar modelo → API externa**, escribe la URL y la API key:
   - CVLabeler en la misma máquina, sin contenedor: `http://127.0.0.1:9100/predict`
   - CVLabeler en Podman Compose: `http://host.containers.internal:9100/predict`
2. Si la URL es local o de red interna, arranca CVLabeler con `MODEL_ALLOW_LOCAL_URLS=true`.
3. Crea en el proyecto las clases con los mismos nombres que usa el modelo; las demás se descartan.
4. Opcional: en **Body JSON personalizado** pon `{"confidence": 0.4}`.
5. Abre un job y pulsa **Preetiquetar**.

El servidor debe poder descargar las imágenes de CVLabeler. Si está en otra máquina, configura `PUBLIC_URL` en CVLabeler.

## Adaptarlo a tu modelo

Cambia solo dos funciones de `server.py`:

- `load_model(path)`: carga el archivo. Si el `.pt` usa clases propias, deja su módulo (por ejemplo `mi_modelo.py`) junto a `server.py`.
- `predict(model, image, options)`: recibe una imagen de Pillow y devuelve la lista de anotaciones, con el formato descrito en la función.

Tal como está admite cajas, polígonos y clasificación. El contrato completo, incluidos keypoints y captions, está en `docs/api.md`, sección «Preetiquetado con modelos».

## Limitaciones

Es un ejemplo: la cola está en memoria y se pierde al reiniciar. Si una imagen falla, el error sale en la consola y la solicitud queda esperando hasta que caduque su token. Para exponerlo fuera de tu red, ponlo detrás de HTTPS.
