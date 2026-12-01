# FollowUP `followup-api` — EA3-A3.1: respaldo y auditoría del módulo de alertas

Fecha: 2026-11-29. Autor: IA_DEV. Estado: **entregada para evaluación de IA_CEO.** No se implementó código funcional.

**Convención de etiquetas:**
- **[H]** hecho comprobado (código, migraciones, comandos);
- **[P]** resultado de pruebas ejecutadas;
- **[I]** inferencia a partir del código;
- **[R]** recomendación.

## 1. Línea base y comparación con el cierre de EA3-A2

| Elemento | Esperado (cierre de A2) | Encontrado | Estado |
|---|---|---|---|
| Rama / HEAD | `dev` / `b0533f2` | `dev` / `b0533f2e7a39874b4c3d3416d19c79536c246a46` | Coincide [H] |
| `git log -5` | — | `b0533f2`, `57ca386`, `da3180a`, `3c7de4a`, `ae0f1a1` | [H] |
| Modificados / sin versionar | 13 / 10 | 13 / 10 (15 archivos sin versionar según `git ls-files --others`, porque `src/servers/history/` es un directorio con 6) | Coincide [H] |
| Área de preparación (`git diff --cached`) | vacía | vacía | Coincide [H] |
| Contenido | Estado final de A2 | Comparado contra el respaldo `…_pre-validacion_20261127_150452`: difieren **solo** los 8 archivos que cambió la validación complementaria de A2, más 1 nuevo (`test/pg/history-availability.pg-spec.ts`). El tamaño de cada diferencia coincide con esas ediciones | Coincide [H] |
| Migraciones | 001 y 002 | SHA-256 `7ec9c55c…` y `7813c815…`, iguales a las de A2 | Coincide [H] |

Durante la sesión, el editor avisó que `test/connectivity.e2e-spec.ts` había cambiado en disco. Su contenido es **idéntico** al del respaldo, y su fecha (2026-11-27 12:50) corresponde a la operación externa ya registrada en el cierre de A2. **No hay diferencias sin explicar.** [H]

## 2. Respaldo acumulativo B5 + A1 + A2

