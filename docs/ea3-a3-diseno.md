# FollowUP `followup-api` — EA3-A3.2: diseño técnico y contractual de las consultas de alertas

Fecha: 2026-11-29. Estado: **propuesta para evaluación de IA_CEO; nada implementado.** La evidencia de partida está en [ea3-a3-auditoria.md](ea3-a3-auditoria.md). Las decisiones que requieren aprobación se marcan **[DP]**.

## 1. Principios aplicados

- **No romper:** `GET /api/v1/alerts` conserva su ruta, su respuesta-objeto, los 7 filtros con su semántica (incluidos `from` y `to` inclusivos), el orden, los límites (100 por defecto, 500 como máximo), la autenticación y los códigos de error.
- **Una sola adición** realmente faltante: la paginación por cursor (A3-F05). Todo lo demás ya existe y está validado (matriz de brechas de la auditoría).
- **Reutilizar el patrón de A2:** cursor opaco en base64url, `limit + 1` y validación estricta.
- **Sin cambios de esquema ni índices**; no hay dependencias nuevas.

## 2. Contrato propuesto (parámetros)

| Parámetro | Tipo | Oblig. | Valores | Por defecto | Validación y error | Compatibilidad | Interacción |
|---|---|---|---|---|---|---|---|
| `status` | enum | No | `active`, `resolved` | todas | 400 si es inválido o está repetido | Sin cambios | Y lógico |
| `daemonId` | string | No | `^[A-Za-z0-9._-]{1,64}$` | todos | 400 si el formato es inválido; **un dispositivo inexistente devuelve 200 `[]`** (se conserva B4; ver abajo) | Sin cambios | Y lógico |
| `kind` | enum | No | `cpu_high`, `memory_high`, `disk_high`, `offline` | todos | 400 | Sin cambios | Y lógico |
| `severity` | enum | No | `warning`, `critical` | todas | 400 | Sin cambios | Redundante con `kind` (severidad fija por tipo), pero se conserva |
| `from`, `to` | ISO 8601 UTC estricto | No | — | sin límite | 400 si son inválidos o `from > to`; `from = to` es válido | Sin cambios: **inclusivos sobre `detectedAt`** | Se combinan con el cursor |
| `limit` | entero | No | 1–500 | 100 | 400 | Sin cambios | Puede variar entre páginas |
| **`before`** (nuevo) | string opaco | No | el `nextCursor` anterior; ≤ 512 caracteres, base64url | primera página | 400 si es inválido o incompatible con los filtros | Aditivo: hoy es un parámetro desconocido (400) | Exige **los mismos** `status`, `daemonId`, `kind`, `severity`, `from` y `to` que la primera página |

**Por qué no responder 404 ante un dispositivo inexistente en `/alerts`.** DEC-02 rige los endpoints por dispositivo de A2 (`/servers/:daemonId/…`), donde el dispositivo es parte de la ruta. En `/alerts`, `daemonId` es un filtro más, y hoy un dispositivo sin alertas devuelve `[]` (contrato y pruebas de B4). Cambiarlo rompería la semántica existente sin beneficio.

**[DP-1]** Confirmar que `/alerts` conserva 200 `[]`.

**Nombre del cursor.** `before` es coherente con el histórico de A2 y describe la semántica: "alertas anteriores a esta posición" en un orden descendente.

## 3. Semántica temporal

| Alternativa | Definición | Ventajas | Limitaciones | Efecto sobre las activas |
|---|---|---|---|---|
| **A. Detección** (actual) | `from ≤ detectedAt ≤ to` | Existe y está validada; usa `alerts_by_status` y `alerts_by_server`; el cursor usa la misma columna | No muestra una alerta abierta antes de `from` y aún activa | Una alerta activa aparece si se detectó en el rango |
| B. Resolución | `from ≤ resolvedAt ≤ to` | Útil para "qué se resolvió hoy" | Excluye las activas (`resolvedAt` nulo); sin índice sobre `resolved_at`; el cursor tendría que ordenarse por otra columna | Nunca aparecen |
| C. Solapamiento (existencia en el intervalo) | `detectedAt < to AND (resolvedAt IS NULL OR resolvedAt > from)` | Responde "qué alertas estuvieron activas en el período" (útil para gráficos de incidentes y para A4) | Semántica distinta de `from`/`to` actuales, así que **requeriría parámetros nuevos**; `resolved_at` sin índice; filtrado menos selectivo | Aparece toda alerta activa detectada antes de `to` |

