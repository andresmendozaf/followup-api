# FollowUP `followup-api` — Cierre de la Etapa A1

Fecha: 2026-11-01 · Versión: 0.1.0 · Node.js 26.13.0 · Windows 11 x64

Este documento registra la validación final, la demostración, la medición de memoria, la auditoría técnica y la evaluación preliminar para A2 (PostgreSQL). Todas las cifras provienen de ejecuciones reales en la fecha indicada.

## 1. Resumen

| Pregunta | Respuesta breve |
|---|---|
| ¿Defectos críticos? | **Ninguno.** Se corrigieron 4 defectos menores durante A1.5 (sección 5.1) |
| ¿Despliegue real? | **No todavía**: faltan TLS, autenticación de lectura, claves por Daemon y persistencia (sección 7) |
| ¿Preparada para PostgreSQL? | **Sí**, con ajustes menores en la interfaz que se decidirán en A2.0 (sección 6) |
| ¿A1 terminada? | **Sí**, en su alcance aprobado (sección 9) |

## 2. Validación ejecutada

| Comando | Resultado |
|---|---|
| `npm run build` | OK (código 0) |
| `npx tsc --noEmit -p tsconfig.json` (incluye pruebas) | OK (código 0) |
| `npm test` | **253/253** en 10 suites |
| `npm run test:e2e` | **73/73** en 6 suites |
| `npm run lint` (`src/`, `test/` y, desde A1.5, `scripts/`) | OK, sin avisos |
| `prettier --check` (src, test, scripts) | OK |
| `npm audit` | 21 vulnerabilidades (4 bajas, 17 moderadas), todas de desarrollo |
| `npm audit --omit=dev` | **0** |
| `npm run demo` | 26/26 comprobaciones OK (sección 4) |

**Cambios en la suite respecto de A1.4** (252 unitarias y 71 e2e): las 252 unitarias y las 71 e2e se conservan. Se agregaron 1 unitaria (mensajes repetidos) y 2 e2e (`X-Powered-By` y claves `__proto__`/`constructor`).

**Cobertura (`npm run test:cov` y la suite e2e con `--coverage`):**
- La suite unitaria cubre el 100 % de líneas de servicios, reglas, almacenamiento, validación, autenticación y configuración (70,6 % del total).
- La suite e2e cubre el 100 % de controladores, módulos, `configureApp` y DTO de documentación (81,7 % del total).
- Ninguna suite automatizada ejecuta `main.ts` (arranque del proceso) ni la línea de `SystemClock.now()`, porque todas las pruebas usan `FakeClock` a propósito. Ambos se ejercitan en la demostración y en las pruebas manuales de arranque.

Las 21 vulnerabilidades de desarrollo provienen de la cadena de Jest 30 (`glob`, `minimatch`, `test-exclude`, `babel-plugin-istanbul`, `deepmerge`) y de `@nestjs/cli` (vía `minimatch`). No llegan a producción. `npm audit fix --force` aplica cambios incompatibles y no se ejecutó.

## 3. Medición de memoria

### Metodología

- **Script:** `scripts/measure-memory.mjs` (`npm run memory:measure`), sin herramientas adicionales. Se ejecutó 3 veces la parte A y 1 vez la parte B.
- **Parte A, almacenamiento aislado:**
  - `InMemoryTelemetryStore` compilado, en un proceso Node con `--expose-gc`;
  - antes de cada medición se fuerza `gc()` tres veces;
  - se mide con `process.memoryUsage()`;
  - los reportes se construyen como en `ReportsService`: congelados y con cadenas nuevas por muestra.
- **Parte B, API real:**
  - `dist/main.js` como proceso independiente, cargado con `POST /api/v1/reports` autenticados (16 en paralelo);
  - RSS medido desde el sistema operativo (`WorkingSet64`); sin `gc` forzado.
- **Configuración:** `REPORT_HISTORY_LIMIT=2880`, `MAX_SERVERS=100`, muestras separadas por 29 s.

