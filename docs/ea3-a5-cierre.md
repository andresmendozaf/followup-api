# FollowUP `followup-api` — Cierre de EA3-A5: robustez, rendimiento, validación y cierre

Fecha: 2026-11-30. Estado: **implementada y validada; entregada a IA_CEO.** No se inició EA3-A6 ni se agregaron funcionalidades fuera del alcance. El cierre global de EA3 está en [ea3-cierre.md](ea3-cierre.md).

Orden: "Orden definitiva simplificada EA3-A5", en cuatro bloques (preparación, diagnóstico, robustez y cierre) y con unos 20 controles de aceptación.

## 1. Resumen ejecutivo

- **Rendimiento:** medido antes de tocar el código, con el escenario académico completo: 892 800 reportes (10 dispositivos × 31 días a 30 s) y 10 000 alertas en PostgreSQL, y el máximo configurable en memoria.
  - **Todas las medianas** quedan dentro de las referencias: 35 de 35 casos con referencia en la fase final, y también todos los de la fase inicial.
  - La operación más costosa, la completitud de 31 días, tuvo una mediana de 454 ms antes y 218 ms después (referencia 1500 ms).
  - No hubo errores en concurrencia.
- **Índices:** evaluados solo en el esquema temporal. Ahorran milisegundos; **no se recomienda la migración 003** (sección 5).
- **Robustez:**
  - `GET /api/v1/health`: público y mínimo.
  - Consistencia memoria/PostgreSQL ante reportes no guardables.
  - Guarda de compatibilidad con las demostraciones del Daemon.
  - Corrección de comprobaciones vacías o desactualizadas en las demostraciones, una de ellas fallando desde B4.
  - Cuantificación del desfase de la completitud.
  - Precisión temporal y límites documentados.
- **Pruebas sobre la versión final: 1259/1259**, sin fallos ni omisiones (781 unitarias, 278 e2e y 200 PostgreSQL). Incluye las 1226 anteriores.
- **Restricciones:** se cumplieron todas. Solo `followup_test` con `followup_tester`, sin acceso a la base real, sin `.env`, sin cambios de migraciones, índices permanentes ni dependencias, sin tocar el Daemon ni el Dashboard y sin escrituras en Git.

## 2. Preparación

- **Línea base:** rama `dev`, HEAD `b0533f2`, 21 modificados, 22 sin versionar y 0 en staging; migraciones `7ec9c55c…` y `7813c815…`. Pruebas: unitarias 767/767 y e2e 269/269 ejecutadas al inicio; PostgreSQL 190/190 en la primera ejecución autorizada, antes de cualquier cambio. `dist/` vigente (54/54).
- **Respaldo:** `followup-api_B5-A1-A2-A3-A4_pre-A5_20261130_124941`, 146 archivos, 1 485 859 bytes.
  - SHA-256: 146/146.
  - Entradas Git: 43/43, más 29 archivos sin versionar, todos presentes.
  - Requeridos: 26/26. Sensibles: 0.
  - Los respaldos anteriores se volvieron a verificar: 118, 123, 131, 132, 135 y 140, todos íntegros.

## 3. Metodología del diagnóstico

Script `a5-perf.mjs` (evidencia; fuera del repositorio):

- **Montaje:** la API compilada corre en el mismo proceso, escuchando en `127.0.0.1`, y se mide por HTTP local.
- **Mediciones:** 2 de calentamiento y luego 30 ejecuciones por consulta (5 en los recorridos completos). Se informan mediana, P95, máximo, cantidad y tamaño de la respuesta.
- **Planes:** se capturan las consultas SQL reales (texto y parámetros) en `pg.Pool.prototype.query` y se explican con `EXPLAIN (ANALYZE, BUFFERS)` en una transacción de solo lectura.
- **Datos en PostgreSQL:**
  - Se carga todo en un esquema temporal `t_a5_perf_<hex>` con las migraciones reales, y se elimina al terminar (confirmado ambas veces).
  - Reportes con `generate_series`: 10 dispositivos × 89 280.
  - 10 000 alertas repartidas en los 31 días, con las 40 últimas activas (una por dispositivo y tipo).
  - `REPORT_RETENTION_DAYS=32`, para que la purga de arranque no altere los datos.
