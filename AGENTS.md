# AGENTS.md — followup-api

Reglas para cualquier agente o asistente que trabaje en este repositorio. Reemplazan al `AGENTS.md`
de la plantilla de NestJS, que promocionaba un servicio externo de telemetría y no aplica a este proyecto.

## Contexto

API central de FollowUP (proyecto académico, Clínica Tecnológica, IPSS), en NestJS + TypeScript.
Recibe, valida y almacena la telemetría que envían los Daemons locales (`followup-daemon`) y la expone
al futuro dashboard (`followup-dashboard`, Next.js). Los tres componentes son independientes y se
comunican solo mediante contratos de API.

## Forma de trabajo

- Pasos pequeños, verificables y aprobados uno por uno por el responsable del proyecto. No avanzar al
  siguiente paso sin aprobación explícita.
- Cada paso cierra con un informe en español: objetivo, archivos, decisiones, comandos ejecutados con
  sus resultados reales, pruebas, hallazgos, riesgos y pendientes.
- No declarar nada como validado sin evidencia de ejecución.

## Prohibiciones

- No hacer `git add`, commits, push, ramas ni tags, ni modificar remotos.
- No agregar, quitar ni actualizar dependencias sin aprobación previa (lista exacta y justificación).
- No ejecutar `npm audit fix` (con o sin `--force`) ni aprobar scripts de instalación.
- No desplegar (`nest deploy` u otros) ni usar servicios de despliegue externos.
- No enviar telemetría ni datos a servicios externos: no instalar ni enlazar NestJS Observe
  (`npx @nestjs/observe link`), no agregar servidores MCP y no escribir claves en `.env`.
- Nunca registrar ni mostrar secretos (claves, tokens) en código, logs, respuestas ni informes.

## Alcance y diseño

- Arquitectura simple y explicable: módulos `config`, `reports`, `servers`, `alerts` y `storage`,
  más `common` (reloj inyectable y ValidationPipe propio) y `auth` (claves de escritura y lectura).
- Rutas bajo `/api/v1` (prefijo global `api` + versionado por URI). Puerto por defecto 3001
  (variable `PORT`); el 3000 queda para el dashboard.
- El contrato `SystemMetrics` del Daemon no se modifica: se extiende por composición
  (`ServerReport.resources`).
- El almacenamiento va detrás de las interfaces `TelemetryStore` y `AlertStore` (B3), cada una con
  dos implementaciones: en memoria y PostgreSQL. Los contratos HTTP no dependen de cuál. Con
  PostgreSQL ambas comparten un único pool (`PG_POOL`), que cierra `PostgresTelemetryStore`.
  Toda implementación de `AlertStore` debe pasar `test/support/alert-store-contract.ts`.
- `STORAGE` elige la implementación: `postgres` por defecto desde el cierre de A2 (D11, opción A);
  `memory` debe indicarse de forma explícita (desarrollo, demo, pruebas). `testConfig()` fija
  `STORAGE=memory`, así `npm test` y `test:e2e` no necesitan PostgreSQL. Con `memory` no se leen las
  variables `PG*`. Toda implementación debe pasar la suite de contrato
  `test/support/telemetry-store-contract.ts` (la de PostgreSQL, en `npm run test:pg`).
- PostgreSQL: el esquema cambia solo con migraciones nuevas en `db/migrations/` (nunca editar una
  aplicada; sin `BEGIN`/`COMMIT`, nombres de esquema ni roles). `npm run db:migrate` las aplica; la
  API nunca migra al arrancar. La preparación de roles y bases (`db/setup/`) la ejecuta el
  responsable con un superusuario. Crear bases o roles, migrar la base real o borrar datos de ella
  requiere aprobación explícita.
- Las pruebas con PostgreSQL usan solo `TEST_PGDATABASE` (debe terminar en `_test`) y esquemas
  temporales `t_*`. No leer ni escribir `.env`: los scripts lo cargan con `--env-file-if-exists`.
