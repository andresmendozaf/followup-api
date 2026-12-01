# FollowUP `followup-api` — Cierre global de EA3

Fecha: 2026-11-30. Estado: **EA3-A1 a EA3-A4 cerradas; EA3-A5 entregada para aprobación de IA_CEO.** Con A5 termina el plan EA3: no hay EA3-A6.

Este documento resume el resultado de todo EA3. El detalle de cada etapa está en su cierre, que es un registro histórico y no se corrige retroactivamente:

| Etapa | Alcance | Cierre |
|---|---|---|
| EA3-A1 | Saneamiento: 400 en español ante JSON malformado, límite de 100 KB, pruebas de conectividad y convenciones de consulta | [ea3-a1-cierre.md](ea3-a1-cierre.md) |
| EA3-A2 | Histórico paginado y estadísticas por intervalos por dispositivo; `availability.rangeRetention` | [ea3-a2-cierre.md](ea3-a2-cierre.md) |
| EA3-A3 | Paginación por cursor de `/alerts` (`before`, `nextCursor`) | [ea3-a3-cierre.md](ea3-a3-cierre.md) (más auditoría, diseño y plan) |
| EA3-A4 | Completitud del monitoreo; solapamiento temporal de alertas | [ea3-a4-cierre.md](ea3-a4-cierre.md) |
| EA3-A5 | Diagnóstico de rendimiento, salud operativa, robustez, validación y cierre | [ea3-a5-cierre.md](ea3-a5-cierre.md) |

## 1. Contrato HTTP final

Todas las rutas van bajo `/api/v1`.

| Ruta | Acceso | Parámetros | Códigos | Desde |
|---|---|---|---|---|
| `POST /reports` | `DAEMON_API_KEY` | Cuerpo del contrato v1 del Daemon (`SystemMetrics` sin cambios) | 201, 200 (duplicado), 400, 401, 409, 413, 422, 503, 500 | A1/A2 (JSON y 413 en EA3-A1) |
| `GET /servers` | Lectura | — | 200, 401, 503, 500 | A1 |
| `GET /alerts` | Lectura | `status`, `daemonId`, `kind`, `severity`, `from`/`to` (inclusivos, `detectedAt`), `activeFrom`/`activeTo` (solapamiento semiabierto, EA3-A4), `limit` (100, máximo 500), `before` (EA3-A3) | 200 (también `[]`), 400, 401, 503, 500 | B4 |
| `GET /servers/{daemonId}/reports` | Lectura | `from`/`to` (`[from, to)`, 24 h por defecto), `limit` (100, máximo 2880), `before` | 200, 400, 401, 404, 503, 500 | EA3-A2 |
| `GET /servers/{daemonId}/statistics` | Lectura | `from`/`to`, `bucket` (`1m` a `1d`, como máximo 1000 intervalos) | 200, 400, 401, 404, 503, 500 | EA3-A2 |
| `GET /servers/{daemonId}/completeness` | Lectura | `from`/`to` (como máximo 31 días y 100 000 muestras) | 200, 400, 401, 404, 503, 500 | EA3-A4 |
| `GET /health` | **Pública** | — | 200 `{status:"ok"}`, 503, 500 | EA3-A5 |

- "Lectura" significa pública si `DASHBOARD_API_KEY` no está definida, y con esa clave si lo está.
- Todos los cambios a contratos existentes fueron **aditivos** (DEC-13): `nextCursor`, `activeFrom`/`activeTo` y las rutas nuevas.
- El orden, los límites y la semántica de `/servers` y `/alerts` no cambiaron.
- El Daemon y el Dashboard funcionan sin modificaciones (sus demostraciones y validadores aprobaron en A5).

## 2. Garantías principales

- **Equivalencia de almacenamientos:** memoria y PostgreSQL cumplen las mismas suites de contrato (`TelemetryStore`, `AlertStore`).
  - Con los mismos datos devuelven las mismas respuestas: agregados bit a bit, mismas páginas y misma completitud.
  - Desde A5, también rechazan igual los reportes que violan las restricciones de `reports`.
  - **No** conservan el mismo historial:
    - memoria: hasta 10 000 reportes por dispositivo y 1000 alertas resueltas, y nada sobrevive a un reinicio;
    - PostgreSQL: retención por días y alertas sin purga.
- **`rangeRetention` (EA3-A2):** nada con `timestamp ≥ oldestAvailableAt` recibido por la instancia actual fue descartado. Supone un reloj de la API monótono; en memoria, solo desde el último inicio.
- **Cursores (EA3-A2, A3 y A4):** exclusivos y deterministas. Con datos estables, sin duplicados ni omisiones. No son instantáneas. No están firmados ni son credenciales. El cursor de `/alerts` sin solapamiento es idéntico al de A3.
- **Completitud (EA3-A4):** separa medición (`availableSamples`) de inferencia (`expectedSamples` y `missingSamples`, a partir del `intervalMs` declarado por reporte, con tolerancia de medio intervalo). Lo descartado por la retención nunca cuenta como faltante. Lo que no se puede calcular es `null`, nunca 0 %.
- **Rendimiento** (EA3-A5, escenario académico de 892 800 reportes): todas las medianas, dentro de las referencias aprobadas.
  - Completitud de 31 días: 218–454 ms (referencia 1500).
  - Alertas e histórico por página: menos de 15 ms (referencia 200).
  - Registro e inventario: menos de 12 ms (referencia 100).