| Dato | Valor |
|---|---|
| Ruta | `C:\Users\amendctr\Respaldos\followup\followup-api_B5-A1-A2_pre-A3_20261129_160435\` |
| Manifiesto | `C:\Users\amendctr\Respaldos\followup\followup-api_B5-A1-A2_pre-A3_20261129_160435_manifiesto.json` (con una copia dentro del respaldo) |
| Fecha | 2026-11-29 16:04:35 −03:00, antes de la corrección documental de A2 |
| Referencia | `dev`, HEAD `b0533f2e7a39874b4c3d3416d19c79536c246a46` |
| Contenido | `arbol/` con **132 archivos** (1 204 676 bytes; 1,6 MB en disco), más `git-status.txt`, `git-ls-files-others.txt`, `git-diff-versionados.patch` y `git-diff-name-status.txt` |
| Exclusiones | `.env` (no se lee), `.git/`, `node_modules/`, `dist/` y `tsconfig.build.tsbuildinfo` |
| SHA-256 | **132/132**: origen y destino iguales, verificado dos veces |
| Entradas de Git | 23/23. Se verifican **por separado** los archivos (22, por ruta exacta) y los directorios (`src/servers/history/`, por sus 6 archivos según `git ls-files --others`) |
| Archivos sin versionar | 15/15 presentes |
| Requeridos | Cierres de B5, A1 y A2; `json-body.ts`; `history-rules.ts`; `server-history.controller.ts`; `history.e2e-spec.ts`; `history-availability.pg-spec.ts`; migraciones 001 y 002; `package.json` y `package-lock.json`. Todos presentes |
| Sensibles | Ninguno (ni `.env` ni asignaciones de claves o contraseñas) |
| Suites respaldadas | 22 archivos de pruebas unitarias, 12 e2e y 8 PostgreSQL |
| Resultado | **OK** |

**Respaldos anteriores**, verificados de nuevo e intactos: B5 118/118, B5 + A1 123/123 y B5 + A1 + A2 previo a la validación 131/131.

**OBS-05 resuelta en este procedimiento:** el verificador nuevo (`backup-a3.mjs`, en el scratchpad de la sesión) distingue archivos y directorios, así que el falso negativo de A2 no se repite.

## 3. Corrección documental de A2

Se agregó la sección 12 a `docs/ea3-a2-cierre.md`: resolución de cierre, fe de erratas OBS-01 y registro de OBS-01 a OBS-05. No se modificó ningún registro, medición ni resultado anterior. No hubo otros cambios.

## 4. Regresión sin PostgreSQL [P]

Comandos de `package.json`, ninguno con `--env-file`; `testConfig()` fija `STORAGE=memory`.

| Validación | Resultado |
|---|---|
| `npm test` | 22 suites, **663/663** |
| `npm run test:e2e` | 12 suites, **194/194** |
| `tsc --noEmit --incremental false` | 0 errores |
| `oxlint --type-aware` | 0 avisos |
| Prettier `--check` | Correcto |
| `npm run build` | Código 0 |
| Vigencia de `dist/` | 52/52 por emisión completa |

Las 139 pruebas de PostgreSQL no se ejecutaron (no autorizado); su evidencia es la ejecución aprobada en A2 (2026-11-27 18:20Z).

## 5. Inventario del módulo de alertas (rutas reales) [H]

| Rol | Archivo |
|---|---|
| Controlador | `src/alerts/alerts.controller.ts` (`AlertsController.list`, línea 72) |
| Servicio | `src/alerts/alerts.service.ts` (`AlertsService.list`, l. 152; `toAlertView`, l. 83; `AlertView`, l. 63) |
| DTO de consulta | `src/alerts/dto/alert-query.dto.ts` (`AlertQueryDto`, l. 45; límites en l. 24–25; `toInteger`, l. 35) |
| DTO de respuesta | `src/alerts/dto/alert-list.dto.ts` (`AlertViewDto`, `AlertListDto`) |
| Interfaz de almacenamiento | `src/storage/alert-store.ts` (`ListAlertsQuery`, l. 57; `normalizeListAlertsQuery`, l. 75; `compareAlertsNewestFirst`, l. 129) |
| Memoria | `src/storage/in-memory-alert-store.ts` (`listAlerts`, l. 110; tope de 1000 resueltas, l. 16 y 93) |
| PostgreSQL | `src/storage/postgres-alert-store.ts` (`listAlerts`, l. 149; `ORDER BY detected_at DESC, id DESC`, l. 161) |
| Reglas | `src/alerts/anomaly-rules.ts`, `src/alerts/connectivity-rules.ts` y `src/alerts/connectivity-sweep.ts` |
| Autenticación de lectura | `src/auth/read-api-key.guard.ts` (`@UseGuards(ReadApiKeyGuard)`, `alerts.controller.ts:37`) |
| OpenAPI | Decoradores de `alerts.controller.ts`, `alert-list.dto.ts` y `alert-query.dto.ts`; `src/common/openapi.ts` (seguridad de lectura dinámica) |
| Esquema | `db/migrations/002.do.alertas.sql` |
| Pruebas unitarias | `src/alerts/alerts.service.spec.ts`, `anomaly-rules.spec.ts`, `connectivity-rules.spec.ts`, `dto/alert-query.dto.spec.ts`; `src/storage/in-memory-alert-store.spec.ts`; `src/auth/read-api-key.guard.spec.ts` |
| Pruebas e2e | `test/alerts-endpoint.e2e-spec.ts`, `test/alerts.e2e-spec.ts`, `test/connectivity.e2e-spec.ts`, `test/openapi.e2e-spec.ts` (bloque de `/alerts`) |
| Pruebas PostgreSQL | `test/pg/alert-store.pg-spec.ts` (ejecuta la suite de contrato `test/support/alert-store-contract.ts`), `test/pg/alerts-api.pg-spec.ts` |

## 6. Contrato HTTP actual de `GET /api/v1/alerts` [H] [P]

| Aspecto | Comportamiento actual |
|---|---|
| Autenticación | `ReadApiKeyGuard`: pública si `DASHBOARD_API_KEY` no está definida; si lo está, la exige como Bearer. Se evalúa **antes** que los filtros (con un filtro inválido y sin clave → 401) |
| Parámetros | Todos opcionales: `status` (`active`, `resolved`), `daemonId` (`^[A-Za-z0-9._-]{1,64}$`), `kind` (`cpu_high`, `memory_high`, `disk_high`, `offline`), `severity` (`warning`, `critical`), `from` y `to` (ISO 8601 UTC estricto, **inclusivos** sobre `detectedAt`), `limit` (entero de 1 a 500, por defecto 100) |
| Combinación | Y lógico entre todos los filtros |
| Ordenamiento | `detectedAt` descendente y, a igualdad, `id` descendente (memoria: `compareAlertsNewestFirst`; PostgreSQL: `ORDER BY detected_at DESC, id DESC`) |
| Límite | Las `limit` alertas más recientes; **sin paginación** ni indicador de que hay más |
| Respuesta | **Objeto** `{ generatedAt, alerts: AlertView[] }`, con `AlertView = { id, daemonId, kind, severity, status, detectedAt, resolvedAt, observedValue, threshold }` |
| Vacío | `200` con `alerts: []`; también con un `daemonId` inexistente (no responde 404) |
| Errores | `400` (valor inválido, parámetro desconocido o repetido, `from > to`; `from = to` se admite), `401` (solo con la clave configurada), `503` (almacenamiento) y `500` |
| Parámetros desconocidos | `400` (`forbidNonWhitelisted`). Hoy `?before=abc` responde `400 ["before no es una propiedad permitida"]` |

**Ejemplos reales** (API compilada, aislada en memoria, 2026-11-29; ids acortados):

```text
GET /api/v1/alerts?status=active&daemonId=demo-pc-01 → 200
{ "generatedAt": "2026-11-29T19:07:17.987Z", "alerts": [
  { "id": "e8b5fb3e…", "daemonId": "demo-pc-01", "kind": "cpu_high",    "severity": "warning", "status": "active", "detectedAt": "2026-11-29T19:07:17.945Z", "resolvedAt": null, "observedValue": 95, "threshold": 85 },
  { "id": "a36ea572…", "daemonId": "demo-pc-01", "kind": "memory_high", "severity": "warning", "status": "active", "detectedAt": "2026-11-29T19:07:17.945Z", "resolvedAt": null, "observedValue": 95, "threshold": 85 },
  { "id": "5f3d637a…", "daemonId": "demo-pc-01", "kind": "disk_high",   "severity": "warning", "status": "active", "detectedAt": "2026-11-29T19:07:17.945Z", "resolvedAt": null, "observedValue": 95, "threshold": 90 } ] }