### Parte A: almacenamiento aislado

Mediana de 3 ejecuciones; el heap fue idéntico en las 3 y el RSS varió menos de 5 MB.

| Escenario | Reportes | heapUsed (MB) | RSS (MB) | Δ heap (MB) | Bytes de heap por reporte |
|---|---:|---:|---:|---:|---:|
| Almacenamiento vacío | 0 | 5,1 | 44,6 | 0,0 | — |
| 1 servidor, historial lleno | 2 880 | 6,2 | 51,4 | 1,1 | 397 |
| 10 servidores, historial lleno | 28 800 | 14,3 | 72,9 | 9,2 | 336 |
| 10 servidores + 1 ronda de descartes (2 880 por servidor) | 28 800 | 15,4 | 97,9 | 10,3 | 376 |
| 10 servidores + 2 rondas | 28 800 | 15,5 | 103,6 | 10,3 | 377 |
| 10 servidores + 3 rondas | 28 800 | 15,5 | 121,5 | 10,4 | 378 |
| 100 servidores, historial lleno (máximo configurado) | 288 000 | 95,5 | 200,3 | 90,4 | 329 |

### Parte B: API real por HTTP

| Escenario | Reportes aceptados (acumulado) | RSS (MB) | Duración de la carga (s) |
|---|---:|---:|---:|
| API recién iniciada | 0 | 115,3 | — |
| 1 servidor, historial lleno | 2 880 | 121,8 | 3,1 |
| 10 servidores, historiales llenos | 28 800 | 153,9 | 11,1 |
| 10 servidores + 1 ronda de descartes | 57 600 | 168,4 | 11,3 |

Los 57 600 reportes recibieron 201; al final había 10 servidores, todos `online`. El rendimiento observado fue de unos 2 600 reportes por segundo, con un log por reporte.

### Análisis

- **Costo por reporte:** de 330 a 400 bytes de heap, es decir, alrededor de 1,1 MB por servidor con el historial lleno. Es menos de lo estimado en A1.2 (0,5 KB por reporte, 1,4 MB por servidor).
- **Con 100 servidores llenos:** unos 90 MB de heap del almacenamiento y unos 200 MB de RSS en el proceso aislado.
- **Heap frente a RSS:** el RSS incluye el runtime, el código de Nest y Swagger (la API vacía ya ocupa unos 115 MB, frente a 45 MB de un proceso Node mínimo) y memoria reservada por el asignador que no se devuelve al sistema operativo.
- **Después del límite:** el número de reportes conservados se mantiene en 2 880 por servidor y el **heap queda estable** (15,4 → 15,5 MB en 3 rondas, unas 86 000 inserciones con descarte).
- **El RSS sí crece** (97,9 → 121,5 MB en la parte A). Con el heap estable, eso es compatible con fragmentación o reserva del asignador, y **no constituye evidencia de una fuga**. Confirmarlo requiere una prueba de larga duración, que queda pendiente.

### Limitaciones

- Es una sola máquina, una sola versión de Node y mediciones de corta duración (segundos), no horas.
- La parte B no fuerza `gc`, así que su RSS incluye basura no recolectada y búferes HTTP.
- La parte A omite las reglas temporales del servicio para simular días de operación en segundos.
- Las métricas son aleatorias; los tamaños de las cadenas son los reales (ISO de 24 caracteres, `daemonId` de 10).

## 4. Demostración

Se reproduce con `npm run build && npm run demo`. Usa datos simulados, el reloj real y la API compilada como proceso independiente en `127.0.0.1:3101`, con una clave aleatoria que nunca se imprime. Salida de la ejecución final:

```text
1. Iniciar la API con configuración válida
  OK    API escuchando en http://127.0.0.1:3101
2. Consultar la lista inicial de servidores
  OK    GET /api/v1/servers responde 200
  OK    la lista está vacía
3. Enviar un reporte válido con Bearer
  OK    POST /api/v1/reports responde 201 — {"daemonId":"tienda-demo-01","measuredAt":"2026-11-01T20:08:44.147Z","receivedAt":"2026-11-01T20:08:44.658Z","outcome":"created","latest":true}
  OK    outcome = created
4 y 5. Consultar el servidor registrado y sus métricas
  OK    el servidor aparece online
       CPU 25.4 % | RAM 61.2 % | Disco 40.1 % | muestra 2026-11-01T20:08:44.147Z
  OK    las métricas coinciden con las enviadas
6. Reenviar el mismo reporte (duplicado)
  OK    responde 200 con outcome = duplicate
  OK    conserva la receivedAt original
7. Misma muestra con métricas distintas (conflicto)
  OK    responde 409 — Ya existe un reporte de tienda-demo-01 con resources.timestamp 2026-11-01T20:08:44.147Z y métricas distintas
8. Validaciones de datos incorrectos
  OK    cuerpo inválido: 400
       · daemonId debe tener entre 1 y 64 caracteres: letras sin tilde, dígitos, ".", "_" o "-"
       · intervalMs debe ser un entero entre 1000 y 86400000
       · resources.diskUsagePercent debe estar entre 0 y 100
       · resources.timestamp debe ser una fecha real en formato ISO 8601 UTC (AAAA-MM-DDTHH:mm:ss[.sss]Z)
  OK    fechas 10 min en el futuro: 422 — sentAt está más de 5 minutos en el futuro respecto del reloj de la API
  OK    propiedad desconocida: 400 — tienda no es una propiedad permitida
9. Transición online → offline → online (intervalMs = 2000 ms, umbral 6000 ms)
  OK    antes de esperar: online
       esperando 7500 ms sin reportes...
  OK    sin reportes durante más de 3 intervalos: offline — offlineAt 2026-11-01T20:08:50.662Z
  OK    al volver a reportar: online
  OK    la última medición se actualizó
10. Swagger y restricciones de seguridad
  OK    Swagger UI en /api/docs: 200 HTML
  OK    OpenAPI en /api/docs-json documenta los 2 endpoints — /api/v1/reports, /api/v1/servers
  OK    POST sin clave: 401
  OK    POST con clave incorrecta: 401
  OK    los intentos rechazados no registran servidores
  OK    CORS autoriza al dashboard
  OK    CORS no autoriza otros orígenes
  OK    no es accesible por la IP de red 192.168.1.21 (escucha solo en 127.0.0.1)
  OK    la clave no aparece en ningún log de la API
Resultado: todas las comprobaciones pasaron.
```

También se comprobaron a mano, con `curl` y la API compilada:
- el arranque sin clave, con clave insegura, con `HOST` inválido o con `CORS_ORIGINS=*`: error controlado y código 1, sin mostrar la clave;
- el puerto ocupado y una IP que no pertenece a la máquina: error de una línea y código 1;
- `X-Powered-By`;
- claves `__proto__` y `constructor`;
- `Content-Type: text/plain`.

## 5. Auditoría técnica

Criterio de severidad:

| Nivel | Significado |
|---|---|
| **Crítico** | Rompe el funcionamiento o expone secretos en el alcance actual |
| **Alto** | Impide un despliegue real seguro |
| **Medio** | Afecta la integración, la operación o la seguridad con un esfuerzo moderado de explotación |
| **Bajo** | Defecto o desviación menor, con impacto acotado |
| **Observación** | Sin impacto actual; conviene tenerlo presente |

### 5.1 Defectos confirmados y corregidos en A1.5

