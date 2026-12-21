# FollowUP — API central (`followup-api`)

API central de FollowUP, desarrollada con NestJS y TypeScript. Recibe, valida y almacena la telemetría que envían los Daemons (hoy, 10 dispositivos simulados: 2 computadores y 8 cámaras IP), detecta anomalías de rendimiento y pérdidas de conectividad, y expone al dashboard el estado de los servidores y sus alertas.

Proyecto académico (Clínica Tecnológica, IPSS). Su objetivo es un entorno controlado y simulado, simple de explicar y de comprobar, que pueda extenderse por etapas.

## Estado actual: Etapas A1, A2, B1–B5 y EA3-A1 a EA3-A4 completadas; EA3-A5 (cierre de EA3) en revisión

EA3 (aprobada tras la auditoría EA3-A0) amplía la API en cinco etapas: EA3-A1 saneamiento y convenciones de consulta, EA3-A2 histórico de métricas y estadísticas, EA3-A3 consultas avanzadas de alertas, EA3-A4 completitud del monitoreo (según su orden de trabajo, la última ampliación funcional del plan) y EA3-A5 robustez, validación y cierre.
- **EA3-A1** (cerrada, [docs/ea3-a1-cierre.md](docs/ea3-a1-cierre.md)): 400 en español ante un JSON malformado, límite explícito de 100 KB y convenciones de consulta.
- **EA3-A2** (cerrada, [docs/ea3-a2-cierre.md](docs/ea3-a2-cierre.md)): `GET /api/v1/servers/{daemonId}/reports` (histórico paginado) y `GET /api/v1/servers/{daemonId}/statistics` (estadísticas por intervalos), con ambos almacenamientos y sin cambios de esquema.
- **EA3-A3** (cerrada, [docs/ea3-a3-cierre.md](docs/ea3-a3-cierre.md)): paginación por cursor de `GET /api/v1/alerts` (`before` y `nextCursor`), sin cambiar sus filtros, su orden ni su semántica temporal.
- **EA3-A4** (cerrada, [docs/ea3-a4-cierre.md](docs/ea3-a4-cierre.md)): `GET /api/v1/servers/{daemonId}/completeness` (muestras esperadas, disponibles y faltantes, porcentaje y períodos sin reportes, con las limitaciones de la retención) y el solapamiento temporal en `GET /api/v1/alerts` (`activeFrom`, `activeTo`), sin cambios de esquema.
- **EA3-A5** (cerrada, [docs/ea3-a5-cierre.md](docs/ea3-a5-cierre.md)): diagnóstico de rendimiento con 892 800 reportes, `GET /api/v1/health`, consistencia entre almacenamientos, corrección de las demostraciones y cierre global de EA3 ([docs/ea3-cierre.md](docs/ea3-cierre.md)).
- Las tendencias y los indicadores de salud de los dispositivos **no están implementados** (la salud operativa de la API sí).

| Implementado | Fuera de alcance (no implementado) |
|---|---|
| `POST /api/v1/reports`, protegido con `DAEMON_API_KEY` (Bearer) | WebSockets, notificaciones (Slack u otras), Docker |
| `GET /api/v1/servers` con estado `online`/`offline` calculado al consultar | Resúmenes de alertas, tendencias e indicadores de salud |
| `GET /api/v1/alerts` (B4): alertas activas e históricas con filtros | Almacenamiento y procesamiento de imágenes de las cámaras |
| `GET /api/v1/servers/{daemonId}/reports` y `…/statistics` (EA3-A2): histórico paginado y estadísticas por intervalos | |
| `GET /api/v1/servers/{daemonId}/completeness` (EA3-A4): completitud del monitoreo; solapamiento temporal en `GET /api/v1/alerts` | |
| `GET /api/v1/health` (EA3-A5): salud operativa pública y mínima | |
| Lectura protegida **opcional** con `DASHBOARD_API_KEY` (B4) | TLS de la API, claves por Daemon, usuarios o JWT, límite de solicitudes |
| Detección de anomalías de CPU, RAM y disco por rachas de muestras (B2) y alertas persistentes con resolución automática, incluida la conectividad (B3) | |
| `TelemetryStore` y `AlertStore` con dos implementaciones: memoria y **PostgreSQL** | |
| Migraciones SQL versionadas (esquema en la versión 2), roles con privilegios mínimos, retención de 30 días con purga horaria | |
| `503` controlado y recuperación automática si PostgreSQL cae | |
| Swagger UI y documento OpenAPI; CORS solo `GET`, escucha local por defecto, configuración validada | |

El cierre de A1 está en [docs/a1-cierre.md](docs/a1-cierre.md), el de A2 en [docs/a2-cierre.md](docs/a2-cierre.md) y el de las Etapas B1–B5 (alertas, base real migrada y validación con el Daemon real) en [docs/b-cierre.md](docs/b-cierre.md). Los documentos de cierre son registros históricos: conservan las versiones y cifras de su fecha (por ejemplo, A2 se validó con PostgreSQL 18.6; el servidor actual es 19.0). Los informes de EA3 están en [docs/ea3-a1-cierre.md](docs/ea3-a1-cierre.md), [docs/ea3-a2-cierre.md](docs/ea3-a2-cierre.md), [docs/ea3-a3-cierre.md](docs/ea3-a3-cierre.md) y [docs/ea3-a4-cierre.md](docs/ea3-a4-cierre.md).

## Arquitectura

```text
followup-daemon  ──POST /api/v1/reports (DAEMON_API_KEY)──▶  followup-api  ◀──GET /servers · GET /alerts──  followup-dashboard
 (Node.js, 10 dispositivos simulados)                          (NestJS)        (DASHBOARD_API_KEY opcional)     (Next.js)
                                                                  │
                                      TelemetryStore · AlertStore (STORAGE) ── motor de anomalías + barrido periódico
                                      memoria · PostgreSQL 19 (un solo pool compartido)
```

Los tres componentes son independientes y se comunican solo mediante contratos de API.

| Módulo | Responsabilidad |
|---|---|
| `config/` | Lee y valida las variables de entorno al iniciar (`loadAppConfig`, y `loadPostgresConfig` para las `PG*`) y las expone con el token `APP_CONFIG`. `DatabasePassword` oculta la contraseña de PostgreSQL |
| `common/` | Reloj inyectable (`CLOCK`), `ApiValidationPipe` (mensajes en español), documento OpenAPI y esquemas de error |
| `auth/` | `DaemonApiKey` (guarda solo el hash de una clave), `DaemonApiKeyGuard` (escritura con `DAEMON_API_KEY`) y `ReadApiKeyGuard` (lectura con `DASHBOARD_API_KEY`, solo si está configurada) |
| `reports/` | DTO del contrato, reglas temporales y recepción de reportes (`ReportsService`, `ReportsController`); después de guardar, pide la evaluación de alertas |
| `servers/` | Regla de conectividad (`computeServerStatus`) y listado de servidores (`ServersService`, `ServersController`) |
| `alerts/` | Motor puro de anomalías (`anomaly-rules.ts`) y de conectividad (`connectivity-rules.ts`), `AlertsService` (aplica las decisiones), `ConnectivitySweep` (barrido periódico) y `GET /api/v1/alerts` (`AlertsController`) |
| `storage/` | Interfaces `TelemetryStore` y `AlertStore`, sus implementaciones en memoria y en PostgreSQL (con la purga), el pool compartido `PG_POOL`, la clasificación de errores de PostgreSQL y la selección según `STORAGE` |

`app.setup.ts` (`configureApp`) concentra el prefijo, el versionado, la validación, CORS y Swagger, y lo usan tanto `main.ts` como las pruebas e2e.

## Requisitos

- Node.js 26 o superior (probado con 26.13.0) y npm 11 o superior.
- Para `STORAGE=postgres`: PostgreSQL 15 o superior, exigido por `db/setup/001-roles-y-bases.sql` (probado con 18.6 y 19.0 en Windows). No se necesita Docker.
- No hay que instalar nada de forma global.
- El proyecto no depende de su ubicación. No lo ejecute desde una carpeta sincronizada (OneDrive u otras): la sincronización puede bloquear o duplicar archivos de `node_modules` y `dist`.

## Instalación paso a paso

La API usa **PostgreSQL por defecto** (`STORAGE=postgres`). Si falta la configuración de la base, no arranca y explica qué falta, en lugar de guardar en memoria y perder los datos sin avisar.

**Sin base de datos** (desarrollo o prueba rápida; los datos se pierden al reiniciar), indique `STORAGE=memory`:

```bash
npm ci
npm run build
npm run demo        # comprueba la instalación de punta a punta (ya usa STORAGE=memory)
```

```powershell
$env:STORAGE = "memory"; $env:DAEMON_API_KEY = "<clave generada>"; npm run start:dev   # PowerShell
```

`npm test` y `npm run test:e2e` tampoco necesitan una base: usan `STORAGE=memory`.

**Con PostgreSQL** (configuración predeterminada, para conservar los datos):

