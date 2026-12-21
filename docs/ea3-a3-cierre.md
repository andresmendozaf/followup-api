# FollowUP `followup-api` — EA3-A3: paginación por cursor de las alertas (cierre)

Fecha: 2026-11-29. Estado: **entregada para la aprobación definitiva de IA_CEO; no cerrada.** Todas las cifras provienen de ejecuciones reales de esa fecha. Referencias: auditoría, diseño y plan de implementación previos (documentos de trabajo excluidos de la distribución; se conservan en el historial Git).

## 1. Resumen

La auditoría (A3.1) mostró que el contrato, los filtros, el orden y la equivalencia de `GET /api/v1/alerts` ya existían y estaban validados. La única brecha era la **paginación**. Se implementó **sin cambiar** los filtros, el orden, la semántica temporal (`from`/`to` inclusivos sobre `detectedAt`), los límites (100 por defecto, 500 como máximo), la autenticación ni el esquema:
- parámetro `before` (cursor);
- campo `nextCursor` aditivo y siempre presente;
- posición exclusiva `(detectedAt, id)` en memoria y en PostgreSQL;
- patrón `limit + 1`.

## 2. Línea base y respaldo

- **Línea base** verificada antes de modificar: `dev`, HEAD `b0533f2e7a39874b4c3d3416d19c79536c246a46`, 13 modificados, 13 entradas sin versionar y 0 en el índice. Contra el respaldo previo a A3 (132/132) solo difieren los documentos de A3.1/A3.2 y la sección 12 de `ea3-a2-cierre.md`. Migraciones con SHA-256 `7ec9c55c…` y `7813c815…`.
- **Respaldo previo a la implementación:** `%USERPROFILE%\Respaldos\followup\followup-api_B5-A1-A2-A3-diseno_pre-implementacion_20261129_162710\` (manifiesto `…_manifiesto.json` junto a la carpeta).
  - 135 archivos (1 244 616 bytes), SHA-256 **135/135**;
  - 26/26 entradas de Git, verificadas por separado como archivos y como directorio;
  - 18/18 archivos sin versionar; ningún archivo sensible; OK.
- **Respaldos anteriores**, verificados de nuevo e intactos: 118/118, 123/123, 131/131 y 132/132.

## 3. Contrato definitivo de `GET /api/v1/alerts`

**Parámetros:**
- se conservan `status`, `daemonId`, `kind`, `severity`, `from`/`to` (inclusivos sobre `detectedAt`, con `from = to` válido) y `limit` (1–500, por defecto 100);
- **nuevo:** `before`, texto de hasta 512 caracteres.

**Respuesta:** `{ generatedAt, alerts, nextCursor }`. `alerts` y la forma de cada alerta no cambian. `nextCursor` es `null` si no hay más alertas, también con la lista vacía y con un `daemonId` inexistente (que sigue respondiendo 200, DP-1).

**Errores nuevos:**
- `400 ["before no es un cursor válido: use el valor de nextCursor de la respuesta anterior"]`: malformado, vacío, no base64url, no JSON, otra versión, campos de más o de menos, filtros o fechas inválidos, `id` que no es UUID en minúsculas;
- `400 ["before no puede superar 512 caracteres"]`;
- `400 ["before corresponde a otra consulta: …"]`: los filtros difieren de los de la primera página.

Con `DASHBOARD_API_KEY`, `401` se responde **antes** de validar el cursor.

**Ejemplo real** (API compilada en memoria; 3 alertas de `demo-cam-02` con el mismo `detectedAt` quedan repartidas entre dos páginas sin perderse):

```text
GET /api/v1/alerts?limit=2 → 200
{ "generatedAt": "2026-11-29T19:38:55.057Z",
  "alerts": [
    { "id": "fe668455-f1fc-405e-a21a-10bf03431387", "daemonId": "demo-cam-02", "kind": "cpu_high",  "severity": "warning", "status": "resolved", "detectedAt": "2026-11-29T19:38:55.009Z", "resolvedAt": "2026-11-29T19:38:55.023Z", "observedValue": 95, "threshold": 85 },
    { "id": "984210af-2174-49ad-9f05-d89b433eef23", "daemonId": "demo-cam-02", "kind": "disk_high", "severity": "warning", "status": "active",   "detectedAt": "2026-11-29T19:38:55.009Z", "resolvedAt": null, "observedValue": 95, "threshold": 90 } ],
  "nextCursor": "eyJ2IjoxLCJxIjp7ImRhZW1vbklkIjpudWxsLCJmcm9tIjpudWxsLCJraW5kIjpudWxsLCJzZXZlcml0eSI6bnVsbCwic3RhdHVzIjpudWxsLCJ0byI6bnVsbH0sImQiOiIyMDI2LTExLTI5VDE5OjM4OjU1LjAwOVoiLCJpIjoiOTg0MjEwYWYtMjE3NC00OWFkLTlmMDUtZDg5YjQzM2VlZjIzIn0" }