| # | Severidad | Hallazgo | Corrección y evidencia |
|---|---|---|---|
| C1 | Medio | El README de la plantilla instruía a desplegar en Mau y a enlazar NestJS Observe (telemetría externa, claves en `.env`), en contra de las reglas del proyecto | README reemplazado |
| C2 | Bajo | Los mensajes de validación se repetían: `intervalMs: "30000"` producía el mismo mensaje 3 veces, porque `IsInt`, `Min` y `Max` comparten texto | `ApiValidationPipe` elimina repetidos; nueva prueba unitaria; demo (paso 8) |
| C3 | Bajo | Un fallo de `listen` (puerto ocupado, IP ajena) terminaba con un rechazo de promesa no controlado y la traza interna de Node | `main.ts` registra un error de una línea y sale con código 1; verificado con `EADDRINUSE` y `EADDRNOTAVAIL` |
| C4 | Bajo | El encabezado `X-Powered-By: Express` anunciaba la tecnología del servidor | Desactivado en `configureApp`; nueva prueba e2e |
| C5 | Observación | `scripts/` no estaba incluido en lint ni en formato | Agregado a `lint` y `format`; corregido el aviso `no-invalid-fetch-options` en `demo.mjs` |

### 5.2 Hallazgos abiertos

**Confirmados:**

| # | Severidad | Área | Hallazgo y justificación | Recomendación |
|---|---|---|---|---|
| H1 | Alto | Exposición | `GET /api/v1/servers` y `/api/docs` no tienen autenticación. Es aceptado para la demo local (escucha en `127.0.0.1`), pero cualquiera con acceso de red vería métricas e identificadores | Autenticar al dashboard antes de exponer la API; evaluar desactivar Swagger fuera de desarrollo |
| H2 | Alto | Transporte | No hay TLS: con un `HOST` de red, la clave viajaría en claro | TLS o un proxy inverso antes de cualquier despliegue |
| H3 | Medio | Autenticación | Una sola clave compartida: quien la tenga puede reportar con cualquier `daemonId`, y no hay revocación individual | Claves por Daemon, guardadas como hash en PostgreSQL (A2) y asociadas a su `daemonId` |
| H4 | Medio | Disponibilidad | No hay límite de solicitudes; cada 401 genera una línea de log. La fuerza bruta no es viable (clave de 256 bits), pero sí inundar los logs o la CPU | Limitar solicitudes (requiere aprobar una dependencia o implementarlo en un proxy) |
| H5 | Medio | Persistencia | Los datos son volátiles: se pierden al reiniciar. Es así por diseño en A1 | A2 (PostgreSQL) |
| H6 | Medio | Integración | El Daemon (Etapa 1) es incompatible con la API: acepta intervalos de 1 ms a ~24,8 días (la API, de 1 s a 24 h), su `API_BASE_URL` por defecto es `http://localhost:3000` (la API está en `127.0.0.1:3001`) y todavía no envía `Authorization` | Etapa 2 del Daemon: alinear el rango, usar `API_BASE_URL=http://127.0.0.1:3001` y agregar su variable `DAEMON_API_KEY` |
| H7 | Bajo | CORS | Se permiten `POST` y el encabezado `Authorization` desde el origen del dashboard, que solo necesita leer con `GET` | Restringir a `GET` cuando se defina el dashboard |
| H8 | Bajo | Validación | Las claves `__proto__` y `constructor` se descartan en silencio (Nest las elimina) en lugar de rechazarse con 400. Es seguro: hay una prueba de que no contaminan el prototipo | Aceptar y mantener documentado |
| H9 | Bajo | Tiempo | Si el reloj de un Daemon se adelanta (hasta 5 min) y luego se corrige, la última medición queda fija hasta que el tiempo alcance esa marca. El estado `online` no se afecta | Documentado; mostrar `clockSkewMs` en el dashboard |
| H10 | Bajo | Pruebas | Ninguna suite automatizada ejecuta `main.ts` ni `SystemClock.now()` | Validados por la demo; en A2 se puede extraer el arranque a una función que pueda probarse |
| H11 | Observación | Configuración | `npm start` y `start:dev` no leen `.env` (con Nest CLI 12, `nest start --env-file .env` falla si el archivo no existe); `start:prod` sí lo lee | Documentado en el README y en `.env.example` |
| H12 | Observación | HTTP | No hay encabezados de seguridad adicionales (CSP, HSTS, etc.); `helmet` requeriría una dependencia | Evaluar junto con TLS |
| H13 | Observación | HTTP | Un `Content-Type` que no es JSON responde 400 ("el cuerpo debe ser un objeto JSON"), no 415 | Aceptable; documentado en OpenAPI como 400 |
| H14 | Observación | Operación | Se registra una línea de log por reporte aceptado: con 100 servidores cada 30 s son 200 líneas por minuto | Considerar el nivel `debug` cuando haya un sistema de logs |
| H15 | Observación | Repositorio | No hay commits ni remoto: riesgo de pérdida del trabajo | Commit inicial (acción del responsable) |
| H16 | Observación | Dependencias | 21 vulnerabilidades de desarrollo; Jest muestra `ExperimentalWarning`; el script `test:debug` de la plantilla no se verificó | Revisar al actualizar Jest y Nest CLI |

