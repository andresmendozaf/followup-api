# FollowUP `followup-api` — EA3-A2: histórico de métricas y estadísticas temporales

Fecha: 2026-11-27. Estado: **entregada para la aprobación definitiva de IA_CEO; no cerrada.** Todas las cifras provienen de ejecuciones reales de esa fecha. Las pruebas de PostgreSQL de esta etapa estaban **pendientes de autorización** (sección 8). Se ejecutaron después, en la validación complementaria (sección 11).

## 1. Objetivo y alcance

Agregar dos endpoints de solo lectura sobre los datos que la API ya recibe: el histórico paginado de reportes de un dispositivo y sus estadísticas por intervalos de tiempo. Deben funcionar con memoria y con PostgreSQL, sin cambiar el esquema, los contratos existentes, el motor de alertas ni la retención. No incluye resúmenes de alertas, tendencias, salud ni predicciones (EA3-A3 a EA3-A5).

## 2. Línea base y respaldo

| Elemento | Valor |
|---|---|
| Línea base aprobada (A1) | `dev`, HEAD `da3180a`, 13 modificados y 19 sin versionar; 605 unitarias, 136 e2e y 125 PostgreSQL (866) |
| **Línea base encontrada al iniciar A2** | `dev`, **HEAD `b0533f2`** ("fix: separar prueba OpenAPI de EA3 del alcance EA2"), **6 modificados y 6 sin versionar**. El contenido del árbol era B5 + A1: solo difería del respaldo de B5 en los 6 archivos que modificó A1, y los nuevos eran los de A1. Commit hecho fuera de esta sesión. IA_CEO lo aceptó como nueva referencia administrativa |
| **Hallazgo `dist/`** | Al iniciar, `dist/` no correspondía a `src/` (44/47): se había recompilado el 2026-11-27 a las 12:46 sin los cambios de A1. No se usó como evidencia. Se recompiló dentro de A2 y quedó vigente (sección 7) |
| Respaldo acumulativo B5 + A1 | `C:\Users\amendctr\Respaldos\followup\followup-api_B5-A1_pre-EA3-A2_20261127_130852\` y su `_manifiesto.json` (al lado). 123 archivos (1 059 392 bytes), SHA-256 123/123 verificado dos veces, sin `.env` ni secretos, con los archivos requeridos de B5 y A1. Se creó antes de cualquier cambio. El respaldo de B5 (118/118) sigue íntegro. Aprobado por IA_CEO |

## 3. Contratos definitivos

Ambos endpoints usan `ReadApiKeyGuard` (públicos sin `DASHBOARD_API_KEY`; con ella, la exigen) y solo leen: no crean dispositivos ni escriben.

### 3.1 `GET /api/v1/servers/:daemonId/reports`

| Parámetro | Regla | Por defecto |
|---|---|---|
| `daemonId` (ruta) | `^[A-Za-z0-9._-]{1,64}$`; inválido → 400; no registrado → 404 | — |
| `from` | ISO 8601 UTC estricto; **inclusivo** sobre `resources.timestamp` | `to` − 24 h |
| `to` | ISO 8601 UTC estricto; **exclusivo**; `from ≥ to` → 400 | Ahora (`CLOCK`) |
| `limit` | Entero de 1 a 2880 | 100 |
| `before` | Cursor (el `nextCursor` anterior), ≤ 512 caracteres | — |

Respuesta: `{ daemonId, from, to, availability, reports, nextCursor }`.
- `from` y `to` son el rango efectivo, con los valores predeterminados ya aplicados.
- `reports` va de la muestra más reciente a la más antigua. Cada elemento tiene **la misma forma que `latestReport` de `GET /servers`**: `sentAt`, `receivedAt`, `clockSkewMs` y `resources`, con `resources.timestamp` como instante de la muestra.

**Diferencias con la propuesta inicial.**
- Cada reporte no lleva un `measuredAt` aparte de `resources`, para no duplicar el instante ni crear una representación distinta de la de `/servers`. Sí incluye `sentAt`, `receivedAt` y `clockSkewMs`, que ya se guardan.
- Se agrega `availability`.
- `from` y `to` se devuelven normalizados con 3 decimales.

**Paginación.**
- Cursor exclusivo sobre `resources.timestamp`, que es único por dispositivo (es su clave primaria).
- Se piden `limit + 1` reportes para saber si hay otra página, sin conteos.
- El cursor es base64url de `{v, d, f, t, b}`: versión, dispositivo, rango y la última muestra devuelta. Liga el dispositivo y el rango: con otro dispositivo, o con `from`/`to` distintos, responde 400.
- La ventana predeterminada no se desplaza entre páginas.
- **No está firmado ni cifrado.** Alterarlo solo produce otra consulta válida sobre datos legibles por el mismo cliente, o un 400.

**Comportamiento entre páginas.** No hay duplicados ni pérdidas para los datos estables.
- Un reporte nuevo más reciente que la primera página no aparece en ese recorrido.
- Un reporte desordenado anterior al cursor sí aparece en una página posterior.
- Lo que descarta la retención deja de aparecer.

No se garantiza una instantánea inmutable.

### 3.2 `GET /api/v1/servers/:daemonId/statistics`

Mismos `daemonId`, `from` y `to`; `bucket` ∈ `1m`, `5m`, `15m`, `1h`, `6h` y `1d` (por defecto `15m`).

Respuesta: `{ daemonId, from, to, bucket, availability, buckets }`. Cada intervalo trae `{ from, to, partial, count, cpu, memory, disk }`, y cada métrica es `{ avg, min, max }`.
- **Alineación UTC:** a múltiplos del tamaño del intervalo desde 1970-01-01T00:00:00Z (`1d` = medianoche UTC). No se usa la zona horaria del servidor.
- **Serie densa:** aparecen todos los intervalos que toca el rango. Los que no tienen muestras traen `count: 0` y métricas `null`; un 0 es una medición válida.
- **Extremos no alineados:** el primer y el último intervalo se recortan al rango (su `from` y `to` son los efectivos) y llevan `partial: true`. Solo cuentan las muestras con `from ≤ timestamp < to`. *Diferencia con la propuesta: se agregó `partial` para distinguir los intervalos recortados de los completos.*
- **Cálculo:** promedio simple sobre las muestras (no ponderado por tiempo); `avg`, `min` y `max` se redondean a 2 decimales con `roundTo2`, mitad hacia arriba sobre la representación decimal (1.005 → 1.01). No se redondea cada muestra antes de promediar, ni se modifican las guardadas.
- **Límite:** como máximo 1000 intervalos, contando los parciales. Se comprueba **antes** de consultar el almacenamiento o generar intervalos; si se supera, 400 con "reduzca el período (from, to) o use un intervalo (bucket) mayor", sin truncar. Eso acota también el rango: 1000 × 1m ≈ 16,7 h y 1000 × 1d ≈ 2,7 años.

### 3.3 Disponibilidad (`availability`, común a ambos)

`{ firstSeenAt, oldestAvailableAt, newestAvailableAt, rangeRetention }`:
- `firstSeenAt` es informativo y no se purga. `oldestAvailableAt` y `newestAvailableAt` son las muestras extremas conservadas.
- **`rangeRetention`**:
  - `retained`: todo el rango es ≥ la muestra más antigua conservada.
  - `partially-retained`: el rango empieza antes de ella.
  - `not-retained`: todo el rango es anterior.

**Por qué no se usa un `complete` booleano (decisión):** ninguna de las dos implementaciones puede saber si faltan muestras que nunca llegaron (desconexiones, pausas, reinicios, cambios de intervalo). Solo se garantiza una invariante verificable: **ninguna muestra con timestamp ≥ `oldestAvailableAt` fue descartada por el almacenamiento**.
- La memoria descarta solo la más antigua.
- La purga borra solo lo anterior a las muestras que conserva.
- La regla de 24 h impide insertar después algo anterior al corte.

Con `partially-retained` no se puede distinguir entre historial descartado y ausencia de monitoreo, y la API no lo afirma. La completitud esperada corresponde a EA3-A4. Se respetó la sección 8.3 de la instrucción: no se agregaron columnas, tablas ni registros.

### 3.4 Errores

400 (validación y rangos), 401 (solo con `DASHBOARD_API_KEY`, antes de validar), 404 (dispositivo no registrado), 503 (almacenamiento no disponible, contrato existente) y 500 (sin detalles). La forma es la habitual: `{ statusCode, error, message: string[] }`.

## 4. Implementación

| Componente | Archivo | Cambio |
|---|---|---|
| Interfaz | `src/storage/telemetry-store.ts` | `ListReportsQuery.before` (exclusivo), `getHistoryBounds`, `aggregateReports`, `normalizeAggregateQuery` y `bucketStartMs` |
| Memoria | `src/storage/in-memory-telemetry-store.ts` | Usa las búsquedas binarias existentes sobre el historial ordenado del dispositivo. No copia ni ordena el historial ni toca otros dispositivos. Suma en orden cronológico |
| PostgreSQL | `src/storage/postgres-telemetry-store.ts` | Tres consultas parametrizadas sobre `public.reports` y `servers` (abajo) |
| Reglas puras | `src/servers/history/history-rules.ts` | Rango, cursor, intervalos, `roundTo2` y disponibilidad (sin HTTP, almacenamiento ni reloj) |
| Servicio | `src/servers/history/server-history.service.ts` | Valores predeterminados con `CLOCK`, 400/404, paginación `limit + 1` y serie densa |
| Controlador | `src/servers/history/server-history.controller.ts` | Las dos rutas, con `ReadApiKeyGuard` y OpenAPI completo. `ServersController` quedó idéntico al de A1 |
| DTO | `history-query.dto.ts`, `history-response.dto.ts` | Validación (reutiliza `toInteger`, ahora exportada desde `alert-query.dto.ts`) y esquemas OpenAPI que implementan las interfaces reales |
| Módulo | `src/servers/servers.module.ts` | Registra el controlador y el servicio |

### Consultas de PostgreSQL

Todas aprovechan la clave primaria `(daemon_id, measured_at)` y son parametrizadas. No hay índices, vistas, funciones ni migraciones nuevos.

```sql
-- Histórico (listReports con before): recorre el índice hacia atrás con LIMIT limit + 1.
SELECT … FROM reports WHERE daemon_id = $1
  AND ($2::timestamptz IS NULL OR measured_at >= $2)
  AND ($3::timestamptz IS NULL OR measured_at <= $3)
  AND ($5::timestamptz IS NULL OR measured_at < $5)