- Si PostgreSQL no está disponible, el almacenamiento lanza `StorageUnavailableError` y la API
  responde 503 (`StorageUnavailableFilter`); los mensajes nunca incluyen datos ni credenciales.
- La contraseña de PostgreSQL vive en `DatabasePassword` y solo `reveal()` la entrega, para el driver.
  `toPgConnectionOptions` es el único punto que traduce la configuración a `pg`.
- Postgrator (ESM) solo se importa desde `scripts/*.mjs`, nunca desde `src/`. `package.json` fuerza
  `glob` 13.0.6 para Postgrator (`overrides`); volver a comprobarlo si cambia cualquiera de los dos.
- Las reglas de estado y de tiempo usan el reloj inyectable (`CLOCK`), nunca `Date.now()` directo.
- `POST /api/v1/reports` exige `DAEMON_API_KEY` (Bearer) mediante `DaemonApiKeyGuard`; la clave se
  guarda solo como hash y nunca se registra. `GET /api/v1/servers` y `GET /api/v1/alerts` usan
  `ReadApiKeyGuard`: públicos si `DASHBOARD_API_KEY` no está definida (demo local); si lo está, la
  exigen. Ninguna clave concede los permisos de la otra (la configuración rechaza que sean iguales).
  `DASHBOARD_API_KEY` es solo para el servidor del dashboard: nunca en componentes cliente ni en
  variables `NEXT_PUBLIC_*`.
- La API escucha en `127.0.0.1` por defecto (`HOST`). CORS (`CORS_ORIGINS`) no es autenticación;
  solo permite `GET` y ningún encabezado adicional (tampoco `Authorization`).
- Alertas (B2–B4): el motor de `src/alerts/` es lógica pura (`anomaly-rules.ts`,
  `connectivity-rules.ts`). `AlertsService` evalúa solo reportes `created` con `latest: true`,
  leyendo el estado guardado, y nunca cambia la respuesta del POST; `ConnectivitySweep` (cada
  `ALERT_SWEEP_INTERVAL_MS`, con `CLOCK`) detecta offline y recupera evaluaciones pendientes. Una
  alerta offline solo se resuelve con contacto posterior a su detección. `GET /api/v1/alerts` está
  autorizado (B4) y es de solo lectura; no hay endpoints que escriban alertas.
- Swagger UI en `/api/docs` y OpenAPI en `/api/docs-json`; toda ruta nueva debe documentarse y
  quedar cubierta por `test/openapi.e2e-spec.ts`.
- Retención (D7, D8): `PostgresTelemetryStore` purga cada hora lo anterior a now − `REPORT_RETENTION_DAYS`
  según `CLOCK`, nunca las N muestras más recientes de un servidor (N = la racha más larga de
  `ALERT_*_SAMPLES`, B3) y sin tocar las tablas `servers` ni `alerts`. La retención
  mínima (1 día) no puede ser menor que la ventana de aceptación de `ReportsService` (24 h):
  `src/storage/retention-rules.spec.ts` lo comprueba.
- Sin aprobación posterior, no implementar WebSockets, notificaciones, almacenamiento de imágenes,
  procesamiento de imágenes, integración con Slack, endpoint de historial de telemetría (reportes)
  ni cambios en `followup-daemon` o `followup-dashboard`. La consulta de alertas activas e
  históricas (`GET /api/v1/alerts`) sí está autorizada desde B4. Desde EA3-A2 están autorizados
  **solo** dos endpoints de historial: `GET /api/v1/servers/:daemonId/reports` y
  `GET /api/v1/servers/:daemonId/statistics` (`src/servers/history/`), y desde EA3-A4
  `GET /api/v1/servers/:daemonId/completeness` y los parámetros `activeFrom`/`activeTo` de
  `/alerts`. Ningún otro endpoint nuevo sin aprobación (tampoco resúmenes de alertas, tendencias,
  salud de dispositivos ni predicciones). Desde EA3-A5 existe `GET /api/v1/health` (salud operativa
  de la API, pública y mínima). EA3 terminó en A5: no hay EA3-A6 ni funcionalidades nuevas sin una
  orden nueva.