Casos límite de C, con un rango semiabierto `[from, to)`:
- abierta antes del rango y resuelta dentro: **incluida**;
- abierta dentro del rango y resuelta después: incluida;
- activa sin resolver, abierta antes de `to`: incluida;
- resuelta exactamente en `from`: excluida;
- detectada exactamente en `to`: excluida.

**[R] Recomendación:** mantener **A** como la semántica de `from`/`to` (UTC, inclusiva, sin cambios) y **no agregar B ni C en A3**.
- Ningún consumidor actual (Dashboard, Daemon) necesita B ni C.
- C es útil para A4, pero A4 puede derivarlo de su propio cálculo de tiempo en anomalía.
- Agregarla ahora suma parámetros, pruebas y riesgo sin uso demostrado.

**[DP-2]** Si IA_CEO quiere C en A3, se propone con parámetros nuevos y explícitos (`activeFrom` y `activeTo`, semiabiertos `[activeFrom, activeTo)` según la convención de A1), incompatibles con `from`/`to` en la misma consulta (400). Ordenamiento y cursor sin cambios.

La convención `[from, to)` de A1 **no** se aplica retroactivamente a `from`/`to` de `/alerts` (A1 §4.2; el Dashboard admite `from = to`).

## 4. Paginación por cursor

**Clave de orden:** `(detectedAt DESC, id DESC)`, la misma que hoy.
- Es única por `id`, de orden total e **inmutable**: `resolveAlert` no cambia `detectedAt` ni `id`.
- El cursor no puede ser solo una fecha: una muestra abre hasta 3 alertas con el mismo `detectedAt` (auditoría, sección 6).

**Contenido del cursor (v1)**, en base64url:

```json
{ "v": 1, "q": { "status": "active", "daemonId": null, "kind": null, "severity": null, "from": null, "to": "2026-11-29T12:00:00.000Z" }, "d": "2026-11-29T11:59:30.000Z", "i": "5f3d637a-…" }
```

- `q`: filtros normalizados de la primera página, con fechas ISO de 3 decimales y `null` cuando no se usan.
- `d` e `i`: `detectedAt` e `id` de la **última** alerta devuelta.