**Riesgos potenciales, no confirmados:**

| # | Severidad | Riesgo |
|---|---|---|
| P1 | Medio | En Windows, `localhost` puede resolverse a `::1`, y la API solo escucha en IPv4. El Daemon debería usar `127.0.0.1`; verificar en su Etapa 2 |
| P2 | Bajo | Crecimiento del RSS en operación prolongada sin crecimiento del heap. No es evidencia de fuga (sección 3); falta una prueba de larga duración |
| P3 | Bajo | Detrás de un proxy, `request.ip` (en los logs de 401) mostraría la IP del proxy; requeriría `trust proxy` |

### 5.3 Revisión por área

| Área | Estado | Comentario |
|---|---|---|
| Módulos NestJS | Correcto | `config`, `common`, `auth`, `reports`, `servers`, `storage`. `StorageModule` es un singleton compartido (una sola fuente de verdad); sin dependencias circulares |
| Separación de responsabilidades | Correcto | Controladores delgados; reglas en servicios y funciones puras; autenticación en un guard; almacenamiento detrás de una interfaz |
| DTO y validación | Correcto | `ServerReport` v1 sin cambios desde A1.1; validación estricta sin conversiones implícitas; `SystemMetrics` intacto por composición |
| Autenticación y secretos | Correcto para la demo | Comparación en tiempo constante por hash; la clave no aparece en logs, respuestas, OpenAPI ni en la configuración serializada (pruebas y demo); configuración insegura rechazada al arrancar |
| CORS y exposición | Correcto para la demo | Lista explícita, sin `*` ni credenciales; escucha local; ver H1, H2 y H7 |
| Errores HTTP | Correcto | Códigos documentados y probados (200, 201, 400, 401, 404, 409, 413, 422, 500, 503); mensajes en español; 500 sin detalles |
| Comportamiento temporal | Correcto | Todo pasa por `CLOCK` (verificado por búsqueda: no hay `Date.now()` ni `new Date()` fuera de `SystemClock`); límites probados al milisegundo |
| Idempotencia y duplicados | Correcto | Clave `daemonId` + `timestamp` normalizado; duplicado, conflicto, desorden y rechazos sin efectos, probados en unitarias y e2e |
| Historial en memoria | Correcto | Acotado por servidor y por cantidad de servidores; descartes verificados (sección 3) |
| Pruebas | Correcto | 253 unitarias y 73 e2e, deterministas; mutaciones de control en A1.2–A1.4 confirmaron que las pruebas detectan regresiones |
| Código, OpenAPI y README | Consistente | Una prueba e2e compara el OpenAPI con las respuestas reales campo por campo; los ejemplos del README son respuestas reales |
| `TelemetryStore` para PostgreSQL | Preparado | Ver sección 6 |

## 6. Preparación para A2 (PostgreSQL)