- **Datos en memoria:** `REPORT_HISTORY_LIMIT=10000` (el máximo que admite la configuración), es decir, 100 000 reportes, y 10 000 alertas (1000 por dispositivo, el máximo que conserva la memoria).
- **Verificación funcional previa:** antes de medir se comprueban seis resultados; si alguno falla, no se mide.
- **Concurrencia:**
  - 10 POST simultáneos × 5 ráfagas;
  - 10 completitudes de 7 días simultáneas × 3;
  - 20 lecturas mixtas × 5.
- **Retención:** purga real en el esquema temporal, con un reloj adelantado 1 día (corte = ahora − 29 días).
- **Ejecuciones:**
  - "Antes": código de A4, sin cambios de A5; PostgreSQL ejecutado por el responsable con `--indices`.
  - "Después": código final.
  - Memoria: ejecutada por IA_DEV en ambas fases.

**Corrección de la evidencia.** En la ejecución "antes" de PostgreSQL, la rama `--indices` de mi script vació el arreglo de resultados al remedir las alertas, y el JSON perdió las filas que no eran de alertas. Los valores son los que imprimió el script en ese momento: están en `pg-validate-a5-antes.log` y se copiaron de ahí. No hubo una nueva medición.

## 4. Rendimiento antes y después

Tiempos en milisegundos (mediana / P95 / máximo), por HTTP. Las referencias de la orden son de mediana y **no son SLA**.

| ID | Operación | Ref. mediana | PG antes (med / p95 / máx) | PG después | Memoria antes | Memoria después | n |
|---|---|---:|---|---|---|---|---:|
| ALE-01 | Alertas sin filtros (100) | 200 | 7.6 / 11.9 / 17.1 | 3.3 / 5.4 / 5.7 | 5.7 / 7.8 / 11 | 4.7 / 7.9 / 9.1 | 30 |
| ALE-02 | Alertas activas | 200 | 3.2 / 4.4 / 4.4 | 1.7 / 2.9 / 3.3 | 1.6 / 4.9 / 7.8 | 2.1 / 18.4 / 20.4 | 30 |
| ALE-03 | Alertas resueltas (100) | 200 | 5.1 / 6.2 / 8.9 | 2.7 / 3.2 / 3.4 | 6 / 8.2 / 8.9 | 6.3 / 12 / 15.7 | 30 |
| ALE-04 | Alertas de un dispositivo (100) | 200 | 4.7 / 5.7 / 6.5 | 2.4 / 3.2 / 5.2 | 2 / 3.3 / 3.3 | 2.8 / 4 / 4.7 | 30 |
| ALE-05 | Alertas página profunda (~5000, 500) | 200 | 12.2 / 15.6 / 16.4 | 4.7 / 7.6 / 10.3 | 5.7 / 8 / 8.7 | 5.1 / 7.9 / 9.8 | 30 |
| ALE-06 | Alertas 500 (lo que consulta el Daemon) | 200 | 13.1 / 35.3 / 39.4 | 6.2 / 8.7 / 10.4 | 5.8 / 9.1 / 16 | 6 / 7.6 / 11.8 | 30 |
| SOL-01 | Solapamiento 1 día | 200 | 5.8 / 6.6 / 6.7 | 2.7 / 4.4 / 5.2 | 3.6 / 5.4 / 7.3 | 3.3 / 5.1 / 6.4 | 30 |
| SOL-02 | Solapamiento 1 día + dispositivo | 200 | 4.2 / 4.8 / 5.5 | 1.3 / 2.7 / 3.1 | 1.7 / 3 / 3.6 | 2.1 / 4.7 / 4.7 | 30 |
| SOL-03 | Solapamiento período completo (500) | 200 | 12.1 / 16.3 / 16.9 | 6 / 11.2 / 11.3 | 6.2 / 8.3 / 8.8 | 6.2 / 7.6 / 11.3 | 30 |
| INV-01 | Inventario GET /servers | 100 | 4.3 / 5.1 / 7.1 | 2.4 / 3 / 3.1 | 2 / 4.1 / 5.3 | 2.5 / 10.6 / 14.3 | 30 |
| HIS-01 | Histórico página 1 (24 h, 100) | 200 | 7.6 / 11.9 / 16.6 | 4 / 4.5 / 8.3 | 2.5 / 3.5 / 4.2 | 2.1 / 4.2 / 4.4 | 30 |
| HIS-02 | Histórico página profunda (cursor a mitad del período) | 200 | 7.5 / 15.3 / 17.4 | 3.5 / 4.4 / 6 | 2.4 / 3.3 / 4.3 | 2.8 / 5.1 / 7.1 | 30 |
| HIS-03 | Histórico 2880 por página | — | 45.8 / 78 / 79.9 | 26.4 / 45.4 / 48.1 | 9.5 / 31.8 / 32.7 | 12 / 30.1 / 32.1 | 30 |
| EST-01 | Estadísticas 7 días, 1h | 500 | 25 / 35.8 / 36 | 14.7 / 19.4 / 19.7 | 11.6 / 13.5 / 14 | 12.8 / 22 / 28.9 | 30 |
| EST-02 | Estadísticas 7 días, 15m (672) | 500 | 30.9 / 45.4 / 52.6 | 21.8 / 24.1 / 24.5 | 15.9 / 20.2 / 22.9 | 17.7 / 22.7 / 22.7 | 30 |
| EST-03 | Estadísticas período completo, 1h | — | 176.4 / 239 / 248.5 | 133.2 / 159.9 / 165.8 | 9.9 / 12 / 12.1 | 10.8 / 37 / 37.7 | 30 |
| COM-01 | Completitud 7 días | 500 | 84.8 / 113.8 / 280.2 | 45.1 / 63.5 / 70.3 | 4.6 / 6.1 / 7 | 5.1 / 8.4 / 8.6 | 30 |
| COM-02 | Completitud período completo (31 días) | 1500 | 454.2 / 532.5 / 552.1 | 218.2 / 229.6 / 239.8 | 4.6 / 5.4 / 5.4 | 5.1 / 6.8 / 7 | 30 |
| SAL-01 | Salud GET /health | 100 | — | 0.9 / 1.4 / 1.5 | — | 1 / 2.3 / 2.7 | 30 |
| REC-01 | Recorrido completo de alertas (20 páginas de 500, 10000) | — | 219.3 / 225.6 / 225.6 | 113.6 / 120.3 / 120.3 | 102.2 / 102.8 / 102.8 | 100.5 / 136.7 / 136.7 | 5 |
| REC-02 | Recorrido completo del histórico de 24 h (29 páginas de 100) | — | 190.4 / 192.5 / 192.5 | 72.7 / 77.2 / 77.2 | 47.5 / 58 / 58 | 52.7 / 56.5 / 56.5 | 5 |
| REG-01 | Registro POST /reports (secuencial) | 100 | 11.4 / 14.9 / 64.5 | 4 / 6.5 / 30.1 | 2.2 / 4.5 / 35.3 | 3.2 / 8.1 / 43.5 | 30 |