- El cuerpo JSON lo analiza `configureJsonBody` (`src/common/json-body.ts`, EA3-A1): límite explícito
  de 100 KB (`JSON_BODY_LIMIT_BYTES`, 413) y, solo para los errores de análisis
  (`entity.parse.failed`), 400 con `message: string[]` en español. No agregar otro analizador JSON
  ni un filtro global para esos errores.
- Pruebas con Jest: unitarias en `src/**/*.spec.ts` (`npm test`), de integración en
  `test/**/*.e2e-spec.ts` (`npm run test:e2e`), ambas sin PostgreSQL, y contra PostgreSQL en
  `test/pg/**/*.pg-spec.ts` (`npm run test:pg`). Demostración reproducible en `scripts/demo.mjs`
  (`npm run demo`) y medición de memoria en `scripts/measure-memory.mjs` (`npm run memory:measure`),
  ambas sobre `dist/` y sin dependencias. Con PostgreSQL, sobre `followup_test`:
  `npm run db:persistence-check` y `npm run demo:postgres`.
- El cierre de A1 está en `docs/a1-cierre.md` y el de A2 (auditoría, riesgos residuales y decisiones
  pendientes) en `docs/a2-cierre.md`, y el de las Etapas B1–B5 en `docs/b-cierre.md`. Los documentos
  de cierre son históricos: no se corrigen retroactivamente (versiones, conteos, fechas o
  resultados); si algo cambió, se agrega una nota o se remite al documento nuevo. El de EA3-A1 está
  en `docs/ea3-a1-cierre.md`, el de EA3-A2 en `docs/ea3-a2-cierre.md` el de EA3-A3 en `docs/ea3-a3-cierre.md` (con su auditoría, diseño y plan) el de EA3-A4 en `docs/ea3-a4-cierre.md`, el de EA3-A5 en `docs/ea3-a5-cierre.md` y el cierre global de EA3
  (contratos finales, decisiones, garantías, limitaciones, inventario y propuesta de integración Git)
  en `docs/ea3-cierre.md`.

## Etapas EA3 (aprobadas tras la auditoría EA3-A0)

- Etapas: EA3-A1 saneamiento y convenciones de consulta; EA3-A2 histórico de métricas y
  estadísticas; EA3-A3 consultas avanzadas de alertas; EA3-A4 completitud del monitoreo (así la
  definió su orden de trabajo, como la última ampliación funcional del plan); EA3-A5 robustez, rendimiento, endpoint de salud operativa (DEC-10), validación y cierre. Cada etapa
  requiere su propia autorización: no anticipar la implementación de la siguiente.
- Estado: EA3-A1 a EA3-A4 cerradas (línea base de A4: 1226 pruebas). EA3-A5 implementada y en
  revisión (línea base final: 1259 pruebas: 781 unitarias, 278 e2e y 200 PostgreSQL). Todo EA3 está
  sin confirmar en Git desde `b0533f2`: la integración la hace el responsable (propuesta en
  `docs/ea3-cierre.md`).
- Robustez (EA3-A5):
  - `GET /api/v1/health` (`src/health/`) es público incluso con `DASHBOARD_API_KEY`, sin parámetros
    y con cuerpo `{ status: 'ok' }`; usa `TelemetryStore.ping()` (memoria: siempre; PostgreSQL:
    `SELECT 1`, y cualquier fallo es 503 con el contrato de `StorageUnavailableFilter`). No agregar
    versiones, configuración ni detalles a su respuesta.
  - `assertStorableReport` (`telemetry-store.ts`) aplica en ambos almacenamientos las reglas de las
    restricciones CHECK de `reports` y lanza `RangeError`: la memoria ya no acepta lo que PostgreSQL
    rechaza. Los datos de prueba deben respetarlas (porcentajes 0…100, `timestamp ≤ sentAt`).
  - `src/build-compat.spec.ts` reproduce la heurística de vigencia de `dist/` de las demostraciones
    del Daemon (normalización copiada de `followup-daemon/scripts/lib/demo-utils.mjs`; mantenerlas
    iguales). Si falla, hay una firma decorada repartida en varias líneas.
  - Las comprobaciones de las demostraciones no pueden ser constantes ni pasar en vacío
    (`scripts/demo.mjs` valida la salud, las 7 rutas de OpenAPI y un log no vacío).
  - Restricciones del modelo, documentadas y sin código: fechas solo con milisegundos (una fila
    insertada fuera de la API con microsegundos no está soportada); `REPORT_HISTORY_LIMIT` máximo de
    10 000 (31 días solo con PostgreSQL); la completitud sobrestima ≈ 1 % los silencios largos si el
    período real del Daemon es 1 % mayor que el declarado (`completeness-rules.spec.ts`).
  - La migración 003 (índices de `alerts`) no se recomienda con el volumen medido; los índices solo
    se evalúan en esquemas temporales de pruebas.