GET /api/v1/alerts?limit=2&before=<nextCursor> → 200
{ "alerts": [
    { "id": "8019a6a6-6597-40e1-a2ad-e076855daf49", "daemonId": "demo-cam-02", "kind": "memory_high", "status": "resolved", "detectedAt": "2026-11-29T19:38:55.009Z", … },
    { "id": "f15a56fd-2079-4874-9102-8cd86fdc3f8c", "daemonId": "demo-cam-01", "kind": "cpu_high",    "status": "active",   "detectedAt": "2026-11-29T19:38:54.999Z", … } ],
  "nextCursor": "…" }

GET /api/v1/alerts?daemonId=no-existe → 200 { "generatedAt": "…", "alerts": [], "nextCursor": null }
```

## 4. Implementación

| Componente | Archivo | Cambio |
|---|---|---|
| Cursor | `src/alerts/alert-cursor.ts` (nuevo) | `{v, q, d, i}` en base64url. Contiene `normalizeAlertFilters`, `encodeAlertCursor`, `decodeAlertCursor` (validación estricta) y `resolveAlertCursor` (comparación de filtros). `limit` **no** forma parte de la identidad (como en A2) |
| Interfaz | `src/storage/alert-store.ts` | `ListAlertsQuery.after` (exclusivo); `normalizeListAlertsQuery` lo valida (fecha ISO e id UUID en minúsculas; si no, RangeError); `isAfterPosition` |
| Memoria | `src/storage/in-memory-alert-store.ts` | Filtra con `isAfterPosition` antes de ordenar y limitar |
| PostgreSQL | `src/storage/postgres-alert-store.ts` | `AND ($8::timestamptz IS NULL OR (detected_at, id) < ($8::timestamptz, $9::uuid))`, solo con parámetros; mismo `ORDER BY detected_at DESC, id DESC` |
| Servicio | `src/alerts/alerts.service.ts` | Pide `limit + 1`. El cursor se construye con la última alerta **devuelta**, no con la adicional |
| Controlador y DTO | `alerts.controller.ts`, `dto/alert-query.dto.ts` y `dto/alert-list.dto.ts` | Valida el cursor después de los filtros y antes de consultar (400); `before` y `nextCursor` documentados en OpenAPI |

**Sin cambios:** reglas de detección y resolución, `openAlert` y `resolveAlert`, el barrido, `ReadApiKeyGuard`, CORS, migraciones, esquema, índices, la retención (1000 resueltas por dispositivo en memoria), el histórico de A2, el Daemon y el Dashboard.

## 5. Decisiones aprobadas y observaciones de IA_CEO

- **DP-1:** 200 con `[]` y `nextCursor: null` para un dispositivo inexistente (e2e y demostración).
- **DP-2:** sin solapamiento temporal.
- **DP-3:** `nextCursor` siempre presente. Se adaptaron solo las 2 pruebas autorizadas.
- **DP-4:** sin índice nuevo.
- **DP-5:** el parámetro se llama `before`.
- **A3-OBS-01 (UUID con letras):** equivalencia demostrada con pruebas, no por inferencia.
  - Suite de contrato en ambos almacenamientos: 10 alertas con ids que difieren en letras `a`–`f` y empates de 4 y de 2.
  - `alerts-pagination.pg-spec.ts`: 240 alertas sintéticas con UUID pseudoaleatorios, 60 instantes con 4 alertas empatadas cada uno.
  - Resultado: mismo orden, mismas páginas (limit 1, 3, 7, 9, 50 y 500), mismos límites y misma secuencia completa en memoria y en PostgreSQL.
- **A3-OBS-02 (cursor sin firma):** documentado en el código, OpenAPI y el README.
  - Base64url es codificación, no cifrado.
  - Cualquiera puede leer o construir un cursor; no es una credencial ni concede permisos.
  - La validación comprueba la forma, no la autenticidad.
  - La autenticación de lectura sigue rigiendo.
  - Los cursores no se registran en los logs (la demostración lo verifica).
- **A3-OBS-03 (concurrencia):**
  - **Validado:** recorridos completos sin duplicados ni omisiones con datos estables; una alerta resuelta entre páginas deja de aparecer con `status=active` sin duplicar la ya devuelta; una alerta nueva más reciente no entra en el recorrido; la alerta de la posición puede desaparecer (borrada en PostgreSQL) y la página siguiente continúa sin omisiones.
  - **Documentado:** no es una instantánea; nunca hay duplicados dentro de una secuencia válida de cursores con los mismos filtros, porque `(detectedAt, id)` es inmutable (`resolveAlert` solo cambia `status` y `resolvedAt`). Una alerta `offline` con `detectedAt` en el pasado puede omitirse si cae en el tramo ya recorrido.
- **A3-OBS-04 (retención en memoria):** se conserva el tope de 1000 resueltas por dispositivo. La equivalencia se refiere a conjuntos de datos disponibles equivalentes, no a historiales idénticos.
- **A3-OBS-05 (precisión):**
  - **Generación:** la API genera `detectedAt` con milisegundos (`toISOString()`).
  - **Persistencia:** PostgreSQL guarda `timestamptz` (microsegundos) sin perder nada. La prueba lo verifica: 0 filas con microsegundos distintos de múltiplos de 1000, tanto en `detected_at` como en `resolved_at`.
  - **Lectura:** `pg` devuelve un `Date` con milisegundos, lo que da el mismo ISO del cursor.
  - **Comparación:** el ISO del cursor vuelve a seleccionar exactamente la misma fila en SQL.
  - **Instantes a 1 ms de distancia** se ordenan y paginan sin mezclarse.
  - **Limitación:** solo filas insertadas **fuera de la API** con microsegundos podrían ocasionar omisiones; la API nunca las produce.

## 6. Pruebas

| Suite | Línea base | Nuevas | Adaptadas | Eliminadas | Total final | Aprobadas | Ejecución |
|---|---:|---:|---:|---:|---:|---:|---|
| Unitarias | 663 | 52 | 0 | 0 | 715 | **715** | 2026-11-29 (regresión final) |
| e2e | 194 | 25 | 2 | 0 | 219 | **219** | 2026-11-29 (regresión final) |
| PostgreSQL | 139 | 29 | 0 | 0 | 168 | **168** | 2026-11-29 19:40–19:45Z |
| **Total** | **996** | **106** | **2** | **0** | **1102** | **1102** | |

Las 2 adaptadas forman parte de las 996: `alerts-endpoint.e2e-spec.ts` (`toEqual` con `nextCursor: null`) y `openapi.e2e-spec.ts` (de 7 filtros a 7 + `before`, con su esquema).

**Nuevas:**
- unitarias: `src/alerts/alert-cursor.spec.ts` (38) y 14 casos nuevos de la suite de contrato de `AlertStore` en memoria;
- e2e: `test/alerts-pagination.e2e-spec.ts` (24) y 1 en `openapi.e2e-spec.ts` (`nextCursor` y respuesta real con cursor contra el esquema);
- PostgreSQL: los mismos 14 casos de contrato y `test/pg/alerts-pagination.pg-spec.ts` (15).

**PostgreSQL**, con el envoltorio `pg-validate-a3.mjs`, derivado del de A1, que se conserva intacto:
- conexión efectiva `followup_test` · `followup_tester` · PostgreSQL 19.0 local (`::1`); entorno mínimo sin `.env`;
- `Test Suites: 9 passed, 9 total · Tests: 168 passed, 168 total · Time: 306.943 s`, código 0;
- esquemas `t_*`: 0 antes y 0 después; 0 sesiones abiertas del rol; migraciones intactas;
- los 17 `WARN` los provocan a propósito las pruebas de caída de la base.

**Estáticas y compilación** (regresión final): `tsc --noEmit` sin errores, oxlint sin avisos, Prettier correcto, build con código 0 y `dist/` **53/53** por emisión completa y por la heurística de vigencia de las demostraciones del Daemon.

## 7. Demostraciones

- **Daemon** (`node scripts/…`, API aislada en memoria): `integration-demo` 15/15 y `trends-demo` 15/15, con la API compilada vigente (53 archivos).
- **Funcional del cursor** (API compilada en memoria; alertas generadas con reportes reales): **12/12**.
  - 12 alertas: 8 activas y 4 resueltas, en 4 instantes con empates de 3.
  - Sin cursor: `nextCursor: null`. Con `limit=5`: páginas de 5, 5 y 2, con la última en `nextCursor: null`.
  - El recorrido es igual al conjunto esperado, sin duplicados ni omisiones.
  - Cursor inválido → 400; cursor incompatible → 400.
  - Consultas del Dashboard (`status=active&limit=500` y `status=resolved&limit=20`) con ids únicos y una activa por equipo y tipo.
  - `from = to` admitido; dispositivo inexistente → 200 `[]` y `null`.
  - Ningún cursor ni la clave aparecen en el log.
  - Cursor típico: 223 caracteres; máximo verificado con todos los filtros al límite: menos de 450.

## 8. Compatibilidad

- **Dashboard** (solo lectura, sin cambios): sus dos consultas siguen funcionando y devuelven `alerts` con la misma forma. Tolera el campo adicional (`validarRespuestaAlertas.ts:11`). Admite `from = to`.
- **Scripts del Daemon:** `limit=500`, mismo orden; demostraciones 15/15.

## 9. Pendientes para etapas posteriores

- **EA3-A4:** completitud del monitoreo, evaluación del solapamiento temporal (DP-2) y relación entre disponibilidad histórica y muestras esperadas.
- **EA3-A5:**
  - rendimiento con grandes volúmenes (OBS-04);
  - índice `(detected_at DESC, id DESC)` (DP-4): sin filtros de estado ni dispositivo, cada página cuesta O(n) en PostgreSQL;
  - paginación completa;
  - diferencia entre memoria y PostgreSQL ante `measured > sent` (OBS-02);
  - validación integral de contratos, revisión de las demostraciones (heurística de vigencia del Daemon) y cierre técnico de la API.