`—` en "antes" indica que la operación no existía (salud). Las columnas de memoria usan el máximo configurable (100 000 reportes, unos 3,5 días por dispositivo), no 31 días. Por eso su "período completo" no es comparable con el de PostgreSQL.

**Lectura de las cifras:**
- **Todas las medianas están dentro de su referencia**, en las dos fases y los dos almacenamientos (35 de 35 casos con referencia en la fase final).
- **Las P95 y los máximos** también quedan por debajo de la referencia de mediana en las consultas secuenciales. El más cercano a su referencia fue `REG-01`, con un máximo de 64,5 ms (PostgreSQL, antes) frente a 100.
- **PostgreSQL "después" fue entre 1,5 y 2 veces más rápido en casi todo, pero eso no es una mejora de A5.** A5 no modificó ninguna ruta de lectura: solo agregó una validación en memoria al guardar. En la misma máquina, la suite PostgreSQL tardó 358 s en la primera ejecución y 236 s en la segunda, y la carga de datos 17,5 s frente a 8,3 s. La diferencia es del entorno (carga de la máquina, caché del sistema y de PostgreSQL). Los dos conjuntos de cifras deben leerse como el rango observado, no como un efecto de los cambios.
- **Completitud de 31 días** (89 280 muestras): 218–454 ms de mediana según la ejecución. El plan resuelve la consulta en unos 95 ms con `reports_pkey`, pero ordena dos veces con `external merge` en disco (1,9 MB cada vez, porque `work_mem` es pequeño). El resto del tiempo está en Node: convertir 89 280 filas y calcular. Cumple holgadamente la referencia de 1500 ms; no se optimizó (sección 7).
- **Estadísticas del período completo** (744 intervalos de 1 h): 133–176 ms en PostgreSQL. No tiene referencia propia; está muy por debajo de la de 7 días.

**Concurrencia** (mediana / P95 / máximo de las latencias individuales):

