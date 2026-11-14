# FollowUP — API central (`followup-api`)

API central de FollowUP, desarrollada con NestJS y TypeScript. Recibe, valida y almacena la telemetría que envían los Daemons instalados en los servidores de cada tienda, y expone el estado de esos servidores al futuro dashboard.

Proyecto académico (Clínica Tecnológica, IPSS). Su objetivo es un entorno controlado y simulado, simple de explicar y de comprobar, que pueda extenderse por etapas.

## Estado actual: Etapas A1 y A2 completadas

| Implementado (A1 y A2) | Fuera de alcance (no implementado) |
|---|---|
| `POST /api/v1/reports`, protegido con una clave compartida (Bearer) | Envío real de reportes desde el Daemon (su Etapa 2) |
| `GET /api/v1/servers` con estado `online`/`offline` calculado al consultar | Dashboard (`followup-dashboard`) |
| Contrato `ServerReport` v1 con validación estricta | Endpoint de historial para gráficos |
| `TelemetryStore` con dos implementaciones: memoria y **PostgreSQL** (A2) | WebSockets, Docker, alertas, cámaras e imágenes |
| Migraciones SQL versionadas, roles con privilegios mínimos, retención de 30 días con purga horaria | TLS, claves por Daemon, autenticación del dashboard, límite de solicitudes |
| `503` controlado y recuperación automática si PostgreSQL cae | |
| Swagger UI y documento OpenAPI; CORS configurable, escucha local por defecto, configuración validada | |

El cierre de A1 está en [docs/a1-cierre.md](docs/a1-cierre.md) y el de A2 en [docs/a2-cierre.md](docs/a2-cierre.md).

## Arquitectura

```text
followup-daemon  ──POST /api/v1/reports (Bearer)──▶  followup-api  ◀──GET /api/v1/servers──  followup-dashboard
 (Node.js, agente)                                     (NestJS)                                  (Next.js, futuro)
                                                          │
                                                   TelemetryStore (STORAGE)
                                     InMemoryTelemetryStore · PostgresTelemetryStore ──▶ PostgreSQL 18
```

Los tres componentes son independientes y se comunican solo mediante contratos de API.

| Módulo | Responsabilidad |
|---|---|
| `config/` | Lee y valida las variables de entorno al iniciar (`loadAppConfig`, y `loadPostgresConfig` para las `PG*`) y las expone con el token `APP_CONFIG`. `DatabasePassword` oculta la contraseña de PostgreSQL |
| `common/` | Reloj inyectable (`CLOCK`), `ApiValidationPipe` (mensajes en español), documento OpenAPI y esquemas de error |
| `auth/` | `DaemonApiKey` (guarda solo el hash de la clave) y `DaemonApiKeyGuard` (exige `Authorization: Bearer`) |
| `reports/` | DTO del contrato, reglas temporales y recepción de reportes (`ReportsService`, `ReportsController`) |
| `servers/` | Regla de conectividad (`computeServerStatus`) y listado de servidores (`ServersService`, `ServersController`) |
| `storage/` | Interfaz `TelemetryStore`, sus implementaciones `InMemoryTelemetryStore` y `PostgresTelemetryStore` (con la purga), la clasificación de errores de PostgreSQL y la selección según `STORAGE` |

`app.setup.ts` (`configureApp`) concentra el prefijo, el versionado, la validación, CORS y Swagger, y lo usan tanto `main.ts` como las pruebas e2e.

## Requisitos

- Node.js 26 o superior (probado con 26.13.0) y npm 11 o superior.
- Para `STORAGE=postgres`: PostgreSQL 14 o superior (probado con 18.6 en Windows). No se necesita Docker.
- No hay que instalar nada de forma global.
- El proyecto no depende de su ubicación. No lo ejecute desde una carpeta sincronizada (OneDrive u otras): la sincronización puede bloquear o duplicar archivos de `node_modules` y `dist`.

## Instalación paso a paso

La API usa **PostgreSQL por defecto** (`STORAGE=postgres`). Si falta la configuración de la base, no arranca y explica qué falta, en lugar de guardar en memoria y perder los datos sin avisar.

**Sin base de datos** (desarrollo o prueba rápida; los datos se pierden al reiniciar), indique `STORAGE=memory`:

```bash
npm install
npm run build
npm run demo        # comprueba la instalación de punta a punta (ya usa STORAGE=memory)
```

```powershell
$env:STORAGE = "memory"; $env:DAEMON_API_KEY = "<clave generada>"; npm run start:dev   # PowerShell
```

`npm test` y `npm run test:e2e` tampoco necesitan una base: usan `STORAGE=memory`.

**Con PostgreSQL** (configuración predeterminada, para conservar los datos):