## 3. Limitaciones del modelo que permanecen

Todas están documentadas y ninguna requiere código dentro del alcance académico:

- **Completitud:**
  - el resultado es una inferencia, porque no hay un calendario de envíos;
  - sobrestima ≈1 % los silencios largos si el período real del Daemon es 1 % mayor que el declarado;
  - un cambio de intervalo dentro de un silencio se estima con una cota inferior.
- **Fechas:** solo milisegundos. Las filas con microsegundos insertadas fuera de la API no están soportadas.
- **Memoria:** `REPORT_HISTORY_LIMIT` es como máximo 10 000, así que 31 días solo son posibles con PostgreSQL.
- **Pool de PostgreSQL en frío:** la primera ráfaga simultánea después de 30 s de baja actividad paga la apertura de conexiones (≈0,4–0,8 s).
- **Seguridad:** sin limitación de solicitudes, sin TLS y con una sola clave para todos los Daemons. `/health` y `/api/docs` son siempre públicos. La API no está preparada para un despliegue real (README).
- **Retención:** la purga es horaria. Las alertas no se purgan en PostgreSQL.

## 4. Evolución de las pruebas

| Hito | Unitarias | E2E | PostgreSQL | Total |
|---|---:|---:|---:|---:|
| Cierre de EA3-A2 (aprobado) | — | — | — | 996 |
| Cierre de EA3-A3 | 715 | 219 | 168 | 1102 |
| Cierre de EA3-A4 | 767 | 269 | 190 | 1226 |
| **Cierre de EA3-A5 (final)** | **781** | **278** | **200** | **1259** |

- El cierre de EA3-A2 informó su desglose por suite en su propio documento.
- En EA3 no se eliminó ninguna prueba.
- Las adaptaciones de cada etapa están identificadas y justificadas en su cierre.

## 5. Inventario de cambios respecto de `b0533f2`

Todo el trabajo de B5 y de EA3 está **sin confirmar** en el directorio de trabajo de `dev`.
- **Archivos versionados modificados (24):** cambiaron 2544 líneas agregadas y 86 eliminadas hasta antes de este documento. Son `AGENTS.md`, `README.md`, `scripts/demo.mjs` y archivos de `src/` y `test/`.
- **Entradas sin versionar:** 27 en `git status` (35 archivos, porque dos son directorios): documentos, módulos (`src/servers/history/`, `src/health/`, `src/alerts/alert-cursor.ts`, `src/common/json-body.ts`) y pruebas.

Primera etapa en que cambió cada archivo (comparando con los manifiestos de los respaldos; muchos cambiaron también en etapas posteriores):

| Etapa | Archivos (primera modificación) |
|---|---|
| B5 | `AGENTS.md`, `README.md`, `docs/b-cierre.md` |
| EA3-A1 | `src/app.setup.ts`, `src/config/alert-config.ts`, `src/reports/reports.controller.ts`, `src/common/json-body.ts` y su `.spec.ts`, `test/openapi.e2e-spec.ts`, `test/connectivity.e2e-spec.ts`, `test/json-body.e2e-spec.ts`, `docs/ea3-a1-cierre.md` |
| EA3-A2 | `src/servers/history/` (6 archivos en A2; 8 tras A4), `src/servers/servers.module.ts`, `src/storage/telemetry-store.ts`, `in-memory-telemetry-store.ts` y su `.spec.ts`, `postgres-telemetry-store.ts`, `src/alerts/dto/alert-query.dto.ts`, `test/support/telemetry-store-contract.ts`, `test/history.e2e-spec.ts`, `test/pg/history-availability.pg-spec.ts`, `docs/ea3-a2-cierre.md` |
| EA3-A3 | `src/alerts/alert-cursor.ts` y su `.spec.ts`, `alerts.controller.ts`, `alerts.service.ts`, `dto/alert-list.dto.ts`, `src/storage/alert-store.ts`, `in-memory-alert-store.ts`, `postgres-alert-store.ts`, `test/support/alert-store-contract.ts`, `test/alerts-endpoint.e2e-spec.ts`, `test/alerts-pagination.e2e-spec.ts`, `test/pg/alerts-pagination.pg-spec.ts`, `docs/ea3-a3-*.md` (4) |
| EA3-A4 | `src/servers/history/completeness-rules.ts` y su `.spec.ts`, `test/completeness.e2e-spec.ts`, `test/alerts-overlap.e2e-spec.ts`, `test/pg/completeness.pg-spec.ts`, `docs/ea3-a4-cierre.md` |
| EA3-A5 | `src/health/` (2), `src/app.module.ts`, `src/build-compat.spec.ts`, `scripts/demo.mjs`, `test/health.e2e-spec.ts`, `test/pg/api-postgres.pg-spec.ts`, `docs/ea3-a5-cierre.md`, este documento |