| Almacenamiento y fase | Escenario | Solicitudes | Errores | Latencia |
|---|---|---:|---:|---|
| PostgreSQL antes | 10 POST simultáneos × 5 | 50 | 0 | 53.9 / 964.5 / 1100.5 |
| PostgreSQL antes | 10 completitudes de 7 días × 3 | 30 | 0 | 730.3 / 834.9 / 836.4 |
| PostgreSQL antes | 20 lecturas mixtas × 5 | 100 | 0 | 56.4 / 95 / 100.7 |
| PostgreSQL después | 10 POST simultáneos × 5 | 50 | 0 | 18.3 / 626.2 / 778.8 |
| PostgreSQL después | 10 completitudes de 7 días × 3 | 30 | 0 | 367 / 404.2 / 404.2 |
| PostgreSQL después | 20 lecturas mixtas × 5 | 100 | 0 | 27.5 / 41.5 / 42.6 |
| Memoria antes | 10 POST simultáneos × 5 | 50 | 0 | 23.7 / 38.4 / 38.4 |
| Memoria antes | 10 completitudes de 7 días × 3 | 30 | 0 | 49.7 / 149.6 / 149.8 |
| Memoria antes | 20 lecturas mixtas × 5 | 100 | 0 | 89.6 / 111 / 111.9 |
| Memoria después | 10 POST simultáneos × 5 | 50 | 0 | 36.9 / 54.5 / 54.6 |
| Memoria después | 10 completitudes de 7 días × 3 | 30 | 0 | 63.6 / 114.2 / 114.7 |
| Memoria después | 20 lecturas mixtas × 5 | 100 | 0 | 94.7 / 135.5 / 136.6 |

**Desviaciones investigadas:**

1. **P95 de los POST concurrentes en PostgreSQL** (≈0,6–1 s). En la ejecución "después" se instrumentó cada ráfaga junto con el estado del pool:
   - ráfaga 1, con el pool en 1/1 conexión: mediana 388,5 ms, máximo 778,8 ms;
   - ráfagas 2 a 5, con el pool en 10/10: medianas de 15,6 a 24,1 ms.

   **Causa:** abrir 9 conexiones nuevas a la vez, con autenticación SCRAM (`max: 10`, `idleTimeoutMillis: 30 s`). La pagan las primeras solicitudes simultáneas después de 30 s de baja actividad. Una vez abiertas las conexiones, la latencia es la normal. No es un defecto. Mantener conexiones abiertas (un pool mínimo) no existe en `pg` 8; queda como observación (sección 7).
2. **Completitudes simultáneas** (≈0,4–0,7 s cada una). El pool ya estaba caliente (10/10 en las tres ráfagas). Una completitud de 7 días procesa 20 160 filas en Node, que tiene un solo hilo: 10 a la vez se reparten la CPU (10 × ≈40 ms). La ráfaga completa tarda lo mismo que cada solicitud, así que no hay bloqueo en la base. Está dentro del costo esperado.

**Memoria del proceso** (`STORAGE=memory`, 100 000 reportes y 10 000 alertas): 62 MB de heap y 176–245 MB de RSS. Coincide con lo medido en A1 (330–400 bytes por reporte, más los objetos de las alertas).

**Retención** (purga real de 57 800 reportes con PostgreSQL): 468 ms antes y 279 ms después. Repetirla no borra nada (281 y 124 ms). Las cifras son coherentes (892 880 − 57 800 = 835 080) y las alertas quedaron intactas.

## 5. Índices y migración 003

Planes del SQL real, sin índices nuevos:
- **`/alerts`** (todas las variantes): `Seq Scan` sobre las 10 000 alertas y `top-N heapsort`, en 2,4–3,7 ms. Con `daemonId` y con `status` se usan los índices existentes.
- **Solapamiento:** el mismo recorrido con un filtro, en 0,6–3,7 ms.
- **Histórico, estadísticas y completitud:** `reports_pkey`.

Índices candidatos, creados **solo** en el esquema temporal: `alerts (detected_at DESC, id DESC)`, `alerts (daemon_id, detected_at DESC, id DESC)` y `alerts (resolved_at)`. Medianas con y sin ellos, en ms:

| Consulta | Sin índices | Con índices | P95 sin / con |
|---|---:|---:|---|
| ALE-01 sin filtros | 7.6 | 4.7 | 11.9 / 5.7 |
| ALE-02 activas | 3.2 | 3.5 | 4.4 / 4.0 |
| ALE-03 resueltas | 5.1 | 5.0 | 6.2 / 5.7 |
| ALE-04 un dispositivo | 4.7 | 5.0 | 5.7 / 5.8 |
| ALE-05 página profunda | 12.2 | 9.0 | 15.6 / 12.0 |
| ALE-06 500 | 13.1 | 8.4 | 35.3 / 10.7 |
| SOL-01 solapamiento 1 día | 5.8 | 5.0 | 6.6 / 6.4 |
| SOL-02 + dispositivo | 4.2 | 4.3 | 4.8 / 5.4 |
| SOL-03 período completo | 12.1 | 9.5 | 16.3 / 13.6 |

**Propuesta técnica (no implementada): no se recomienda la migración 003.** Con el volumen del escenario, el ahorro es de 0 a 5 ms en consultas que ya tardan menos de 15 ms, frente a una referencia de 200 ms. Cada índice agrega costo de escritura y una migración sobre la base real.

Se recomendaría `alerts (detected_at DESC, id DESC)` solo si el volumen de alertas creciera en órdenes de magnitud (más de 10⁵–10⁶), donde el recorrido completo más el ordenamiento dejan de ser despreciables. Debería entrar en una migración nueva con medición previa sobre ese volumen. El índice sobre `resolved_at` no aportó nada medible.

## 6. Robustez: observaciones resueltas

| Observación | Resolución | Evidencia |
|---|---|---|
| Salud operativa (DEC-10) | `GET /api/v1/health` (`src/health/`): **público** incluso con `DASHBOARD_API_KEY`, sin parámetros, `200 { "status": "ok" }` y `503` con el contrato existente; usa `TelemetryStore.ping()` (memoria: siempre; PostgreSQL: `SELECT 1`, y cualquier fallo es 503). Sin versiones, configuración ni detalles | e2e `health.e2e-spec.ts` (6), PG con la base caída y recuperada (`api-postgres.pg-spec.ts`), contrato `ping` (memoria y PG), OpenAPI (3), compatibilidad (CORS), mediana 0,9–1 ms |
| Consistencia memoria/PostgreSQL (`measured > sent` y demás restricciones de `reports`) | `assertStorableReport` aplica en **ambos** almacenamientos las reglas de las restricciones CHECK (formato de `daemonId`, `schemaVersion`, intervalo de 1000 a 86 400 000 ms, porcentajes de 0 a 100, `timestamp ≤ sentAt`) y lanza `RangeError` sin guardar nada. La API ya lo rechazaba antes (400/422): no cambia ninguna respuesta HTTP | Contrato (8 casos, memoria y PG) |
| Datos de prueba inválidos que la memoria aceptaba | Dos pruebas existentes guardaban datos que PostgreSQL rechazaría: CPU de hasta 149 % y muestras posteriores a su `sentAt`. Se adaptaron **solo los datos** (`cpu: i % 100` y `sentAt = timestamp`), sin tocar aserciones | `history.e2e-spec.ts` (12, 13) e `in-memory-telemetry-store.spec.ts` (propiedad de disponibilidad) |
| Heurística de vigencia de las demostraciones del Daemon | El Daemon no se modifica. `src/build-compat.spec.ts` reproduce su comparación (transpilación aislada frente a la emisión completa, con la misma normalización) y falla si una firma decorada se reparte en varias líneas. Se verificó que la guarda **detecta** ese caso: la firma de `reports` en varias líneas no coincide; en una línea, sí | `npm test`; las demostraciones del Daemon aceptan la `dist/` final (56 archivos) |
| Comprobaciones vacías de las demostraciones | En `scripts/demo.mjs`: "API escuchando" era una constante (`true`) y ahora comprueba `GET /health`; "la clave no aparece en el log" pasaba con un log vacío y ahora exige el aviso de arranque; "OpenAPI documenta los 2 endpoints" estaba **desactualizada desde B4** (ya en HEAD `b0533f2`) y hacía fallar `npm run demo`, y ahora valida las 7 rutas. La demostración de A4 (fuera del repositorio) genera 2 alertas, así que su control del cursor ya no pasa en vacío | `npm run demo` 26/26; demostración de A4 21/21 |
| Completitud: tolerancia y desfase acumulativo | **Cuantificado, sin cambiar la metodología aprobada.** Con un período real 1 % mayor que el declarado, un silencio de 49 períodos se cuenta exacto, 50 agrega 1 espurio, 150 agrega 2 y 2880 (24 h) agrega 29: error relativo ≈ 1 %. Corregirlo exigiría estimar el período real, que es un cambio de metodología | `completeness-rules.spec.ts` (4 casos exactos) |
| Precisión temporal y cursores | **Documentado como restricción del modelo.** La API escribe solo milisegundos. Una fila con microsegundos solo puede venir de una inserción externa, que no está soportada: el driver la trunca a milisegundos, y los cursores (`(detected_at, id)`, `before`) y los bordes de rango podrían omitirla o repetirla. Corregirlo en SQL (truncar en la comparación) impediría usar los índices y el orden actual | README (Seguridad) y AGENTS |
| Límites de procesamiento | Revisados y documentados. Página de histórico: 2880. Estadísticas: 1000 intervalos. Completitud: 31 días y 100 000 muestras. Alertas: 500 por página. Cuerpo: 100 KB. `MAX_SERVERS`: 10 000. Nuevo hallazgo: `REPORT_HISTORY_LIMIT` admite como máximo **10 000** por dispositivo (≈3,5 días a 30 s), así que el escenario de 31 días **solo es posible con PostgreSQL**. Con PostgreSQL, `statement_timeout` de 5 s; la consulta más pesada medida (completitud de 31 días) resuelve en ≈0,1 s en la base | README; sección 4 |
| Seguridad y validación de entradas | Revisión de lo agregado en EA3: todas las consultas nuevas tienen DTO estricto (`forbidNonWhitelisted`, ISO UTC estricto, límites); SQL parametrizado; autenticación antes de validar; errores sin detalles (también el 503 de salud); claves fuera de los logs (comprobado en las demostraciones y la sonda) | Pruebas de cada etapa; `a5-compat.mjs` |

