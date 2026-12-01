# FollowUP `followup-api` — Cierre de las Etapas B1–B5 (anomalías, alertas y lectura protegida)

Fecha de cierre: 2026-11-23. Este documento registra el diseño, la implementación, la validación con la base real y el Daemon real, y los riesgos residuales de las Etapas B. Todas las cifras provienen de ejecuciones reales en las fechas indicadas.

## 1. Resumen

| Pregunta | Respuesta |
|---|---|
| ¿Qué se agregó? | Detección de anomalías de CPU, RAM y disco por rachas de muestras; alertas persistentes con resolución automática, incluida la pérdida de conectividad; `GET /api/v1/alerts`; lectura protegida opcional con `DASHBOARD_API_KEY` |
| ¿Cambiaron los contratos existentes? | **No.** `POST /api/v1/reports` y la forma de `GET /api/v1/servers` son idénticos. Novedades: un endpoint nuevo de solo lectura, el `401` de lectura (solo si se configura `DASHBOARD_API_KEY`) y CORS limitado a `GET` |
| ¿Cambió el esquema? | Sí, solo hacia adelante: migración `002.do.alertas.sql` (tabla `alerts`). `servers` y `reports` no cambiaron |
| ¿Base real migrada? | **Sí**, el 2026-11-23, con respaldo previo verificado (sección 6) |
| ¿Validado con el Daemon real? | **Sí**: los 10 dispositivos, con escenarios de CPU, RAM y desconexión, sin modificar el Daemon (sección 7) |
| ¿Dependencias nuevas? | Ninguna |

## 2. Etapas

| Etapa | Objetivo | Resultado |
|---|---|---|
| B1 | Auditoría de solo lectura y diseño | Diagnóstico, diseño de la tabla `alerts`, del barrido y del endpoint; decisiones DP1–DP9 |
| B2 | Motor de anomalías puro | [anomaly-rules.ts](../src/alerts/anomaly-rules.ts), [connectivity-rules.ts](../src/alerts/connectivity-rules.ts) y configuración `ALERT_*` |
| B3 | Persistencia e integración | Migración 002, `AlertStore` (memoria y PostgreSQL) con suite de contrato, pool compartido, `AlertsService`, `ConnectivitySweep`, purga que conserva las últimas N muestras y validación cruzada |
| B4 | Endpoint y seguridad | `GET /api/v1/alerts` con filtros, `DASHBOARD_API_KEY` opcional, CORS solo `GET` y OpenAPI dinámico |
| B5 | Base real y cierre | `db:check` ampliado, respaldo verificado, migración de `followup`, validación de punta a punta con el Daemon real, scripts pendientes, regresión y este documento |

## 3. Decisiones

| # | Decisión | Estado |
|---|---|---|
| DP1 | Nombrar las etapas B1–B5 para no confundirlas con A1 y A2 | Aplicada |
| DP2 | Umbrales CPU 85, RAM 85 y disco 90, con comparación `≥` (el escenario del Daemon genera valores de 85,0 a 100) | Aplicada (configurable) |
| DP3 | Abrir con 5 muestras consecutivas y resolver con 3 | Aplicada (configurable) |
| DP4 | Severidad fija: rendimiento `warning`, offline `critical` | Aplicada |
| DP5 | `AlertStore` separado y un único pool compartido (`PG_POOL`) | Aplicada |
| DP6 | Identificador UUID generado por la API (sin secuencias ni permisos nuevos) | Aplicada |
| DP7 | Lectura: opción B, `DASHBOARD_API_KEY` opcional | Aplicada en B4 |
| DP8 | Sin purga de alertas | Aplicada |
| DP9 | Sin escritura manual de alertas | Aplicada |
| B5-D1 | Conservar `followup-local-01` y sus registros | Aplicada: sigue con su alerta `offline` activa |
| B5-D2 | Documentar, sin cambiar la lógica, las alertas offline transitorias tras un reinicio largo de la API | Aplicada y **reproducida en real** (sección 7.4) |
| B5-D3 | Intervalo de 5 s solo para la demostración | Aplicada mediante variables de entorno del proceso; la configuración del Daemon no cambió |
| B5-D4 | Ampliar `db:check` con esquema, `alerts` y permisos | Aplicada (sección 5) |

## 4. Diseño implementado