Es una evaluación preliminar, sin código. El driver o el ORM se eligen en A2.0.

**Sustitución.** Una clase `PostgresTelemetryStore implements TelemetryStore` reemplaza al proveedor en `storage.module.ts`. Los controladores, servicios, DTO y contratos HTTP no cambian. `ReportsService` sigue calculando `receivedAt` con `CLOCK` (no `now()` de la base de datos), para mantener las pruebas deterministas.

**Compatibilidad de la interfaz.** Los métodos ya son asíncronos y los resultados (`created`, `duplicate`, `conflict`, `outside-retention`, `server-limit`) son explícitos. Ajustes probables, a decidir en A2.0:
- `ServerRecord.reportCount` obligaría a un `count(*)`; no se expone públicamente, así que puede eliminarse de la interfaz.
- `outside-retention` depende del límite por cantidad; con retención por tiempo pasa a ser "más antigua que la ventana de retención", que la regla de 24 h ya cubre.
- Se necesita un cierre ordenado: `OnModuleDestroy` y `app.enableShutdownHooks()`.

**Tablas previstas:**

```sql
servers (
  daemon_id        text        PRIMARY KEY,         -- patrón validado en la API
  first_seen_at    timestamptz NOT NULL,
  last_contact_at  timestamptz NOT NULL,
  interval_ms      integer     NOT NULL CHECK (interval_ms BETWEEN 1000 AND 86400000)
)
reports (
  daemon_id        text        NOT NULL REFERENCES servers(daemon_id),
  measured_at      timestamptz NOT NULL,            -- resources.timestamp
  sent_at          timestamptz NOT NULL,
  received_at      timestamptz NOT NULL,
  interval_ms      integer     NOT NULL,
  clock_skew_ms    bigint      NOT NULL,
  schema_version   smallint    NOT NULL,
  cpu_usage_percent    double precision NOT NULL CHECK (cpu_usage_percent BETWEEN 0 AND 100),
  memory_usage_percent double precision NOT NULL CHECK (memory_usage_percent BETWEEN 0 AND 100),
  disk_usage_percent   double precision NOT NULL CHECK (disk_usage_percent BETWEEN 0 AND 100),
  PRIMARY KEY (daemon_id, measured_at)               -- clave de idempotencia
)
```

`timestamptz` tiene precisión de microsegundos, así que los milisegundos de la API se conservan exactos. `double precision` representa exactamente los `number` de JavaScript, necesario para comparar métricas en la detección de conflictos.

**Idempotencia y transacciones.** `saveReport` se ejecuta en una transacción:
1. `INSERT INTO servers … ON CONFLICT DO NOTHING`.
2. `INSERT INTO reports … ON CONFLICT (daemon_id, measured_at) DO NOTHING RETURNING`.
3. Si no se insertó nada, se lee la fila existente: con las mismas métricas es un duplicado; si difieren, es un conflicto y se hace `ROLLBACK`.
4. `UPDATE servers SET last_contact_at = GREATEST(last_contact_at, $received)`, para que dos transacciones concurrentes no hagan retroceder la última comunicación.

El límite de servidores (`count(*)` antes de insertar) puede excederse levemente con inserciones concurrentes. Se resuelve con un bloqueo consultivo (`pg_advisory_xact_lock`) o aceptándolo como límite aproximado.

**Retención.** Un `DELETE FROM reports WHERE measured_at < $limite` periódico, cuyo intervalo se decide en A2. Con 100 servidores cada 30 s son 288 000 filas por día, unos 8,6 millones en 30 días, manejables con el índice de la clave primaria. La partición por fecha no es necesaria en el alcance académico.