- Cursor de alertas (EA3-A3), en `src/alerts/alert-cursor.ts`: `GET /api/v1/alerts` acepta `before`
  y responde siempre `nextCursor` (campo aditivo; `null` sin más páginas). El cursor `{v, q, d, i}`
  (base64url, ≤ 512 caracteres, no firmado ni cifrado, no es una credencial) guarda los 6 filtros
  normalizados (no `limit`) y la posición `(detectedAt, id)` de la última alerta devuelta. Desde
  EA3-A4, si se usa `activeFrom` o `activeTo`, `q` agrega esas 2 claves (8); sin ellas, el
  cursor es idéntico al de A3 (6 claves) y los cursores ya emitidos siguen siendo válidos.
  `ListAlertsQuery.after` es exclusivo: `(detected_at, id) < ($8, $9::uuid)` en PostgreSQL e
  `isAfterPosition` en memoria, con el mismo orden (id UUID en minúsculas). `AlertsService.list` pide
  `limit + 1`. Se conservan los 7 filtros, `from`/`to` inclusivos sobre `detectedAt` (incluido
  `from = to`), 200 `[]` para un `daemonId` inexistente, el orden y los límites 100 y 500. Sin
  índices nuevos (DP-4, para A5).
- Solapamiento de alertas (EA3-A4): `activeFrom`/`activeTo` filtran por el período de actividad
  `[detectedAt, resolvedAt)` contra `[activeFrom, activeTo)` (`overlapsActivePeriod` en
  `alert-store.ts`; en PostgreSQL, `$10` y `$11`). Una alerta de duración cero se trata como el
  instante `detectedAt`. Se combinan (Y) con `from`/`to`, que siguen filtrando solo por
  `detectedAt`; `activeFrom ≥ activeTo` → 400 (`ACTIVE_RANGE_MESSAGE`).
- Completitud del monitoreo (EA3-A4), en `src/servers/history/completeness-rules.ts` (lógica pura) y
  `ServerHistoryService.completeness`: mismas convenciones de rango que el historial, como máximo
  31 días y 100 000 muestras (400). `availableSamples` es una medición; `expectedSamples` y
  `missingSamples` son una inferencia del `intervalMs` declarado en cada reporte, con tolerancia de
  medio intervalo (`round(g / I)`); las muestras adicionales no cubren posiciones. Sin muestra
  conservada anterior a `from`, la evaluación empieza en la primera del rango (`partial`) o es
  `indeterminate` (conteos y porcentaje `null`, nunca 0): lo descartado por la retención nunca es
  faltante. Un cambio de intervalo dentro de un tramo usa el mayor de los dos y marca `estimated`.
  No usa las alertas. `TelemetryStore` expone además `listSamplePoints` (solo `timestamp` e
  `intervalMs`, los `limit` más recientes de `[from, before)`) y `historyScope`
  (`persistent` | `process`); la memoria agrega la limitación `history-since-process-start`.
