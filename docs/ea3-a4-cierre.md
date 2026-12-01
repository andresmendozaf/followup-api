# FollowUP `followup-api` — Cierre de EA3-A4: completitud del monitoreo

Fecha: 2026-11-30. Estado: **implementada y validada; entregada para aprobación definitiva de IA_CEO.** No se inició EA3-A5.

Orden de trabajo: EA3-A4, ejecución integral (respaldo, auditoría, diseño, implementación, validación y cierre). Este documento es el informe de cierre y sigue la estructura de la sección 28 de la orden.

Clasificación usada en todo el documento:

| Estado | Qué incluye |
|---|---|
| Implementado y validado | Completitud (`GET /api/v1/servers/:daemonId/completeness`) y solapamiento de alertas (`activeFrom`, `activeTo`), en memoria y PostgreSQL |
| Implementado sin validar | Nada |
| Diseñado (sin implementar) | Nada |
| Evaluado y descartado | Usar las alertas `offline` para calcular faltantes; contar faltantes como `esperadas − recibidas`; calcular la completitud en SQL; paginar los períodos sin reportes; índices nuevos |
| Pendiente (A5) | Ver la sección 36 |

## 1. Resumen ejecutivo

- Se agregó `GET /api/v1/servers/:daemonId/completeness`. Informa, en un período `[from, to)`, las muestras disponibles (medición), esperadas, cubiertas, adicionales y faltantes (inferencia), el porcentaje de completitud, los períodos sin reportes y las limitaciones. Sigue las convenciones de EA3-A2: 404 para un dispositivo inexistente, 400 para un rango inválido y `availability` sin cambios.
- La metodología usa el intervalo **que el Daemon declaró en cada reporte**, que el modelo ya guarda por reporte (`reports.interval_ms`), con una tolerancia de medio intervalo. Lo descartado por la retención **nunca** cuenta como faltante. Lo que no se puede calcular es `null` y no 0.
- Se implementó el solapamiento temporal en `GET /api/v1/alerts` (`activeFrom`, `activeTo`, semiabierto). Sin esos parámetros, el cursor es idéntico al de EA3-A3.
- No hubo cambios de esquema, migraciones, índices ni dependencias. Las reglas de alertas, conectividad y retención no se modificaron.
- Pruebas sobre la versión final: **1226/1226**, sin fallos ni omisiones.
  - Unitarias: 767.
  - E2E: 269.
  - PostgreSQL: 190, sobre `followup_test` con `followup_tester`.
  - Regresión: incluye las 1102 de la línea base.
- Demostraciones: la funcional de A4 dio 21/21; las del Daemon, integración 15/15 y tendencias 15/15.
- Criterios de aceptación: 54/54 cumplidos, sin criterios no aplicables (sección 33).

## 2. Estado inicial del repositorio

| Elemento | Esperado (orden) | Verificado |
|---|---|---|
| Rama | dev | dev |
| HEAD | b0533f2e7a39874b4c3d3416d19c79536c246a46 | igual |
| Modificados / sin versionar / staging | 21 / 18 / 0 | 21 / 18 / 0 |
| Migraciones | 001 y 002 | `7ec9c55c…` y `7813c815…` (sin cambios) |

Contra el respaldo previo a la implementación de A3 (135 archivos), las únicas diferencias eran los 14 archivos modificados y los 5 nuevos de A3, sin faltantes. No hubo diferencias sin explicar.

## 3. Respaldo acumulativo