**Consultas para el dashboard:**
- **`listServers`:** `servers` con `JOIN LATERAL` a la última fila de `reports` (`ORDER BY measured_at DESC LIMIT 1`, que usa el índice de la clave primaria).
- **Historial:** `WHERE daemon_id = $1 AND measured_at BETWEEN $2 AND $3`.
- **Gráficos de períodos largos:** agregación con `date_bin('5 minutes', measured_at, …)` y `avg`/`max` (PostgreSQL 14 o superior). El endpoint de historial no existe y requiere aprobación.

**Errores de base de datos:**
- Conexión o tiempo de espera agotado: 503, sin el mensaje de SQL.
- Violación de restricciones (no debería ocurrir, porque la API valida antes): 500 genérico.
- Las credenciales se leen de variables validadas y nunca se registran, con el mismo patrón que `DaemonApiKey`.
- Un endpoint de salud o disponibilidad (*readiness*) requeriría aprobación.

**Migraciones.** Archivos versionados en el repositorio, aplicados por un script o por la herramienta del ORM elegido. Nunca se modifica una migración ya aplicada. Las alternativas a evaluar en A2.0 son `pg` con SQL plano, un *query builder* o un ORM; esta etapa no elige ninguna.

**Pruebas de integración:**
- Extraer las pruebas actuales del almacenamiento a una **suite de contrato** reutilizable, que se ejecute contra ambas implementaciones (memoria y PostgreSQL).
- Las pruebas contra PostgreSQL necesitan una instancia local; Docker sigue sin aprobarse, así que es una decisión de A2.0.
- Las unitarias y e2e actuales siguen usando la implementación en memoria, por velocidad.

## 7. Matriz de requisitos

| Requisito (contexto inicial y pasos A1.0–A1.5) | Estado | Evidencia |
|---|---|---|
| `POST /api/v1/reports` con validación de tipos, rangos, obligatorios y fechas | Implementado y validado | DTO spec, reports e2e, demo |
| Contrato `ServerReport` v1 que compone `SystemMetrics` sin modificarlo | Implementado y validado | DTO spec, openapi e2e |
| Duplicados, desordenados y `daemonId` desconocido (alta automática) | Implementado y validado | store, service, reports y servers e2e, demo |
| Almacenamiento en memoria detrás de una interfaz | Implementado y validado | store spec, e2e |
| Comportamiento ante reinicios documentado | Implementado y validado | README; verificado en cada demo (lista vacía al iniciar) |
| `GET /api/v1/servers` con estado calculado al consultar | Implementado y validado | status, service y servers e2e, demo |
| Regla de 3 intervalos, con el reloj de la API y no el del Daemon | Implementado y validado | Pruebas en el límite al milisegundo, demo con reloj real |
| Swagger/OpenAPI como fuente de verdad | Implementado y validado | openapi e2e, que compara contra respuestas reales |
| CORS preparado para el dashboard | Implementado y validado | cors e2e, demo |
| Clave compartida Bearer en el POST | Implementado y validado | guard spec, auth e2e, demo |
| Escucha en `127.0.0.1` y configuración validada | Implementado y validado | config spec, demo (IP de red rechazada), arranques manuales |
| Puerto 3001 | Implementado y validado | config spec, arranques |
| Pruebas unitarias, e2e y demo diferenciadas | Implementado y validado | README, sección 2 |
| Historial por servidor en el almacenamiento (`listReports`) | Implementado y validado (solo dentro del almacenamiento) | store spec; **sin endpoint** |
| Medición de memoria | Implementado y validado (corta duración) | Sección 3 |
| Carga de `.env` con `npm run start:prod` | Implementado pero pendiente de validación | Probado solo sin archivo `.env`; no se creó uno con una clave |
| Ejecución con `HOST=0.0.0.0` (contenedores) | Implementado pero pendiente de validación | La configuración lo acepta (prueba); no se levantó la API en esa interfaz |
| Estabilidad de memoria en operación prolongada | Implementado pero pendiente de validación | Falta una prueba de larga duración (P2) |
| Demo con el Daemon real (online, y "caído" al detenerlo) | Diseñado pero no implementado | Depende de la Etapa 2 del Daemon |
| Persistencia en PostgreSQL | Diseñado pero no implementado | Sección 6 |
| Endpoint de historial para gráficos | Diseñado pero no implementado | Consulta prevista en la sección 6; requiere aprobación |
| Claves por Daemon, autenticación del dashboard, TLS, límite de solicitudes | Pendiente de definición | H1–H4 |
| Driver u ORM, migraciones, entorno de pruebas de PostgreSQL | Pendiente de definición | A2.0 |
| Cliente, tienda, servicios y cámaras en el contrato; dónde se detecta la imagen congelada | Pendiente de definición | Pendiente con el cliente |
| Docker, WebSockets, Slack y procesamiento de imágenes | Pendiente de definición | Fuera del alcance de A1 |