```text
POST /reports ─ guard ─ validación ─ reglas temporales ─ TelemetryStore.saveReport
                                         └─ si created y latest: AlertsService.onReportAccepted (nunca lanza)
                                               últimas N muestras guardadas + alertas activas
                                               → evaluateAnomalies → openAlert / resolveAlert
ConnectivitySweep (al iniciar y cada ALERT_SWEEP_INTERVAL_MS, con CLOCK y bloqueo consultivo)
   └─ por servidor: evaluateConnectivity (offline/online) + reevaluación del rendimiento
GET /alerts ─ ReadApiKeyGuard ─ AlertQueryDto ─ AlertStore.listAlerts (solo lectura)
```

**Consistencia.**
- Cada evaluación lee el estado guardado, así que es idempotente y la última siempre deja el estado correcto.
- Las evaluaciones de un mismo dispositivo van de a una dentro de la instancia.
- El índice único parcial `alerts_one_active` impide duplicados, incluso entre instancias.
- El barrido recupera cualquier evaluación fallida o interrumpida sin esperar otro reporte.

**Tabla `alerts`.**
- Columnas `id uuid`, `daemon_id` (clave foránea hacia `servers`, `ON DELETE RESTRICT`), `kind`, `severity`, `status`, `detected_at`, `resolved_at`, `observed_value` y `threshold`.
- 8 restricciones CHECK y los índices `alerts_one_active`, `alerts_by_server` y `alerts_by_status`.

## 5. `db:check` ampliado (B5)

[src/storage/schema-check.ts](../src/storage/schema-check.ts), usado por `scripts/db-check.mjs` dentro de `BEGIN READ ONLY`, comprueba con el rol conectado:
- la versión de las migraciones;
- que existan `servers`, `reports` y `alerts`, y el índice `alerts_one_active`;
- los permisos que la API usa: `SELECT`, `INSERT` y `UPDATE` sobre `servers` y `alerts`, y `SELECT`, `INSERT` y `DELETE` sobre `reports`;
- un aviso si el rol puede crear tablas;
- conteos de filas.

Lo cubren 7 pruebas en `test/pg/schema-check.pg-spec.ts`.

## 6. Migración de la base real `followup`

| Paso | Evidencia |
|---|---|
| Verificación previa (`db:check`, `followup_app`) | PostgreSQL **19.0**, UTF8 y `C`. Versión 1: falla la versión y falta `alerts`, como se esperaba. `servers=1`, `reports=24` |
| Permisos de `followup_app` sobre una tabla creada por migración (en `followup_test`, versión 2) | `SELECT`, `INSERT` y `UPDATE` sobre `alerts`; sin permiso para crear tablas |
| Respaldo (lo ejecutó el responsable con `pg_dump` 19.0 y `followup_migrator`; contraseña por teclado) | `%USERPROFILE%\Respaldos\followup\followup_antes_002_20261123.dump`, 9 369 bytes, firma `PGDMP`, SHA-256 `33E799EA43AADED75281A6C6A24E86FE8B84C41E9BD6077B93A5FD1AE111D050` |
| Integridad, sin restaurar (`pg_restore --list`, `--data-only` y `--schema-only` hacia la salida estándar) | 26 entradas; `servers`, `reports` y `schemaversion` con datos, restricciones y permisos; ninguna mención de `alerts`; filas: 1 servidor, 24 reportes y versiones 0 y 1 |
| `npm run db:migrate` | `followup_migrator@localhost:5432/followup` · "aplicando 2.do.alertas" · "Aplicadas 1 migración(es); el esquema está en la versión 2" · código 0 |
| Segunda ejecución | "Sin migraciones pendientes: el esquema está en la versión 2" |
| `db:check` posterior (`followup_app`) | Todo OK: versión 2, permisos sobre las tres tablas, índice `alerts_one_active`. `servers=1`, `reports=24`, `alerts=0` (registros conservados) |

**Reversión, no ejecutada; requiere aprobación:** restaurar el respaldo con `pg_restore`, o eliminar `alerts` y la fila 2 de `followup_migrations.schemaversion` y usar una versión de la API que exija el esquema 1.

## 7. Validación de punta a punta con el Daemon real (2026-11-23)

API compilada (`npm run start:prod`) sobre `followup`, con lectura pública (`DASHBOARD_API_KEY` sin configurar) y CORS solo `GET`.