- Nombre: `followup-api_B5-A1-A2-A3_pre-A4_20261130_111327`, en `C:\Users\amendctr\Respaldos\followup\`.
- Contenido: 140 archivos, 1 317 071 bytes.
- Manifiesto: junto a la carpeta (`…_manifiesto.json`) y una copia dentro.
- Insumos de Git: `git status --short`, `git ls-files --others --exclude-standard`, el parche de `git diff` y `git diff --name-status`.
- Exclusiones: `.git`, `node_modules`, `dist`, `coverage`, `.env*` (salvo `.env.example`, sin leer `.env`), `*.tsbuildinfo` y logs.
- Requeridos: 20/20, entre ellos los documentos y el código de A1, A2 y A3, las dos migraciones y `package-lock.json`.

## 4. Verificación de integridad

- SHA-256: origen y destino coinciden en 140/140 archivos.
- Entradas de `git status`: 39/39. El directorio `src/servers/history/` se verificó como directorio, con sus 6 archivos.
- Archivos sin versionar: 23/23. Archivos sensibles: ninguno.
- Respaldos anteriores, verificados de nuevo contra sus manifiestos: 118/118, 123/123, 131/131, 132/132 y 135/135. El nuevo, también de nuevo: 140/140.
- El repositorio quedó sin cambios después del respaldo (mismo `git status`).

## 5. Auditoría del modelo temporal

| Dato | Dónde | Reloj | Uso en A4 |
|---|---|---|---|
| `resources.timestamp` (`reports.measured_at`) | Por reporte; clave `(daemon_id, measured_at)` | Daemon | Instante de cada muestra. La clave impide dos muestras iguales: la deduplicación existente se conserva |
| `sentAt`, `receivedAt`, `clockSkewMs` | Por reporte | Daemon / API | No se usan para la completitud: el retraso de red no es pérdida |
| `intervalMs` (`reports.interval_ms`) | **Por reporte** | Declarado por el Daemon | Intervalo de cada tramo |
| `servers.interval_ms` | Solo el actual | — | No se usa (no describe el pasado) |
| `servers.first_seen_at` | Recepción del primer reporte | API | Informativo (`availability.firstSeenAt`) |

- Aceptación: una muestra se rechaza (422) si llega más de 24 h atrasada o más de 5 min adelantada respecto del reloj de la API.
- El Daemon programa cada muestra `intervalMs` después de **terminar** la anterior. No existe un calendario de envíos ni una fase registrada, así que las posiciones esperadas solo se pueden inferir.
- Alertas de conectividad:
  - `offline` se detecta en `lastContactAt + 3 × intervalMs`, con el barrido cada `ALERT_SWEEP_INTERVAL_MS`;
  - se resuelve con el primer contacto posterior a la detección;
  - las de rendimiento usan el `receivedAt` del reporte que las abre.
  - Ninguna de ellas indica cuántas muestras faltaron. Por eso **no se usan** en el cálculo: una pausa del equipo, un reinicio de la API o un rechazo también dejan huecos.

## 6. Información histórica de intervalos

El modelo **sí conserva el intervalo histórico**: cada fila de `reports` guarda el `interval_ms` declarado en ese reporte, en ambos almacenamientos (`StoredReport.intervalMs`). La auditoría lo confirmó en el esquema (migración 001) y en el código de ambos almacenamientos. La suite de contrato lo comprueba (`conserva el intervalo declarado en cada reporte (no el actual del servidor)`).

Lo que **no** se conserva es el instante exacto en que cambió el intervalo entre dos reportes. Si el intervalo cambia dentro de un período sin reportes, ese instante es desconocido y no se inventa (sección 15).

## 7. Diseño contractual definitivo

**Ruta.** `GET /api/v1/servers/:daemonId/completeness`, la propuesta de la orden. Va en `ServerHistoryController`, con la firma en una línea por la heurística de vigencia de las demostraciones del Daemon.

| Parámetro | Regla |
|---|---|
| `daemonId` | Patrón del contrato (`^[A-Za-z0-9._-]{1,64}$`); si no está registrado, `404` |
| `from` | Opcional; ISO 8601 UTC estricto con `Z`; inclusivo; por defecto `to − 24 h` |
| `to` | Opcional; exclusivo; por defecto el instante actual (`CLOCK`); debe ser posterior a `from` |
| Duración | Mínima: más de 0 ms. Máxima: 31 días (400) |
| Procesamiento | Como máximo 100 000 muestras en el rango (400); 100 períodos detallados |
| Otros parámetros | Desconocidos o repetidos → 400 (`limit`, `bucket` y `before` también) |
| Fechas futuras | Admitidas; se evalúa hasta el instante actual (sección 16) |

Códigos: `200`, `400`, `401` (solo con `DASHBOARD_API_KEY`, antes de validar), `404`, `503`, `500`.

`from` y `to` son opcionales, con los mismos valores predeterminados que el histórico de EA3-A2, para mantener una sola convención en `/servers/:daemonId/*`.

Para fijar los límites se consideró el volumen real: 31 días es la retención predeterminada de PostgreSQL (30 días) más uno, y 100 000 muestras cubren 31 días a 30 s (89 280). Con intervalos más cortos, el límite de muestras pide reducir el período en lugar de truncar el resultado.

**Respuesta** (`CompletenessDto`):

| Campo | Significado |
|---|---|
| `daemonId`, `from`, `to` | Rango pedido, normalizado |
| `evaluated` | Ventana efectivamente evaluada `{from, to}`, o `null` |
| `evaluation` | `full`, `partial` o `indeterminate` (sección 16) |
| `availableSamples` | Medición: muestras conservadas en `[from, to)` |
| `expectedSamples` | Inferencia: `coveredSamples + missingSamples`; `null` si no se pudo evaluar |
| `coveredSamples` | Disponibles que cubren una posición |
| `additionalSamples` | Disponibles llegadas antes de medio intervalo (no cubren posición) |
| `missingSamples` | Posiciones sin muestra; nunca negativo |
| `completenessPct` | `coveredSamples / expectedSamples × 100`, 2 decimales; `null` sin denominador |
| `declaredIntervalsMs` | Intervalos declarados por las muestras usadas (origen del intervalo) |
| `estimated` | `true` si algún tramo tiene faltantes estimados por cambio de intervalo |
| `limitations` | Códigos de la sección 34 |
| `gaps`, `gapCount`, `gapsTruncated` | Períodos sin reportes (sección 13) |
| `availability` | El objeto de EA3-A2, sin cambios |

Se descartó un campo `intervalMs` único, el del ejemplo conceptual de la orden. Con intervalos por reporte, un único valor afirmaría una constancia que el modelo no garantiza. En su lugar están `declaredIntervalsMs` y el `intervalMs` de cada período.

**Ejemplo real** (prueba e2e ESC-01, almacenamiento en memoria):

```json
{
  "daemonId": "followup-local-01-cam-01",
  "from": "2026-11-29T10:00:00.000Z", "to": "2026-11-29T10:05:00.000Z",
  "evaluated": { "from": "2026-11-29T10:00:00.000Z", "to": "2026-11-29T10:05:00.000Z" },
  "evaluation": "full",
  "availableSamples": 10, "expectedSamples": 10, "coveredSamples": 10,
  "additionalSamples": 0, "missingSamples": 0, "completenessPct": 100,
  "declaredIntervalsMs": [30000], "estimated": false,
  "limitations": ["history-since-process-start"],
  "gaps": [], "gapCount": 0, "gapsTruncated": false,
  "availability": {
    "firstSeenAt": "2026-11-29T09:59:31.000Z",
    "oldestAvailableAt": "2026-11-29T09:59:30.000Z",
    "newestAvailableAt": "2026-11-29T10:04:30.000Z",
    "rangeRetention": "retained"
  }
}
```

La demostración funcional (sección 28) muestra respuestas reales de la API compilada: 80 %, 60 % con un período sin reportes, muestras adicionales, retención parcial, rango indeterminado, 404 y 400.

## 8. Metodología de cálculo

El cálculo está en `src/servers/history/completeness-rules.ts`, como lógica pura y determinista. La recuperación de datos va aparte, en `ServerHistoryService.completeness`.

1. **Datos.** Se leen dos cosas: el **ancla**, que es la muestra conservada más reciente con `timestamp < from`, y las muestras de `[from, to)`. Las dos vienen de `TelemetryStore.listSamplePoints`, que solo trae `timestamp` e `intervalMs`.
2. **Ventana evaluada.** Se define en la sección 16.
3. **Tramos.** Para cada par consecutivo A → B, con `g = B − A` e `I` el intervalo declarado por A:
   - `r = Math.round(g / I)` es la cantidad de intervalos transcurridos;
   - `r = 0`: B es **adicional**;
   - `r ≥ 1`: B **cubre** una posición y faltan `r − 1`, en las posiciones `A + k·g/r` (k = 1…r−1). Solo cuentan las que caen dentro de la ventana evaluada.
4. **Tramo final**, desde la última muestra L hasta el fin de la ventana E: faltan las posiciones `L + k·I` con `L + (k + ½)·I ≤ E`.
5. Sin ancla, la primera muestra del rango es el inicio de la ventana y cuenta como cubierta.

La aritmética es entera y exacta (`BigInt` en el recorte por `from`). No recorre posición por posición: un ancla de hace un año no cuesta más.

**Por qué `round` y no `floor`/`ceil`.**
- La tolerancia de medio intervalo es simétrica: una muestra retrasada menos de medio intervalo sigue cubriendo su posición, y una adelantada más de medio intervalo cubre la siguiente.
- `floor` contaría como faltante cualquier retraso mínimo cuando el tramo se acerca a 2·I.
- `ceil` convertiría una muestra adelantada en "faltante + cubierta".
- La tolerancia también se aplica al tramo final: una posición todavía no vencida por medio intervalo no se cuenta, porque puede estar en camino.

**Ejemplo de referencia (9.5):** 5 min, 30 s, 8 de 10 posiciones cubiertas, 2 faltantes, 80 %. Lo reproducen `completeness-rules.spec.ts` (ESC-02), `completeness.e2e-spec.ts` y `completeness.pg-spec.ts`.

## 9. Muestras esperadas

`expectedSamples = coveredSamples + missingSamples`, en la ventana evaluada. La fórmula `duración / intervalo` no se usa. En la metodología adoptada solo coincide con ella cuando el intervalo es constante, las muestras están alineadas y hay ancla. No se infiere un calendario de envíos. Una ventana más corta que medio intervalo da 0 esperadas (sección 16).

## 10. Muestras disponibles

`availableSamples` es la cantidad de muestras conservadas en `[from, to)`. Es una medición, no una inferencia. Cumple `availableSamples = coveredSamples + additionalSamples` cuando la ventana es evaluable, comprobado en una prueba de propiedades con 300 casos y en la suite PostgreSQL.

- Reportes duplicados: la clave `(daemon_id, measured_at)` y la idempotencia existente impiden contarlos dos veces.
- Reportes fuera del rango: no cuentan.
- Reportes retrasados: cuentan por su `timestamp`, no por su recepción.

## 11. Muestras faltantes

Se calculan a partir de las **posiciones no cubiertas**, no como `esperadas − recibidas`. Con muestras adicionales, esa resta subestimaría la pérdida (ESC-08: 10 muestras concentradas en 30 s cubren 1 posición y faltan 8). El resultado nunca es negativo, por construcción y según la prueba de propiedades.

## 12. Porcentaje de completitud

`completenessPct = coveredSamples × 100 / expectedSamples`, con 2 decimales y el redondeo `roundTo2` de EA3-A2 (por ejemplo, 33,33 y 66,67).

- Queda entre 0 y 100 porque `coveredSamples ≤ expectedSamples`; **no se recorta**, y la prueba de propiedades lo verifica.
- Las muestras adicionales no lo inflan.
- Sin esperadas, o sin evaluación, es `null`.

## 13. Períodos sin reportes

Un período sin reportes es un tramo con al menos una posición faltante dentro de la ventana evaluada. Sus bordes:
- `from`: la muestra anterior al silencio, o el inicio de la ventana si es posterior;
- `to`: la muestra que lo cerró (`endedByReport: true`), o el fin de la ventana si sigue abierto.

Cada período informa `durationMs`, `missingSamples`, el `intervalMs` usado e `intervalChanged`.

Se ordenan del más reciente al más antiguo. Se devuelven como máximo 100, y `gapCount` y `gapsTruncated` evitan la omisión silenciosa. Aun truncada la lista, los totales siempre incluyen todos los períodos. No se agregó paginación.

Ausencia al inicio, en medio, al final y durante todo el rango: las cuatro están probadas (unitarias, e2e y PostgreSQL). Un período sin reportes **no** se presenta como desconexión confirmada, y consultar no crea alertas (e2e: `openAlert` y `resolveAlert` no se llaman).

## 14. Retención y disponibilidad

- `rangeRetention` se reutiliza sin cambios de nombres ni de semántica.
- La regla clave es la **invariante de EA3-A2**: nada con `timestamp ≥ oldestAvailableAt` recibido por la instancia actual fue descartado. Con un ancla anterior a `from`, nada del rango fue descartado y el silencio es evidencia de pérdida.
- `retained` no implica completitud calculable. Un rango `retained` sin ancla y sin muestras, como uno posterior a la última muestra conservada sin ancla, resulta `indeterminate`.

| Caso | Resultado | Prueba |
|---|---|---|
| Ancla anterior a `from` | `full`; el silencio cuenta (ESC-03: 0 %) | unitaria, e2e, PG (`sil-01`) |
| `partially-retained` | `partial` desde la primera muestra conservada; lo anterior no cuenta (ESC-05) | unitaria, e2e (límite de memoria), PG (purga real), demo |
| `not-retained` o sin datos | `indeterminate`, conteos `null` (ESC-04, ESC-09) | unitaria, e2e, PG (purga real), demo |
| `STORAGE=memory` | limitación `history-since-process-start` en cada respuesta (ESC-11); no reconstruye nada anterior al inicio | unitaria, e2e, demo |

## 15. Cambios de intervalo

Cada tramo usa el intervalo declarado por su muestra inicial. Si la muestra que cierra el tramo declara otro, el cambio ocurrió en un instante desconocido del tramo:
- se usa **el mayor** de los dos, que da una cota inferior de faltantes y no exagera la pérdida;
- el período se marca `intervalChanged: true`;
- la respuesta lleva `estimated: true` y la limitación `interval-changed`.

No se inventa el instante del cambio ni se persiste nada nuevo. Probados: 30 s → 60 s, 60 s → 30 s, cambios dentro de una serie pseudoaleatoria (PG) y el flujo real por `POST /reports` (e2e).

## 16. Resultados indeterminados

| `evaluation` | Cuándo | Campos |
|---|---|---|
| `full` | La ventana evaluada es el rango completo | Todos con valor |
| `partial` | Sin ancla (empieza en la primera muestra del rango) o `to` posterior al reloj de la API | Todos con valor, sobre `evaluated` |
| `indeterminate` | Sin ancla ni muestras; ventana vacía (rango futuro); o ventana más corta que medio intervalo | `completenessPct: null`; si no hay ventana, también `evaluated`, `expectedSamples`, `coveredSamples`, `additionalSamples` y `missingSamples` en `null` |

Fin de la ventana: el menor entre `to` y el instante actual. Una muestra del rango con `timestamp` posterior al reloj de la API (hasta 5 min, por el desfase del Daemon) lo extiende hasta justo después de ella. Así ninguna muestra disponible queda fuera de la evaluación.

## 17. Implementación en memoria

- `InMemoryTelemetryStore.listSamplePoints` hace una búsqueda binaria sobre el historial ordenado y copia solo dos campos.
- `historyScope = 'process'`.
- Solapamiento: `InMemoryAlertStore.listAlerts` filtra con `overlapsActivePeriod` antes de ordenar y limitar.
- Las consultas no crean dispositivos ni escriben (e2e: `saveReport` no se llama; `/servers` igual antes y después).

## 18. Implementación PostgreSQL

- **`PostgresTelemetryStore.listSamplePoints`:**
  - SQL parametrizado (`$1` a `$4`), con solo `measured_at` e `interval_ms`;
  - los `limit` más recientes de `[from, before)`, sobre la clave primaria existente;
  - `historyScope = 'persistent'`.
- **Plan medido** en `followup_test`, esquema temporal, 20 040 filas de un dispositivo (7 días a 30 s con un hueco de 1 h):
  - `Index Scan Backward using reports_pkey`, `Index Searches: 1`;
  - 574 búferes en caché;
  - ejecución 9,4 ms (planificación 1,1 ms).
- **Servicio completo** (dos lecturas más el cálculo) sobre esos 7 días: 202,5 ms, medido una sola vez y con el entorno de pruebas. Es una medición puntual, no una cifra de capacidad.
- **Solapamiento** en `PostgresAlertStore.listAlerts`: `$10` y `$11` con la misma condición que la memoria. Sin índices nuevos; su plan queda para A5 (sección 36).
- No se crearon tablas, columnas, índices, vistas, funciones ni migraciones. El cálculo no se hace en SQL. Se descartó por equivalencia: el redondeo de `round` en `numeric`/`float8` frente a `Math.round`, y el recorte con `BigInt`, exigirían una segunda implementación de la metodología.

## 19. Evaluación del solapamiento

Las condiciones de la sección 13.4 se cumplen:
- el modelo lo representa (`detected_at`, `resolved_at`);
- no requiere migraciones;
- no toca las reglas de alertas;
- es equivalente en ambos almacenamientos;
- es compatible con A3;
- es útil: una alerta detectada antes del período y activa durante él no aparece con `from`/`to` y sí con el solapamiento, como muestra la demostración.

**Por eso se implementó.**

**Semántica.**
- Período de actividad `[detectedAt, resolvedAt)`, abierto si la alerta sigue activa.
- Período consultado `[activeFrom, activeTo)`. Cada extremo es opcional; si están ambos, `activeFrom < activeTo` (si no, 400).
- Condición:

  ```
  detectedAt < activeTo
  AND (resolvedAt IS NULL OR resolvedAt > activeFrom
       OR (resolvedAt = detectedAt AND detectedAt ≥ activeFrom))
  ```

- **Duración cero.** El modelo la admite: `resolvedAt` se iguala a `detectedAt` si el reloj retrocede. Su período semiabierto estaría vacío y la alerta nunca aparecería, así que se trata como el instante `detectedAt`.
- Se combina (Y) con `from`/`to`, que siguen filtrando solo por `detectedAt`. El orden y los límites no cambian.

Escenarios de la sección 13.2, todos en la suite de contrato (memoria y PG) y por HTTP:

| Escenario | Resultado con `[100, 200)` |
|---|---|
| Detectada antes y resuelta dentro | Incluida |
| Detectada dentro | Incluida |
| Activa todo el período (resuelta después o sin resolver) | Incluida |
| Todavía activa | Incluida |
| Resuelta antes | Excluida |
| Detectada después | Excluida |
| Resuelta exactamente en el inicio | Excluida |
| Detectada exactamente en el final | Excluida |
| Duración cero dentro / en el inicio / en el final | Incluida / incluida / excluida |

## 20. Compatibilidad con A3

- `from`/`to` inclusivos, los 7 filtros, `limit` (100/500), `before`, `nextCursor`, el orden y la autenticación no cambian. Lo comprueban las pruebas de A3, que no se modificaron salvo la lista de OpenAPI.
- Identidad del cursor:
  - sin `activeFrom` ni `activeTo`, `q` tiene las **6 claves de A3** y el cursor es el mismo texto que emitía A3 (unitaria y e2e comparan el texto exacto);
  - con solapamiento, `q` tiene 8 claves;
  - cambiar, quitar o agregar el período entre páginas → 400;
  - un cursor de 8 claves con el período vacío, o de 7 claves, se rechaza.
- El cursor máximo sigue por debajo de 512 caracteres (comprobado).
- `GET /alerts` sigue respondiendo `200 []` para un `daemonId` inexistente.

## 21. Seguridad

- **Autenticación:** la de lectura existente (`ReadApiKeyGuard`), aplicada antes de validar. El 401 con parámetros inválidos y con la clave del Daemon está probado para ambas funciones.
- **Validación:** se validan el identificador y las fechas (ISO UTC estricto) y se rechazan los parámetros desconocidos o repetidos.
- **Límites:** 31 días, 100 000 muestras y 100 períodos.
- **SQL parametrizado** en todas las consultas nuevas.
- **Errores:** 503 con el mensaje existente, sin detalles (probado).
- **Credenciales:** no se leyó `.env`. La contraseña de `followup_tester` la ingresó el responsable en su sesión, y el registro la oculta. El cursor sigue sin firmar y no es una credencial.

## 22. Pruebas unitarias

52 nuevas, todas aprobadas:
- `src/servers/history/completeness-rules.spec.ts` (30): ESC-01 a ESC-11, ausencias al inicio, en medio y al final, ancla de un año, tolerancia, futuro, redondeo, truncamiento y propiedades;
- contrato de `TelemetryStore`, `listSamplePoints` (5, en memoria);
- contrato de `AlertStore`, solapamiento (6, en memoria);
- `alert-cursor.spec.ts`, cursor con solapamiento y compatibilidad A3 (11).

Adaptada: 1. En `alert-cursor.spec.ts`, "ausentes como null…" ahora espera también `activeFrom: null` y `activeTo: null`, el campo interno aditivo de `AlertFilters`. Conserva todas sus aserciones.

## 23. Pruebas E2E

50 nuevas:
- `test/completeness.e2e-spec.ts` (30): ESC-01 a ESC-05 y ESC-09 a ESC-12, flujo real por `POST /reports` (desconexión y reconexión, cambio de intervalo, reintentos), validación, 404, límite de muestras, 503, sin efectos secundarios, compatibilidad con `/reports`, `/statistics` y `/servers`, autenticación;
- `test/alerts-overlap.e2e-spec.ts` (15);
- `test/openapi.e2e-spec.ts` (5 nuevas): parámetros, códigos, esquema, respuesta real contra el esquema y seguridad con la clave de lectura.

Adaptadas: 2, en `test/openapi.e2e-spec.ts`:
- "documenta solo los endpoints implementados" agrega la ruta nueva a la lista exacta;
- "documenta los 7 filtros…" agrega `activeFrom`/`activeTo` a la lista exacta de parámetros y comprueba su patrón. Además se amplió su título.

Ninguna cambia el comportamiento verificado de lo existente.

## 24. Pruebas PostgreSQL

22 nuevas, ejecutadas por el responsable con `pg-validate-a4.mjs`:
- contrato de `TelemetryStore` (5);
- contrato de `AlertStore` (6);
- `test/pg/completeness.pg-spec.ts` (11): ESC-01 a ESC-03 con equivalencia, serie sintética reproducible (4 dispositivos, 48 comparaciones con dos relojes), borde al milisegundo, cambio de intervalo por `interval_ms`, retención con la purga real (ESC-04 y ESC-05), silencio con evidencia, solo lectura (conteos de `servers`, `reports` y `alerts` iguales y 404 sin crear), plan de ejecución y tiempo, HTTP con PostgreSQL, y equivalencia del solapamiento (240 alertas con duración cero, 7 consultas, 3 límites de página).

| Verificación | Resultado |
|---|---|
| Conexión efectiva | `followup_test` · `followup_tester` · PostgreSQL 19.0 · `::1` |
| Entorno | Solo `PGHOST`, `PGPORT`, `PGSSLMODE` y `TEST_PG*`; sin `.env` |
| Jest | Código 0 · 385,4 s · 190 aprobadas de 190, 0 fallidas, 0 omitidas (el envoltorio exige exactamente 190) |
| Esquemas `t_*` | 0 antes, 0 residuales, 0 preexistentes eliminados |
| Sesiones del rol al terminar | 0 |
| Migraciones | Intactas (SHA-256 antes y después) |

Antes, la parte de la suite que no depende de PostgreSQL se ensayó con un segundo almacenamiento en memoria (5 de 5). Fue un ensayo de la lógica de la prueba, no una validación: no se cuenta.

## 25. Equivalencia entre almacenamientos

Con el mismo conjunto de datos disponible, memoria y PostgreSQL devuelven **la misma respuesta completa** en todos los casos comparados. La única diferencia es la limitación `history-since-process-start`, propia de la memoria, que no cambia ningún cálculo. Eso incluye esperadas, disponibles, faltantes, porcentaje, bordes, períodos, estados indeterminados y cambios de intervalo, y también las mismas listas y páginas del solapamiento. No se afirma equivalencia entre historiales con políticas de retención distintas. La retención real se probó solo en PostgreSQL, con valores esperados escritos a mano.

## 26. Regresión

Ejecutada sobre la versión final:

| Suite | Línea base | Nuevas | Adaptadas | Eliminadas | Total final | Aprobadas | Fallidas | Omitidas |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Unitarias | 715 | 52 | 1 | 0 | 767 | 767 | 0 | 0 |
| E2E | 219 | 50 | 2 | 0 | 269 | 269 | 0 | 0 |
| PostgreSQL | 168 | 22 | 0 | 0 | 190 | 190 | 0 | 0 |
| **Total** | **1102** | **124** | **3** | **0** | **1226** | **1226** | **0** | **0** |

- Las adaptadas están dentro de la línea base, no entre las nuevas.
- Resultados históricos (A3, 1102) separados de los actuales.
- Las suites de contrato se cuentan en la suite en la que se ejecutan: memoria en unitarias, PostgreSQL en PG.

## 27. Validaciones estáticas y build

Sobre la versión final, todas con código 0:
- `tsc --noEmit --incremental false`;
- `npm run lint` (oxlint con tipos, sin advertencias);
- Prettier `--check` sobre `src`, `test` y `scripts` (nunca `--write` sobre Markdown);
- `npm run build`.

Vigencia de `dist/`, por dos métodos:
- emisión completa en memoria: 54/54 idénticos, sin faltantes ni huérfanos;
- heurística de las demostraciones del Daemon: "54 archivos de src/ coinciden con dist/".

## 28. Demostraciones

Las demostraciones se informan por separado y no se suman a las pruebas.

**Funcional de A4** (API compilada aislada en memoria, 2 PC y 8 cámaras a 30 s, reportes por `POST`): **21/21**.

| Dispositivo | Esperado a mano | Obtenido |
|---|---|---|
| `demo-pc-01` (completo) | 20/20, 100 %, `full` | igual |
| `demo-pc-02` (4 faltantes) | 16/20, 80 % | igual |
| `demo-cam-01` (período sin reportes de 4,5 min) | 12/20, 60 %, 1 período con 8 faltantes | igual |
| `demo-cam-02` (3 reintentos) | 20/20, 3 adicionales, 100 % | igual |
| `demo-cam-03` (límite de memoria) | `partial` desde la muestra conservada más antigua, 100 %, `partially-retained` | igual |

También cubrió:
- rango no evaluable (`indeterminate`, `null`);
- 404;
- 400 por rango invertido y por más de 31 días;
- alerta detectada antes del período y activa durante él: no la encuentra `from`/`to`, sí `activeFrom`/`activeTo`;
- 400 por período invertido;
- `/reports`, `/statistics`, `/servers` y `/alerts` sin cambios;
- ninguna alerta creada por las consultas.

Una comprobación, "el cursor de `/alerts` sin solapamiento tiene las 6 claves de A3", fue trivial en la demostración: había una sola alerta y `nextCursor` era `null`. Esa garantía la prueban `alerts-overlap.e2e-spec.ts` y `alert-cursor.spec.ts`.

**Daemon**, ejecutadas con `node scripts/<demo>.mjs` desde `followup-daemon`, sin modificarlo:
- `integration-demo`: 15/15 (código 0, 79 s);
- `trends-demo`: 15/15 (código 0, 100 s).

Son los mismos controles que en A3.

## 29. Archivos nuevos y modificados

**Nuevos (5):**
- `src/servers/history/completeness-rules.ts` y su `.spec.ts`;
- `test/completeness.e2e-spec.ts`;
- `test/alerts-overlap.e2e-spec.ts`;
- `test/pg/completeness.pg-spec.ts`;
- más este documento.

**Modificados (19 más este documento):**
- Almacenamiento: `src/storage/telemetry-store.ts` (`SamplePoint`, `listSamplePoints`, `historyScope`), `in-memory-telemetry-store.ts`, `postgres-telemetry-store.ts`, `alert-store.ts` (`activeFrom`/`activeTo`, `overlapsActivePeriod`), `in-memory-alert-store.ts`, `postgres-alert-store.ts`.
- Historial: `src/servers/history/server-history.service.ts`, `server-history.controller.ts`, `history-query.dto.ts`, `history-response.dto.ts`.
- Alertas: `src/alerts/alert-cursor.ts`, `alerts.controller.ts`, `dto/alert-query.dto.ts`.
- Pruebas: `src/alerts/alert-cursor.spec.ts`, `test/openapi.e2e-spec.ts`, `test/support/telemetry-store-contract.ts`, `test/support/alert-store-contract.ts`.
- Documentación: `README.md`, `AGENTS.md`.

**Sin cambios** (comprobado contra el respaldo):
- `alerts.service.ts` (el cursor recoge el período por `normalizeAlertFilters`);
- `anomaly-rules.ts`, `connectivity-rules.ts`, `connectivity-sweep.ts`;
- `history-rules.ts`, `src/reports/`;
- las migraciones.

## 30. Documentación actualizada

- **README:** estado, endpoint de completitud (parámetros, ejemplo, metodología, limitaciones y códigos), solapamiento en `/alerts`, la nota de que la completitud ya existe en la sección de disponibilidad, y la tabla de pruebas.
- **AGENTS:** A3 cerrada, A4 en revisión, A5 sin iniciar; autorización de la ruta y los parámetros nuevos; convenciones de completitud, solapamiento y cursor de 6/8 claves; `listSamplePoints` e `historyScope`.
- **OpenAPI:** la ruta nueva y los parámetros nuevos, cubiertos por `test/openapi.e2e-spec.ts`.
- **Este documento.**
- Los cierres anteriores no se modificaron (son históricos).

## 31. Estado final del repositorio

- Rama `dev`, HEAD `b0533f2` (sin cambios).
- 21 entradas modificadas y 22 sin versionar: las 18 de antes más 3 archivos de prueba nuevos y este documento. Los 2 archivos nuevos de `src/servers/history/` quedan dentro de una entrada que ya figuraba como sin versionar (el directorio).
- 0 en staging.
- No se ejecutó ninguna operación Git de escritura.

## 32. Limpieza e integridad

- **PostgreSQL:** sin esquemas `t_*` residuales, sin sesiones del rol abiertas; `public` no se tocó (las pruebas solo usan esquemas `t_*`); la base `followup` no se usó (conexión verificada: `followup_test`).
- **Procesos:** la API de la demostración y las de las demostraciones del Daemon se detuvieron.
- **Credenciales:** las variables se eliminaron en el `finally` del procedimiento.
- **Migraciones:** idénticas (`7ec9c55c…`, `7813c815…`).
- **Daemon y Dashboard:** la huella de `git status` y `git diff` al inicio y al final de la implementación es idéntica (los cambios locales preexistentes del Daemon no son de esta etapa).

## 33. Criterios de aceptación

| ID | Estado | Evidencia |
|---|---|---|
| CA-01 | Cumplido | Sección 2: HEAD, conteos y comparación con el respaldo de A3 |
| CA-02 | Cumplido | Sección 3 |
| CA-03 | Cumplido | 140/140 SHA-256 |
| CA-04 | Cumplido | 118, 123, 131, 132 y 135 verificados de nuevo |
| CA-05 | Cumplido | Sección 5 |
| CA-06 | Cumplido | Sección 6: `interval_ms` por reporte; contrato `listSamplePoints` |
| CA-07 | Cumplido | Secciones 5 y 14 |
| CA-08 | Cumplido | Sección 7; `CompletenessDto` |
| CA-09 | Cumplido | `server-history.controller.ts`; e2e y PG |
| CA-10 | Cumplido | e2e "autenticación de lectura"; OpenAPI con la clave |
| CA-11 | Cumplido | e2e "validación (ESC-12)" |
| CA-12 | Cumplido | README y secciones 7 y 16 |
| CA-13 | Cumplido | 31 días, 100 000 muestras, 100 períodos; e2e |
| CA-14 | Cumplido | Secciones 8 y 9; unitarias ESC-01/02 |
| CA-15 | Cumplido | Sección 10; propiedad `covered + additional = available` |
| CA-16 | Cumplido | Sección 11; ESC-08 |
| CA-17 | Cumplido | Sección 12; redondeo y propiedades |
| CA-18 | Cumplido | ESC-10 (unitaria y e2e) |
| CA-19 | Cumplido | ESC-06; e2e de reintentos; demostración |
| CA-20 | Cumplido | Tolerancia; serie con fluctuación (PG); ESC-08 |
| CA-21 | Cumplido | Sección 13; e2e y demostración |
| CA-22 | Cumplido | Unitarias "ausencias al inicio, en medio y al final"; ESC-03 |
| CA-23 | Cumplido | Sección 16; ESC-04 |
| CA-24 | Cumplido | ESC-09 (unitaria y e2e) |
| CA-25 | Cumplido | Sección 15; ESC-07; PG `int-01` |
| CA-26 | Cumplido | Secciones 8, 15 y 34; README |
| CA-27 | Cumplido | ESC-05 en memoria y con la purga real de PG |
| CA-28 | Cumplido | ESC-04 en PG con purga real; e2e |
| CA-29 | Cumplido | `history-rules.ts` sin cambios; `availability` igual; pruebas de A2 aprobadas |
| CA-30 | Cumplido | `history-since-process-start`; README; ESC-11 |
| CA-31 | Cumplido | Sección 17 |
| CA-32 | Cumplido | Sección 18 |
| CA-33 | Cumplido | `$1`–`$4` y `$10`/`$11` |
| CA-34 | Cumplido | Sección 25; 190/190 PG |
| CA-35 | Cumplido | Sección 19 |
| CA-36 | Cumplido | Contrato (memoria y PG), e2e, equivalencia PG y demostración |
| CA-37 | Cumplido | Sección 20; cursor A3 idéntico |
| CA-38 | Cumplido | Reglas sin cambios (respaldo); demostraciones del Daemon 15/15 |
| CA-39 | Cumplido | e2e y PG de solo lectura; sin alertas creadas |
| CA-40 | Cumplido | DEC-13; `/alerts?limit=500` igual; demostraciones del Daemon |
| CA-41 | Cumplido | 52 nuevas, 767/767 |
| CA-42 | Cumplido | 50 nuevas, 269/269 |
| CA-43 | Cumplido | 22 nuevas, 190/190 |
| CA-44 | Cumplido | Sección 26 |
| CA-45 | Cumplido | Sección 27 |
| CA-46 | Cumplido | 21/21 (con la observación de la sección 28) |
| CA-47 | Cumplido | Sección 30 |
| CA-48 | Cumplido | Este documento |
| CA-49 | Cumplido | Sin migraciones ni índices nuevos; SHA-256 |
| CA-50 | Cumplido | Conexión efectiva `followup_test` |
| CA-51 | Cumplido | Sección 32 |
| CA-52 | Cumplido | Huella de `git status`/`git diff` idéntica |
| CA-53 | Cumplido | Solo comandos Git de lectura |
| CA-54 | Cumplido | Sin optimizaciones, índices ni endpoint de salud |

Resultado: **54 cumplidos de 54**. 0 parcialmente cumplidos, 0 no cumplidos, 0 no aplicables.

## 34. Riesgos y limitaciones

**Limitaciones que informa la API** (`limitations`):

| Código | Significado |
|---|---|
| `history-starts-within-range` | Sin muestras conservadas antes de `from` |
| `no-history-for-range` | Sin muestras antes ni dentro del rango |
| `range-extends-into-future` | `to` es posterior al reloj de la API |
| `interval-changed` | Faltantes estimados por un cambio de intervalo |
| `no-expected-samples` | Ventana más corta que medio intervalo |
| `history-since-process-start` | Almacenamiento en memoria |

**Restricciones del modelo,** que quedan documentadas y no requieren código:
- Las posiciones se infieren. El período real del Daemon es algo mayor que `intervalMs`, porque se suma la recolección. En una pérdida larga, el conteo puede diferir en ±1 muestra por período.
- Ante un cambio de intervalo dentro de un tramo, el resultado es una cota inferior de faltantes, no una medición.
- Sin ancla no se distingue entre purga, inicio del monitoreo y desconexión. Por eso no se cuenta nada.
- Se supone un reloj de la API monótono, como en EA3-A2. En memoria no se conoce lo anterior a un reinicio.
- El ancla y las muestras se leen en dos consultas, no en una instantánea. Un reporte que llegue entre ambas puede o no entrar; no produce valores inválidos.
- Un período sin reportes no es una desconexión confirmada.
- Rendimiento: medido solo en un caso (sección 18). El del solapamiento con muchas alertas no se midió.

## 35. Decisiones tomadas sin orientación explícita

1. `from`/`to` opcionales, con los valores predeterminados de EA3-A2.
2. Límites: 31 días, 100 000 muestras y 100 períodos.
3. Tolerancia de medio intervalo con `round`.
4. El mayor intervalo ante un cambio dentro de un tramo.
5. Extender el fin de la ventana por una muestra adelantada.
6. Nombres `full`/`partial`/`indeterminate` y los códigos de limitación.
7. Períodos del más reciente al más antiguo, con los totales siempre completos.
8. `historyScope` en `TelemetryStore`, para que la limitación de la memoria salga del almacenamiento y no de la configuración.
9. Solapamiento: cada extremo opcional; las alertas de duración cero como instante.
10. Cursor de 6 claves sin solapamiento y de 8 con él; se rechazan 7 claves o 8 con el período vacío.
11. Un único `limitations` en lugar de un campo de "origen del intervalo" separado: el origen es siempre el declarado por reporte y va en `declaredIntervalsMs` y en cada período.

## 36. Pendientes para A5

No se implementó ninguno.

- **Rendimiento de histórico y estadísticas:** volúmenes de 30 días con muchos dispositivos; recorrido completo paginado de `/reports`.
- **Rendimiento de alertas** (transferido de A3): plan y costo de las consultas generales; índice `(detected_at DESC, id DESC)`; recorridos completos; y el plan del **solapamiento**, que filtra por `resolved_at` sin índice propio.
- **Rendimiento de completitud:** el máximo de 31 días y 100 000 muestras, con muchos dispositivos y consultas simultáneas; el costo en memoria con `REPORT_HISTORY_LIMIT` alto.
- **Planes de ejecución** representativos (10 PC y cámaras, 30 días) y evaluación de índices.
- **Diferencias preexistentes entre almacenamientos:** `measured > sent`, la precisión en microsegundos de registros externos y los distintos historiales retenidos.
- **Precisión temporal y supuesto de reloj monótono.**
- **Revisión de la heurística de vigencia** de las demostraciones del Daemon.
- **Endpoint de salud operativa (DEC-10).**
- **Seguridad y validación integral, consistencia documental y cierre técnico definitivo.**

## 37. Declaración final

EA3-A4 completada y validada integralmente. La capacidad de consulta de completitud del monitoreo fue implementada en memoria y PostgreSQL, diferenciando muestras esperadas, muestras disponibles, muestras faltantes, períodos sin reportes y limitaciones derivadas de la retención y de la información histórica disponible. La evaluación del solapamiento temporal de alertas fue completada conforme al alcance autorizado. La línea base acumulativa fue respaldada y verificada. Las pruebas unitarias, E2E y PostgreSQL fueron ejecutadas satisfactoriamente, incluyendo la regresión de las 1102 pruebas anteriores. Las pruebas PostgreSQL se realizaron exclusivamente sobre followup_test mediante followup_tester. La base real followup no fue utilizada, las migraciones permanecen intactas, no se modificaron el Daemon ni el Dashboard y no se ejecutaron operaciones Git de escritura. EA3-A4 queda entregada para aprobación definitiva de IA_CEO. No se inició EA3-A5.