## 7. Limitaciones que permanecen (documentadas, sin código)

- **Pool en frío:** tras 30 s de baja actividad, la primera ráfaga simultánea paga la apertura de conexiones (≈0,4–0,8 s). Opciones futuras: subir `idleTimeoutMillis` o precalentar el pool al iniciar. No se aplicaron porque no hay una referencia excedida y cambian el uso de conexiones en la base real.
- **Completitud de 31 días:** ordena dos veces con `external merge` (`work_mem` por defecto) y convierte unas 89 000 filas en Node. Si alguna vez hiciera falta optimizarla, la opción es consultar en orden ascendente con `LIMIT` (sin el doble ordenamiento), lo que cambia la semántica interna de `listSamplePoints`. No se hizo: el costo medido es una fracción de la referencia.
- **Desfase acumulativo** de la completitud: ≈1 % en silencios largos (sección 6).
- **Fechas con microsegundos** de inserciones externas: no soportadas.
- **Memoria:** como máximo 10 000 reportes por dispositivo; se pierde todo al reiniciar.
- **Sin limitación de solicitudes:** sin `DASHBOARD_API_KEY`, las consultas pesadas (completitud de 31 días) son públicas en la red local.
- **`npm audit` no se ejecutó:** envía el inventario de dependencias al registro de npm, un servicio externo, y AGENTS lo prohíbe. Se recomienda que lo ejecute el responsable, **sin** `fix`.
- **`npm run demo:postgres` y `npm run db:persistence-check` no se ejecutaron:** usan las credenciales de `followup_app`, que esta orden no autoriza. No contienen listas de rutas desactualizadas (revisado).

## 8. Validación: pruebas

Sobre la versión final:

| Suite | Línea base (A4) | Nuevas | Adaptadas | Eliminadas | Total final | Aprobadas | Fallidas | Omitidas |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Unitarias | 767 | 14 | 1 | 0 | 781 | 781 | 0 | 0 |
| E2E | 269 | 9 | 2 | 0 | 278 | 278 | 0 | 0 |
| PostgreSQL | 190 | 10 | 0 | 0 | 200 | 200 | 0 | 0 |
| **Total** | **1226** | **33** | **3** | **0** | **1259** | **1259** | **0** | **0** |

- **Nuevas unitarias (14):** contrato `ping` (1), reportes no guardables (8), guarda de compatibilidad (1) y desfase acumulativo (4).
- **Nuevas e2e (9):** salud (6) y OpenAPI (3).
- **Nuevas PostgreSQL (10):** contrato `ping` y no guardables (9) y salud con la base caída (1).
- **Adaptadas (3), sin quitar aserciones:**
  - la lista de rutas de OpenAPI, de 6 a 7;
  - los datos de `history.e2e-spec.ts` (12, 13);
  - los datos de la propiedad de disponibilidad en `in-memory-telemetry-store.spec.ts`.

