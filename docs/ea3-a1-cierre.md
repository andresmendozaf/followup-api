# FollowUP `followup-api` — EA3-A1: saneamiento técnico y convenciones de consulta

Fecha: 2026-11-26, con una validación complementaria de PostgreSQL el 2026-11-27 (sección 11). Estado: **entregada para la aprobación definitiva de IA_CEO; no cerrada.** Todas las cifras provienen de ejecuciones reales de esa fecha. Este documento distingue lo **implementado** en EA3-A1 de las **convenciones** definidas para EA3-A2 y las etapas siguientes, que todavía no tienen código.

## 1. Objetivo y alcance

Consolidar la línea base, corregir los defectos menores de la auditoría EA3-A0 (H-02, H-03, H-04), fijar con pruebas el comportamiento de conectividad ante pausas generales y definir las convenciones de las futuras consultas. EA3-A1 no cambia la arquitectura, el esquema de PostgreSQL, las migraciones, las reglas del motor de alertas, la regla de conectividad ni la retención, y no agrega endpoints ni dependencias.

## 2. Línea base y respaldo de B5

| Elemento | Valor al iniciar (2026-11-26 13:48 −03:00) |
|---|---|
| Repositorio | `C:\Users\amendctr\Proyectos\IPSS\followup-api` |
| Rama · HEAD | `dev` (sigue a `origin/dev`) · `da3180a` |
| Archivos versionados modificados / sin versionar | 10 / 14 (los mismos de EA3-A0) |
| Pruebas | 595 unitarias y 117 e2e aprobadas (EA3-A0); 125 de PostgreSQL según B5, sin reejecutar |

El cierre de B5 (documentación y pruebas de alertas) solo existía en local (hallazgo H-01). Antes de modificar cualquier archivo se creó un **respaldo local verificado**, sin operaciones Git de escritura ni publicación (DEC-09):