El Daemon real se ejecutó desde su código fuente (`tsx`, sin compilar ni modificar archivos), con `DAEMON_ID=followup-local-01`, `MONITOR_INTERVAL_MS=5000` y los escenarios fijados como variables del proceso. Sus archivos y su `.env` no cambiaron.

Al arrancar, la API abrió la alerta `offline` de `followup-local-01`, como se esperaba (B5-D1).

### 7.1 Fase 1: CPU alta en cam-03 y RAM alta en pc-02 (desde 09:33:34 hora local)

- A los ~23 s (5 muestras a 5 s) se abrieron `cpu_high` en `cam-03` (89,6 %, umbral 85) y `memory_high` en `pc-02` (90,4 %), ambas `warning`.
- `GET /servers`: 11 servidores, con los 10 dispositivos online.
- El Daemon registró 70 envíos con `HTTP 201`, ningún error, y su clave apareció como `[clave oculta]`.

### 7.2 Fase 2: cam-07 desconectado

- El Daemon se reinició al instante con `SCENARIO_DISCONNECTED_DEVICES=…-cam-07`.
- La alerta `offline` (`critical`) de cam-07 se detectó en **`lastContactAt + 3 × 5 s` exactos** (12:34:29.623Z → 12:34:44.623Z).
- Las alertas de CPU y RAM siguieron activas, sin duplicarse.

### 7.3 Fase 3: sin escenarios

| Alerta | Resolución | Observación |
|---|---|---|
| cam-07 `offline` | 12:35:14.434Z | Primer contacto, ~1 s después del reinicio del Daemon |
| pc-02 `memory_high` | 12:35:25.105Z | 3 muestras normales |
| cam-03 `cpu_high` | 12:35:35.304Z | Una muestra aleatoria de 94,0 % a las 12:35:19 interrumpió la racha normal; se resolvió con las 3 muestras normales siguientes. Es la regla de rachas comportándose como se diseñó |

Fases 2 y 3: 210 envíos con `HTTP 201` y ningún error.

### 7.4 Filtros, historial y persistencia

- **Filtros sobre datos reales**, con respuestas coherentes: `status`, `kind`, `severity`, `daemonId` (historial de cam-07; cam-01 sin alertas → `[]`), `limit`, `from = to` sobre el `detectedAt` exacto de la alerta de CPU y combinaciones.
- **Errores 400 reales:** `status` inválido, `limit=501`, parámetro desconocido y `from > to`.
- **Persistencia:** se detuvo la API y se volvió a iniciar con el Daemon en marcha. Las 4 alertas previas siguieron **idénticas** (mismo id y estado), con 14 identificadores únicos y ninguna alerta activa duplicada.
- **B5-D2 reproducido:** el reinicio tardó ~18,5 s, más que el umbral de 15 s (3 × 5 s). El barrido de arranque abrió 10 alertas `offline` transitorias, que se resolvieron solas ~10 s después con el siguiente reporte de cada dispositivo. Con el intervalo habitual de 30 s, el umbral es 90 s y un reinicio normal no lo alcanza.

### 7.5 Estado final de `followup`

`db:check`: versión 2, `servers=11` (el antiguo y los 10 dispositivos), `reports=425` (24 originales más 401 de la demostración) y `alerts=24`.

Las 11 alertas activas son `offline`: la de `followup-local-01` y las de los 10 dispositivos, porque el Daemon se detuvo al terminar la demostración. Se resolverán solas con el próximo reporte de cada dispositivo. Ningún registro existente se eliminó ni modificó. La API y el Daemon quedaron detenidos, como estaban antes de B5.

## 8. Scripts sobre `followup_test`

Ambos fuerzan `PGDATABASE=TEST_PGDATABASE`, rechazan una base que no termine en `_test` y limpian solo sus filas.

| Script | Resultado |
|---|---|
| `npm run db:persistence-check` (`followup_app`) | Todas las comprobaciones pasaron: reinicio abrupto, duplicado tras el reinicio, conflicto, limpieza y secretos ausentes de los logs |
| `npm run demo:postgres` (`followup_app`) | Todas las comprobaciones pasaron: registro, reinicio, duplicado, offline y vuelta a online, limpieza y secretos |