ORDER BY measured_at DESC LIMIT $4;

-- Límites del historial: min y max por la clave primaria.
SELECT s.first_seen_at,
       (SELECT min(measured_at) FROM reports r WHERE r.daemon_id = s.daemon_id),
       (SELECT max(measured_at) FROM reports r WHERE r.daemon_id = s.daemon_id)
FROM servers s WHERE s.daemon_id = $1;

-- Estadísticas: se calculan en la base, sin transferir las muestras.
SELECT date_bin(make_interval(secs => $4::double precision / 1000), measured_at, 'epoch'::timestamptz) AS bucket_start,
       count(*)::int, sum(cpu_usage_percent ORDER BY measured_at), min(cpu_usage_percent), max(cpu_usage_percent), …
FROM reports WHERE daemon_id = $1 AND measured_at >= $2 AND measured_at < $3
GROUP BY bucket_start ORDER BY bucket_start;
```

**Equivalencia exacta del promedio.**
- Ambas implementaciones entregan la **suma en orden cronológico** (`sum(… ORDER BY measured_at)`, que en `float8` suma de a una muestra, igual que JavaScript), y el servicio calcula `avg = sum / count` y redondea con la misma función.
- No se usa `avg(float8)` de PostgreSQL, que acumula con otro algoritmo y podría diferir en el último bit y, con ello, en el redondeo de casos límite.
- `date_bin` (PostgreSQL 14+, requisito ya documentado) con origen `epoch` reproduce la alineación de `bucketStartMs`.

**Decisión de implementación sin orientación explícita.** Las firmas del controlador quedaron en una sola línea. Con dos parámetros decorados en líneas distintas, TypeScript emite `__metadata("design:paramtypes", […])` en varias líneas, y la comprobación de vigencia de `dist/` de las demostraciones del Daemon (`followup-daemon/scripts/lib/demo-utils.mjs`) solo descarta la primera. Con el primer build, ambas demostraciones se negaron a correr ("1 de 51 archivos difieren"), aunque la emisión completa coincidía 51/51. No se modificó el Daemon; se documentó en `AGENTS.md`.

## 5. Pruebas

| Suite | Línea base | Nuevas | Ejecutadas | Aprobadas | Fallidas | Pendientes |
|---|---:|---:|---:|---:|---:|---:|
| Unitarias (`npm test`) | 605 | 56 | 661 | 661 | 0 | 0 |
| e2e (`npm run test:e2e`) | 136 | 58 | 194 | 194 | 0 | 0 |
| PostgreSQL (`test:pg`) | 125 | 11 | 0 | — | — | 136 (sin autorización) — **ejecutadas después: 139/139, sección 11** |

**Nuevas.**
- 45 unitarias de reglas puras (`history-rules.spec.ts`): rangos, 13 cursores inválidos, cursor con otro dispositivo o rango, alineación UTC, intervalos parciales, máximo de 1000, 12 casos de redondeo y disponibilidad.
- 11 de la suite de contrato de `TelemetryStore` (memoria; las mismas correrán en PostgreSQL): `before`, `getHistoryBounds` y `aggregateReports`. Incluyen un caso donde el orden de la suma importa ((0.1 + 0.2) + 0.3 ≠ (0.3 + 0.2) + 0.1) y otro de cambio de día.
- 55 e2e en `test/history.e2e-spec.ts`, que cubren los 24 escenarios del histórico, los 24 de las estadísticas y los de disponibilidad.
- 3 e2e en `test/openapi.e2e-spec.ts`: parámetros, códigos y respuestas reales contra el esquema.

**Pruebas existentes modificadas.** Solo la lista de rutas de `openapi.e2e-spec.ts`, que pasa de 3 a 5 endpoints de negocio por el cambio aprobado. Además se agregaron los dos endpoints nuevos al bucle que verifica la seguridad de lectura con `DASHBOARD_API_KEY`.

**Valores esperados.** Los de las estadísticas se calcularon a mano, por ejemplo (0 + 100 + 33.333) / 3 → 44.44, con valores exactos en binario en la suite de contrato. No se obtuvieron del código que se prueba.

Dos fallos iniciales fueron de las propias pruebas (una serie que sobrepasaba `NOW` y un orden mal escrito en la expectativa) y se corrigieron en las pruebas, no en el código.

## 6. Compatibilidad con el Daemon y evidencias

- **`integration-demo`: 15/15. `trends-demo`: 15/15.** Ambas con la API compilada vigente ("52 archivos de src/ coinciden con dist/").
- **Recuperación por los nuevos endpoints:**
  - Arnés fuera del repositorio: API aislada en memoria, proxy local que registra cada envío y el Daemon compilado sin modificar (semilla 12345, intervalo de 2 s, 12 ticks).
  - 120/120 envíos con 201.
  - En **10/10 dispositivos**, el histórico coincide con lo enviado en cantidad, instante y las tres métricas, y las estadísticas en cantidad, promedio, mínimo y máximo de CPU.
  - La clave no apareció en ningún log.
  - Son datos simulados, no evidencia de dispositivos físicos.
- **Respuestas reales** (instancia aislada en memoria, valores enviados por el script de evidencias):
  - histórico paginado con `nextCursor` y su página siguiente;
  - estadísticas de 1m con intervalos vacíos (`count: 0`, `null`) y con muestras, por ejemplo `{"count":2,"cpu":{"avg":25,"min":20,"max":30},"memory":{"avg":23.75,…}}`;
  - `partially-retained` en un rango anterior al primer reporte;
  - 404 `["No existe el dispositivo no-existe: no ha enviado ningún reporte aceptado"]`;
  - 400 `["from debe ser anterior a to"]`;
  - 400 `["la consulta abarca 7920 intervalos y el máximo es 1000: reduzca el período (from, to) o use un intervalo (bucket) mayor"]`.
- **Contratos anteriores:** `GET /servers` responde igual y `ServersController` no cambió. `POST /reports` y `GET /alerts` no cambiaron. La regresión e2e anterior pasa completa.

## 7. Validación técnica y rendimiento preliminar

`tsc --noEmit`: 0 errores · oxlint: 0 avisos · Prettier `--check`: correcto · `npm run build`: código 0. Vigencia de `dist/` por emisión completa 52/52 y por la heurística de las demostraciones 52/52.

**Rendimiento: medición real en memoria.** API compilada aislada, con 2880 reportes de un dispositivo cargados por HTTP en 2,3 s. Mediana de 5 repeticiones, medida desde el cliente local:

| Consulta | Datos | Duración | Respuesta |
|---|---|---:|---:|
| Histórico, 100 (predeterminado) | 2880 reportes | 1,5 ms | 22,4 KB |
| Histórico, 2880 (máximo) | 2880 reportes | 6,2 ms | 635 KB |
| Estadísticas 24 h, 15m (97 intervalos) | 2880 reportes | 3,8 ms | 21,2 KB |
| Estadísticas 24 h, 5m (289) | 2880 reportes | 4,7 ms | 62,5 KB |
| Estadísticas 7 días, 1h (169) | 24 h de datos | 3,6 ms | 36,8 KB |
| Estadísticas 1000 intervalos de 1m | 2880 reportes | 7,8 ms | 215 KB |
| Dispositivo sin historial en el rango | — | 1,0 ms | 0,3 KB |
| Paginación completa a 100 por página | 2880 reportes | 47 ms en 29 páginas (2880 distintos) | — |

**Interpretación.**
- El límite máximo de 2880 da unos **635 KB** por página. Es razonable para una consulta bajo demanda (DEC-08); no hay evidencia que justifique reducirlo.
- En memoria, una agregación recorre como máximo `REPORT_HISTORY_LIMIT` muestras por dispositivo (≤ 10 000 por configuración).
- En memoria no puede haber más de unas 24 h de datos por dispositivo (regla de 24 h y límite de cantidad), así que la consulta de 7 días mide solo el cálculo de intervalos.
- PostgreSQL no se midió (pendiente de autorización). Allí una agregación de 30 días de un dispositivo (unas 86 400 filas a 30 s) se resuelve con un recorrido de rango por la clave primaria; es una estimación, sin medición. La prueba masiva queda para EA3-A5.

## 8. PostgreSQL: pendiente de autorización

Las 136 pruebas (125 de la línea base más 11 de la suite de contrato) **no se ejecutaron**. La equivalencia con PostgreSQL está **implementada y cubierta por la suite de contrato, pero no verificada**.

El envoltorio de A1 (`pg-validate.mjs`, en el scratchpad de la sesión, fuera del repositorio) sirve sin cambios:
- exige `followup_test` y `followup_tester` exactos y lo confirma con `current_database()` y `current_user`;
- usa un entorno mínimo sin `.env`;
- registra los esquemas `t_*` antes y después;
- compara el SHA-256 de las migraciones;
- oculta la contraseña.

La ejecuta el responsable con el procedimiento de PowerShell de A1, ingresando la contraseña por teclado (`Read-Host -AsSecureString`). El resultado esperado es `Tests: 136 passed, 136 total`.

## 9. Limitaciones, riesgos y decisiones

- Disponibilidad: no se afirma completitud. `partially-retained` no distingue entre retención y ausencia de monitoreo (sin columnas nuevas no es posible).
- El cursor no está firmado. Basta para la paginación; no es un mecanismo de seguridad.
- En memoria, el historial por dispositivo es como máximo unas 24 h y se pierde al reiniciar. Es una diferencia de política, no de resultados: con los mismos datos disponibles, ambas implementaciones responden igual.
- La heurística de vigencia de las demostraciones del Daemon es frágil ante metadatos en varias líneas. Se recomienda ajustarla en una etapa del Daemon, con autorización.
- Para EA3-A3: reutilizar el formato de cursor (versión, filtros y clave `(detectedAt, id)`) y el patrón `limit + 1`, conservando el máximo de 500 de `/alerts`.

## 10. Criterios de aceptación

Ver el informe de entrega de EA3-A2. CA-19 (equivalencia), CA-22 (regresión de 866), CA-23 (nuevas pruebas) y CA-27 (rendimiento) quedan **parcialmente cumplidos** hasta ejecutar `test:pg`.

*(Registro original conservado. Esos cuatro criterios, más CA-18, se resolvieron en la validación complementaria: ver la sección 11.)*

*Corrección:* el informe de entrega de A2 decía que `src/servers/history/` tenía 7 archivos. Son **6**: `history-rules.ts`, `history-rules.spec.ts`, `history-query.dto.ts`, `history-response.dto.ts`, `server-history.service.ts` y `server-history.controller.ts`.

## 11. Validación complementaria (2026-11-27)

**Autorización.** El responsable autorizó de forma expresa tres cosas, solo sobre `followup_test`:
- ejecutar las pruebas de PostgreSQL;
- tomar mediciones preliminares de rendimiento;
- revisar la observación de IA_CEO sobre `rangeRetention`.

No se autorizó EA3-A3.

### 11.1 Línea base y respaldo previo

- La línea base coincidió con la de la entrega: HEAD `b0533f2`, 12 modificados y 9 sin versionar, migraciones con los mismos SHA-256, respaldos B5 (118/118) y B5 + A1 (123/123) íntegros, y `dist/` vigente (52/52).
- Antes de modificar nada, se creó `C:\Users\amendctr\Respaldos\followup\followup-api_B5-A1-A2_pre-validacion_20261127_150452\`, con 131 archivos y SHA-256 131/131, sin `.env` ni secretos.
- Su manifiesto marcó "FALLA" porque el verificador no reconocía `src/servers/history/` como directorio. Una verificación independiente que trata los directorios como prefijo da OK; está en `…_verificacion-complementaria.json`, junto al manifiesto.

### 11.2 Revisión de `rangeRetention` (observación de IA_CEO)

**Decisión: alternativa A.** El comportamiento es correcto; se precisó la documentación. No cambian valores, nombres, contrato ni lógica.

**Fundamento, verificado en la implementación.**
- **PostgreSQL:** `PURGE_BATCH_SQL` borra solo las filas con `measured_at < corte` **y** `<` la N-ésima muestra más reciente del dispositivo (N = 5). En cada purga, todo lo borrado es anterior a todo lo conservado. Un reporte nuevo nunca es anterior a `now − 24 h` (`ReportsService`), que es posterior a cualquier corte previo (retención mínima de 1 día).
- **Memoria:** se descarta solo `history[0]`, y con el historial lleno se rechaza con 422 una muestra anterior a todo lo conservado.
- Por eso no puede producirse "antiguo conservado + intermedio borrado + reciente".

**Escenario de IA_CEO, reproducido con la purga real.** El dispositivo reporta del 1 al 3 de octubre y se consulta el 27 de noviembre.
- Se conservan sus 5 últimas muestras: `oldestAvailableAt` = 2026-10-02T18:00Z.
- Desde el 1 de octubre la respuesta es `partially-retained`, lo cual es correcto.
- Desde `oldestAvailableAt` es `retained`, también cierto: el hueco posterior es ausencia de reportes, no eliminación.
- Si todo el rango es anterior, la respuesta es `not-retained`.
- Si el dispositivo vuelve a reportar, las muestras de octubre se purgan en cuanto dejan de estar entre las 5 últimas, y nunca queda un tramo borrado entre muestras conservadas.

**Precisiones que faltaban en la documentación.**
1. La garantía vale para lo recibido **por la instancia actual** del almacenamiento. Con `STORAGE=memory`, tras un reinicio, un reporte desordenado anterior al reinicio pasa a ser la muestra más antigua, y el tramo perdido no se puede detectar.
2. Supone que el reloj de la API no retrocede ni difiere entre instancias.

**Las tres nociones, ahora explícitas en README y OpenAPI:**
- disponibilidad observada: `oldestAvailableAt`, `newestAvailableAt` y las muestras devueltas;
- retención efectiva: `rangeRetention`;
- completitud del monitoreo: no se calcula; corresponde a EA3-A4.

Un rango posterior a la última medición es `retained` y vacío.

**Archivos.**
- Comentarios: `telemetry-store.ts` y `history-rules.ts`.
- Descripciones OpenAPI: `history-response.dto.ts`.
- `README.md` y `AGENTS.md`.

**Pruebas nuevas.**
- `test/pg/history-availability.pg-spec.ts` (+3): escenario de octubre, dispositivo que vuelve a reportar y una secuencia pseudoaleatoria reproducible (semilla fija) de inserciones dentro de las 24 h, pausas y purgas. Comprueba después de cada purga que todo lo insertado con instante ≥ `oldestAvailableAt` sigue guardado.
- `src/storage/in-memory-telemetry-store.spec.ts` (+2): la propiedad equivalente con el límite alcanzado y reportes desordenados (algunos rechazados con 422), y una prueba que documenta la limitación del reinicio.

**Regresión en memoria tras los cambios:** unitarias 663/663, e2e 194/194, lint, Prettier, `tsc` y build correctos, `dist/` 52/52, `integration-demo` 15/15 y `trends-demo` 15/15.

### 11.3 Pruebas de PostgreSQL

**Entorno.** El responsable ejecutó el procedimiento en su propia sesión de PowerShell (`Read-Host -AsSecureString`, `try/finally` que borra las variables) con el envoltorio `pg-validate-a2.mjs`, derivado del de A1, que no se modificó. El envoltorio:
- exigió `followup_test` y `followup_tester` exactos;
- verificó la conexión efectiva: `followup_test` · `followup_tester` · PostgreSQL 19.0 local (`::1`);
- usó un entorno mínimo (`PGHOST`, `PGPORT`, `PGSSLMODE` y `TEST_PG*`) sin `.env`;
- registró los esquemas `t_*` antes y después;
- comparó el SHA-256 de las migraciones;
- ocultó la contraseña.

**Primera ejecución (18:14–18:16Z): `Tests: 1 failed, 138 passed, 139 total`.** Falló el caso de la suite de contrato `aggregateReports › alinea a la época Unix (UTC) aunque from no esté alineado, y no cruza el día`, con `23514, reports_measured_not_after_sent`.
- **Causa:** los datos de la prueba. Sus muestras de las 23:59:59 y las 00:00 heredaban del fixture un `sentAt` fijo de las 20:42, y PostgreSQL exige `measured_at ≤ sent_at` (en memoria no se comprueba; en la API lo rechaza antes `ReportsService` con 422).
- **Resultado del resto:** no se ejecutaron las mediciones. La limpieza fue completa (0 esquemas residuales, 0 sesiones) y las migraciones quedaron intactas.
- **Corrección autorizada por el responsable:** solo los datos de esa prueba (`sentAt` = instante de la muestra). La regla y los valores esperados no cambiaron. Regresión en memoria posterior: 663/663 y 194/194.

**Segunda ejecución (18:20:25–18:22:33Z), con el mismo procedimiento:**

```text
Test Suites: 8 passed, 8 total
Tests:       139 passed, 139 total
Snapshots:   0 total
Time:        121.304 s
```

- **Composición:** 125 de A1, 11 de contrato de A2 y 3 de disponibilidad. Código 0.
- **Avisos:** los `WARN` de ECONNREFUSED y ECONNRESET los provocan a propósito las pruebas de caída de la base (proxy TCP de prueba).
- **Observación preexistente, no de A2:** en el nivel de almacenamiento, memoria y PostgreSQL difieren ante `measured > sent` (la memoria lo guarda; PostgreSQL lo rechaza y llegaría como 500). Por HTTP no es alcanzable, porque la API lo rechaza antes con 422. Queda documentado y sin cambios.

### 11.4 Equivalencia entre almacenamientos

| Escenario | Memoria | PostgreSQL | Coincidencia |
|---|---|---|---|
| `before` exclusivo, `[from, before)`, `limit`, combinación con `to`, orden | Aprobado | Aprobado (contrato) | Sí |
| `getHistoryBounds`: inexistente y desordenados | Aprobado | Aprobado | Sí |
| Agregados: conteo, sumas exactas, mínimo, máximo, borde de `to` excluido, anterior a `from` | Aprobado | Aprobado | Sí |
| Suma en orden cronológico ((0.1 + 0.2) + 0.3) | Aprobado | Aprobado | Sí |
| `date_bin` y alineación UTC, cambio de día | Aprobado | Aprobado (tras corregir la prueba) | Sí |
| Vacío, inexistente, consulta inválida | Aprobado | Aprobado | Sí |
| Disponibilidad tras purga o límite | Propiedad aprobada | Propiedad aprobada | Misma invariante |
| **Mismos 48 960 reportes sintéticos en ambos** (sección 11.5) | — | — | **7/7 agregados iguales bit a bit**: 97, 289, 1000, 169, 673, 5 y 8 intervalos, con buckets de 15m, 5m, 1m, 1h, 15m, 6h y 1d. **29 páginas** del histórico iguales; límites del historial iguales |

**Precisión.** `sum(… ORDER BY measured_at)` (suma `float8` secuencial) y la suma secuencial de JavaScript dieron resultados idénticos en todos los casos probados. Esto **no** demuestra equivalencia universal de coma flotante. Lo que sí sostiene la igualdad es que ambas implementaciones hacen las mismas sumas IEEE 754 en el mismo orden, y que el promedio y el redondeo los calcula la misma función del servicio.

### 11.5 Rendimiento preliminar (PostgreSQL 19.0, Node.js v26.13.1, 2026-11-27)

**Metodología.**
- **Esquema y datos:** esquema temporal propio `t_a2_perf_9bc7a317`, creado con `migrate.mjs --test` y las migraciones reales. Datos sintéticos reproducibles (fórmulas deterministas, un reporte cada 30 s):
  - P2: 1 dispositivo × 20 160 (7 días);
  - P3: 10 dispositivos × 2880 (24 h);
  - P1 es `perf-p3-01`;
  - total: 48 960 reportes, menos del límite de 50 000; cargados en 391 ms; `ANALYZE` solo sobre las tablas del esquema propio.
- **API:** compilada, en el mismo proceso, en `127.0.0.1` y puerto libre, con su pool apuntando al esquema temporal.
- **Verificación previa:** antes de medir, PERF-01 a PERF-10 se verificaron contra valores calculados aparte (10/10 correctos).
- **Repeticiones:** 1 calentamiento y 5 mediciones. Con 5 repeticiones no se informan percentiles de cola.
- **Capas:** **HTTP** (cliente local → API → PostgreSQL) y **SQL** (cliente `pg` → PostgreSQL, mismo texto que el almacenamiento). No son comparables entre sí.

**HTTP (ms):**

| ID | Consulta | Reportes disponibles | Mín. | Mediana | Máx. | Respuesta | Observaciones |
|---|---|---:|---:|---:|---:|---:|---|
| PERF-01 | Histórico de 100 | 2880 | 3,4 | 3,7 | 4,1 | 22,1 KB | 100 reportes |
| PERF-02 | Histórico de 2880 | 2880 | 15,9 | 19,3 | 43,3 | 625 KB | El máximo fue la 1.ª medición; las otras 4, entre 15,9 y 20,2 |
| PERF-03 | Estadísticas 24 h, 15m | 2880 | 3,5 | 4,6 | 5,5 | 21,2 KB | 97 intervalos (extremos parciales) |
| PERF-04 | Estadísticas 24 h, 5m | 2880 | 5,5 | 6,0 | 6,3 | 63,1 KB | 289 intervalos |
| PERF-05 | Estadísticas 7 días, 1h | 20 160 | 9,3 | 10,2 | 10,4 | 36,8 KB | 169 intervalos |
| PERF-06 | Estadísticas 1000 × 1m | 2880 | 9,9 | 11,3 | 11,8 | 217 KB | 1000 intervalos (máximo) |
| PERF-07 | Dispositivo sin muestras en el rango | 2880 | 1,5 | 2,0 | 2,5 | 0,3 KB | `not-retained` |
| PERF-08 | Paginación completa | 2880 | 77,0 | 92,1 | 94,4 | — | 29 páginas de 100 (unos 3 ms por página) |
| PERF-09 | Histórico de 100, 1 de 10 dispositivos | 28 800 | 1,9 | 3,2 | 4,2 | 22,1 KB | |
| PERF-10 | Estadísticas 24 h 15m, 1 de 10 | 28 800 | 2,9 | 3,3 | 4,6 | 21,2 KB | |

**SQL directo (ms):**

| ID | Consulta | Filas | Mín. | Mediana | Máx. |
|---|---|---:|---:|---:|---:|
| SQL-01 | Histórico de 100 (`LIMIT 101`) | 101 | 0,81 | 0,87 | 0,96 |
| SQL-02 | Histórico de 2880 (`LIMIT 2881`) | 2880 | 6,77 | 9,35 | 11,71 |
| SQL-03 | Estadísticas 24 h, 15m | 97 | 1,13 | 1,22 | 1,31 |
| SQL-05 | Estadísticas 7 días, 1h | 169 | 6,10 | 6,19 | 6,45 |

**Evaluación.** Todas las medianas están muy por debajo de la referencia orientativa de 200 ms; la mayor es la paginación completa de 29 solicitudes, con 92 ms. Frente a la memoria (mismas consultas de A2), PostgreSQL agrega entre 0,8 y 13 ms por consulta individual (el mayor aumento es en el histórico de 2880, de 6,2 a 19,3 ms, sobre todo por la transferencia de filas) y unos 45 ms en la paginación completa (de 47 a 92 ms, en 29 solicitudes). La comparación de 7 días no es directa: en memoria solo había 24 h de datos y aquí 20 160 reportes.

**Planes (`EXPLAIN (ANALYZE, BUFFERS)`, solo SELECT del esquema propio).**

| Consulta | Plan | Detalle |
|---|---|---|
| SQL-01 | `Index Scan Backward using reports_pkey` + `Limit` | 101 filas leídas, 6 buffers, 0,04 ms en el servidor |
| SQL-02 | `Bitmap Index Scan on reports_pkey` (rango del dispositivo) + ordenamiento en memoria | 2880 filas, 56 buffers, 1,1 ms en el servidor. La diferencia con los 9 ms medidos desde el cliente es la transferencia de unas 2880 filas |
| SQL-03 | `Bitmap Index Scan on reports_pkey` + `Sort` + `GroupAggregate` | 2880 filas, 0,86 ms |
| SQL-05 | `Seq Scan` + `Sort` + `GroupAggregate` | 6,7 ms |

Sobre SQL-05: P2 ocupa el 41 % del esquema (20 160 de 48 960 filas), así que el planificador elige legítimamente un recorrido secuencial, con 28 800 filas descartadas por el filtro. No es un defecto. Con el volumen real (muchos dispositivos y 30 días), la selectividad por dispositivo será mucho mayor y se espera el uso de la clave primaria; queda para EA3-A5.

En todos los casos se aprovecha la clave primaria `(daemon_id, measured_at)` cuando es selectiva. No hizo falta crear índices.

**Limitaciones.**
- Las mediciones se hicieron en un solo equipo, con el cliente, la API y PostgreSQL locales, la caché caliente (todos los buffers en *hit*) y 5 repeticiones.
- No certifican capacidad ni un SLA.
- Las cargas masivas (864 000 reportes y un millón de alertas) quedan para EA3-A5.

### 11.6 Limpieza e integridad

| Elemento | Resultado |
|---|---|
| Esquema de rendimiento `t_a2_perf_9bc7a317` | Eliminado (`to_regnamespace` es nulo) |
| Esquemas `t_*` antes y después | 0 y 0 |
| Esquemas preexistentes eliminados | 0 |
| Sesiones abiertas del rol al terminar | 0 |
| Instancias de la API | Detenidas |
| Migraciones 001 y 002 | SHA-256 iguales antes y después |
| Variables de credenciales | Eliminadas en el `finally` del procedimiento. La contraseña no aparece en ningún log ni archivo |
| Base real `followup` | No se usó |
| `public` de `followup_test` | Sin modificaciones permanentes |
| Repositorio | HEAD `b0533f2` |

En el repositorio, respecto de la entrega de A2, se agregó `test/pg/history-availability.pg-spec.ts` y se modificaron `in-memory-telemetry-store.spec.ts`, `telemetry-store-contract.ts` (solo la corrección de datos autorizada), `history-rules.ts`, `history-response.dto.ts`, `telemetry-store.ts` (comentarios y descripciones), `README.md` y `AGENTS.md`. Solo se usaron comandos Git de lectura.

### 11.7 Resultado consolidado

| Suite | A1 | A2 entregada | Validación complementaria | Ejecución |
|---|---:|---:|---:|---|
| Unitarias | 605 | 661 | **663** (+2 de disponibilidad) | 2026-11-27, tras la corrección |
| e2e | 136 | 194 | **194** | 2026-11-27, tras la corrección |
| PostgreSQL | 125 | 136 (pendientes) | **139** (+3 de disponibilidad) | 2026-11-27, 18:20Z |
| **Total** | **866** | — | **996/996** | |

Las demostraciones del Daemon se informan aparte: `integration-demo` 15/15 y `trends-demo` 15/15, repetidas tras los cambios de A2-V2. En la entrega de A2 se comprobó además la recuperación de los reportes del Daemon por los nuevos endpoints (10/10 dispositivos).

### 11.8 Criterios de aceptación tras la validación

| ID | Estado | Evidencia |
|---|---|---|
| CA-18 | Cumplido | Semántica revisada (11.2), documentada sin garantías falsas y demostrada en PostgreSQL y en memoria |
| CA-19 | Cumplido | Suite de contrato en ambos almacenamientos; 7/7 agregados y 29 páginas iguales bit a bit sobre 48 960 reportes |
| CA-22 | Cumplido | 125 de A1 aprobadas en PostgreSQL; 605 y 136 incluidas en 663 y 194 |
| CA-23 | Cumplido | 11 + 3 nuevas de PostgreSQL y 58 + 2 nuevas en memoria, todas aprobadas |
| CA-27 | Cumplido | PERF-01 a PERF-10 por HTTP, SQL directo y planes (11.5) |

Los otros 29 criterios mantienen su estado de "Cumplido" de la entrega de A2, revisados con lo cambiado en esta validación. Total propuesto: **34/34**. EA3-A2 queda entregada para la aprobación definitiva de IA_CEO; no se inició EA3-A3.

## 12. Resolución de cierre, fe de erratas y observaciones pendientes (2026-11-29)

**Resolución.** El 2026-11-29, IA_CEO y el responsable del proyecto aprobaron de forma definitiva el cierre técnico de EA3-A2, con los 34 criterios cumplidos. Se fija como línea base protegida el total de **996 pruebas automatizadas**: 663 unitarias, 194 e2e y 139 de PostgreSQL. También se acepta la alternativa A para `rangeRetention`. EA3-A2 no se reabre para mejoras funcionales.

**Fe de erratas (OBS-01).** El resumen ejecutivo del informe de entrega de la validación complementaria dijo que "todas las medianas quedan por debajo de 12 ms por consulta individual en PostgreSQL". Esa frase es incorrecta; las tablas de la sección 11.5 eran correctas y no cambian. Las cifras correctas son:

| Medida | Valor | Referencia |
|---|---|---|
| Mediana máxima de una consulta HTTP individual | **19,3 ms** | PERF-02, histórico de 2880 |
| Mediana de la paginación completa | **92,1 ms** | PERF-08, 29 solicitudes |
| Medianas de las consultas SQL directas | Todas **< 12 ms** (la mayor, 9,35 ms) | SQL-01, SQL-02, SQL-03 y SQL-05 |
| Todas las medianas HTTP evaluadas | **< 200 ms** (referencia orientativa) | PERF-01 a PERF-10 |

Esta sección agrega la corrección sin cambiar ningún registro, medición ni resultado de las secciones anteriores.

**Observaciones registradas para evaluación posterior.** Ninguna se resuelve funcionalmente en EA3-A3.1 ni en EA3-A3.2.

| ID | Observación | Tratamiento |
|---|---|---|
| OBS-01 | La frase del resumen sobre las medianas "< 12 ms" era incorrecta | Corregida en esta sección |
| OBS-02 | Ante un reporte con `measured > sent`, la memoria lo guarda y PostgreSQL lo rechaza (llegaría como 500). Por HTTP no es alcanzable: `ReportsService` lo rechaza antes con 422 (sección 11.3) | Evaluar en EA3-A5 |
| OBS-03 | Limitaciones de `rangeRetention`: en memoria no abarca lo anterior a un reinicio, y supone que el reloj de la API no retrocede ni difiere entre instancias (sección 11.2) | Documentadas; sin cambios |
| OBS-04 | Rendimiento con grandes volúmenes (unos 864 000 reportes y un millón de alertas); uso de la clave primaria en estadísticas con selectividad real | Validar en EA3-A5 |
| OBS-05 | El verificador de manifiestos de respaldo marcó "FALLA" ante una entrada de Git que era un directorio (sección 11.1) | El respaldo previo a A3 ya usa un verificador que distingue archivos y directorios (ver `docs/ea3-a3-auditoria.md`) |