Sin cambios en todo EA3: `db/migrations/` (001 y 002), `package.json` y `package-lock.json` (dependencias), `db/setup/`, el Daemon y el Dashboard.

## 6. Propuesta de integración en Git (la ejecuta el responsable)

Muchos archivos cambiaron en varias etapas: por ejemplo, `telemetry-store.ts` en A2, A4 y A5. Por eso, commits por tema armados desde el árbol final no serían coherentes ni compilarían por separado. Lo que sí existe es **una instantánea completa y verificada del final de cada etapa**: los respaldos acumulativos. Cada uno se tomó al empezar la etapa siguiente, con su lista SHA-256.

**Recomendación:** reconstruir un commit por etapa en un **clon aparte**, en una rama nueva, e integrarla por pull request a `dev`. Así no se toca el directorio de trabajo actual ni su `.env`.

| Commit | Instantánea (en `C:\Users\amendctr\Respaldos\followup\`) | Mensaje sugerido |
|---|---|---|
| 1 | `followup-api_B5_pre-EA3-A1_20261126_134906` | `docs: cierre de las etapas B1-B5` |
| 2 | `followup-api_B5-A1_pre-EA3-A2_20261127_130852` | `fix: EA3-A1 cuerpo JSON (400 y 413) y convenciones de consulta` |
| 3 | `followup-api_B5-A1-A2_pre-A3_20261129_160435` | `feat: EA3-A2 historico y estadisticas por dispositivo` |
| 4 | `followup-api_B5-A1-A2-A3_pre-A4_20261130_111327` | `feat: EA3-A3 paginacion por cursor de alertas` |
| 5 | `followup-api_B5-A1-A2-A3-A4_pre-A5_20261130_124941` | `feat: EA3-A4 completitud del monitoreo y solapamiento de alertas` |
| 6 | Respaldo definitivo de EA3-A5 (`followup-api_EA3-final_…`) | `feat: EA3-A5 salud operativa, robustez y cierre de EA3` |

Procedimiento (PowerShell). Los respaldos excluyen `.env`, `dist`, `node_modules`, `coverage` y los logs, todos ignorados por Git, y ningún archivo versionado fue eliminado en EA3:

```powershell
$respaldos = "C:\Users\amendctr\Respaldos\followup"
$clon = "C:\Users\amendctr\Proyectos\IPSS\followup-api-integracion"
git clone C:\Users\amendctr\Proyectos\IPSS\followup-api $clon
Set-Location $clon
git switch -c ea3-integracion b0533f2e7a39874b4c3d3416d19c79536c246a46
$etapas = @(
  @("followup-api_B5_pre-EA3-A1_20261126_134906", "docs: cierre de las etapas B1-B5"),
  @("followup-api_B5-A1_pre-EA3-A2_20261127_130852", "fix: EA3-A1 cuerpo JSON (400 y 413) y convenciones de consulta"),
  @("followup-api_B5-A1-A2_pre-A3_20261129_160435", "feat: EA3-A2 historico y estadisticas por dispositivo"),
  @("followup-api_B5-A1-A2-A3_pre-A4_20261130_111327", "feat: EA3-A3 paginacion por cursor de alertas"),
  @("followup-api_B5-A1-A2-A3-A4_pre-A5_20261130_124941", "feat: EA3-A4 completitud del monitoreo y solapamiento de alertas"),
  @("<respaldo definitivo de EA3-A5>", "feat: EA3-A5 salud operativa, robustez y cierre de EA3")
)
foreach ($e in $etapas) {
  Copy-Item -Path "$respaldos\$($e[0])\arbol\*" -Destination $clon -Recurse -Force
  git add -A
  git status --short   # revisar antes de confirmar
  git commit -m $e[1]
}
```

Verificación antes de publicar:
1. **Contenido:** en el repositorio original, `git fetch C:\Users\amendctr\Proyectos\IPSS\followup-api-integracion ea3-integracion` y luego `git diff FETCH_HEAD --stat`. No debe mostrar diferencias en archivos versionados; los antes sin versionar deben figurar como presentes en `FETCH_HEAD`.
2. **Pruebas:** en el clon, `npm ci` y luego `npm test`, `npm run test:e2e` y `npm run build`.
3. **Publicación:** `git push` de `ea3-integracion` y pull request a `dev`.

Si se prefiere un historial simple, la alternativa es **un solo commit** con el árbol final, pero se pierde la trazabilidad por etapa.

## 7. Recomendación

**Se recomienda el cierre técnico de EA3** (fundamentos en [ea3-a5-cierre.md](ea3-a5-cierre.md), sección 13).

Quedan dos acciones del responsable, fuera del desarrollo:
- la integración en Git (sección 6);
- `npm audit` sin `fix`, que AGENTS no permite ejecutar desde aquí porque envía datos a un servicio externo.