## 9. Pruebas

| Suite | Fin de A2 | B2 | B3 | B4 | **Cierre B5** |
|---|---|---|---|---|---|
| `npm test` (unitarias) | 388 | 482 | 532 | 595 | **595/595** |
| `npm run test:e2e` | 76 | 76 | 84 | 117 | **117/117** |
| `npm run test:pg` | no ejecutado en B1 | — | 107 | 118 | **125/125** |
| `npm run build` y `npm run lint` | — | OK | OK | OK | **OK** |

Durante las Etapas B, cada fallo encontrado fue de una prueba y se corrigió en la propia etapa, sin cambiar la funcionalidad:
- en B3: un código PostgreSQL esperado erróneamente (23001 frente a 23503), una restricción CHECK que se incumplía por partida doble, los `NOT NULL` que PostgreSQL 18+ registra en `pg_constraint`, una carrera con el barrido de arranque y un empate de UUID;
- en B4: un escenario con empate de `detectedAt`.

## 10. Riesgos residuales

| # | Severidad | Riesgo | Recomendación |
|---|---|---|---|
| R-B1 | Medio | El dashboard actual consulta `GET /servers` desde el navegador; activar `DASHBOARD_API_KEY` lo dejaría en `401` | Mantener la clave sin configurar hasta que el dashboard consulte desde su servidor (trabajo del dashboard) |
| R-B2 | Bajo | Alertas `offline` transitorias si la API está detenida más de 3 intervalos (B5-D2) | Documentado; con 30 s el umbral es 90 s |
| R-B3 | Bajo | Una alerta offline transitoria si un reporte llega justo mientras el barrido decide; se autocorrige con el contacto siguiente | Documentado |
| R-B4 | Bajo | Consistencia entre instancias eventual (como máximo un intervalo de barrido) | Suficiente para el alcance académico |
| R-B5 | Bajo | Con datos aleatorios aparecen alertas espurias ocasionales (≈ 1 cada 11 h a 30 s) | Umbrales y rachas configurables |
| R-B6 | Bajo | `GET /alerts` sin cursor (máximo 500 por consulta) | Combinar `from` y `to` |
| R-B7 | Observación | Los documentos de A2 citan PostgreSQL 18.6; el servidor actual es **19.0**, y la base real tenía 1 servidor y 24 reportes (los datos del Paso 5 del Daemon no estaban en este clúster) | Actualizado en el README; sin impacto funcional |
| R-B8 | Observación | `test:pg` tarda entre 3 y 6 minutos | Sin acción |
| — | — | Siguen abiertos desde A1 y A2: TLS de la API (H2), clave única para todos los Daemons (H3), sin límite de solicitudes (H4), `.env` con contraseñas en claro (R1) | Requisitos de un despliegue real, fuera del alcance académico |

## 11. Matriz final

| Funcionalidad | Estado |
|---|---|
| Recepción y validación de telemetría (10 dispositivos) | Implementado, probado y validado con el Daemon real |
| Persistencia en PostgreSQL (esquema en versión 2, base real migrada) | Implementado, probado y validado |
| Conectividad online/offline | Implementado, probado y validado |
| Detección de anomalías de CPU, RAM y disco | Implementado, probado y validado con el Daemon real |
| Alertas persistentes con resolución automática e historial | Implementado, probado y validado |
| `GET /api/v1/alerts` con filtros | Implementado, probado y validado sobre datos reales |
| Autenticación de escritura y lectura opcional | Implementado y probado (la lectura protegida se probó en e2e; en la validación real se mantuvo pública, como se acordó) |
| Respaldo, migración y verificación de la base real | Ejecutado y verificado |

## 12. Estado definitivo

- **API:** completa al 100 % del alcance académico aprobado, con todas sus funcionalidades implementadas, probadas (595 unitarias, 117 e2e y 125 con PostgreSQL) y validadas de punta a punta con el Daemon real.
- **PostgreSQL:** completo al 100 % del alcance académico, con el esquema en la versión 2 en `followup` y `followup_test`, roles con privilegios mínimos verificados, respaldo previo verificado y datos existentes conservados.
- **Fuera de alcance** y pendientes para un despliegue real: TLS, claves por Daemon y límite de solicitudes. La integración del dashboard con `GET /alerts` corresponde a su propio proyecto.