- Convenciones definitivas del historial (EA3-A2), en `src/servers/history/history-rules.ts`:
  rango semiabierto `[from, to)` sobre `resources.timestamp` (por defecto, las últimas 24 h según
  `CLOCK`); `from ≥ to` → 400; 404 si el dispositivo no existe y 200 vacío si existe sin datos; orden
  descendente; cursor exclusivo `before` (base64url, no firmado) ligado al dispositivo y al rango;
  `limit` 100 por defecto y 2880 como máximo; consultas `limit + 1` sin conteos; intervalos `1m` a
  `1d` alineados a la época Unix (UTC), densos (`count: 0` y `null`), recortados en los extremos
  (`partial`), como máximo 1000 comprobados antes de consultar; promedio simple redondeado con
  `roundTo2`; `availability.rangeRetention` (`retained`, `partially-retained` o `not-retained`) informa
  retención efectiva, no completitud: garantiza que nada ≥ `oldestAvailableAt` recibido por la
  instancia actual fue descartado. Supone un reloj de la API monótono y, en memoria, no abarca lo
  anterior a un reinicio. Cualquier cambio en la purga o en el límite de la memoria debe conservar
  esa invariante (`test/pg/history-availability.pg-spec.ts`). `TelemetryStore` expone `listReports` (con `before`), `getHistoryBounds` y
  `aggregateReports`; ambas implementaciones suman en orden cronológico (en PostgreSQL,
  `sum(… ORDER BY measured_at)`, no `avg`) para que el promedio coincida exactamente, y deben pasar
  la suite de contrato.
- Los controladores con varios parámetros decorados mantienen la firma en una línea (ver
  `server-history.controller.ts`): la comprobación de vigencia de `dist/` de las demostraciones del
  Daemon no admite metadatos `design:paramtypes` repartidos en varias líneas.
- Decisiones definitivas (DEC-01 a DEC-13): histórico por dispositivo; 404 para un dispositivo
  inexistente y colección vacía si existe sin datos en el período; intervalos sin muestras con
  `count: 0` y métricas `null`, estadísticas redondeadas a 2 decimales; sin cambios en la retención
  de reportes ni purga de alertas; sin cambios de esquema (una migración 003 exige evidencia de
  rendimiento y aprobación aparte); las desconexiones masivas se documentan sin cambiar las reglas de
  conectividad (sin períodos de gracia ni supresión); pruebas PostgreSQL solo sobre `followup_test` y
  con autorización explícita de ejecución; indicadores de salud independientes, sin puntuaciones
  compuestas; tendencias deterministas, sin IA ni predicción de fallas.
- Compatibilidad (DEC-13): `POST /api/v1/reports`, `GET /api/v1/servers` y `GET /api/v1/alerts`
  conservan forma, orden, significado de los campos y límites (`/alerts`: 100 por defecto, 500 como
  máximo, orden `detectedAt` y luego `id`, descendente). Los scripts de demostración del Daemon
  consultan `/alerts?limit=500` y esperan todas las alertas en esa página. Solo se admiten campos
  y parámetros nuevos aditivos (como `nextCursor` en EA3-A3 o `activeFrom`/`activeTo` en EA3-A4).
- Las convenciones de consulta para A2–A4 (fechas, rangos `[from, to)` en endpoints nuevos, cursores,
  límites, disponibilidad del historial y precisión) están en `docs/ea3-a1-cierre.md`, sección 4.
  Los endpoints existentes conservan su semántica (por ejemplo, `from`/`to` inclusivos en `/alerts`).
- Las demostraciones del Daemon (`integration-demo`, `trends-demo`…) se ejecutan con
  `node scripts/<demo>.mjs` desde `followup-daemon`, sin `npm run`, porque esos scripts compilan el
  Daemon. Inician la API compilada de este repositorio aislada en memoria, sin `.env`.
- La API exige el esquema en la versión 2 (`db/migrations/002.do.alertas.sql`). La base real
  `followup` está en la versión 2 desde el 2026-11-23 (B5, con respaldo previo verificado).
  Cualquier migración futura, restauración o borrado de datos de la base real sigue requiriendo
  aprobación explícita. `npm run db:check` verifica el esquema y los permisos de `followup_app`.