**Reglas:**
- **Exclusivo:** la página siguiente contiene las alertas con `(detectedAt, id) < (d, i)` en el orden descendente.
- **`limit + 1`:** si llegan más de `limit`, se devuelven `limit` y `nextCursor` apunta a la última; si no, `nextCursor: null`. Nunca se cuenta el total.
- **Validación (400 `before no es un cursor válido…`):** longitud ≤ 512, base64url, JSON con exactamente `v`, `q`, `d` e `i`; `v = 1`; `q` con los 6 filtros (enumeraciones y patrón válidos o `null`, fechas ISO de 3 decimales); `d` ISO de 3 decimales; `i` UUID en minúsculas (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`).
- **Incompatible (400 `before corresponde a otra consulta…`):** los filtros normalizados de la solicitud difieren de `q`. Con cursor, los filtros **se reenvían** (a diferencia de A2, aquí no hay ventana predeterminada que fijar). `limit` puede cambiar entre páginas.
- **Opaco, pero no firmado ni cifrado.** Alterarlo solo produce otra consulta válida sobre datos que el mismo cliente ya puede leer, o un 400. No contiene secretos.

### 4.1 Formato de respuesta: alternativas

| Alternativa | Ventajas | Desventajas | Dashboard | Complejidad | Riesgo | OpenAPI | Pruebas existentes |
|---|---|---|---|---|---|---|---|
| **1. `nextCursor` aditivo siempre presente** (`{ generatedAt, alerts, nextCursor }`) | Igual que el histórico de A2; un cliente sabe siempre si hay más (sustituye la heurística `puedeHaberMasAlertas`) | Cambia la forma de **todas** las respuestas (con un campo extra) | Compatible: tolera campos adicionales | Baja | Bajo | +1 campo en `AlertListDto` y +1 parámetro | 2 modificaciones justificadas: `alerts-endpoint.e2e-spec.ts:137` (`toEqual` exacto) y la prueba de OpenAPI de "7 filtros", que pasa a 8 |
| 2. `nextCursor` solo cuando se envía `before` o un indicador `paginate=true` | La respuesta sin parámetros nuevos queda idéntica byte a byte | Dos formas de respuesta; un parámetro más; el cliente debe pedir la paginación explícitamente | Compatible | Media | Bajo | Esquema con campo condicional | Solo la de "7 filtros" |
| 3. Encabezado (`Link` o `X-Next-Cursor`) | No toca el cuerpo | CORS solo expone encabezados simples: el navegador no lo leería sin `Access-Control-Expose-Headers` (cambio de CORS); menos visible | Requiere un cambio de CORS | Media | Medio | Documentación de encabezados | Pocas |
| 4. Endpoint nuevo (`/alerts/history`) | Aísla lo nuevo | Duplica el contrato y la lógica; viola "cambios mínimos"; AGENTS limita los endpoints nuevos | Sin impacto | Media | Medio | Ruta nueva | Ninguna, pero duplica pruebas |

**[R] Recomendación: alternativa 1.**
- Es el patrón ya aprobado en A2.
- DEC-13 admite campos aditivos.
- El Dashboard los tolera y el Daemon no los lee.
- Requiere ajustar 2 pruebas existentes, únicamente por la adición del campo y del parámetro, sin cambio de comportamiento.

**[DP-3]** Aprobar la alternativa 1 y esas 2 modificaciones de pruebas.

### 4.2 Cambios concurrentes entre solicitudes

Las garantías dependen de que `(detectedAt, id)` sea único e inmutable (verificado en el código; auditoría, sección 7).

| Situación | Resultado |
|---|---|
| **Datos estables** | **Sin duplicados ni omisiones:** cada página toma las alertas estrictamente posteriores al cursor en un orden total |
| Cualquier cambio | **Nunca hay duplicados:** una alerta devuelta tiene una clave ≥ cualquier cursor posterior, y la clave no cambia |
| Alerta nueva con clave más reciente que la primera página | No aparece en ese recorrido (hay que empezar uno nuevo) |
| Alerta nueva con `detectedAt` en el pasado | Ocurre con `offline` (`detectedAt = offlineAt`) y con aperturas recuperadas por el barrido (`detectedAt = receivedAt` de la muestra). Si su clave es anterior al cursor, aparece en una página posterior; si cae en el tramo ya recorrido, **se omite** en ese recorrido |
| Alerta que pasa de activa a resuelta (con `status=active`) | Si aún no se había alcanzado, desaparece (refleja el estado actual); si ya se devolvió, queda como estaba en esa página |
| Alerta que pasa de activa a resuelta (con `status=resolved`) | Si su clave es anterior al cursor, aparece; si no, se omite en ese recorrido |
| Retención | PostgreSQL no purga alertas (DEC-04). En memoria, al superar 1000 resueltas por dispositivo se descarta la más antigua: deja de aparecer, sin duplicados |

**No se propone una instantánea ni transacciones largas:** el costo (conexiones retenidas, estado en el servidor) no se justifica en un sistema de monitoreo. Para un listado completo y estable, el consumidor puede fijar `to` al instante de la primera consulta.

## 5. Diseño de almacenamiento (sin implementar)

**Interfaz** (`src/storage/alert-store.ts`): agregar a `ListAlertsQuery` un campo opcional

```ts
readonly after?: { readonly detectedAt: string; readonly id: string };
// posición exclusiva en el orden descendente: solo alertas con (detectedAt, id) < (after.detectedAt, after.id)
```

`normalizeListAlertsQuery` la valida (fecha e id). La firma de `listAlerts` no cambia.

**PostgreSQL** (`postgres-alert-store.ts`), conceptual y parametrizado:

```sql
SELECT … FROM alerts
WHERE ($1::text IS NULL OR daemon_id = $1)
  AND ($2::text IS NULL OR status = $2)
  AND ($3::text IS NULL OR kind = $3)
  AND ($4::text IS NULL OR severity = $4)
  AND ($5::timestamptz IS NULL OR detected_at >= $5)
  AND ($6::timestamptz IS NULL OR detected_at <= $6)
  AND ($8::timestamptz IS NULL OR (detected_at, id) < ($8::timestamptz, $9::uuid))
ORDER BY detected_at DESC, id DESC
LIMIT $7;              -- el servicio pasa limit + 1
```

- **Comparación de filas:** `(detected_at, id) < ($8, $9)` equivale a `detected_at < $8 OR (detected_at = $8 AND id < $9)` y respeta el orden descendente de ambas columnas.
- **Índices [I]:**
  - con `status`, `alerts_by_status (status, detected_at DESC)` acota por `detected_at ≤ $8` y deja el desempate por `id` para un ordenamiento incremental pequeño (solo dentro de los empates);
  - con `daemonId`, igual con `alerts_by_server`;
  - **sin filtros de estado ni de dispositivo**, no hay índice que cubra el orden: recorrido completo más top-N **por página** (costo O(n) por página).
- **Selectividad:** el Dashboard siempre filtra por `status` (activas ≤ 4 × `MAX_SERVERS`; resueltas: `limit=20`). Las consultas sin filtros son de uso administrativo.
- **[DP-4] (pendiente, no se propone ahora):** un índice `alerts (detected_at DESC, id DESC)` en una migración 003 solo si las pruebas de carga de A5 (OBS-04, un millón de alertas) lo justifican (DEC-05).

**Memoria** (`in-memory-alert-store.ts`): después de filtrar, descartar las alertas con `compareAlertsNewestFirst(alerta, posición) ≤ 0`, es decir, las que van antes o en la posición del cursor (misma comparación que el orden). Luego ordenar y aplicar `slice(0, limit)`. Las fechas se comparan como ISO normalizada y los ids como texto en minúsculas: equivale al orden de PostgreSQL.

**Servicio** (`alerts.service.ts`): pedir `limit + 1`, recortar y construir `nextCursor` con la última alerta devuelta. La lógica pura del cursor (codificar, decodificar, validar y comparar filtros) va en un módulo propio, por ejemplo `src/alerts/alert-cursor.ts`, análogo a `history-rules.ts`.

**DTO y controlador:**
- `AlertQueryDto.before` (string ≤ 512 caracteres);
- `AlertListDto.nextCursor` (string o `null`);
- el controlador valida el cursor (400) antes de llamar al servicio.

**No cambian:** `openAlert`, `resolveAlert`, `listActiveAlerts`, `runExclusive`, las reglas de detección y resolución, la migración 002, `ReadApiKeyGuard` y CORS.

## 6. Seguridad

- **Autenticación:** sin cambios; `ReadApiKeyGuard` se evalúa antes de validar el cursor.
- **Cursor manipulado:** se valida su estructura y sus tipos. Las fechas y el id llegan al SQL **solo como parámetros** (`$8::timestamptz`, `$9::uuid`), nunca concatenados. Un id que no es UUID se rechaza con 400 antes del SQL. Los mensajes de error no reproducen el contenido del cursor.
- **Consultas amplias:** `limit ≤ 500` por página. Sin filtros, el costo en PostgreSQL es O(n) por página (sección 5): aceptable con el volumen actual y a medir en A5. No hay límite de solicitudes (H4, fuera de EA3).
- **Combinación de filtros:** el cursor liga los 6 filtros; no se puede usar para "saltar" a otra consulta sin que la API lo detecte (400).
- **Información sensible:** el cursor contiene solo filtros, una fecha y el UUID de una alerta que el cliente ya recibió. Los logs no registran cursores.

## 7. Riesgos

| Riesgo | Mitigación |
|---|---|
| Romper el Dashboard | Campo aditivo; la forma, el orden y los filtros se conservan; el Dashboard tolera campos extra |
| Romper los scripts del Daemon | Sin cambios en `limit=500` ni en el orden |
| Divergencia entre memoria y PostgreSQL en el desempate | Prueba de contrato con ids que difieran en letras `a`–`f` (A3-F06) |
| Tope de 1000 resueltas en memoria | Documentar (diferencia de política, como la retención de reportes) |
| Costo O(n) por página sin filtros | Medir en A5; [DP-4] |
| Omisiones con cambios concurrentes | Documentadas (sección 4.2); nunca duplicados |

## 8. Plan de pruebas (para A3.3 y A3.4; no implementadas)

**Unitarias (`src/alerts/alert-cursor.spec.ts` y ampliación de `alert-query.dto.spec.ts`):**
- ida y vuelta del cursor;
- 12 o más cursores inválidos: formato, base64url, JSON no objeto, versión, claves extra o faltantes, filtros con valores inválidos, fecha sin milisegundos o imposible, id no UUID o en mayúsculas, longitud mayor que 512;
- incompatibilidad por cada uno de los 6 filtros, y equivalencia de fechas escritas con y sin milisegundos;
- `before` validado en el DTO;
- `limit + 1` y `nextCursor` nulo en la última página, en el servicio.

**Suite de contrato `AlertStore` (memoria y PostgreSQL):**
- `after` exclusivo;
- desempate dentro de un grupo de empates;
- ids que difieren en letras `a`–`f`;
- combinación de `after` con cada filtro y con `from`/`to` inclusivos;
- vacío tras la última posición;
- "consultar no tiene efectos secundarios".

**E2e (`test/alerts-pagination.e2e-spec.ts`, nuevo):**
- recorrido completo de N alertas con empates, sin duplicados ni omisiones (datos estables);
- última página;
- cursor inválido o de otra consulta → 400;
- cursor con `DASHBOARD_API_KEY` → 401 antes de validar;
- alerta nueva entre páginas;
- resolución entre páginas con `status=active`;
- dispositivo inexistente → 200 `[]` con `nextCursor: null`;
- respuesta sin `before` igual a la actual más `nextCursor`;
- la prueba de OpenAPI documenta `before` y `nextCursor`.

**PostgreSQL:**
- la suite de contrato ampliada;
- paginación por HTTP sobre `followup_test`;
- planes (`EXPLAIN`) con y sin `status` para confirmar el uso de los índices existentes;
- cambio concurrente: resolver entre páginas.

**Regresión:**
- las 996 pruebas actuales, con solo las 2 modificaciones de [DP-3];
- demostraciones del Daemon (`integration-demo`, `trends-demo`), que leen `/alerts?limit=500`.

No se estiman cantidades como resultados.

## 9. Decisiones pendientes de aprobación

| ID | Decisión | Recomendación |
|---|---|---|
| DP-1 | `/alerts` con un `daemonId` inexistente: ¿200 `[]` (actual) o 404? | Conservar 200 `[]` |
| DP-2 | ¿Agregar la consulta por solapamiento (`activeFrom` y `activeTo`) en A3? | No en A3; evaluar en A4 |
| DP-3 | Formato de paginación: `nextCursor` aditivo siempre (alternativa 1) y modificación de 2 pruebas existentes | Aprobar |
| DP-4 | Índice `(detected_at DESC, id DESC)` (migración 003) | No ahora; decidir con las mediciones de A5 |
| DP-5 | Nombre del parámetro del cursor: `before` (igual que en A2) | Aprobar |

## 10. Resolución de IA_CEO (2026-11-29)

IA_CEO y el responsable aprobaron este diseño y las cinco decisiones, con estas resoluciones:
- **DP-1:** 200 con `[]` y `nextCursor: null` ante un dispositivo inexistente.
- **DP-2:** sin solapamiento en A3; se evalúa en A4.
- **DP-3:** `nextCursor` siempre presente y adaptación de las 2 pruebas identificadas.
- **DP-4:** sin índice nuevo; se evalúa con mediciones en A5.
- **DP-5:** el parámetro se llama `before`.

Aprobaron también las observaciones A3-OBS-01 a A3-OBS-05: equivalencia con UUID con letras, cursor sin firma, cambios concurrentes, retención de memoria y precisión temporal.

La implementación y la validación están en [ea3-a3-cierre.md](ea3-a3-cierre.md). `limit` **no** forma parte de la identidad del cursor: puede cambiar entre páginas, igual que en el histórico de A2.