**Ejecuciones PostgreSQL** (por el responsable, con `pg-validate-a5.mjs`):

| Fase | Pruebas | Duración Jest | Rendimiento | Esquemas residuales / sesiones | Migraciones |
|---|---|---:|---|---|---|
| Antes de los cambios | 190/190 (línea base) | 358,4 s | Código 0, 70 s, con índices candidatos | 0 / 0 | Intactas |
| Final | 200/200 | 235,8 s | Código 0, 35 s | 0 / 0 | Intactas |

En ambas, la conexión efectiva fue `followup_test` · `followup_tester` · PostgreSQL 19.0 · `::1`, y el entorno no incluyó `.env`.

**Validaciones estáticas** (versión final): `tsc`, `npm run lint`, Prettier `--check` y `npm run build`, todos con código 0. `dist/` vigente por emisión completa (56/56, sin huérfanos) y por la heurística del Daemon ("56 archivos de src/ coinciden").

## 9. Compatibilidad y demostraciones

Se informan por separado y no se suman a las pruebas.

| Demostración | Resultado |
|---|---|
| `npm run demo` (API compilada, memoria) | 26/26; antes de A5 fallaba por el control desactualizado desde B4 |
| Demostración funcional de A4, corregida | 21/21 |
| Compatibilidad con el Dashboard (`a5-compat.mjs`): sus validadores reales `validarRespuestaServidores` y `validarRespuestaAlertas`, transpilados en memoria sin modificar nada, sobre las consultas reales de `usePanel.ts`; salud pública con la clave de lectura configurada; CORS; cursor A3 no vacío; `200 []`; claves fuera del log | 9/9 |
| Daemon, `integration-demo` | 15/15 |
| Daemon, `trends-demo` | 15/15 |

El Daemon y el Dashboard no se modificaron: la huella de su `git status` y `git diff` es idéntica a la registrada en A4.

## 10. Archivos de EA3-A5

- **Nuevos:**
  - `src/health/health.controller.ts`, `src/health/health.module.ts`;
  - `src/build-compat.spec.ts`;
  - `test/health.e2e-spec.ts`;
  - `docs/ea3-a5-cierre.md`, `docs/ea3-cierre.md`.
- **Modificados:**
  - `src/app.module.ts` (agrega `HealthModule`);
  - `src/storage/telemetry-store.ts` (`ping`, `assertStorableReport`), `in-memory-telemetry-store.ts`, `postgres-telemetry-store.ts`;
  - `scripts/demo.mjs`;
  - pruebas: `test/support/telemetry-store-contract.ts`, `test/openapi.e2e-spec.ts`, `test/pg/api-postgres.pg-spec.ts`, `test/history.e2e-spec.ts`, `src/storage/in-memory-telemetry-store.spec.ts`, `src/servers/history/completeness-rules.spec.ts`;
  - `README.md`, `AGENTS.md`.
- **Sin cambios:** migraciones, dependencias (`package.json` y `package-lock.json`), reglas de alertas, conectividad y retención, contratos HTTP existentes, el Daemon y el Dashboard.

## 11. Controles de aceptación