GET /api/v1/alerts?limit=2 → 200   (corta dentro del grupo de 3 alertas con el mismo detectedAt)
GET /api/v1/alerts?daemonId=no-existe → 200 { "generatedAt": "…", "alerts": [] }
GET /api/v1/alerts?before=abc → 400 { "message": ["before no es una propiedad permitida"], "error": "Bad Request", "statusCode": 400 }
GET /api/v1/alerts?from=2026-11-29T12:00:00Z&to=2026-11-29T11:00:00Z → 400 ["from no puede ser posterior a to"]
GET /api/v1/alerts?limit=501 → 400 ["limit debe ser un entero entre 1 y 500"]
```

**Evidencia del problema de paginación.** Una muestra con CPU, RAM y disco altos abre **3 alertas con el mismo `detectedAt`**, y `limit=2` corta dentro de ese grupo. Paginar solo por fecha (con `to` inclusivo) duplicaría alertas; con `to` exclusivo las perdería. Hace falta el desempate por `id`. [H]

## 7. Modelo de datos (migración 002, sin conexión) [H]

| Elemento | Definición |
|---|---|
| Identificador | `id uuid` (clave primaria), generado por la API (`randomUUID`, en minúsculas) |
| Dispositivo | `daemon_id text COLLATE "C"`, clave foránea a `servers` con `ON DELETE RESTRICT` |
| Tipo / severidad / estado | `kind`, `severity` y `status` como `text`, con CHECK |
| Tiempos | `detected_at timestamptz NOT NULL`; `resolved_at timestamptz NULL` |
| Restricciones | `alerts_resolution` (activa ⇔ `resolved_at` nulo), `alerts_resolved_after_detected`, `alerts_values` (valor y umbral solo en rendimiento) y rangos de 0 a 100 |
| Índices | `alerts_one_active` (único parcial `(daemon_id, kind) WHERE status = 'active'`), `alerts_by_server (daemon_id, detected_at DESC)` y `alerts_by_status (status, detected_at DESC)` |
| Inmutabilidad | `resolveAlert` solo cambia `status` y `resolved_at` (`postgres-alert-store.ts:116`; en memoria, `{...active, status, resolvedAt}`). **`id` y `detected_at` nunca cambian** después de crearse [H] |
| Clave de orden y cursor | `(detected_at, id)`: única (por `id`), inmutable y de orden total. El orden del tipo `uuid` en PostgreSQL (bytes) coincide con el del texto hexadecimal en minúsculas [I], como ya documenta `postgres-alert-store.ts` |
| Retención | Las alertas **no se purgan** en PostgreSQL (DP8, DEC-04). En memoria se conservan como máximo 1000 resueltas por dispositivo |

**Uso de índices [I].**
- `alerts_by_status` sirve a las consultas del Dashboard (`status=…`).
- `alerts_by_server` sirve al filtro por `daemonId`.
- Ningún índice cubre `ORDER BY detected_at DESC, id DESC` **sin** filtro de estado ni de dispositivo, y el `id` de desempate no está en ninguno: esas consultas ordenan en memoria (top-N). Con el volumen actual es irrelevante; con un millón de alertas (OBS-04) hay que medirlo en A5.

## 8. Comparación de almacenamientos

| Aspecto | Memoria | PostgreSQL | Evidencia |
|---|---|---|---|
| Filtros (`status`, `daemonId`, `kind`, `severity`, `from`/`to` inclusivos) | Igual semántica | Igual semántica | **[P]** suite de contrato "filtros del historial (B4)" en ambos (en PostgreSQL, ejecutada en A2) |
| Orden y desempate por `id` | `compareAlertsNewestFirst` | `ORDER BY detected_at DESC, id DESC` | **[P]** contrato con ids fijos `…0001`–`…0005` y un empate en t = 30 |
| Desempate con dígitos hexadecimales `a`–`f` | Comparación de texto | Orden de bytes del `uuid` | **[I]** equivalente (minúsculas, orden ASCII de 0-9a-f); sin prueba específica |
| `limit` | `slice(0, limit)` | `LIMIT $7` | **[P]** contrato |
| Fechas | ISO normalizadas, comparadas como texto | `timestamptz` (ms) | **[P]** contrato (bordes inclusivos y `from = to`) |
| Vacío / dispositivo inexistente | `[]` | `[]` | **[P]** contrato |
| Nulos | `resolvedAt`, `observedValue`, `threshold` | Mismos nulos | **[P]** contrato y "fidelidad" (PostgreSQL) |
| Alertas resueltas antiguas | **Tope de 1000 por dispositivo** | Sin tope | **[H]** diferencia de política: con historiales largos, la memoria devuelve menos |
| Recorrido | Concatena activas y resueltas y **ordena todo** en cada consulta | Plan según índices | **[I]** O(n log n) en memoria; aceptable dentro del tope |

## 9. Compatibilidad con el Dashboard (solo lectura) [H]

- **Solicitudes actuales** (`followup-dashboard/src/hooks/usePanel.ts:64-65`):
  - `GET /api/v1/alerts?status=active&limit=500` cada 5 s;
  - `GET /api/v1/alerts?status=resolved&limit=20` cada 30 s.
  - Se envían desde el navegador, sin `Authorization`.
- **Construcción** (`validarRespuestaAlertas.ts:165-195`): siempre envía `limit`. Valida por su cuenta `status`, `kind`, `severity`, `daemonId`, `from` y `to`, y rechaza `from > to` pero **admite `from = to`**, es decir, asume la semántica **inclusiva** actual.
- **Respuesta esperada:** un objeto con `generatedAt` y `alerts` (`validarRespuestaAlertas.ts:92-100`). Tolera campos adicionales (comentario de la línea 11). Rechaza `id` repetidos y más de una alerta activa por equipo y tipo **dentro de una respuesta**.
- **Valores predeterminados:** no depende del `limit` por defecto, porque siempre lo envía. `puedeHaberMasAlertas` deduce "puede haber más" cuando `alerts.length >= limit`, porque hoy no hay cursor.

**Consecuencias de cambiar el contrato:**
- cambiar `alerts` por otra forma, o la respuesta por un arreglo, **rompe** el Dashboard;
- pasar `from`/`to` a exclusivos cambiaría resultados y haría inválido `from = to`, que hoy acepta;
- un campo aditivo (`nextCursor`) es compatible.

Los scripts del Daemon consultan `/alerts?limit=500` y no usan cursor.

## 10. Matriz de brechas

| ID | Funcionalidad | Estado actual | Evidencia | Brecha | Acción propuesta |
|---|---|---|---|---|---|
| A3-F01 | Auditoría del contrato de `/alerts` | Implementado y validado | Secciones 6 y 9; `openapi.e2e-spec.ts` (bloque `/alerts`) | — | Mantener |
| A3-F02 | Filtro por dispositivo | Implementado y validado | `AlertQueryDto.daemonId`; contrato B4; e2e "historial por dispositivo" | No responde 404 ante un dispositivo inexistente (devuelve `[]`, comportamiento documentado desde B4) | Conservar `[]` (ver el diseño, sección 2) |
| A3-F03 | Filtros por tipo y estado | Implementado y validado | `kind`, `status` (y `severity`); contrato B4 en ambos almacenamientos | — | Mantener |
| A3-F04 | Filtros temporales | Parcialmente implementado | `from`/`to` inclusivos sobre `detectedAt` (`alerts.controller.ts:74-80`; contrato B4) | No hay consulta por **solapamiento** ("activas durante un período") ni por `resolvedAt` | Conservar `from`/`to`. Solapamiento como decisión pendiente (diseño, sección 3) |
| A3-F05 | Paginación con cursor | No implementado | `?before=` → 400; sin `nextCursor`; el Dashboard lo suple con `puedeHaberMasAlertas` | Recorrer más de 500 alertas o paginar con empates | Cursor `(detectedAt, id)`, `nextCursor` aditivo (diseño, sección 4) |
| A3-F06 | Orden determinista | Implementado y validado | `ORDER BY detected_at DESC, id DESC`; contrato con empate | Desempate con letras `a`–`f` validado solo por inferencia | Agregar una prueba de contrato con ids que difieran en letras |
| A3-F07 | Equivalencia entre almacenamientos | Implementado y validado (filtros actuales) | Suite de contrato de `AlertStore` en memoria y PostgreSQL | El cursor no existe; el tope de 1000 resueltas en memoria es una diferencia de política | Ampliar la suite de contrato con el cursor y documentar el tope |
| A3-F08 | Pruebas, documentación y validación | No implementado (para lo nuevo) | — | Pruebas y documentación del cursor | Plan de pruebas (diseño, sección 8) |
