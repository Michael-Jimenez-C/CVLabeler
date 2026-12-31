# Pendientes y mejoras propuestas

Lista de trabajo del 2026-12-22 para acercar CVLabeler a la experiencia de Roboflow, sin contar tipos de anotación nuevos. Son propuestas, no funciones existentes ni decisiones tomadas. Al completar una, márcala y documenta su comportamiento en el archivo de `docs/` correspondiente.

## Etiquetado y dataset

- [x] **Segmentación asistida tipo SAM:** un clic en el objeto genera la máscara (ver `docs/frontend.md`).

## Ciclo con el modelo

- [ ] **Evaluación de modelos:** comparar las predicciones guardadas con las etiquetas humanas (mAP, matriz de confusión, peores imágenes).
- [ ] **Active learning:** priorizar las imágenes donde el modelo duda; requiere guardar la confianza de cada predicción.
- [ ] **CLI/SDK de Python:** descargar una versión en una línea usando la API actual.
- [ ] **Entrenamiento integrado:** al final; un SDK con un notebook cubre gran parte.