| ID | Control | Estado | Evidencia |
|---|---|---|---|
| C-01 | Línea base de 1226 pruebas verificada antes de cambiar código | Cumplido | 767 + 269 en local; 190 PG en la primera ejecución (sección 2) |
| C-02 | Respaldo acumulativo B5–A4 verificado (SHA-256) y respaldos anteriores íntegros | Cumplido | 146/146; 118 a 140 verificados de nuevo |
| C-03 | Diagnóstico antes de modificar código, con 892 800 reportes | Cumplido | Ejecución "antes" (código de A4); memoria "antes" |
| C-04 | Registro, inventario, histórico, estadísticas, alertas, solapamiento, completitud, retención y concurrencia medidos | Cumplido | Sección 4 |
| C-05 | Medianas dentro de las referencias; P95, máximo, n y planes informados | Cumplido | 35/35 en la fase final, y todos en la inicial; planes en la evidencia |
| C-06 | Desviaciones investigadas y justificadas | Cumplido | POST concurrentes (pool en frío) y completitudes concurrentes (CPU), con instrumentación por ráfaga |
| C-07 | Índices evaluados solo en esquemas temporales; 003 no implementada, con propuesta fundada | Cumplido | Sección 5 |
| C-08 | `GET /api/v1/health` público, mínimo, 200/503, sin información interna | Cumplido | e2e, PG con caída real, OpenAPI, compatibilidad |
| C-09 | Consistencia memoria/PostgreSQL | Cumplido | `assertStorableReport`; contrato en ambos |
| C-10 | Precisión temporal y cursores | Cumplido (documentado) | Restricción del modelo (sección 6) |
| C-11 | Completitud: tolerancia y desfase acumulativo | Cumplido (cuantificado y documentado) | 4 pruebas exactas |
| C-12 | Límites de procesamiento | Cumplido | Revisión y hallazgo de `REPORT_HISTORY_LIMIT` |
| C-13 | Seguridad y validación de entradas | Cumplido, con una recomendación | Revisión; `npm audit` no ejecutado por la regla de AGENTS (sección 7) |
| C-14 | Comprobaciones vacías y heurística de vigencia de las demostraciones | Cumplido | `demo.mjs` 26/26; guarda `build-compat.spec.ts` verificada contra el caso de A2 |
| C-15 | 1226 pruebas anteriores preservadas y nuevas aprobadas | Cumplido | 1259/1259; 0 eliminadas ni debilitadas |
| C-16 | TypeScript, lint, Prettier y build; `dist/` vigente | Cumplido | Sección 8 |
| C-17 | Compatibilidad con el Daemon y el Dashboard, sin modificarlos | Cumplido | 15/15, 15/15, 9/9; huella idéntica |
| C-18 | README, AGENTS y OpenAPI consolidados; informes históricos preservados | Cumplido | Cierres A1 a A4 sin cambios |
| C-19 | Cierre global de EA3, inventario de cambios y propuesta de integración Git | Cumplido | `docs/ea3-cierre.md` |
| C-20 | Respaldo definitivo verificado con SHA-256 | Cumplido | Se crea después de este documento (que incluye); verificación en el informe de entrega |
| C-21 | Restricciones de la orden | Cumplido | `followup_test`/`followup_tester`; sin base real, `.env`, migraciones, índices permanentes, dependencias, Daemon, Dashboard ni Git de escritura |

Resultado: **21 de 21 cumplidos.** C-10 y C-11 se cumplen mediante documentación y cuantificación, como permite la orden ("resolver o documentar"). C-13 incluye una recomendación pendiente para el responsable (`npm audit`).

## 12. Decisiones tomadas sin orientación explícita

1. **Volúmenes:** 10 000 alertas como volumen de estrés de alertas; la orden no lo fijaba.
2. **Memoria:** se midió en su máximo configurable (10 000 reportes por dispositivo); 31 días son imposibles por configuración.
3. **Salud:** `GET /health` ignora los parámetros, en lugar de rechazarlos; su 503 reutiliza el contrato existente; cualquier fallo de PostgreSQL en la salud es 503, no 500; no verifica el almacenamiento de alertas por separado (comparten el mismo pool).
4. **Validación de reportes en los almacenamientos:** se agregó en ambos con `RangeError`, alineada con las restricciones existentes.
5. **Pruebas existentes:** se corrigieron los datos de las dos que guardaban valores que PostgreSQL rechazaría.
6. **Desfase y microsegundos:** se documentaron sin cambiar la metodología ni las consultas.
7. **`scripts/demo.mjs`:** se corrigieron sus comprobaciones vacías y el control desactualizado desde B4.
8. **Migración 003:** no se recomienda con el volumen medido.
9. **Ajustes no aplicados:** ni el precalentamiento del pool ni la optimización de la completitud de 31 días, porque no hay referencias excedidas.

## 13. Recomendación de cierre técnico

**Se recomienda el cierre técnico de EA3:**
- las funcionalidades autorizadas están implementadas en ambos almacenamientos;
- el rendimiento del escenario académico cumple holgadamente todas las referencias;
- no hay pruebas fallidas ni omitidas;
- las limitaciones restantes son propias del modelo o de su alcance, y están documentadas.

**Condición previa al uso real** (fuera de EA3): integrar el trabajo en Git, porque todo EA3 está sin confirmar desde `b0533f2` (propuesta en [ea3-cierre.md](ea3-cierre.md)), y ejecutar `npm audit` (responsable).

**Fuera del alcance académico:** para un despliegue real sigue faltando lo ya indicado en el README (TLS, claves por Daemon y limitación de solicitudes).