| Dato | Valor |
|---|---|
| Ruta | `C:\Users\amendctr\Respaldos\followup\followup-api_B5_pre-EA3-A1_20261126_134906\` (fuera de los tres repositorios) |
| Manifiesto | `C:\Users\amendctr\Respaldos\followup\followup-api_B5_pre-EA3-A1_20261126_134906_manifiesto.json` (con una copia dentro del respaldo) |
| Contenido | `arbol/` con 118 archivos (1 000 898 bytes; 1,4 MB en disco), `git-diff-versionados.patch` (salida de `git diff`), `git-status.txt` y el manifiesto |
| Excluido | `.env` (no se leyó), `.git/`, `node_modules/`, `dist/` y `tsconfig.build.tsbuildinfo` (regenerables) |
| Verificación | SHA-256 de origen y destino iguales en 118/118 archivos, comprobado dos veces; 10/10 modificados y 14/14 sin versionar presentes; `docs/b-cierre.md` presente; 20 archivos de pruebas unitarias, 9 e2e y 7 de PostgreSQL más las suites de contrato; ningún `.env` ni asignación de una clave o contraseña; `git status` del repositorio idéntico antes y después |
| Recuperación | Desde un clon en `dev` con HEAD `da3180a`, copiar `arbol/` sobre el directorio de trabajo (o aplicar el parche y copiar los archivos sin versionar) |

## 3. Implementado en EA3-A1

| Hallazgo | Archivo | Cambio |
|---|---|---|
| H-02 | `src/config/alert-config.ts` | Comentarios actualizados: la configuración la usan `AlertsService` y `ConnectivitySweep` desde B3. Sin cambios de valores ni de comportamiento |
| H-03 | `src/common/json-body.ts` (nuevo), `src/app.setup.ts` | `translateJsonParseError`, un manejador de errores de Express registrado **inmediatamente después del analizador JSON**. Solo actúa sobre `SyntaxError` con `type: 'entity.parse.failed'` (body-parser) y entrega `BadRequestException(['El cuerpo de la solicitud no contiene un JSON válido.'])`. Un JSON válido que no es un objeto (`"texto"`, `123`, `null`; modo estricto) recibe `['el cuerpo debe ser un objeto JSON']`, el mismo mensaje que la validación da ante `[]`. Los demás errores (413, codificación…) pasan sin cambios. No es un filtro global |
| H-04 | `src/common/json-body.ts`, `src/app.setup.ts` | `configureJsonBody` registra el analizador con `app.useBodyParser('json', { limit: JSON_BODY_LIMIT_BYTES })` (102 400 bytes, el valor que antes aplicaba body-parser por defecto) antes de `app.init()`. Nest no agrega su propio `jsonParser` si ya hay uno (`isMiddlewareApplied`); una prueba verifica que queda **uno solo** y que el traductor va justo después. El orden respecto de CORS es el mismo que antes |
| OpenAPI | `src/reports/reports.controller.ts` | La respuesta 400 de `POST /reports` documenta el JSON malformado y un ejemplo; la 413 indica 102 400 bytes y que se evalúa antes que la clave |

Comportamiento verificado en ejecución sobre `dist/` (instancia aislada en memoria): JSON malformado → `400 {"message":["El cuerpo de la solicitud no contiene un JSON válido."],"error":"Bad Request","statusCode":400}`; 110 KB → `413 {"statusCode":413,"message":"request entity too large"}` (sin cambios). Los casos 201, 200 (duplicado), 409, 201 desordenado, 400 de validación, 401, 422, filtros de `/alerts` y CORS responden igual que en EA3-A0.

## 4. Convenciones de consulta para EA3-A2 y posteriores

**Ninguna de estas consultas está implementada.** Son las reglas que deberán seguir los endpoints nuevos de A2–A4. Las marcadas "a validar" se confirmarán con datos y pruebas en la etapa que las implemente. No cambian los endpoints existentes.

### 4.1 Identificación de dispositivos (aprobada, DEC-02)

- El dispositivo se identifica por `daemonId` en la ruta (por ejemplo `/api/v1/servers/{daemonId}/…`), con el patrón vigente `^[A-Za-z0-9._-]{1,64}$` (`DAEMON_ID_PATTERN`).
- Formato inválido → `400` con el mismo mensaje del contrato actual. Dispositivo no registrado (sin ningún reporte aceptado) → `404`. Registrado sin muestras en el período → `200` con colección vacía. Con muestras → `200`.
- "Registrado" significa presente en `listServers()`. Ni la memoria ni la purga de PostgreSQL eliminan servidores, así que un dispositivo registrado no pasa a `404` por la retención.

### 4.2 Fechas y rangos temporales

- Formato: ISO 8601 UTC estricto con `Z` y hasta 3 decimales (`IsStrictIsoUtcDate`). Se normaliza a milisegundos. Con offsets (`+00:00`) o fechas imposibles → `400`.
- **Endpoints existentes:** sin cambios. `/alerts` mantiene `from` y `to` **inclusivos** sobre `detectedAt` y `400` si `from > to`.
- **Endpoints nuevos (recomendado):** intervalo **semiabierto `[from, to)`**: `from` inclusivo, `to` exclusivo. Dividir un período en tramos consecutivos (`[a, b)`, `[b, c)`) no duplica ni pierde muestras. `from ≥ to` → `400` (un rango vacío no tiene sentido en un intervalo semiabierto).
- Valores por defecto (a validar en A2): `to` = ahora según `CLOCK`; `from` = `to` menos una ventana propia de cada endpoint. No se rechaza un `to` futuro: simplemente no hay datos.
- Campo de referencia: `measuredAt` (`resources.timestamp`, reloj del Daemon) para las métricas; `detectedAt` (reloj de la API) para las alertas. La purga usa el reloj de la API sobre `measuredAt`, así que un Daemon con el reloj desfasado puede ver el corte desplazado por ese desfase.
- Orden y duplicados: dentro de un dispositivo, `measuredAt` es único (clave primaria y mapa en memoria): no hay empates. En alertas, `detectedAt` **sí** tiene empates (una muestra abre varias métricas a la vez; verificado en EA3-A0), por lo que se desempata con `id`.

### 4.3 Paginación por cursor

- **Cursor por clave (keyset), exclusivo**, con orden determinista y descendente (de lo más reciente a lo más antiguo), como `/alerts`:
  - Métricas de un dispositivo: clave `measuredAt`; página siguiente con `measuredAt < cursor`.
  - Alertas: clave `(detectedAt, id)`; página siguiente con `(detectedAt, id) < (cursor.detectedAt, cursor.id)` (comparación de filas en PostgreSQL; `compareAlertsNewestFirst` en memoria). Respeta los empates de `detectedAt`.
- El cursor es un **texto opaco** (por ejemplo, JSON codificado en base64url con una versión, la clave y una huella de los filtros normalizados). Un cursor que no se puede decodificar, de otra versión, con valores inválidos o con una huella que no coincide con los filtros enviados → `400` ("cursor no es válido"). Así no puede mezclarse un cursor con otros filtros.
- La respuesta agregaría `nextCursor: string | null` como campo **aditivo**; sin cursor, la primera página es exactamente la respuesta actual. En `/alerts` (A3) el orden, el `limit` (100/500) y la forma no cambian (DEC-13; los scripts del Daemon leen `limit=500`).
- Garantía: sin duplicados ni pérdidas entre páginas para los registros que existían al empezar el recorrido y no cambiaron. Lo que llega después con una clave más reciente que la primera página no aparece en ese recorrido; lo que llega con una clave anterior al cursor (reportes desordenados, alertas offline con `detectedAt = offlineAt` en el pasado) puede aparecer en una página posterior. Con un filtro de estado, una alerta que cambia de estado durante el recorrido puede no aparecer. No se promete una instantánea.
- Equivalencia: misma comparación en ambos almacenamientos (fechas ISO normalizadas como texto y `id` en minúsculas, cuyo orden coincide con el de `uuid` en PostgreSQL, como ya documenta `PostgresAlertStore.listAlerts`). Cada implementación deberá pasar la suite de contrato con empates.
- No se usa `offset` (es costoso y produce duplicados o pérdidas al insertar registros).

### 4.4 Límites de consulta

| Consulta | Por defecto | Máximo | Estado |
|---|---:|---:|---|
| `GET /api/v1/alerts` | 100 | 500 | Vigente, sin cambios |
| Histórico de métricas por página | 100 | 2880 | Preliminar, a validar en A2 |
| Agregaciones temporales | — | 1000 intervalos por consulta | Preliminar, a validar en A2 |

`limit` fuera de rango, no entero o repetido → `400`, con la misma validación de `AlertQueryDto`.

### 4.5 Retención y disponibilidad del historial

| Información | Memoria | PostgreSQL |
|---|---|---|
| Reportes | 2880 por dispositivo (`REPORT_HISTORY_LIMIT`), **por cantidad** | `REPORT_RETENTION_DAYS` (30 días) **por tiempo**, purga horaria, siempre las 5 últimas muestras |
| Alertas resueltas | 1000 por dispositivo | Sin purga (DEC-04) |
| Alertas activas | Todas | Todas |

- 2880 reportes son unas 24 h solo con reportes cada 30 s sin interrupciones: el límite de la memoria no es una retención temporal.
- PostgreSQL no garantiza 30 días completos: el historial empieza en el primer reporte, no contiene lo que no llegó y la purga es horaria.
- **Propuesta para los contratos futuros (a validar en A2):** informar la disponibilidad junto con los datos, por ejemplo `availability: { firstSeenAt, oldestAvailableAt, complete }`:
  - `firstSeenAt` (no se purga) separa "antes de que existiera el monitoreo" (sin datos esperables) de "historial descartado";
  - `oldestAvailableAt` (la muestra más antigua conservada) indica dónde empieza lo disponible: si `from < oldestAvailableAt` y `oldestAvailableAt > firstSeenAt`, el período está **truncado por la retención** o por el límite de la memoria, y `complete` es `false`;
  - dentro de lo disponible, la falta de muestras son **huecos reales** (desconexiones, pausas, cambios de intervalo) y se ven como intervalos con `count: 0`.

### 4.6 Estadísticas y precisión (aprobada, DEC-03)

- Por intervalo y métrica: `avg`, `min`, `max` y `count` (las tres métricas comparten `count`, porque cada muestra trae las tres).
- Redondeo a **2 decimales** de `avg`, `min` y `max`, con una sola función del servicio aplicada a lo que entregue cada almacenamiento.
- Intervalos sin muestras: `count: 0` y métricas `null`. La serie es **densa**: aparecen todos los intervalos del rango, para que el cliente vea los huecos.
- Alineación UTC: intervalos de tamaño enumerado (por ejemplo 1 min, 5 min, 15 min, 1 h, 6 h, 1 d), alineados al instante 0 de Unix; cada intervalo es `[inicio, inicio + tamaño)`. Cómo tratar un `from`/`to` no alineado (alinear y devolver el rango efectivo, o rechazarlo) queda a validar en A2.
- Equivalencia entre memoria y PostgreSQL: el promedio en coma flotante depende del orden de suma, por lo que el redondeo podría diferir en casos límite (`x,xx5`). A2 deberá elegir el cálculo (por ejemplo, suma exacta con `numeric` en PostgreSQL o la misma suma ordenada en ambos) y cubrir esos casos en la suite de contrato.

### 4.7 Componentes comunes

No se implementó ningún componente común para estas convenciones: todavía no tienen una responsabilidad concreta y quedan documentadas hasta A2 (lo preferido por la instrucción). El único módulo nuevo, `src/common/json-body.ts`, corrige H-03/H-04 y no forma parte de las consultas futuras.

## 5. Conectividad: desconexiones masivas y resolución (documentado y probado, sin cambios de reglas)

`test/connectivity.e2e-spec.ts` (6 pruebas, `FakeClock`, barrido manual, sin esperas reales) fija el comportamiento vigente (DEC-06):

1. Pausa general con los 10 dispositivos del Daemon: en el umbral exacto (3 intervalos) siguen `online`; 1 ms después, todos `offline` en `GET /servers`, pero sin alertas hasta el barrido; el barrido abre 10 alertas `offline` `critical` con `detectedAt = lastContactAt + 3 × intervalMs`; un segundo barrido no duplica; el siguiente reporte de cada uno resuelve su alerta en el propio `POST` (`resolvedAt` = recepción). Sin alertas de rendimiento.
2. Reinicio prolongado de la API (B5-D2): el barrido de arranque abre las 10 alertas y los reportes siguientes las resuelven.
3. Una pausa que no supera 3 intervalos no abre alertas.
4. **Duplicado** (`200`): renueva `lastContactAt` (online en `GET /servers`), la alerta sigue activa y el barrido siguiente la resuelve con `resolvedAt = lastContactAt`.
5. **Reporte desordenado** (`201`, `latest: false`): igual que el duplicado, por un camino independiente.
6. Control: un reporte nuevo y más reciente la resuelve en el propio `POST`.

Ninguna prueba reveló un defecto distinto del comportamiento documentado. La condición de carrera R-B3 (el barrido puede trabajar con un `lastContactAt` anterior a un reporte reciente y abrir una alerta transitoria que resuelve una evaluación posterior, sin tiempo máximo absoluto ante pausas o fallos del almacenamiento) se documentó en el README; el mecanismo de concurrencia no cambió.

## 6. Pruebas y validación

| Suite | Línea base | Ejecutadas | Aprobadas | Fallidas | Pendientes |
|---|---:|---:|---:|---:|---:|
| `npm test` (unitarias) | 595 | 605 | 605 | 0 | 0 |
| `npm run test:e2e` | 117 | 136 | 136 | 0 | 0 |
| `npm run test:pg` | 125 (B5) | 0 | — | — | 125 (sin autorización de ejecución; ver sección 8) — **ejecutadas y aprobadas 125/125 el 2026-11-27: ver sección 11** |

Nuevas: 10 unitarias (`src/common/json-body.spec.ts`) y 19 e2e (`test/json-body.e2e-spec.ts`: 12; `test/connectivity.e2e-spec.ts`: 6; `test/openapi.e2e-spec.ts`: 1). Ninguna prueba existente se eliminó ni se modificó, salvo el agregado de una prueba en `openapi.e2e-spec.ts`.

| Validación | Resultado |
|---|---|
| `tsc --noEmit --incremental false` | 0 errores |
| `npm run lint` (oxlint `--type-aware`) | 0 avisos, código 0 |
| Prettier `--check` | "All matched files use Prettier code style!" |
| `npm run build` | Código 0 |
| Vigencia de `dist/` (emisión en memoria comparada por contenido) | 47/47 `.js` idénticos, sin faltantes ni huérfanos |
| Demostraciones del Daemon (`node scripts/<demo>.mjs`, sin compilar ni modificar el Daemon; API aislada en memoria, `127.0.0.1`, puerto libre, clave aleatoria, sin `.env`) | `integration-demo`: 15/15 OK, código 0. `trends-demo`: 15/15 OK, código 0 (180/180 muestras iguales al modelo; `cpu_high` de pc-01 abierta en el tick 11 y resuelta en el 15; `disk_high` de cam-03 abierta en el tick 12). Ambas confirmaron la vigencia de 47 archivos por contenido |
| Contratos (`POST /reports`, `GET /servers`, `GET /alerts`) | Sin cambios de forma, orden, campos ni límites, salvo la corrección aprobada del 400 por JSON malformado (H-03). Verificados por la regresión e2e, las demostraciones y un sondeo de la API compilada |

## 7. Archivos

| Archivo | Estado |
|---|---|
| `src/common/json-body.ts`, `src/common/json-body.spec.ts` | Nuevos |
| `test/json-body.e2e-spec.ts`, `test/connectivity.e2e-spec.ts` | Nuevos |
| `docs/ea3-a1-cierre.md` | Nuevo |
| `src/app.setup.ts`, `src/config/alert-config.ts`, `src/reports/reports.controller.ts` | Modificados |
| `test/openapi.e2e-spec.ts`, `README.md`, `AGENTS.md` | Modificados (ya tenían cambios locales de B5, que se conservan) |

Sin cambios: migraciones, `db/setup/`, esquema, reglas de alertas y conectividad, retención, dependencias, `followup-daemon` y `followup-dashboard`. Los documentos históricos (`docs/a1-cierre.md`, `docs/a2-cierre.md`, `docs/b-cierre.md`) no se modificaron; el README aclara que conservan las versiones de su fecha (PostgreSQL 18.6 en A2; el servidor actual es 19.0).

## 8. Pruebas PostgreSQL: ejecución segura propuesta (requiere autorización)

- Variables que usan: `TEST_PGDATABASE`, `TEST_PGUSER`, `TEST_PGPASSWORD` y, opcionales, `PGHOST` (por defecto `localhost`), `PGPORT` (5432) y `PGSSLMODE` (`disable` en local).
- Protecciones verificadas en el código: `testConnection()` (`test/support/pg-test-env.ts`) y `scripts/migrate.mjs --test` rechazan una base que no termine en `_test`; cada archivo migra un esquema temporal `t_<aleatorio>` y `dropTestSchema` solo elimina esquemas `t_*`; `schema-check.pg-spec.ts` ejecuta `db:check` (solo lectura) sobre `public` de `followup_test`; `persistence-check` y `demo:postgres` (no forman parte de `test:pg`) también exigen `_test`.
- `npm run test:pg` agrega `--env-file-if-exists=.env`, así que **cargaría `.env`**. Propuesta sin `.env`: el responsable define las variables en su propia sesión de PowerShell (la contraseña por teclado, sin escribirla en archivos ni en el historial) y ejecuta Jest directamente:

```powershell
$env:TEST_PGDATABASE = "followup_test"; $env:TEST_PGUSER = "followup_tester"
$s = Read-Host "Contraseña de followup_tester" -AsSecureString
$env:TEST_PGPASSWORD = [Net.NetworkCredential]::new('', $s).Password
node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./test/jest-pg.json --runInBand
Remove-Item Env:TEST_PGPASSWORD, Env:TEST_PGUSER, Env:TEST_PGDATABASE
```

Requiere `npm run build` vigente (ya lo está) y la base `followup_test` en la versión 2 en `public`. Duración esperada: 3 a 6 minutos (R-B8). Hasta esa ejecución, las 125 pruebas siguen **pendientes**.

## 9. Limitaciones y pendientes

- `test:pg` sin ejecutar en EA3-A1 (sección 8). *Resuelto el 2026-11-27: 125/125, sección 11.*
- La línea base de B5 sigue sin versionar en Git; está preservada por el respaldo local (DEC-09).
- El comentario de cabecera de `db/setup/001-roles-y-bases.sql` mantiene la ruta de PostgreSQL 18 (no se tocó el script de preparación; el README indica la ruta de la versión 19).
- Las rutas fuera de `/api` siguen respondiendo la página HTML de error de Express (observación H-05 de EA3-A0; fuera del alcance de A1).
- Las convenciones marcadas "a validar" se confirman en A2–A4.

## 10. Propuesta de cierre

EA3-A1 cumple sus criterios salvo la ejecución de `test:pg`, que depende de una autorización explícita. Se propone aprobarla con ese pendiente identificado, o ejecutar antes `test:pg` con el procedimiento de la sección 8. No se inició EA3-A2.

*(Registro del 2026-11-26, conservado. El pendiente se resolvió el 2026-11-27: ver la sección 11.)*

## 11. Validación complementaria de PostgreSQL (2026-11-27)

**Autorización.** El responsable del proyecto autorizó de forma expresa ejecutar las 125 pruebas de PostgreSQL **solo sobre `followup_test`**, sin extenderse a la base real `followup`. IA_CEO había aprobado técnicamente EA3-A1 con CA-18 como único criterio parcial.

**Procedimiento.**
- El responsable lo ejecutó en su propia sesión de PowerShell, con la contraseña de `followup_tester` ingresada por teclado (`Read-Host -AsSecureString`).
- Usó un envoltorio ubicado fuera del repositorio, que:
  - exigió `TEST_PGDATABASE = followup_test` y `TEST_PGUSER = followup_tester` exactos, más allá de la protección del código, que solo exige el sufijo `_test`;
  - lanzó Jest con un entorno mínimo: solo `PGHOST=localhost`, `PGPORT=5432`, `PGSSLMODE=disable` y las tres `TEST_PG*`, sin `.env`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `MIGRATION_*`, `DATABASE_URL`, `PGSERVICE` ni `NODE_OPTIONS`;
  - verificó la conexión efectiva en una transacción de solo lectura;
  - registró los esquemas `t_*` antes y después de la ejecución;
  - ocultaba la contraseña en todo lo registrado (no fue necesario: no apareció en ninguna línea).
- Al terminar, el responsable eliminó las variables de la sesión.

Comando de Jest (cwd `followup-api`, sin credenciales):

```text
node --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./test/jest-pg.json --runInBand
```

| Verificación | Resultado |
|---|---|
| Inicio y fin | 2026-11-27 15:23:20Z – 15:26:48Z |
| Conexión efectiva (`current_database()`, `current_user`) | `followup_test` · `followup_tester` |
| Servidor | PostgreSQL **19.0** (x86_64-windows, MSVC), local (`::1`) |
| Esquemas `t_*` antes / después | 0 / 0: sin residuos y sin eliminar esquemas preexistentes |
| Sesiones abiertas del rol al terminar | 0 |
| Migraciones 001 y 002 (SHA-256 antes y después) | Intactas (`7ec9c55c…`, `7813c815…`) |
| Jest | **Test Suites: 7 passed, 7 total · Tests: 125 passed, 125 total · Snapshots: 0 total · Time: 206.689 s**; código 0 (207,4 s incluida la verificación) |
| Suites | `alert-store` (88,2 s), `postgres-telemetry-store` (37,7 s), `alerts-api` (28,6 s), `purge` (23,3 s), `migrations` (14,1 s), `schema-check` (7,9 s), `api-postgres` (6,4 s) |
| Avisos | `WARN` de ECONNREFUSED y ECONNRESET durante la purga y la verificación inicial: los provocan a propósito las pruebas de caída y recuperación de la base (proxy TCP de prueba). No son fallos |
| Diferencias con el cierre B5 | Ninguna en la cantidad: 125, igual que en B5. Duración de unos 3,5 min, dentro del rango de 3 a 6 min de R-B8. Ahora se ejecutó contra el código de EA3-A1 sin regresiones |

**Restricciones.**
- La base real `followup` no se usó, ni para comparar.
- No se usaron credenciales de `followup_app` ni de `followup_migrator`.
- No se leyó ni se modificó `.env`.
- No se modificaron roles, permisos, migraciones, código ni pruebas.
- El repositorio quedó igual que antes de la ejecución (`git status` sin cambios).
- Las suites ejecutaron, como parte de su funcionamiento normal, `scripts/migrate.mjs --test` sobre esquemas `t_*` y `scripts/db-check.mjs` en solo lectura, siempre sobre `followup_test` con `followup_tester`.

**Resultado consolidado de EA3-A1.**

| Suite | Ejecución | Aprobadas |
|---|---|---:|
| Unitarias | 2026-11-26 (no se repitió) | 605/605 |
| e2e | 2026-11-26 (no se repitió) | 136/136 |
| PostgreSQL | 2026-11-27 (complementaria) | 125/125 |
| **Total de pruebas automatizadas** | | **866/866** |

Las demostraciones del Daemon (`integration-demo` 15/15 y `trends-demo` 15/15, del 2026-11-26) se informan aparte y no se suman a ese total.

**CA-18:** pasa de *parcialmente cumplido* a **cumplido**. Con ello se cumplen los 21 criterios de aceptación de EA3-A1, y la etapa queda entregada para la aprobación definitiva de IA_CEO. No se inició EA3-A2.