1. Instale PostgreSQL y compruebe que responde, por ejemplo con `pg_isready -h localhost -p 5432`.
2. Ejecute **una vez**, como superusuario, la preparación de roles y bases (ver [Preparar PostgreSQL y aplicar las migraciones](#preparar-postgresql-y-aplicar-las-migraciones)). Pedirá las contraseñas de los tres roles.
3. Copie `.env.example` a `.env` (no se versiona) y complete `DAEMON_API_KEY`, `STORAGE=postgres`, las variables `PG*` (con `followup_app`), `MIGRATION_PG*` (con `followup_migrator`) y, para las pruebas, `TEST_PG*` (con `followup_tester`).
4. Compile, verifique la conexión y aplique las migraciones:

   ```bash
   npm install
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
| `PORT` | Entero de 1 a 65535 | `3001` (el 3000 queda para el dashboard) |
| `HOST` | Dirección IPv4 o IPv6 | `127.0.0.1` (solo esta máquina) |
| `CORS_ORIGINS` | Orígenes `http(s)` normalizados, separados por coma; sin `*` | `http://localhost:3000` |
| `STORAGE` | `postgres` o `memory` (en minúsculas) | `postgres` (exige las variables `PG*`) |
| `MAX_SERVERS` | Entero de 1 a 10000 | `100` |
| `REPORT_HISTORY_LIMIT` | Entero de 1 a 10000. Solo con `memory` | `2880` (24 h con reportes cada 30 s) |

Una variable definida pero vacía se considera un error. `HOST=0.0.0.0` expone la API a la red, y al iniciar se registra un aviso. Un despliegue en contenedores lo necesitará, junto con TLS.

### Almacenamiento: memoria o PostgreSQL

Con **`STORAGE=postgres`, el valor predeterminado desde el cierre de A2**, los datos se guardan en PostgreSQL y sobreviven a los reinicios. Si `STORAGE` no está definida y faltan las variables `PG*`, la API no arranca e indica que complete esas variables o que use `STORAGE=memory`. `memory` sirve para el desarrollo, las pruebas y la demo sin base de datos.

Con `STORAGE=postgres`, al iniciar la API:
- espera a PostgreSQL hasta 5 intentos (esperas de 1, 2, 4 y 8 s) y, si no responde, termina con código 1;
- verifica que las migraciones estén aplicadas (`npm run db:migrate`) y, si faltan, termina con un mensaje que lo indica.

Mientras funciona, si PostgreSQL deja de responder, `POST /api/v1/reports` y `GET /api/v1/servers` devuelven `503` con un mensaje genérico, sin detalles internos, y la API se recupera sola cuando la base vuelve. El Daemon puede reintentar sin riesgo: un reporte que sí se había guardado resulta en un duplicado (`200`).

**Retención (`REPORT_RETENTION_DAYS`, 30 días por defecto).** Al iniciar y luego cada hora, la API borra las muestras anteriores a `ahora − REPORT_RETENTION_DAYS` (según el reloj de la API):
- Se borra solo lo estrictamente anterior al corte.
- **La última muestra de cada servidor nunca se borra**, aunque esté vencida: un servidor inactivo sigue apareciendo, offline, con su última medición.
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

Abre una sola conexión, consulta dentro de una transacción de solo lectura (no crea ni modifica nada) y comprueba la versión (14 o superior), la codificación `UTF8` de la base y la intercalación `"C"`. Avisa si el usuario es superusuario o si las contraseñas no usan `scram-sha-256`. Termina con código 0 si los requisitos se cumplen. No necesita `DAEMON_API_KEY` ni `STORAGE`.

### Preparar PostgreSQL y aplicar las migraciones

1. **Preparación única** (la ejecuta un superusuario). [db/setup/001-roles-y-bases.sql](db/setup/001-roles-y-bases.sql) crea tres roles sin privilegios de administración y dos bases `UTF8`. Pide las tres contraseñas por teclado (`\password`) y solo envía su hash SCRAM, así que no quedan en ningún archivo:

   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -U postgres -d postgres -f db\setup\001-roles-y-bases.sql
   ```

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

   Todas las migraciones pendientes se aplican en **una sola transacción**, con un bloqueo consultivo. Si una falla, no queda ninguna aplicada, y dos ejecuciones simultáneas se esperan. La versión aplicada se registra en `followup_migrations.schemaversion`, con el md5 de cada archivo; si una migración ya aplicada cambia, el comando se detiene. Reglas para escribir migraciones: solo hacia adelante, sin `BEGIN`/`COMMIT`, sin nombres de esquema ni de roles y sin `DEFAULT now()` (los instantes los calcula la API).

### Generar `DAEMON_API_KEY`

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Guarde la clave solo en el entorno (o en `.env`, que no se versiona) y entréguela al Daemon por un canal seguro. No la escriba en el código, en logs ni en documentos. La API guarda únicamente su hash SHA-256 y la compara en tiempo constante.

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
| `400` | El cuerpo no cumple el contrato |
| `401` | Clave ausente o incorrecta; se evalúa antes que el cuerpo |
| `409` | La misma muestra ya existe con métricas distintas |
| `413` | Cuerpo mayor a 100 KB |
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

### `GET /api/v1/servers`: servidores y su estado

Es público **solo para la demostración local**.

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

## Reglas de funcionamiento

### Conectividad `online` / `offline`

- `online` si `now − lastContactAt ≤ intervalMs × 3`; `offline` en caso contrario. En el umbral exacto todavía es `online`.
- `now` y `lastContactAt` provienen **solo del reloj de la API**. `sentAt` y `resources.timestamp`, que dependen del reloj del Daemon, no intervienen.
- `lastContactAt` es el mayor `receivedAt` registrado y **nunca retrocede**: si dos solicitudes simultáneas se procesan en orden inverso, o el reloj de la API se corrige hacia atrás, la comunicación más antigua se guarda igual pero no reemplaza `lastContactAt` ni `intervalMs`.
- El estado se calcula en cada consulta; no se almacena ni hay tareas en segundo plano. `offlineAt` indica cuándo cae (o cayó) el servidor si no vuelve a comunicarse.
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

### Almacenamiento en memoria: límites y reinicio

- Cada servidor conserva hasta `REPORT_HISTORY_LIMIT` reportes, ordenados por muestra. Al superarlo se descarta el más antiguo. Una muestra más antigua que todo el historial lleno recibe `422`.
- Se admiten hasta `MAX_SERVERS` servidores distintos.
- **Al reiniciar la API se pierde todo.** Cada servidor reaparece con su siguiente reporte (como máximo un intervalo después), con el historial vacío.
- Consumo medido: unos 330–400 bytes de heap por reporte, es decir, unos 1,1 MB por servidor con el historial lleno y unos 90 MB de heap con 100 servidores llenos. La medición está en [docs/a1-cierre.md](docs/a1-cierre.md#3-medición-de-memoria).

## Seguridad: alcance y limitaciones

| Medida implementada | Limitación conocida |
|---|---|
| `POST` exige `DAEMON_API_KEY` (Bearer, comparación en tiempo constante, solo hash en memoria) | Una sola clave para todos los Daemons: no hay identidad por Daemon ni revocación individual |
| La clave nunca se registra ni se devuelve; la configuración la oculta al serializarse | La clave viaja en claro si la API se expone sin TLS |
| Escucha en `127.0.0.1` por defecto | `GET /api/v1/servers` y `/api/docs` son públicos (solo para la demo local) |
| CORS con lista explícita de orígenes, sin `*` ni credenciales | CORS **no es autenticación**: solo limita qué páginas de navegador pueden leer las respuestas |
| Errores sin detalles internos; sin `X-Powered-By`; cuerpo limitado a 100 KB | Sin límite de intentos ni de solicitudes (rate limiting) y sin encabezados de seguridad adicionales. Con PostgreSQL, cada `POST` cuesta una transacción |
| PostgreSQL: tres roles sin privilegios de administración; la API (`followup_app`) solo manipula datos, no puede crear ni alterar tablas ni modificar la versión del esquema; contraseñas SCRAM-SHA-256 | Las contraseñas están en claro en `.env` (solo en la máquina; no se versiona) |
| La contraseña de PostgreSQL nunca aparece en logs, errores ni respuestas (`DatabasePassword`); consultas siempre parametrizadas | TLS hacia la base solo con `verify-full`; no se probó contra un servidor con TLS |

La API **no está preparada para un despliegue real** sin TLS, autenticación del dashboard, claves por Daemon y límites de solicitudes.

## Pruebas

| Tipo | Ubicación | Qué cubre |
|---|---|---|
| Unitarias (Jest) | `src/**/*.spec.ts` | Configuración, validación de DTO y fechas, reglas temporales, almacenamiento, regla de estado, clave y guard, sin red y con reloj falso |
| Integración e2e (Jest + Supertest) | `test/**/*.e2e-spec.ts` | Aplicación completa por HTTP: códigos y cuerpos, autenticación, CORS, OpenAPI contra respuestas reales y transiciones de estado con `FakeClock` |
| PostgreSQL (Jest) | `test/pg/**/*.pg-spec.ts` | La suite de contrato de `TelemetryStore` contra PostgreSQL, precisión de los datos, concurrencia, migraciones (atomicidad, concurrencia, checksum), purga (límites, última muestra, estados online/offline, idempotencia, concurrencia, fallos), verificación del esquema y caída y recuperación de la base (con un proxy TCP de prueba), también por HTTP |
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

Levanta la API compilada con `STORAGE=postgres` sobre la **base de pruebas** (`TEST_PGDATABASE`), con las credenciales de la API (`followup_app`). Simula **un Daemon** que envía un `ServerReport` v1 cada 2 s (el Daemon real todavía no envía reportes: es su Etapa 2) y comprueba:
1. Registro automático y estado online, con la última medición.
2. Reinicio de la API sin pérdida de datos.
3. Reenvío idempotente (200).
4. Daemon detenido: offline tras 3 intervalos.
5. Daemon de vuelta: online.

Al terminar borra solo las filas de su Daemon y verifica que ni la clave ni la contraseña aparezcan en los logs. Puerto 3106 (variable `DEMO_PORT`).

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