## 8. Riesgos y pendientes priorizados

1. **H2 TLS y H1 autenticación de lectura** (alto): bloquean cualquier despliegue fuera de la máquina local.
2. **H6 y P1 compatibilidad con el Daemon** (medio): primer bloqueo para la demo de punta a punta; se resuelve en la Etapa 2 del Daemon.
3. **H5 persistencia** (medio): A2 (PostgreSQL), empezando por A2.0 (driver u ORM, migraciones, entorno de pruebas).
4. **H3 claves por Daemon** (medio): diseñarlas junto con el esquema de A2.
5. **H4 límite de solicitudes** (medio): antes de exponer la API.
6. **H15 commit inicial** (observación, pero de bajo costo y alto valor): antes de empezar A2.
7. **P2 prueba de memoria de larga duración** (bajo): usar `scripts/measure-memory.mjs` como base.
8. **H7–H14** (bajo y observaciones): atender cuando se toquen las áreas respectivas.

## 9. Conclusión y recomendación

- **Implementado y validado:** recepción y validación de reportes, idempotencia, almacenamiento en memoria acotado, estado de conectividad calculado, Swagger/OpenAPI, CORS, autenticación del POST, configuración segura y escucha local. La evidencia: 253 pruebas unitarias, 73 e2e, una demo reproducible de 26 comprobaciones y la medición de memoria.
- **Riesgos para un despliegue real:** H1 a H4, sin TLS, sin autenticación de lectura, una sola clave compartida y sin límite de solicitudes, además de la persistencia volátil (H5).
- **Decisiones aprobadas:**
  - **Arquitectura y contrato:** tres componentes independientes; NestJS; contrato v1 por composición; módulos `config`, `reports`, `servers` y `storage`; Jest.
  - **Red:** puerto 3001; `HOST=127.0.0.1`; CORS `http://localhost:3000`.
  - **Seguridad:** clave Bearer en el POST; GET público solo para la demo.
  - **Validación y estado:** `class-validator`/`class-transformer`; regla de 3 intervalos con el reloj de la API; semántica de duplicados, desorden e historial de A1.2.
  - **Documentación y persistencia:** Swagger en `/api/docs`; **PostgreSQL en A2 (Firestore descartado)**.
- **¿Preparada para PostgreSQL?** Sí. La interfaz es asíncrona, la semántica atómica está especificada y se traduce directamente a una clave primaria compuesta con `ON CONFLICT`. Los contratos HTTP no dependen del almacenamiento. Los ajustes previstos (`reportCount`, `outside-retention`, cierre ordenado) son menores y se deciden en A2.0.
- **¿A1 terminada?** Sí, en su alcance aprobado: no hay defectos críticos abiertos, todos los requisitos de A1 están implementados y validados, y lo pendiente está fuera de A1 o depende de otras etapas.

**Recomendación:** cerrar A1 y, antes de A2.0, hacer el commit inicial de los dos repositorios (H15). En A2.0 decidir el driver u ORM, la herramienta de migraciones y el entorno de PostgreSQL para las pruebas, y convertir las pruebas del almacenamiento en la suite de contrato.