1. Instale PostgreSQL y compruebe que responde, por ejemplo con `pg_isready -h localhost -p 5432`.
2. Copie `.env.example` a `.env` (no se versiona). La plantilla ya trae `STORAGE=postgres`, las variables `PG*` (con `followup_app`), `MIGRATION_PG*` (con `followup_migrator`), `TEST_PG*` (con `followup_tester`) y una `DAEMON_API_KEY`, todas con **credenciales locales de demostración**. Fuera de una instalación de evaluación, reemplácelas por valores propios.
3. Ejecute **una vez**, como superusuario, la preparación de roles y bases (ver [Preparar PostgreSQL y aplicar las migraciones](#preparar-postgresql-y-aplicar-las-migraciones)).
4. Compile, verifique la conexión y aplique las migraciones:

   ```bash
   npm ci
   npm run build
   npm run db:check               # solo lectura: versión, UTF8, intercalación "C"
   npm run db:migrate             # base real
   npm run db:migrate -- --test   # base de pruebas
   ```

5. Valide e inicie:

   ```bash
   npm run test:pg                # pruebas contra la base de pruebas
   npm run demo:postgres          # demostración con un Daemon, en la base de pruebas
   npm run start:prod             # la API, con STORAGE=postgres desde .env
   ```

Al cambiar de versión de la API, ejecute `npm run build` y `npm run db:migrate` antes de iniciarla. Si falta una migración, la API no arranca y lo indica.

| Comando | Descripción |
|---|---|
| `npm run build` | Compila `src/` hacia `dist/` |
| `npm start` / `npm run start:dev` | Ejecuta con Nest CLI (`start:dev` se reinicia ante cambios). **No lee `.env`**: defina las variables en la terminal |
| `npm run start:prod` | Ejecuta `dist/main.js` y carga `.env` si existe |
| `npm test` | Pruebas unitarias (`src/**/*.spec.ts`) |
| `npm run test:e2e` | Pruebas de integración HTTP (`test/**/*.e2e-spec.ts`) |
| `npm run test:cov` | Pruebas unitarias con cobertura (`coverage/`, no se versiona) |
| `npm run lint` / `npm run format` | oxlint y Prettier |
| `npm run demo` | Demostración reproducible de punta a punta (requiere `npm run build`) |
| `npm run memory:measure` | Medición de memoria del almacenamiento (requiere `npm run build`) |
| `npm run db:check` | Verificación de solo lectura de la conexión a PostgreSQL (requiere `npm run build`; ver más abajo) |
| `npm run db:migrate` | Aplica las migraciones pendientes (requiere `npm run build`; `-- --test` para la base de pruebas) |
| `npm run test:pg` | Pruebas contra PostgreSQL en la base de pruebas (requiere `npm run build` y las variables `TEST_PG*`) |
| `npm run db:persistence-check` | Comprueba con la API real que los datos sobreviven a un reinicio, en la base de pruebas |
| `npm run demo:postgres` | Demostración con PostgreSQL y un Daemon simulado, en la base de pruebas (ver más abajo) |

## Configuración

La API se configura con variables de entorno, documentadas en [.env.example](.env.example). Si algún valor es inválido, la API informa todos los problemas a la vez y termina con código 1, sin mostrar nunca el valor de la clave.

| Variable | Valores aceptados | Por defecto |
|---|---|---|
| `DAEMON_API_KEY` | **Obligatoria.** 32 a 256 caracteres `A-Z a-z 0-9 - . _ ~ + /` (y `=` al final), con al menos 10 distintos | — |
| `DASHBOARD_API_KEY` | **Opcional.** Misma política que `DAEMON_API_KEY` y distinta de ella. Si se define, `GET /api/v1/servers` y `GET /api/v1/alerts` la exigen; definida pero vacía o inválida es un error | Sin definir: lectura pública |
| `PORT` | Entero de 1 a 65535 | `3001` (el 3000 queda para el dashboard) |
| `HOST` | Dirección IPv4 o IPv6 | `127.0.0.1` (solo esta máquina) |
| `CORS_ORIGINS` | Orígenes `http(s)` normalizados, separados por coma; sin `*` | `http://localhost:3000` |
| `STORAGE` | `postgres` o `memory` (en minúsculas) | `postgres` (exige las variables `PG*`) |
| `MAX_SERVERS` | Entero de 1 a 10000 | `100` |
| `REPORT_HISTORY_LIMIT` | Entero de 1 a 10000. Solo con `memory`; debe ser al menos la mayor de las dos rachas `ALERT_*_SAMPLES` | `2880` (24 h con reportes cada 30 s) |
| `ALERT_CPU_THRESHOLD`, `ALERT_MEMORY_THRESHOLD`, `ALERT_DISK_THRESHOLD` | Entero de 1 a 100: una muestra está elevada si su valor es **mayor o igual** | `85`, `85`, `90` |
| `ALERT_OPEN_AFTER_SAMPLES`, `ALERT_RESOLVE_AFTER_SAMPLES` | Entero de 1 a 100: muestras consecutivas para abrir y para resolver una anomalía | `5`, `3` |
| `ALERT_SWEEP_INTERVAL_MS` | Entero de 1000 a 3600000: cada cuánto el barrido revisa la conectividad y recupera evaluaciones pendientes | `15000` |

Las variables `ALERT_*` configuran la detección de anomalías y alertas (ver [Alertas](#alertas-anomalías-y-conectividad)). Con `STORAGE=memory`, un `REPORT_HISTORY_LIMIT` menor que la racha más larga es un error de configuración, porque las alertas de rendimiento nunca podrían abrirse ni resolverse.

Una variable definida pero vacía se considera un error. `HOST=0.0.0.0` expone la API a la red, y al iniciar se registra un aviso. Un despliegue en contenedores lo necesitará, junto con TLS.

### Almacenamiento: memoria o PostgreSQL

Con **`STORAGE=postgres`, el valor predeterminado desde el cierre de A2**, los datos se guardan en PostgreSQL y sobreviven a los reinicios. Si `STORAGE` no está definida y faltan las variables `PG*`, la API no arranca e indica que complete esas variables o que use `STORAGE=memory`. `memory` sirve para el desarrollo, las pruebas y la demo sin base de datos.

Con `STORAGE=postgres`, al iniciar la API:
- espera a PostgreSQL hasta 5 intentos (esperas de 1, 2, 4 y 8 s) y, si no responde, termina con código 1;
- verifica que las migraciones estén aplicadas (`npm run db:migrate`) y, si faltan, termina con un mensaje que lo indica.

Mientras funciona, si PostgreSQL deja de responder, `POST /api/v1/reports`, `GET /api/v1/servers` y `GET /api/v1/alerts` devuelven `503` con un mensaje genérico, sin detalles internos, y la API se recupera sola cuando la base vuelve. El Daemon puede reintentar sin riesgo: un reporte que sí se había guardado resulta en un duplicado (`200`).

Esta versión de la API exige el esquema en la **versión 2** (migración `002.do.alertas.sql`, tabla `alerts`). Con una base en la versión 1, no arranca e indica que se ejecute `npm run db:migrate`.

**Retención (`REPORT_RETENTION_DAYS`, 30 días por defecto).** Al iniciar y luego cada hora, la API borra las muestras anteriores a `ahora − REPORT_RETENTION_DAYS` (según el reloj de la API):
- Se borra solo lo estrictamente anterior al corte.
- **Las últimas muestras de cada servidor nunca se borran**, aunque estén vencidas: tantas como la racha más larga de las alertas (5 por defecto). Así, un servidor inactivo sigue apareciendo, offline, con su última medición, y el motor de anomalías conserva las muestras que necesita.
- La purga **nunca borra alertas**: el historial de alertas se conserva completo.
- La purga no modifica `firstSeenAt`, `lastContactAt` ni `intervalMs`, así que no cambia ningún estado online/offline.
- Borra por servidor y en lotes de 5000 filas, sin bloquear la recepción de reportes.
- Si hay varias instancias, solo una purga a la vez (bloqueo consultivo).
- Si la base no responde, la purga se registra como aviso y se reintenta en la hora siguiente, sin afectar a la API.
- Las reglas temporales (`422` con más de 24 h) impiden que una muestra purgada vuelva a guardarse; la retención mínima, 1 día, nunca es menor que esa ventana.

Con `STORAGE=memory` no se lee ninguna variable de PostgreSQL. Si hay alguna definida, la API registra un aviso (solo con los nombres), porque los datos no se están persistiendo.

Variables de PostgreSQL (con `STORAGE=postgres` y en los scripts `db:*`):

| Variable | Valores aceptados | Por defecto |
|---|---|---|
| `PGHOST` | Nombre de host o dirección IP, sin puerto ni `postgres://` | `localhost` |
| `PGPORT` | Entero de 1 a 65535 | `5432` |
| `PGDATABASE`, `PGUSER` | **Obligatorias.** 1 a 63 caracteres `A-Z a-z 0-9 _ -` | — |
| `PGPASSWORD` | **Obligatoria.** Se usa sin recortar; no puede empezar ni terminar con espacios | — |
| `PGSSLMODE` | `disable` (solo con un servidor local: `localhost`, `127.x`, `::1`) o `verify-full` | `disable` si el servidor es local; `verify-full` si no |
| `REPORT_RETENTION_DAYS` | Entero de 1 a 365 | `30` |

Por qué solo dos modos de TLS: `prefer` y `allow` pueden conectarse sin cifrar sin avisar, y `require` y `verify-ca` no comprueban que el certificado sea del servidor esperado. La contraseña nunca aparece en los mensajes de error, en los logs ni al serializar la configuración.

### Verificar la conexión: `npm run db:check`

```powershell
$env:PGDATABASE = "followup"; $env:PGUSER = "<usuario>"; $env:PGPASSWORD = "<contraseña>"   # PowerShell
npm run build; npm run db:check
```

Abre una sola conexión, consulta dentro de una transacción de solo lectura (no crea ni modifica nada) y comprueba la versión (14 o superior), la codificación `UTF8` de la base y la intercalación `"C"`. Avisa si el usuario es superusuario o si las contraseñas no usan `scram-sha-256`. No necesita `DAEMON_API_KEY` ni `STORAGE`.

Desde B5 también verifica el **esquema que usa la API con el rol conectado** (`PGUSER`, normalmente `followup_app`):
- que las migraciones estén en la versión que exige la API (2);
- que existan `servers`, `reports` y `alerts`, y el índice `alerts_one_active`;
- que el rol tenga exactamente los permisos que la API usa: `SELECT`, `INSERT` y `UPDATE` sobre `servers` y `alerts`, y `SELECT`, `INSERT` y `DELETE` sobre `reports`;
- avisa si el rol puede crear tablas (no sería un rol solo de datos).

Informa además cuántas filas tiene cada tabla (solo conteos). Termina con código 0 si todo se cumple, o 1 si algo falla. Antes de `npm run db:migrate` es normal que falle la versión y que falte `alerts`.

### Preparar PostgreSQL y aplicar las migraciones

1. **Preparación única** (la ejecuta un superusuario). [db/setup/001-roles-y-bases.sql](db/setup/001-roles-y-bases.sql) crea tres roles sin privilegios de administración y dos bases `UTF8`. No modifica nada si ya existe algún rol o base de FollowUP. Hay dos formas de ejecutarlo:

   - **Instalación local de evaluación**, con las credenciales de demostración de `.env.example`. El script ubica `psql.exe`, lee las contraseñas del `.env` y las entrega a psql por variables de entorno del proceso; psql solo pide la contraseña del superusuario `postgres`:

     ```powershell
     Copy-Item .env.example .env
     powershell -ExecutionPolicy Bypass -File .\scripts\preparar-postgres.ps1
     ```

   - **Contraseñas propias**, escritas por teclado (`\password`): psql solo envía su hash SCRAM, así que no quedan en ningún archivo. Después, escríbalas en `PGPASSWORD`, `MIGRATION_PGPASSWORD` y `TEST_PGPASSWORD` del `.env`:

     ```powershell
     & "C:\Program Files\PostgreSQL\19\bin\psql.exe" -h localhost -U postgres -d postgres -f db\setup\001-roles-y-bases.sql
     ```

   La ruta corresponde a PostgreSQL 19; con otra versión (15 o superior), cambie el número de la carpeta.

   | Rol | Uso | Permisos |
   |---|---|---|
   | `followup_migrator` | `npm run db:migrate` | Dueño de `followup`: crea y modifica tablas |
   | `followup_app` | La API (`PGUSER`) | Solo `SELECT`, `INSERT`, `UPDATE` y `DELETE` sobre los datos; solo lectura de la versión del esquema |
   | `followup_tester` | Pruebas (`TEST_PGUSER`) | Dueño de `followup_test`; sin acceso a `followup` |

2. **Migraciones**: archivos SQL versionados en [db/migrations/](db/migrations/), aplicados con Postgrator. Nunca se aplican al arrancar la API.

   ```bash
   npm run build
   npm run db:migrate              # base real (PGDATABASE), con MIGRATION_PGUSER
   npm run db:migrate -- --test    # base de pruebas (TEST_PGDATABASE), con TEST_PGUSER
   ```

   Las tablas de datos son `public.servers`, `public.reports` y `public.alerts`, y la versión aplicada se registra en `followup_migrations.schemaversion`. No existe un esquema `app`.

   Todas las migraciones pendientes se aplican en **una sola transacción**, con un bloqueo consultivo. Si una falla, no queda ninguna aplicada, y dos ejecuciones simultáneas se esperan. La versión aplicada se registra en `followup_migrations.schemaversion`, con el md5 de cada archivo; si una migración ya aplicada cambia, el comando se detiene. Reglas para escribir migraciones: solo hacia adelante, sin `BEGIN`/`COMMIT`, sin nombres de esquema ni de roles y sin `DEFAULT now()` (los instantes los calcula la API).

### Generar `DAEMON_API_KEY` (y, si se usa, `DASHBOARD_API_KEY`)

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Genere una clave distinta para cada uso: la API rechaza que `DASHBOARD_API_KEY` sea igual a `DAEMON_API_KEY`. Guárdelas solo en el entorno (o en `.env`, que no se versiona) y entréguelas por un canal seguro: `DAEMON_API_KEY` al Daemon y `DASHBOARD_API_KEY` al **servidor** del dashboard. No las escriba en el código, en logs ni en documentos. La API guarda únicamente su hash SHA-256 y las compara en tiempo constante.

```powershell
$env:DAEMON_API_KEY = "<clave generada>"; npm run start:dev      # PowerShell
```

```bash
export DAEMON_API_KEY="<clave generada>" && npm run start:dev    # Bash
```

## Endpoints

Todas las rutas cuelgan de `/api/v1`. La documentación interactiva está en **`http://127.0.0.1:3001/api/docs`** (Swagger UI), y el documento OpenAPI 3.0 en **`/api/docs-json`**. Ese documento es la fuente de verdad del contrato.

### `POST /api/v1/reports`: recibir un reporte

Requiere `Authorization: Bearer <DAEMON_API_KEY>`.

```bash
curl -X POST http://127.0.0.1:3001/api/v1/reports \
  -H "Authorization: Bearer $DAEMON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "schemaVersion": 1,
    "daemonId": "followup-local-01",
    "sentAt": "2026-10-31T20:42:25.012Z",
    "intervalMs": 30000,
    "resources": {
      "cpuUsagePercent": 25.4,
      "memoryUsagePercent": 89.3,
      "diskUsagePercent": 9.5,
      "timestamp": "2026-10-31T20:42:24.735Z"
    }
  }'
```

`resources` es exactamente el contrato `SystemMetrics` del Daemon. Las reglas de validación son:

| Campo | Regla |
|---|---|
| `schemaVersion` | Exactamente `1` |
| `daemonId` | `^[A-Za-z0-9._-]{1,64}$` |
| `sentAt`, `resources.timestamp` | ISO 8601 UTC estricto con `Z` (hasta 3 decimales), que represente una fecha real |
| `intervalMs` | Entero de 1000 a 86 400 000 |
| `cpuUsagePercent`, `memoryUsagePercent`, `diskUsagePercent` | Número entre 0 y 100 |
| Otros campos | Se rechazan; no hay conversiones implícitas (`"30000"` no es un número) |

Respuesta `201` (reporte nuevo):

```json
{
  "daemonId": "followup-local-01",
  "measuredAt": "2026-10-31T20:42:24.735Z",
  "receivedAt": "2026-10-31T20:42:30.000Z",
  "outcome": "created",
  "latest": true
}
```

| Código | Cuándo |
|---|---|
| `201` | Reporte nuevo guardado (`latest: false` si es un reporte desordenado) |
| `200` | Duplicado idéntico (`outcome: "duplicate"`, con la `receivedAt` original) |
| `400` | El cuerpo no cumple el contrato, o no es JSON válido |
| `401` | Clave ausente o incorrecta; se evalúa antes que el contrato |
| `409` | La misma muestra ya existe con métricas distintas |
| `413` | Cuerpo mayor a 100 KB (102 400 bytes); se evalúa antes que la clave |
| `422` | Reglas temporales (ver más abajo) o muestra anterior a todo el historial retenido |
| `503` | Se alcanzó `MAX_SERVERS` y el `daemonId` es nuevo |
| `500` | Fallo inesperado; no expone detalles |

Los errores propios tienen la forma `{ "statusCode", "error", "message": string[] }`, con mensajes en español:

```json
{
  "message": ["intervalMs debe ser un entero entre 1000 y 86400000", "resources.diskUsagePercent debe estar entre 0 y 100"],
  "error": "Bad Request",
  "statusCode": 400
}
```

**Cuerpo del POST (EA3-A1).** La API registra su propio analizador JSON con un límite **explícito** de 100 KB (102 400 bytes, el mismo valor que antes aplicaba Express por defecto), así que no depende de la versión de las dependencias:
- Un cuerpo mayor recibe `413` con la forma simple de Express, `{ "statusCode": 413, "message": "request entity too large" }`, antes de comprobar la clave y el contrato.
- Un cuerpo que **no es JSON válido** recibe `400` con la forma habitual y un único mensaje: `{ "statusCode": 400, "error": "Bad Request", "message": ["El cuerpo de la solicitud no contiene un JSON válido."] }`. No incluye el texto del analizador ni el contenido recibido. Igual que el límite, se aplica antes de comprobar la clave.
- Un JSON válido que no es un objeto (`[]`, `"texto"`, `123`, `null`) recibe `400` con `["el cuerpo debe ser un objeto JSON"]`, como antes.

### `GET /api/v1/servers`: servidores y su estado

Público si `DASHBOARD_API_KEY` no está configurada (demostración local). Si lo está, exige `Authorization: Bearer <DASHBOARD_API_KEY>` (ver [Lectura protegida](#lectura-protegida-dashboard_api_key)). La forma de la respuesta no cambia.

```json
{
  "generatedAt": "2026-10-31T20:42:31.000Z",
  "offlineAfterMissedIntervals": 3,
  "servers": [
    {
      "daemonId": "followup-local-01",
      "status": "online",
      "firstSeenAt": "2026-10-31T20:42:30.000Z",
      "lastContactAt": "2026-10-31T20:42:30.000Z",
      "intervalMs": 30000,
      "offlineAt": "2026-10-31T20:44:00.000Z",
      "latestReport": {
        "sentAt": "2026-10-31T20:42:25.012Z",
        "receivedAt": "2026-10-31T20:42:30.000Z",
        "clockSkewMs": 4988,
        "resources": { "cpuUsagePercent": 25.4, "memoryUsagePercent": 89.3, "diskUsagePercent": 9.5, "timestamp": "2026-10-31T20:42:24.735Z" }
      }
    }
  ]
}
```

Solo aparecen los servidores con al menos un reporte aceptado, ordenados por `daemonId`.

### `GET /api/v1/alerts`: alertas activas e históricas

Mismo acceso que `GET /api/v1/servers`: público, o con `Authorization: Bearer <DASHBOARD_API_KEY>` si está configurada. Solo lee: consultar no abre, resuelve ni modifica alertas.

| Parámetro | Valores admitidos | Por defecto |
|---|---|---|
| `status` | `active`, `resolved` | Todas |
| `daemonId` | `^[A-Za-z0-9._-]{1,64}$` (historial de un dispositivo) | Todos |
| `kind` | `cpu_high`, `memory_high`, `disk_high`, `offline` | Todos |
| `severity` | `warning`, `critical` | Todas |
| `from`, `to` | ISO 8601 UTC estricto con `Z`; límites **inclusivos** sobre `detectedAt` | Sin límite |
| `limit` | Entero de 1 a 500 | `100` |
| `activeFrom`, `activeTo` | Solapamiento (EA3-A4): ISO 8601 UTC estricto con `Z`; período **semiabierto** `[activeFrom, activeTo)`; cada extremo es opcional | Sin límite |
| `before` | Cursor (EA3-A3): el `nextCursor` de la respuesta anterior, como máximo 512 caracteres | Primera página |

Los filtros se combinan (Y lógico). El orden es `detectedAt` descendente y, a igualdad, `id` descendente. `from = to` es válido. Un `daemonId` sin alertas, o inexistente, devuelve `200` con `[]`.

```bash
curl "http://127.0.0.1:3001/api/v1/alerts?status=active&daemonId=followup-local-01-cam-03"
# Con lectura protegida (desde el servidor de Next.js, nunca desde el navegador):
curl -H "Authorization: Bearer $DASHBOARD_API_KEY" "http://127.0.0.1:3001/api/v1/alerts?severity=critical&limit=20"
```

Respuesta `200` (ejemplo ilustrativo; sin alertas, `alerts` es `[]`):

```json
{
  "generatedAt": "2026-11-20T20:00:00.000Z",
  "alerts": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "daemonId": "followup-local-01-cam-03",
      "kind": "cpu_high",
      "severity": "warning",
      "status": "active",
      "detectedAt": "2026-11-20T19:55:00.000Z",
      "resolvedAt": null,
      "observedValue": 95,
      "threshold": 85
    }
  ],
  "nextCursor": null
}
```

**Paginación por cursor (EA3-A3).** La respuesta incluye **siempre** `nextCursor`, un campo agregado sin cambiar los demás. Es `null` si no hay más alertas que cumplan los filtros (también con una lista vacía); si las hay, trae el valor para `before`. La página siguiente se pide con **los mismos filtros** (`status`, `daemonId`, `kind`, `severity`, `from`, `to`, `activeFrom` y `activeTo`); `limit` puede cambiar.

```bash
curl "http://127.0.0.1:3001/api/v1/alerts?status=resolved&limit=20"
curl "http://127.0.0.1:3001/api/v1/alerts?status=resolved&limit=20&before=<nextCursor>"
```

- **Posición:** el cursor guarda `detectedAt` e `id` de la última alerta devuelta. La página siguiente contiene solo las alertas posteriores en el orden (cursor **exclusivo**). Por el desempate por `id`, varias alertas con el mismo `detectedAt` (una muestra puede abrir CPU, RAM y disco a la vez) se paginan sin duplicarse ni perderse. La alerta de la posición no necesita seguir existiendo.
- **Validación:** un cursor malformado, vacío, de más de 512 caracteres, de otra versión, con fechas o `id` inválidos, o con campos inesperados → `400` (`before no es un cursor válido…`). Un cursor usado con otros filtros → `400` (`before corresponde a otra consulta…`). Con `DASHBOARD_API_KEY`, la clave se comprueba **antes** que el cursor.
- **Sin firma:** el cursor es JSON codificado en base64url, **no cifrado ni firmado**. Cualquiera puede leerlo o construir uno. No es una credencial ni concede permisos: la validación comprueba su forma, no quién lo emitió, y la autenticación de lectura sigue rigiendo igual. No contiene secretos y la API no registra cursores en los logs.
- **Garantías:** con datos estables, un recorrido siguiendo `nextCursor` devuelve cada alerta una sola vez, sin omisiones y en orden determinista. Como `detectedAt` e `id` no cambian nunca, tampoco hay duplicados si los datos cambian entre páginas. **No es una instantánea:**
  - una alerta que se resuelve durante el recorrido deja de aparecer con `status=active` (o aparece con `status=resolved`) si aún no se había alcanzado;
  - una alerta nueva más reciente que la primera página no entra en ese recorrido (empiece uno nuevo);
  - una alerta `offline` nueva, cuyo `detectedAt` está en el pasado, puede caer en el tramo ya recorrido y omitirse;
  - en memoria, superar 1000 resueltas por equipo descarta la más antigua.
**Solapamiento temporal (EA3-A4).** `from` y `to` filtran por el **momento de detección**: una alerta detectada antes de `from` no aparece aunque siguiera activa. `activeFrom` y `activeTo` filtran por el **período de actividad** `[detectedAt, resolvedAt)` (abierto si sigue activa): devuelven las alertas activas en algún momento de `[activeFrom, activeTo)`, es decir, con `detectedAt < activeTo` y `resolvedAt > activeFrom` (o todavía activas). Una alerta resuelta exactamente en `activeFrom` o detectada exactamente en `activeTo` queda fuera. Una alerta de duración cero (`resolvedAt = detectedAt`, posible si el reloj retrocedió) se trata como un instante: entra si `activeFrom ≤ detectedAt < activeTo`. Ambos filtros se combinan con todos los demás (también con `from`/`to`) y no cambian el orden. `activeFrom ≥ activeTo` → `400`.

```bash
# Alertas activas en algún momento entre las 10:00 y las 11:00, aunque se detectaran antes:
curl "http://127.0.0.1:3001/api/v1/alerts?activeFrom=2026-11-29T10:00:00Z&activeTo=2026-11-29T11:00:00Z"
```

El período forma parte del cursor. **Sin** `activeFrom` ni `activeTo`, el cursor es exactamente el de EA3-A3 (los cursores ya emitidos siguen sirviendo); con ellos, cambiarlos, quitarlos o agregarlos entre páginas → `400` (`before corresponde a otra consulta…`).

- **Almacenamientos:** con los mismos datos disponibles, memoria y PostgreSQL devuelven el mismo orden y las mismas páginas. No conservan necesariamente el mismo historial: en memoria, como máximo 1000 alertas resueltas por equipo y nada tras un reinicio; en PostgreSQL, sin purga.

| Código | Cuándo |
|---|---|
| `200` | Consulta válida (también sin resultados o con un `daemonId` sin alertas) |
| `400` | Filtro inválido, parámetro desconocido o repetido, `from` posterior a `to`, `activeFrom` no anterior a `activeTo`, o cursor (`before`) inválido o de otra consulta |
| `401` | Solo con `DASHBOARD_API_KEY` configurada: clave ausente o incorrecta (`DAEMON_API_KEY` no sirve para leer); se evalúa antes que los filtros |
| `503` | El almacenamiento no está disponible |
| `500` | Fallo inesperado; no expone detalles |

### `GET /api/v1/servers/{daemonId}/reports`: histórico de un dispositivo (EA3-A2)

Mismo acceso de lectura que `GET /api/v1/servers`: público, o con `DASHBOARD_API_KEY` si está configurada. Solo lee: no crea dispositivos ni modifica nada.

| Parámetro | Valores admitidos | Por defecto |
|---|---|---|
| `daemonId` (ruta) | `^[A-Za-z0-9._-]{1,64}$` | — |
| `from` | ISO 8601 UTC estricto con `Z`; **inclusivo** sobre `resources.timestamp` | `to` − 24 h |
| `to` | ISO 8601 UTC estricto con `Z`; **exclusivo**; posterior a `from` | Ahora (reloj de la API) |
| `limit` | Entero de 1 a 2880 | `100` |
| `before` | Cursor: el `nextCursor` de la respuesta anterior | Primera página |

- Rango **semiabierto `[from, to)`**: dividir un período en tramos consecutivos no repite ni pierde muestras. Se agrupa y filtra por el instante de la muestra (`resources.timestamp`), no por `sentAt` ni `receivedAt`.
- Orden: de la muestra más reciente a la más antigua. Cada elemento tiene **la misma forma que `latestReport` de `GET /servers`** (`sentAt`, `receivedAt`, `clockSkewMs` y `resources`, con `resources.timestamp` como instante de la muestra).
- Paginación por **cursor exclusivo**: si hay más reportes, `nextCursor` trae el valor para `before`; en la última página es `null`. El cursor guarda el dispositivo y el rango de la primera consulta (una ventana predeterminada no se desplaza entre páginas); si se envían `from` o `to` junto con él deben ser los mismos. Es opaco, pero **no está firmado ni cifrado**: es base64url y no contiene secretos.
- Entre páginas, un reporte nuevo más reciente que la primera página no aparece (empiece una consulta nueva para verlo); un reporte desordenado anterior al cursor sí aparece en una página posterior; lo que la retención descarta deja de aparecer, sin duplicados. No hay instantánea inmutable del historial.

```bash
curl "http://127.0.0.1:3001/api/v1/servers/followup-local-01-pc-01/reports?from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z&limit=2"
```

Respuesta `200` (ejemplo ilustrativo):

```json
{
  "daemonId": "followup-local-01-pc-01",
  "from": "2026-11-26T12:00:00.000Z",
  "to": "2026-11-26T13:00:00.000Z",
  "availability": {
    "firstSeenAt": "2026-11-26T10:00:05.000Z",
    "oldestAvailableAt": "2026-11-26T10:00:00.000Z",
    "newestAvailableAt": "2026-11-26T12:59:30.000Z",
    "rangeRetention": "retained"
  },
  "reports": [
    {
      "sentAt": "2026-11-26T12:59:30.012Z",
      "receivedAt": "2026-11-26T12:59:30.100Z",
      "clockSkewMs": 88,
      "resources": { "cpuUsagePercent": 45.2, "memoryUsagePercent": 62.1, "diskUsagePercent": 51.8, "timestamp": "2026-11-26T12:59:30.000Z" }
    }
  ],
  "nextCursor": "eyJ2IjoxLCJkIjoi…"
}
```

### `GET /api/v1/servers/{daemonId}/statistics`: estadísticas por intervalos (EA3-A2)

Mismo acceso y mismas reglas de `daemonId`, `from` y `to` que el histórico.

| Parámetro | Valores admitidos | Por defecto |
|---|---|---|
| `bucket` | `1m`, `5m`, `15m`, `1h`, `6h`, `1d` (duración fija) | `15m` |

- Los intervalos se **alinean en UTC** a múltiplos de su duración desde 1970-01-01T00:00:00Z (`1d` empieza a medianoche UTC), nunca según la zona horaria del servidor.
- Por intervalo: `count` y, para `cpu`, `memory` y `disk`, `avg`, `min` y `max`. El promedio es simple sobre las muestras disponibles (no ponderado por tiempo; no representa uso continuo). Se redondea a **2 decimales** (mitad hacia arriba sobre la representación decimal); las muestras guardadas no cambian.
- **Intervalos sin muestras**: se incluyen con `count: 0` y métricas `null`. Un `0` es una medición válida; `null` es ausencia de datos.
- Si `from` o `to` no coinciden con el borde de un intervalo, el primero o el último se **recortan** al rango pedido: su `from`/`to` son los efectivos y `partial: true`. Solo cuentan las muestras del rango.
- Como máximo **1000 intervalos** por consulta, contando los parciales; si se supera, `400` pidiendo reducir el período o usar un intervalo mayor (nunca se trunca en silencio). Se comprueba antes de consultar el almacenamiento.

```bash
curl "http://127.0.0.1:3001/api/v1/servers/followup-local-01-pc-01/statistics?from=2026-11-26T12:00:00Z&to=2026-11-26T12:10:00Z&bucket=5m"
```

Respuesta `200` (ejemplo ilustrativo; se omite `availability`, igual que en el histórico):

```json
{
  "daemonId": "followup-local-01-pc-01",
  "from": "2026-11-26T12:00:00.000Z",
  "to": "2026-11-26T12:10:00.000Z",
  "bucket": "5m",
  "buckets": [
    { "from": "2026-11-26T12:00:00.000Z", "to": "2026-11-26T12:05:00.000Z", "partial": false, "count": 10,
      "cpu": { "avg": 45.23, "min": 30.1, "max": 61.8 }, "memory": { "avg": 62.14, "min": 58.2, "max": 66.7 }, "disk": { "avg": 51.82, "min": 51.7, "max": 52 } },
    { "from": "2026-11-26T12:05:00.000Z", "to": "2026-11-26T12:10:00.000Z", "partial": false, "count": 0,
      "cpu": { "avg": null, "min": null, "max": null }, "memory": { "avg": null, "min": null, "max": null }, "disk": { "avg": null, "min": null, "max": null } }
  ]
}
```

**Errores de ambos endpoints.** `400`: `daemonId` con formato inválido, fecha inválida, `from ≥ to`, `limit` o `bucket` inválidos, más de 1000 intervalos, cursor inválido o de otra consulta, parámetro desconocido o repetido. `401`: solo con `DASHBOARD_API_KEY`, igual que `GET /servers`. `404`: el dispositivo nunca envió un reporte aceptado. `503`: almacenamiento no disponible. `500`: fallo inesperado, sin detalles.

**Disponibilidad (`availability`).** `firstSeenAt` (primer reporte aceptado, reloj de la API), `oldestAvailableAt` y `newestAvailableAt` (muestras extremas conservadas) y `rangeRetention`. Hay que distinguir tres cosas:
- **Disponibilidad observada:** lo que hoy existe en el almacenamiento (`oldestAvailableAt`, `newestAvailableAt` y las muestras devueltas).
- **Retención efectiva:** lo que se puede demostrar que el almacenamiento no borró. Es lo que informa `rangeRetention`.
- **Completitud del monitoreo:** qué proporción de los reportes esperados llegó. Desde EA3-A4 la calcula [`…/completeness`](#get-apiv1serversdaemonidcompleteness-completitud-del-monitoreo-ea3-a4), que usa `rangeRetention` para no contar lo descartado como faltante.

Valores de `rangeRetention`, comparando el rango pedido con `oldestAvailableAt`:
- `retained` (`from ≥ oldestAvailableAt`): el almacenamiento no descartó ninguna muestra del rango que hubiera recibido. **No significa que esté completo**: puede haber huecos de muestras que nunca llegaron (desconexiones, pausas), y un rango posterior a la última medición está vacío aunque sea `retained`.
- `partially-retained` (`from < oldestAvailableAt < to`): antes de `oldestAvailableAt` pudo haber muestras descartadas por la retención o por el límite de la memoria, o no haber monitoreo. No se puede distinguir.
- `not-retained` (`to ≤ oldestAvailableAt`, o sin muestras): nada del rango está disponible.

**Por qué `retained` es cierto, y sus supuestos.**
- **PostgreSQL:** la purga borra solo las muestras anteriores al corte **y** a la N-ésima más reciente del dispositivo, así que en cada purga todo lo borrado es anterior a todo lo conservado. Un reporte nuevo nunca es anterior a `ahora − 24 h`, lo que es posterior a cualquier corte previo (la retención mínima es 1 día).
  - Ejemplo: un dispositivo que reportó del 1 al 3 de octubre y se consulta el 27 de noviembre conserva sus 5 últimas muestras del 3 de octubre. Desde el 1 de octubre la respuesta es `partially-retained`; desde la más antigua conservada es `retained`, porque el hueco posterior es ausencia de reportes y no hubo eliminación.
- **Memoria:** solo se descarta la muestra más antigua, y con el historial lleno se rechaza (422) una muestra anterior a todo lo conservado.
- **Supuestos:** el reloj de la API no retrocede (ni difiere entre instancias). Con `STORAGE=memory`, la garantía abarca solo lo recibido desde el último inicio: tras un reinicio, si llega tarde un reporte desordenado anterior al reinicio, pasa a ser la muestra más antigua y el tramo perdido con el reinicio no se puede detectar.
- Lo demuestran `test/pg/history-availability.pg-spec.ts` (purga real, incluido el ejemplo de octubre y una secuencia pseudoaleatoria de inserciones y purgas) y `src/storage/in-memory-telemetry-store.spec.ts`. Con `STORAGE=memory` el historial cubre como máximo `REPORT_HISTORY_LIMIT` muestras por dispositivo (unas 24 h a 30 s) y se pierde al reiniciar; con PostgreSQL, `REPORT_RETENTION_DAYS` (30 días). Ver [Disponibilidad del historial](#disponibilidad-del-historial-memoria-frente-a-postgresql).

### `GET /api/v1/servers/{daemonId}/completeness`: completitud del monitoreo (EA3-A4)

Compara, en un período, las muestras que **llegaron** con las que **se esperaban** según el intervalo que el Daemon declaró en cada reporte. Mismo acceso de lectura que `GET /api/v1/servers`. Solo lee: no crea dispositivos, no abre ni resuelve alertas y **no usa las alertas** para calcular.

| Parámetro | Valores admitidos | Por defecto |
|---|---|---|
| `daemonId` (ruta) | `^[A-Za-z0-9._-]{1,64}$`; si no existe: `404` | — |
| `from` | ISO 8601 UTC estricto con `Z`; **inclusivo** sobre `resources.timestamp` | `to − 24 h` |
| `to` | Igual; **exclusivo**. Debe ser posterior a `from`; como máximo 31 días después | El instante actual del reloj de la API |

Mismas convenciones que el histórico de EA3-A2: rango semiabierto `[from, to)`, fechas normalizadas a 3 decimales, `from ≥ to` → `400`, parámetro desconocido o repetido → `400`. Además: más de 31 días → `400`, y más de 100 000 muestras en el período → `400` (31 días a 30 s son 89 280).

```bash
curl "http://127.0.0.1:3001/api/v1/servers/followup-local-01-cam-01/completeness?from=2026-11-29T10:00:00Z&to=2026-11-29T10:05:00Z"
```

Respuesta `200` con PostgreSQL (8 de 10 posiciones de 30 s cubiertas, el ejemplo de la orden de trabajo; con `STORAGE=memory`, `limitations` incluye además `history-since-process-start`):

```json
{
  "daemonId": "followup-local-01-cam-01",
  "from": "2026-11-29T10:00:00.000Z",
  "to": "2026-11-29T10:05:00.000Z",
  "evaluated": { "from": "2026-11-29T10:00:00.000Z", "to": "2026-11-29T10:05:00.000Z" },
  "evaluation": "full",
  "availableSamples": 8,
  "expectedSamples": 10,
  "coveredSamples": 8,
  "additionalSamples": 0,
  "missingSamples": 2,
  "completenessPct": 80,
  "declaredIntervalsMs": [30000],
  "estimated": false,
  "limitations": [],
  "gaps": [
    { "from": "2026-11-29T10:02:30.000Z", "to": "2026-11-29T10:03:30.000Z", "durationMs": 60000, "missingSamples": 1, "intervalMs": 30000, "endedByReport": true, "intervalChanged": false },
    { "from": "2026-11-29T10:01:00.000Z", "to": "2026-11-29T10:02:00.000Z", "durationMs": 60000, "missingSamples": 1, "intervalMs": 30000, "endedByReport": true, "intervalChanged": false }
  ],
  "gapCount": 2,
  "gapsTruncated": false,
  "availability": {
    "firstSeenAt": "2026-11-29T09:59:30.500Z",
    "oldestAvailableAt": "2026-11-29T09:59:30.000Z",
    "newestAvailableAt": "2026-11-29T10:04:30.000Z",
    "rangeRetention": "retained"
  }
}
```

**Qué es medición y qué es inferencia.** `availableSamples` se mide: son las muestras conservadas en `[from, to)`. `expectedSamples` y `missingSamples` se **infieren** del intervalo declarado: la API no conoce un calendario de envíos (el Daemon programa la muestra siguiente al terminar la anterior y no registra su fase).

**Cómo se calcula.** Se recorren las muestras en orden. Entre dos muestras consecutivas A y B, con `g = B − A` e `I` el intervalo declarado por A:
- `r = round(g / I)` es la cantidad de intervalos transcurridos (tolerancia de **medio intervalo**: el retraso habitual no cuenta como pérdida);
- `r = 0`: B llegó antes de medio intervalo; es una **muestra adicional** (`additionalSamples`) y no cubre ninguna posición, así que nunca infla el porcentaje;
- `r ≥ 1`: B **cubre** una posición (`coveredSamples`) y faltan `r − 1`;
- después de la última muestra, faltan las posiciones que ya debieron llegar con medio intervalo de margen.

`expectedSamples = coveredSamples + missingSamples` y `completenessPct = coveredSamples / expectedSamples × 100`, con 2 decimales (el redondeo de EA3-A2). El porcentaje queda entre 0 y 100 por construcción, sin recortarlo; los faltantes nunca son negativos. Sin posiciones esperadas, `completenessPct` es `null`.

**Ventana evaluada (`evaluated`) y retención.**
- Si hay una muestra conservada **anterior** a `from`, se evalúa todo el rango (`evaluation: "full"`): por la invariante de `rangeRetention` (EA3-A2), nada del rango fue descartado, y un silencio ahí sí es pérdida.
- Si no la hay, la evaluación empieza en la **primera muestra del rango** (`partial`, limitación `history-starts-within-range`): antes de ella no se puede distinguir entre muestras purgadas, un dispositivo que aún no reportaba o una desconexión, y **nada de eso se cuenta como faltante**.
- Sin muestras antes ni dentro del rango: `evaluation: "indeterminate"`, `evaluated: null` y los conteos inferidos en `null` (nunca 0 %). Es el caso de un rango `not-retained`.
- `to` posterior al reloj de la API: se evalúa hasta el instante actual (`partial`, `range-extends-into-future`). Una muestra adelantada (el Daemon puede ir hasta 5 min por delante) extiende ese fin hasta justo después de ella.
- `availability` es el mismo objeto del histórico, sin cambios de semántica.

**Cambios de intervalo.** Cada reporte guarda su `intervalMs`, y la API usa el de cada tramo. Si el intervalo cambia dentro de un período sin reportes, no se sabe en qué momento cambió: se usa **el mayor** de los dos (cota inferior de faltantes) y se informa `estimated: true`, `intervalChanged: true` en ese período y la limitación `interval-changed`.

**Períodos sin reportes (`gaps`).** Cada tramo con al menos una muestra faltante, recortado a la ventana evaluada, del más reciente al más antiguo: desde la última muestra antes del silencio hasta la que lo cerró (`endedByReport: true`) o hasta el fin de la ventana si sigue abierto. Se devuelven como máximo 100; `gapCount` da el total y `gapsTruncated` indica si hay más. Un período sin reportes **no es una desconexión confirmada**: puede ser una pausa del equipo, un reinicio o un rechazo.

| Limitación | Significado |
|---|---|
| `history-starts-within-range` | Sin muestras conservadas antes de `from`: la evaluación empieza en la primera del rango |
| `no-history-for-range` | Sin muestras antes ni dentro del rango: no se puede evaluar |
| `range-extends-into-future` | `to` es posterior al reloj de la API |
| `interval-changed` | Algún período tiene faltantes estimados por un cambio de intervalo |
| `no-expected-samples` | La ventana es más corta que medio intervalo: no se esperaba ninguna muestra |
| `history-since-process-start` | `STORAGE=memory`: lo anterior al último inicio de la API no se conoce (no cambia el cálculo) |

**Límites conocidos.** Una pérdida larga puede contarse con ±1 muestra, porque el período real del Daemon es algo mayor que `intervalMs` (la recolección se suma) y la API no conoce la fase. Con los mismos datos disponibles, memoria y PostgreSQL dan el mismo resultado (salvo `history-since-process-start`); no conservan el mismo historial (ver [Disponibilidad del historial](#disponibilidad-del-historial-memoria-frente-a-postgresql)). Los detalles de la metodología y su validación están en [docs/ea3-a4-cierre.md](docs/ea3-a4-cierre.md).

| Código | Cuándo |
|---|---|
| `200` | Consulta válida, también con resultado `partial` o `indeterminate` |
| `400` | `daemonId`, fecha o rango inválido, más de 31 días o de 100 000 muestras, parámetro desconocido o repetido |
| `401` | Solo con `DASHBOARD_API_KEY` configurada, antes de validar |
| `404` | El dispositivo no existe (nunca envió un reporte aceptado) |
| `503` | El almacenamiento no está disponible |
| `500` | Fallo inesperado; no expone detalles |

### `GET /api/v1/health`: salud operativa (EA3-A5)

**Siempre público**, también con `DASHBOARD_API_KEY` configurada, y sin parámetros (los que se envíen se ignoran). Pensado para el monitoreo local: comprueba que la API responde y que su almacenamiento contesta una consulta trivial (`SELECT 1` con PostgreSQL; la memoria siempre está disponible). No informa versiones, configuración, datos ni credenciales.

```bash
curl http://127.0.0.1:3001/api/v1/health
```

| Código | Cuerpo |
|---|---|
| `200` | `{ "status": "ok" }` |
| `503` | El contrato de siempre: `{ "statusCode": 503, "error": "Service Unavailable", "message": ["El almacenamiento no está disponible temporalmente…"] }`. Con PostgreSQL caído tarda como máximo los tiempos de espera del pool (5 s de conexión) |
| `500` | Fallo inesperado, sin detalles |

## Reglas de funcionamiento

### Conectividad `online` / `offline`

- `online` si `now − lastContactAt ≤ intervalMs × 3`; `offline` en caso contrario. En el umbral exacto todavía es `online`.
- `now` y `lastContactAt` provienen **solo del reloj de la API**. `sentAt` y `resources.timestamp`, que dependen del reloj del Daemon, no intervienen.
- `lastContactAt` es el mayor `receivedAt` registrado y **nunca retrocede**: si dos solicitudes simultáneas se procesan en orden inverso, o el reloj de la API se corrige hacia atrás, la comunicación más antigua se guarda igual pero no reemplaza `lastContactAt` ni `intervalMs`.
- El estado de `GET /servers` se calcula en cada consulta y no se almacena. `offlineAt` indica cuándo cae (o cayó) el servidor si no vuelve a comunicarse. La misma regla, aplicada por el barrido periódico, genera las alertas `offline` (ver más abajo).
- **El estado representa la conectividad de los reportes, no la salud física del hardware.** Un servidor `online` puede tener el disco lleno; uno `offline` puede estar encendido sin red o con el Daemon detenido.

### Duplicados, conflictos y reportes desordenados

- Una muestra se identifica por `daemonId` + `resources.timestamp`. Las fechas se normalizan a 3 decimales, así que `…:24Z` y `…:24.000Z` son la misma muestra.
- **Duplicado** (misma muestra, mismas métricas): `200`. No se guarda de nuevo, pero renueva `lastContactAt` e `intervalMs`, porque un reenvío demuestra conectividad. `sentAt` puede variar.
- **Conflicto** (misma muestra, métricas distintas): `409`, sin cambios.
- **Desordenado** (muestra más antigua que la última): se guarda en su posición cronológica y renueva `lastContactAt`, pero no reemplaza la última medición (`latest: false`).
- **Ningún reporte rechazado** (400, 401, 409, 422, 503) modifica el estado.

### Reglas temporales (`422`)

Se comparan con el reloj de la API al recibir el reporte:

- `resources.timestamp` no puede ser posterior a `sentAt`.
- Ninguna de las dos fechas puede estar más de **5 minutos en el futuro**.
- `resources.timestamp` no puede tener más de **24 horas** de antigüedad.

Un reloj del Daemon atrasado (menos de 24 h) se acepta; se guarda el desfase en `clockSkewMs` y se registra un aviso si supera 5 minutos.

### Alertas: anomalías y conectividad

**Anomalías de rendimiento (B2, B3).** Tras guardar un reporte **nuevo que es la muestra más reciente** del dispositivo, la API lee sus últimas muestras guardadas y aplica, a cada métrica por separado:
- **Abrir** (`cpu_high`, `memory_high`, `disk_high`; severidad `warning`): las 5 muestras más recientes (`ALERT_OPEN_AFTER_SAMPLES`) están en el umbral o por encima (`≥` 85 % CPU y RAM, `≥` 90 % disco).
- **Resolver**: las 3 más recientes (`ALERT_RESOLVE_AFTER_SAMPLES`) están por debajo del umbral.
- En otro caso se mantiene el estado. Los duplicados y los reportes desordenados no se evalúan, y la falta de muestras nunca resuelve una anomalía.
- `detectedAt` y `resolvedAt` son la recepción (reloj de la API) de la muestra que completó cada racha; `observedValue` y `threshold`, el valor que la abrió y el umbral aplicado.

**Conectividad (B3).** Un barrido periódico (`ALERT_SWEEP_INTERVAL_MS`, 15 s; también al iniciar la API) aplica la regla de 3 intervalos aunque no lleguen reportes:
- abre una alerta `offline` (severidad `critical`) con `detectedAt = offlineAt`;
- la resuelve con el primer contacto **posterior** a la detección (`resolvedAt`). Un reloj que retrocede no la resuelve;
- conectividad y rendimiento son independientes: un dispositivo offline conserva su anomalía de CPU si la tenía.

**Garantías.** Nunca hay dos alertas activas del mismo tipo para un dispositivo (índice único parcial en PostgreSQL), y una resolución nunca se aplica dos veces. Las resueltas quedan en el historial. Si una evaluación falla (por ejemplo, PostgreSQL cae justo después de guardar el reporte), el reporte se acepta igual y **el barrido la recupera** sin esperar otro reporte, también después de un reinicio. Con varias instancias de la API, un bloqueo consultivo hace que solo una barra a la vez.

**Quién resuelve una alerta offline.** Solo un reporte **nuevo que es la muestra más reciente** dispara la evaluación en el propio `POST` y resuelve la alerta en ese momento. Un **duplicado** (`200`) o un reporte **desordenado** (`201` con `latest: false`) también renuevan `lastContactAt`, así que `GET /servers` ya muestra el dispositivo `online`, pero la alerta sigue activa hasta el **barrido siguiente**, que la resuelve con `resolvedAt = lastContactAt`. Lo comprueba `test/connectivity.e2e-spec.ts`.

**Estado `offline` frente a alerta `offline`.** `GET /servers` calcula el estado en cada consulta y lo muestra `offline` desde el instante siguiente a `offlineAt`. La alerta la abre el barrido, hasta un intervalo de barrido después, con `detectedAt = offlineAt`. Una ausencia más corta que ese intervalo puede verse `offline` en `GET /servers` sin llegar a abrir una alerta.

**Barrido con información anterior a un reporte (R-B3).** El barrido lee la lista de servidores una vez y luego evalúa cada uno. Si un reporte llega entre esa lectura y la evaluación de su servidor, el barrido puede trabajar con un `lastContactAt` anterior y abrir una alerta `offline` transitoria que el `POST` ya no resolverá. La resuelve la evaluación posterior con el estado actualizado: normalmente el barrido siguiente o el próximo reporte del dispositivo. No hay un tiempo máximo garantizado si el proceso se pausa, el almacenamiento falla o se producen otras interrupciones.

#### Desconexiones generales: pausas del equipo y reinicios de la API

La regla de conectividad solo conoce el **último contacto recibido** por cada dispositivo. Cuando toda la comunicación se interrumpe a la vez durante más de 3 intervalos del Daemon (90 s con el intervalo habitual de 30 s), **todos los dispositivos aparecen `offline` simultáneamente** y el barrido abre una alerta `offline` por cada uno. Ocurre, por ejemplo:
- si el equipo entra en suspensión o en la espera moderna de Windows, que detiene a la vez el Daemon, la API y el barrido;
- si se interrumpe la red entre el Daemon y la API, o el Daemon se detiene;
- si la API estuvo detenida más de 3 intervalos (B5-D2): el barrido de arranque abre las alertas.

La API **no puede distinguir automáticamente** esas causas de un fallo real de cada dispositivo: es la regla implementada funcionando con la información que tiene. Las alertas se resuelven solas con las condiciones habituales (el siguiente reporte de cada dispositivo, o el barrido siguiente si ese contacto fue un duplicado o un reporte desordenado), y `detectedAt` se mantiene en `lastContactAt + 3 × intervalMs`. No hay períodos de gracia ni supresión de alertas masivas (decisión DEC-06 de EA3). Lo comprueba `test/connectivity.e2e-spec.ts` con reloj controlado.

### Almacenamiento en memoria: límites y reinicio

- Cada servidor conserva hasta `REPORT_HISTORY_LIMIT` reportes, ordenados por muestra (máximo configurable: 10 000, unos 3,5 días a 30 s; un período de 31 días solo es posible con PostgreSQL). Al superarlo se descarta el más antiguo. Una muestra más antigua que todo el historial lleno recibe `422`.
- Se admiten hasta `MAX_SERVERS` servidores distintos.
- **Al reiniciar la API se pierde todo**, también las alertas. Cada servidor reaparece con su siguiente reporte (como máximo un intervalo después), con el historial vacío. Se conservan hasta 1000 alertas resueltas por servidor.
- Consumo medido: unos 330–400 bytes de heap por reporte, es decir, unos 1,1 MB por servidor con el historial lleno y unos 90 MB de heap con 100 servidores llenos. La medición está en [docs/a1-cierre.md](docs/a1-cierre.md#3-medición-de-memoria).

### Disponibilidad del historial: memoria frente a PostgreSQL

Los dos almacenamientos cumplen los mismos contratos, pero **no conservan la misma cantidad de historial**:

| Información | `STORAGE=memory` | `STORAGE=postgres` |
|---|---|---|
| Reportes | Hasta `REPORT_HISTORY_LIMIT` (2880) **por dispositivo, por cantidad**: al superarlo se descarta el más antiguo | Retención **por tiempo**: `REPORT_RETENTION_DAYS` (30 días), con purga horaria y siempre las 5 últimas muestras de cada dispositivo |
| Alertas resueltas | Hasta 1000 por dispositivo | Sin purga |
| Alertas activas | Todas (como máximo una por tipo y dispositivo) | Todas |
| Tras un reinicio de la API | Se pierde todo | Se conserva |

- 2880 reportes equivalen a unas 24 h **solo** si el dispositivo reporta sin interrupciones cada 30 s. Con otro intervalo, o con huecos, cubren otro período: el límite de la memoria no es una retención temporal.
- PostgreSQL tampoco garantiza 30 días completos: el historial empieza en el primer reporte del dispositivo, no contiene las muestras que no llegaron (desconexiones, pausas, rechazos) y la purga corre cada hora.
- Por eso, la **ausencia de muestras** en un período (el dispositivo no reportó) no es lo mismo que la **ausencia de historial** (el período quedó fuera de lo conservado). Desde EA3-A2, el histórico y las estadísticas lo informan en `availability.rangeRetention` (ver [el endpoint de histórico](#get-apiv1serversdaemonidreports-histórico-de-un-dispositivo-ea3-a2)). Las convenciones de partida están en [docs/ea3-a1-cierre.md](docs/ea3-a1-cierre.md#4-convenciones-de-consulta-para-ea3-a2-y-posteriores).

## Seguridad: alcance y limitaciones

| Medida implementada | Limitación conocida |
|---|---|
| `POST` exige `DAEMON_API_KEY` (Bearer, comparación en tiempo constante, solo hash en memoria) | Una sola clave para todos los Daemons: no hay identidad por Daemon ni revocación individual |
| Lectura opcional con `DASHBOARD_API_KEY` (mismo mecanismo); ninguna clave concede los permisos de la otra | Sin `DASHBOARD_API_KEY`, `GET /servers` y `GET /alerts` son públicos (demo local). `/api/docs` es siempre público |
| Las claves nunca se registran ni se devuelven ni aparecen en OpenAPI; la configuración las oculta al serializarse | Las claves viajan en claro si la API se expone sin TLS |
| Escucha en `127.0.0.1` por defecto | `GET /api/v1/health` es siempre público (solo informa `ok` o 503) |
| CORS con lista explícita de orígenes, sin `*` ni credenciales, **solo `GET`** y sin el encabezado `Authorization` | CORS **no es autenticación**: solo limita qué páginas de navegador pueden leer las respuestas |
| Errores sin detalles internos (tampoco ante un JSON malformado); sin `X-Powered-By`; cuerpo limitado de forma explícita a 100 KB; límites de procesamiento en las consultas (2880 reportes por página, 1000 intervalos, 31 días y 100 000 muestras en la completitud, 500 alertas por página) | Sin límite de intentos ni de solicitudes (rate limiting) y sin encabezados de seguridad adicionales. Con PostgreSQL, cada `POST` cuesta una transacción. Sin `DASHBOARD_API_KEY`, cualquiera en la red local podría pedir completitudes de 31 días (unos 0,2–0,5 s cada una con PostgreSQL) |
| PostgreSQL: tres roles sin privilegios de administración; la API (`followup_app`) solo manipula datos, no puede crear ni alterar tablas ni modificar la versión del esquema; contraseñas SCRAM-SHA-256 | Las contraseñas están en claro en `.env` (solo en la máquina; no se versiona) |
| La contraseña de PostgreSQL nunca aparece en logs, errores ni respuestas (`DatabasePassword`); consultas siempre parametrizadas | TLS hacia la base solo con `verify-full`; no se probó contra un servidor con TLS |

La API **no está preparada para un despliegue real** sin TLS, claves por Daemon y límites de solicitudes.

**Restricción del modelo (EA3-A5):** la API guarda todas las fechas con milisegundos. PostgreSQL admite microsegundos, pero solo los tendría una fila insertada fuera de la API, algo que no está soportado: el driver las devuelve truncadas a milisegundos, y los cursores y los bordes de rango podrían omitir o repetir esas filas.

### Lectura protegida (`DASHBOARD_API_KEY`)

| Endpoint | Sin `DASHBOARD_API_KEY` | Con `DASHBOARD_API_KEY` |
|---|---|---|
| `POST /api/v1/reports` | `DAEMON_API_KEY` | `DAEMON_API_KEY` (la clave de lectura recibe `401`) |
| `GET /api/v1/servers` | Público | `DASHBOARD_API_KEY` (la del Daemon recibe `401`) |
| `GET /api/v1/alerts` | Público | `DASHBOARD_API_KEY` (la del Daemon recibe `401`) |
| `/api/docs`, `/api/docs-json` | Público | Público; el documento declara la seguridad de lectura y el `401` |

> **La clave de lectura es solo para el servidor del dashboard (Next.js): rutas de API, Server Components o Server Actions.** Nunca debe usarse en componentes cliente (`"use client"`) ni en variables `NEXT_PUBLIC_*`, que Next.js incrusta en el código que descarga el navegador. Por eso CORS no admite el encabezado `Authorization`: un navegador no puede enviar la clave a la API.

El dashboard actual consulta `GET /api/v1/servers` desde el navegador. Funciona sin cambios mientras `DASHBOARD_API_KEY` no esté configurada; para activarla, el dashboard debe consultar la API desde su servidor.

## Pruebas

| Tipo | Ubicación | Qué cubre |
|---|---|---|
| Unitarias (Jest) | `src/**/*.spec.ts` | Configuración (incluidas `ALERT_*` y `DASHBOARD_API_KEY`), validación de DTO, fechas y filtros, reglas temporales, motor de anomalías y de conectividad, `AlertsService` (apertura, resolución, recuperación, concurrencia), almacenamiento, regla de estado, claves y guards, sin red y con reloj falso; desde EA3-A5, las reglas de reporte guardable en ambos almacenamientos y la guarda de compatibilidad de `dist/` con las demostraciones del Daemon (`build-compat.spec.ts`) |
| Integración e2e (Jest + Supertest) | `test/**/*.e2e-spec.ts` | Aplicación completa por HTTP: códigos y cuerpos, autenticación de escritura y de lectura, CORS, OpenAPI contra respuestas reales (con y sin clave de lectura), alertas con los 10 dispositivos del Daemon y transiciones de estado con `FakeClock`; desde EA3-A1, el límite del cuerpo y el JSON malformado (`json-body.e2e-spec.ts`) y las desconexiones generales con su recuperación, también por duplicados y reportes desordenados (`connectivity.e2e-spec.ts`); desde EA3-A4, la completitud (`completeness.e2e-spec.ts`) y el solapamiento de alertas (`alerts-overlap.e2e-spec.ts`); desde EA3-A5, la salud operativa (`health.e2e-spec.ts`) |
| PostgreSQL (Jest) | `test/pg/**/*.pg-spec.ts` | Las suites de contrato de `TelemetryStore` y `AlertStore` contra PostgreSQL, precisión de los datos, restricciones de `alerts`, concurrencia y varias instancias, migraciones (atomicidad, concurrencia, checksum, 002), purga (límites, últimas muestras, alertas intactas, idempotencia, fallos), verificación del esquema, caída y recuperación de la base (con un proxy TCP de prueba), alertas y `GET /api/v1/alerts` por HTTP; desde EA3-A4, la completitud y el solapamiento con equivalencia memoria/PostgreSQL, retención real y plan de ejecución (`completeness.pg-spec.ts`); desde EA3-A5, `GET /api/v1/health` con la base caída y recuperada (`api-postgres.pg-spec.ts`) |
| Persistencia | `scripts/persistence-check.mjs` | API compilada con `STORAGE=postgres`: datos que sobreviven a un reinicio abrupto |
| Demostración | `scripts/demo.mjs` | API compilada como proceso real, reloj real y datos simulados (ver más abajo) |

Las pruebas que dependen del tiempo usan `FakeClock` (`test/support/fake-clock.ts`), nunca esperas reales. Las pruebas usan una clave ficticia, exclusiva para ellas (`test/support/test-config.ts`).

`npm test` y `npm run test:e2e` no necesitan PostgreSQL. `npm run test:pg` usa solo la base `TEST_PGDATABASE`, que debe terminar en `_test`. Cada archivo crea un esquema temporal `t_<aleatorio>`, le aplica las migraciones reales y lo elimina al terminar. Si faltan las variables `TEST_PG*`, la suite **falla** (no se omite).

## Demostración reproducible

```bash
npm run build
npm run demo
```

La demostración levanta `dist/main.js` en `127.0.0.1:3101` (variable `DEMO_PORT`) con una clave aleatoria que nunca se imprime y comprueba, con el reloj real y datos simulados:

1. Lista inicial vacía.
2. Reporte válido con Bearer (201).
3. Servidor online y sus métricas.
4. Duplicado (200).
5. Conflicto (409).
6. Datos inválidos (400) y fechas futuras (422).
7. Transición online → offline → online, con `intervalMs` = 2 s.
8. Swagger.
9. 401 sin clave o con clave incorrecta.
10. CORS permitido y rechazado.
11. Escucha solo local.
12. Ausencia de la clave en los logs.

Termina con código 0 si todo pasa. No depende del Daemon.

### Con PostgreSQL y un Daemon: `npm run demo:postgres`

```bash
npm run build
npm run demo:postgres
```

Levanta la API compilada con `STORAGE=postgres` sobre la **base de pruebas** (`TEST_PGDATABASE`), con las credenciales de la API (`followup_app`). Simula **un Daemon** que envía un `ServerReport` v1 cada 2 s (no usa el Daemon real, para no depender de él) y comprueba:
1. Registro automático y estado online, con la última medición.
2. Reinicio de la API sin pérdida de datos.
3. Reenvío idempotente (200).
4. Daemon detenido: offline tras 3 intervalos.
5. Daemon de vuelta: online.

Al terminar borra solo las filas de su Daemon (sus alertas, reportes y servidor) y verifica que ni la clave ni la contraseña aparezcan en los logs. Puerto 3106 (variable `DEMO_PORT`).

## Etapas B1–B5: anomalías, alertas y lectura protegida

- **B1:** auditoría técnica y diseño (motor puro, tabla `alerts`, barrido, endpoint y opciones de seguridad).
- **B2:** motor de detección puro y determinista ([src/alerts/anomaly-rules.ts](src/alerts/anomaly-rules.ts), [src/alerts/connectivity-rules.ts](src/alerts/connectivity-rules.ts)) y configuración `ALERT_*`.
- **B3:** migración [db/migrations/002.do.alertas.sql](db/migrations/002.do.alertas.sql); `AlertStore` en memoria y PostgreSQL con su suite de contrato ([test/support/alert-store-contract.ts](test/support/alert-store-contract.ts)); pool compartido; integración con la recepción de reportes; `ConnectivitySweep`; purga que conserva las últimas N muestras; validación cruzada de `REPORT_HISTORY_LIMIT`.
- **B4:** `GET /api/v1/alerts` con filtros; `DASHBOARD_API_KEY` opcional para la lectura; CORS solo `GET`; OpenAPI que declara la seguridad de lectura cuando está configurada.
- **B5:** `db:check` ampliado (esquema, `alerts` y permisos), respaldo verificado, migración de la base real `followup` a la versión 2 y validación de punta a punta con el Daemon real (10 dispositivos; escenarios de CPU, RAM y desconexión). Detalle y evidencias en [docs/b-cierre.md](docs/b-cierre.md).

Para usar esta versión con otra base existente hay que aplicar la migración 002 (`npm run db:migrate`) antes de iniciar la API. Si la API está detenida más de 3 intervalos del Daemon, al iniciar abre alertas `offline` que se resuelven solas con el siguiente reporte de cada dispositivo.

## Etapa A2: persistencia en PostgreSQL

`PostgresTelemetryStore` es la segunda implementación de `TelemetryStore`; `storage.module.ts` elige la implementación según `STORAGE` y los contratos HTTP no cambian. El cierre, la auditoría y los riesgos residuales están en [docs/a2-cierre.md](docs/a2-cierre.md).
- **A2.0:** diseño aprobado: driver `pg` sin ORM, migraciones SQL con Postgrator, retención de 30 días y `STORAGE=memory` durante la transición.
- **A2.1:** suite de contrato reutilizable ([test/support/telemetry-store-contract.ts](test/support/telemetry-store-contract.ts)), que deberán pasar todas las implementaciones, y regla de que `lastContactAt` nunca retrocede.
- **A2.2:** dependencias (`pg`, `postgrator`), configuración `STORAGE`/`PG*` y `npm run db:check`.
- **A2.3:** roles y bases ([db/setup/](db/setup/)), esquema inicial ([db/migrations/](db/migrations/)) y `npm run db:migrate`.
- **A2.4:** `PostgresTelemetryStore` ([src/storage/postgres-telemetry-store.ts](src/storage/postgres-telemetry-store.ts)) con `STORAGE=postgres`.
- **A2.5:** errores y recuperación: `503` controlado y reintentos al iniciar.
- **A2.6:** retención de 30 días con purga horaria que conserva la última muestra de cada servidor.
- **A2.7 y A2.8:** validación integral, auditoría, `npm run demo:postgres`, `STORAGE=postgres` como valor predeterminado (D11) y cierre.

Postgrator 8.0.0 depende de `glob` 11, que npm declara obsoleto; `package.json` lo fuerza a `glob` 13.0.6 mediante `overrides`. Es compatible con el uso que hace Postgrator (`glob(patrón)` sin opciones), pero se debe volver a comprobar al cambiar cualquiera de las dos versiones.

## Licencia

Proyecto académico privado (`UNLICENSED`).
