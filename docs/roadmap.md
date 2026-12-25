# Pendientes y mejoras propuestas

Lista de trabajo del 2026-12-22 para acercar CVLabeler a la experiencia de Roboflow, sin contar tipos de anotación nuevos. Son propuestas, no funciones existentes ni decisiones tomadas. Al completar una, márcala y documenta su comportamiento en el archivo de `docs/` correspondiente.

## Orden sugerido

1. Orientación EXIF, calidad JPEG y miniaturas
2. Vista de dataset con filtros y tags
3. Segmentación asistida (SAM) en el editor
4. Salud del dataset y duplicados
5. Motivos de rechazo e historial
6. SDK y evaluación de modelos

## Correcciones previas

- [x] **Orientación EXIF:** `sanitize_image` (`application/service.py`) la aplica a los píxeles en todas las vías de entrada (ver `docs/api.md`). Las imágenes subidas antes no se corrigen.
- [x] **Calidad JPEG y WEBP:** `sanitize_image` ya no usa la calidad predeterminada de Pillow (ver `docs/api.md`). Lo perdido en imágenes anteriores no es recuperable.
- [x] **Miniaturas:** las cuadrículas y portadas cargan miniaturas generadas al primer uso (ver `docs/api.md`).
- [x] **Ediciones simultáneas:** el tablero muestra a quién está asignado cada job; no se detectan conflictos (ver `docs/decisions.md`).
- [ ] **Tests automatizados:** empezar por exportadores, importadores y máscaras.

## Etiquetado y dataset

- [ ] **Segmentación asistida tipo SAM:** un clic en el objeto genera la máscara.
- [x] **Vista de dataset:** todas las imágenes del proyecto, con filtros por clase, split, etiquetador o nombre y acciones en lote (mover, borrar, cambiar split) (ver `docs/frontend.md`).
- [x] **Salud del dataset:** balance de clases, imágenes nulas, tamaños, mapa de calor de posiciones y anotaciones sospechosas (ver `docs/api.md`).
- [x] **Tags por imagen:** asignables desde la imagen, una selección o un job, y con filtros (ver `docs/frontend.md`).
- [ ] **Versiones parciales por tag** y otros metadatos por imagen.
- [x] **Detección de duplicados:** solo copias exactas; las repetidas reutilizan la imagen existente (ver `docs/decisions.md`).
- [x] **Preprocesado en versiones:** resize, letterbox, tiling y renombrado, unión u omisión de clases (ver `docs/api.md`).

## Trabajo en equipo

- [ ] **Motivo al rechazar** y comentarios por imagen.
- [ ] **Historial de anotaciones:** quién cambió qué, con opción de restaurar.
- [ ] **Instrucciones de etiquetado** por proyecto, visibles en el editor.
- [ ] **Métricas por persona.**
- [ ] **Rol de revisor**, además de `admin` y `member`.
- [ ] **Recuperación de contraseña.**

## Ciclo con el modelo

- [ ] **Evaluación de modelos:** comparar las predicciones guardadas con las etiquetas humanas (mAP, matriz de confusión, peores imágenes).
- [ ] **Active learning:** priorizar las imágenes donde el modelo duda; requiere guardar la confianza de cada predicción.
- [ ] **CLI/SDK de Python:** descargar una versión en una línea usando la API actual.
- [ ] **Entrenamiento integrado:** al final; un SDK con un notebook cubre gran parte.

Fuera de alcance sugerido: un equivalente a Roboflow Universe y el despliegue alojado de modelos.
