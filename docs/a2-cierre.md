# FollowUP `followup-api` — Cierre de la Etapa A2 (persistencia en PostgreSQL)

Fecha: 2026-11-02 · Node.js 26.13.0 · PostgreSQL 18.6 · Windows 11 x64 · Ubicación: `C:\Users\AmendCTR\Proyectos\IPSS\followup-api`

Este documento registra la implementación, la validación, la auditoría y los riesgos residuales de la Etapa A2. Todas las cifras provienen de ejecuciones reales en la fecha indicada.

## 1. Resumen

| Pregunta | Respuesta breve |
|---|---|
| ¿La API persiste en PostgreSQL? | **Sí**, con `STORAGE=postgres`. Los datos sobreviven a un reinicio abrupto (sección 2) |
| ¿Cambiaron los contratos HTTP? | **No.** Solo se documentó un `503` adicional en `GET /api/v1/servers` (D10) |
| ¿Defectos abiertos? | **Ninguno conocido.** Se encontró y corrigió uno durante A2.5 (sección 8.1) |
| ¿Despliegue real? | **No todavía**: siguen pendientes TLS, autenticación de lectura, claves por Daemon y límite de solicitudes (H1–H4 de A1) |
| ¿`STORAGE=postgres` como valor predeterminado? | **Sí, aplicado** (D11, opción A, aprobada). Sin la configuración de la base, la API no arranca y explica cómo usar `STORAGE=memory` (sección 10) |
| ¿A2 terminada? | **Sí**, en su alcance aprobado (sección 13) |

## 2. Validación ejecutada (A2.7)

| Comando | Resultado |
|---|---|
| `npm run build` | OK (código 0) |
| `npx tsc --noEmit -p tsconfig.json` (incluye pruebas) | OK (código 0) |
| `npm run lint` | OK, 0 avisos |
| `prettier --check` (src, test, scripts) | OK |
| `npm test` (sin PostgreSQL) | **388/388** en 14 suites |
| `npm run test:e2e` (sin PostgreSQL) | **76/76** en 7 suites |
| `npm run test:pg` (dos ejecuciones seguidas) | **55/55** y **55/55** en 4 suites |
| `npm run demo` (memoria) | **26/26** comprobaciones |
| `npm run demo:postgres` (PostgreSQL, un Daemon) | **11/11** comprobaciones |
| `npm run db:persistence-check` | **13/13** comprobaciones |
| `npm run db:check` | Cumple los requisitos (versión 18.6, UTF8, intercalación `C`) |
| `npm run db:migrate` y `npm run db:migrate -- --test` | Sin migraciones pendientes (versión 1) |
| `node dist/main.js` sin `.env`, sin `STORAGE` y sin `PG*` | Código 1: informa las 3 variables `PG*` faltantes y que use `STORAGE=memory` para trabajar sin base |
| `node dist/main.js` con `STORAGE=memory` | Arranca y `GET /api/v1/servers` responde 200; la clave no aparece en el log |
| `npm audit` | 22 (4 bajas, 18 moderadas), todas de desarrollo salvo las 3 siguientes |
| `npm audit --omit=dev` | 3 moderadas (`glob`, `minimatch`, `postgrator`): ver sección 9 |

**Contenido de `npm run test:pg` (55):**

| Suite | Pruebas | Qué cubre |
|---|---|---|
| `migrations.pg-spec.ts` | 5 | Idempotencia, atomicidad (si falla una, no queda ninguna, ni siquiera el esquema), dos ejecuciones simultáneas, checksum y guardas |
| `postgres-telemetry-store.pg-spec.ts` | 34 | **La suite de contrato completa (23)**, la misma que pasa la memoria. Además: números y milisegundos exactos, orden por unidades de código, 20 envíos simultáneos (1 creado y 19 duplicados), muestras simultáneas y desordenadas, `lastContactAt` con el mayor `receivedAt`, `MAX_SERVERS` exacto con altas simultáneas, conflicto simultáneo, esquema sin migrar, base inaccesible, caída y recuperación, y caída en medio de una transacción |
| `purge.pg-spec.ts` | 12 | Límite exacto del corte, conservación de la última muestra, tabla `servers` y estados online/offline intactos, idempotencia y reinicio, corte que avanza con `CLOCK`, lotes, purga simultánea con reportes nuevos y duplicados, llamadas simultáneas, dos instancias a la vez, configuración inválida, base caída y recuperación de la purga automática |
| `api-postgres.pg-spec.ts` | 4 | Fábrica real con `onModuleInit` y `onModuleDestroy`; 201, 200 y 409 sobre PostgreSQL; **422 sin guardar nada para muestras fuera de los límites temporales**; 503 controlado durante una caída y recuperación |

Todas las pruebas destructivas usan solo `followup_test` y esquemas temporales `t_*`, que se eliminan al terminar. Al cerrar, ambas bases quedaron con los esquemas `followup_migrations` y `public`, la versión 1 y 0 filas.

## 3. Arquitectura implementada

```text
POST/GET ─▶ ReportsService / ServersService ─▶ TelemetryStore (STORAGE)
                                                 ├─ InMemoryTelemetryStore   (memory: desarrollo, pruebas, demo)
                                                 └─ PostgresTelemetryStore   (postgres) ─▶ Pool pg (10) ─▶ PostgreSQL
                                                       └─ purga horaria (CLOCK, bloqueo consultivo)
StorageUnavailableError ─▶ StorageUnavailableFilter ─▶ 503 { statusCode, error, message[] }
npm run db:migrate ─▶ Postgrator, una transacción con bloqueo consultivo (fuera del arranque de Nest)
```

- Los controladores, servicios, DTO y reglas de A1 no cambiaron. `ReportsService` sigue aplicando las reglas temporales (`422`) antes de llegar al almacenamiento.
- **Arranque con PostgreSQL:** `main.ts` ejecuta `app.init()` antes de `listen()`. Eso espera a la base (5 intentos, unos 15 s), verifica la versión del esquema y lanza la primera purga.
- **Apagado:** `enableShutdownHooks()` detiene la purga y cierra el pool.

## 4. Decisiones de A2

| # | Decisión | Estado |
|---|---|---|
| D1 | Esquema `servers`/`reports`: clave natural, `COLLATE "C"`, 9 `CHECK`, sin índices extra | Implementada y validada |
| D2 | Driver `pg` sin ORM; consultas siempre parametrizadas | Implementada |
| D3 | Postgrator con SQL versionado, solo hacia adelante y con checksum | Implementada y validada |
| D4 | Roles `followup_migrator`, `followup_app` y `followup_tester` con privilegios mínimos | Implementada y validada (Z6 y Z1) |
| D5 | `READ COMMITTED`, `FOR UPDATE` y bloqueo consultivo para las altas | Implementada y validada (concurrencia) |
| D6 | `lastContactAt` con `GREATEST`, también en la memoria | Implementada y validada |
| D7 | Retención por tiempo, 30 días, purga horaria | Implementada y validada (A2.6) |
| D8 | Nunca purgar la última muestra de un servidor | Implementada y validada |
| D9 | Errores de base → 503 genérico, reintentos al iniciar, cierre ordenado | Implementada y validada |
| D10 | Documentar 503 en `GET /servers` | Implementada (`openapi.e2e-spec.ts`) |
| D11 | Variables `PG*` separadas, `DatabasePassword`, TLS solo `disable` (local) o `verify-full`; `STORAGE=memory` durante la transición y `postgres` por defecto al cierre | Implementada y validada. **`postgres` por defecto desde el cierre de A2** (opción A, sección 10) |
| D12 | Pruebas con PostgreSQL nativo, sin Docker, en `followup_test` | Implementada |
| D13 | Quitar `reportCount`; agregar `StorageUnavailableError` | Implementada |
| D14 | PostgreSQL 14 o superior | Verificada (`db:check`) |
| N1–N10 | `overrides` de `glob`, transacción única en `db:migrate`, forma de `AppConfig`, esquema `followup_migrations`… | Implementadas |

## 5. Esquema, migraciones y permisos

- **Preparación** ([db/setup/001-roles-y-bases.sql](../db/setup/001-roles-y-bases.sql)), ejecutada por el responsable:
  - tres roles sin superusuario ni `CREATEDB`/`CREATEROLE`, con contraseñas SCRAM pedidas con `\password`;
  - bases `followup` y `followup_test` en UTF8 con locale `C`;
  - `REVOKE ALL … FROM PUBLIC` sobre las bases y sobre `public`;
  - privilegios por defecto para `followup_app`;
  - verificación automática de cada permiso, dentro de una transacción que se deshace.
- **Validación previa (Z6)** en un servidor desechable aparte (puerto 55432), eliminado después: 20 inserciones o borrados inválidos y 9 operaciones prohibidas fueron rechazados con el código esperado.
- **Migración 001** ([db/migrations/001.do.esquema-inicial.sql](../db/migrations/001.do.esquema-inicial.sql)): aplicada en `followup` (Z2) y en `followup_test`. La tabla de control `followup_migrations.schemaversion` es solo de lectura para la API.
- **Permisos efectivos de `followup_app`**, verificados con su propia sesión:

| Objeto | Permisos |
|---|---|
| `servers` y `reports` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` (este último lo necesita la purga) |
| `schemaversion` | Solo `SELECT` |
| Esquemas | Sin `CREATE` |
| Base | Sin `TEMP` |

## 6. Retención y purga (A2.6)

| Regla | Implementación |
|---|---|
| Corte | `CLOCK.now() − REPORT_RETENTION_DAYS × 86 400 000 ms`, calculado en la API (no `now()` de la base) |
| Qué se borra | Solo muestras estrictamente anteriores al corte, **nunca la última de cada servidor** |
| Qué no cambia | La tabla `servers`: `firstSeenAt`, `lastContactAt` e `intervalMs`, y por lo tanto el estado online/offline. Verificado comparando `listServers()` y `computeServerStatus()` antes y después |
| Cuándo | Al iniciar (sin demorar el arranque) y cada hora (`setInterval` con `unref()`) |
| Cómo | Por servidor y en lotes de 5000 filas, cada lote en su propia transacción y usando la clave primaria |
| Concurrencia | `pg_try_advisory_lock`: con varias instancias, solo una purga. Dentro de una instancia, las llamadas simultáneas comparten la misma purga. La conexión de la purga se descarta al terminar, así el bloqueo nunca queda tomado en una conexión reutilizada |
| Fallos | La purga automática registra un aviso y se reintenta en la hora siguiente; nunca afecta a la API. `purgeExpired()` rechaza con `StorageUnavailableError` |
| Reinicios | No guarda estado: es idempotente y una nueva instancia continúa sin repetir trabajo |
| Rechazo de reportes fuera de límites | `ReportsService` (desde A1) responde `422` a muestras con más de 24 h o más de 5 min en el futuro, sin llegar al almacenamiento. La retención mínima (1 día) nunca es menor que esa ventana, así que una muestra purgada no puede volver a guardarse. [retention-rules.spec.ts](../src/storage/retention-rules.spec.ts) lo verifica |

## 7. Errores y recuperación (A2.5)

| Situación | Comportamiento |
|---|---|
| Base caída, red cortada o tiempo de espera agotado | `StorageUnavailableError` → **503** con un mensaje genérico, sin código SQL, nombres ni credenciales |
| Otro error de PostgreSQL (clase 23 incluida, como 23001 de `ON DELETE RESTRICT`) | 500 genérico. El mensaje interno lleva solo el código y la restricción |
| Base no disponible al arrancar | 5 intentos (esperas de 1, 2, 4 y 8 s) y luego código 1 |
| Falta una migración | La API no arranca e indica ejecutar `npm run db:migrate` |
| Recuperación | Las conexiones cortadas se descartan y el pool abre otras, sin reiniciar la API (probado con un proxy TCP) |
| Caída en medio de un guardado | Todo o nada (servidor y reporte, o ninguno). El Daemon puede reintentar: si se había guardado, recibe un duplicado (200) |
| Tiempos de espera | 5 s para conseguir conexión, 5 s por sentencia en el servidor, 10 s en el cliente y 10 s en transacción inactiva |

## 8. Auditoría (A2.8)

### 8.1 Defecto encontrado y corregido durante A2

| # | Hallazgo | Corrección |
|---|---|---|
| A2-D1 | Si la conexión se cortaba durante una transacción, `pg` emitía `error` en un cliente fuera del pool, sin manejador, y **Node habría terminado el proceso**. La detectó la prueba de caída con el proxy | Cada transacción (y la purga) escucha ese evento mientras usa el cliente |

### 8.2 Revisión por área

| Área | Resultado |
|---|---|
| **Arquitectura** | Una sola interfaz con dos implementaciones y la misma suite de contrato; contratos HTTP intactos; Postgrator aislado en `scripts/` (verificado: `src/` no lo importa); migraciones fuera del arranque |
| **Seguridad** | Consultas parametrizadas; identificadores de esquema y tabla validados con expresiones regulares antes de usarlos en SQL; `DatabasePassword` y `toPgConnectionOptions` como único punto que ve la contraseña; mensajes de error sin datos. Ninguna demo, prueba o script imprime la clave ni la contraseña (verificado en los logs) |
| **Configuración** | Variables validadas al iniciar con todos los problemas a la vez; `PG*` solo con `postgres`; TLS remoto obligatorio con `verify-full`; `.env` en `.gitignore` |
| **Permisos** | Privilegios mínimos verificados con la sesión de cada rol; pruebas y demos solo en `followup_test`; `followup_tester` sin acceso a `followup` |
| **Errores** | Clasificación con 35 pruebas unitarias; 503 y 500 sin detalles internos; reintentos al iniciar; recuperación probada |
| **Independencia de OneDrive** | Ningún archivo del repositorio contiene rutas de OneDrive ni rutas absolutas del proyecto (solo la de `psql.exe` en la documentación). `node_modules` y `dist` se resuelven en la ruta nueva, no hay enlaces simbólicos, y todas las validaciones de este documento se ejecutaron desde `C:\Users\AmendCTR\Proyectos\IPSS\followup-api` |

### 8.3 Riesgos residuales

| # | Severidad | Riesgo | Recomendación |
|---|---|---|---|
| R1 | Medio | `.env` contiene en claro las contraseñas de los tres roles y la clave del Daemon. `start:prod` carga todo `.env`, así que el proceso de la API recibe también las credenciales de migración y de prueba aunque nunca las use | Para un despliegue: un `.env` por uso (API, migración, pruebas) o un gestor de secretos. Hoy la carpeta del perfil de Windows ya restringe el acceso al usuario |
| R2 | Medio | H4 empeora con PostgreSQL: cada `POST` cuesta una transacción; sin límite de solicitudes, una inundación consume conexiones (máximo 10, con límite de 20 en el rol) | Límite de solicitudes antes de exponer la API (requiere aprobación) |
| R3 | Bajo | El 503 significa lo mismo para "límite de servidores" y "base no disponible"; solo el mensaje los distingue | Si el Daemon necesita distinguirlos, cambiar el contrato (requiere aprobación) |
| R4 | Bajo | La rama TLS `verify-full` no se probó contra un servidor con TLS (el servidor local tiene `ssl = off`) | Probarla antes de usar una base remota |
| R5 | Bajo | En Windows, `kill` no envía SIGTERM: el cierre ordenado solo ocurre con Ctrl+C. Las pruebas con terminación abrupta muestran que no se pierden datos confirmados | Documentado |
| R6 | Bajo | `followup_app` puede conectarse a `followup_test` (por diseño, para las pruebas de persistencia con la API real) | Para un despliegue, retirar ese `CONNECT` |
| R7 | Observación | Mensajes de `psql` en español con caracteres mal mostrados en la consola de Windows | `chcp 65001` antes de ejecutar `psql` |
| R8 | Observación | Un clúster nuevo en Windows usa codificación WIN1252 por defecto | Ya cubierto: las bases se crean con `ENCODING 'UTF8'` |

Siguen abiertos desde A1, sin cambios: **H1** (lectura sin autenticación), **H2** (sin TLS en la API), **H3** (clave única compartida), **H6** (el Daemon todavía no envía reportes) y **H15** (control de versiones, a cargo del responsable).

## 9. Dependencias y Postgrator

- Dependencias agregadas en A2 (aprobadas): `pg` 8.23.1, `postgrator` 8.0.0 y `@types/pg` 8.23.1, con versión exacta, y `overrides` de `glob` 13.0.6 para Postgrator. No hubo otros cambios.
- `npm audit --omit=dev`: **3 moderadas**, todas por Postgrator, que antes de A2 eran solo de desarrollo:
  - **GHSA-3g3m-2fjr-6pw4** (`glob` 9.0.0–14.0.1): una cancelación con `AbortSignal` puede no detener la búsqueda;
  - **GHSA-g3hv-75wg-m249** (`minimatch` < 11.0.1): denegación de servicio con patrones construidos a propósito;
  - `postgrator`, marcado por depender de `glob`.
- **Exposición práctica: ninguna.** Postgrator llama a `glob(patrón)` sin `AbortSignal`, con un patrón constante nuestro, y solo corre en `npm run db:migrate`, a mano. Nunca se carga dentro del proceso de la API.
- **Corrección disponible:** `glob` 14.0.2 o superior. 14.0.3 se publicó el 2026-10-28, con cuatro versiones en menos de un día. Se recomienda evaluarla **a partir del 2026-11-11**, con la misma verificación de compatibilidad que 13.0.6. Requiere aprobación.
- **Riesgo de mantenimiento:** Postgrator no publica versiones desde noviembre de 2024. Queda aislado en un solo script, y las migraciones son SQL plano, portables a otra herramienta (por ejemplo, `node-pg-migrate`).

## 10. `STORAGE=postgres` como valor predeterminado (D11): evaluación

**Criterios de activación de D11, todos cumplidos:**
- suite de contrato sobre PostgreSQL;
- `test:pg` completo;
- e2e sobre PostgreSQL;
- migraciones desde cero y checksum;
- persistencia tras reinicio;
- 503 y recuperación;
- purga.

**Consecuencias de cambiar el valor predeterminado en el código a `postgres`** (cambio incompatible):

| Afectado | Efecto | Mitigación necesaria |
|---|---|---|
| `npm start`, `start:dev` y `start:prod` sin variables `PG*` | La API **no arranca**: falta `PGDATABASE`, `PGUSER` y `PGPASSWORD` | Documentar `STORAGE=memory` para el uso sin base |
| Pruebas unitarias y e2e (`testConfig()` no fija `STORAGE`) | Pasarían a exigir PostgreSQL: **fallarían todas las que construyen la aplicación** | `testConfig()` debe fijar `STORAGE=memory` (solo pruebas) |
| `npm run demo` y `memory:measure` | Sin efecto: ya fijan `STORAGE=memory` | — |
| Aviso N7 | Ya no aplica en el caso predeterminado | Ajustar el mensaje |
| Daemon y dashboard | Sin efecto | — |

**Opciones:**

| Opción | Descripción | Ventaja | Desventaja |
|---|---|---|---|
| A | Valor predeterminado `postgres` en el código, más las mitigaciones | Nunca se pierden datos por olvido: sin base, falla de forma visible | Incompatible: quien use la API sin base debe indicar `STORAGE=memory` |
| B | Mantener `memory` en el código; `.env.example` con `STORAGE=postgres` y el README que la declare la configuración oficial | Compatible; no cambia nada para las pruebas ni para la demo | Si alguien olvida `STORAGE`, los datos se pierden en silencio (solo hay un aviso si hay variables `PG*` definidas) |
| C | `STORAGE` obligatoria, sin valor predeterminado | Explícito en todos los casos | Incompatible con todo uso actual |

**Decisión: opción A, aprobada y aplicada.** Falla de forma visible en lugar de perder datos en silencio.

**Cambios aplicados:**

| Archivo | Cambio |
|---|---|
| `src/config/app-config.ts` | `DEFAULT_STORAGE = 'postgres'`. Si `STORAGE` no está definida y falla la configuración de PostgreSQL, se agrega la indicación `STORAGE_DEFAULT_HINT`: "complete las variables PG\* o, para trabajar sin base de datos, defina STORAGE=memory" |
| `test/support/test-config.ts` | `testConfig()` fija `STORAGE=memory`, salvo que la prueba indique otra cosa. `npm test` y `test:e2e` siguen sin necesitar PostgreSQL |
| `src/config/app-config.spec.ts` | Las pruebas de otras variables fijan `STORAGE=memory`. Pruebas nuevas: `postgres` es el valor predeterminado; sin `STORAGE` ni `PG*` informa la indicación; `memory` explícito no exige PostgreSQL |
| `.env.example`, `README.md` y `AGENTS.md` | `STORAGE=postgres` como configuración por defecto; cómo trabajar sin base de datos |

**Sin cambios:** `npm run demo` y `memory:measure` (ya fijaban `STORAGE=memory`), `demo:postgres` y `db:persistence-check` (fijan `postgres`), `db:check` y `db:migrate` (no usan `STORAGE`), el aviso N7 (sigue siendo válido con `memory` explícito), el Daemon y el dashboard.

**Atención al usar `npm run start:prod` con un `.env` existente:** si ese `.env` no define `STORAGE`, la API ahora usa PostgreSQL con las variables `PG*` del archivo. Por lo tanto se conecta a esa base, verifica las migraciones y purga lo vencido al iniciar. Para seguir en memoria, agregue `STORAGE=memory`.

## 11. Demostración con un único Daemon

`npm run demo:postgres` levanta la API compilada con `STORAGE=postgres` sobre `followup_test` y simula **un Daemon** que envía un `ServerReport` v1 cada 2 s:
1. Registro automático y estado online.
2. Reinicio de la API sin pérdida de datos.
3. Reenvío idempotente.
4. Daemon detenido: offline tras 3 intervalos.
5. Daemon de vuelta: online.

Al terminar, limpia solo sus filas.

**El Daemon es simulado** porque `followup-daemon` (revisado sin modificarlo) hoy solo registra en consola métricas simuladas y no envía reportes por HTTP (H6, su Etapa 2). La demo no importa código del Daemon: respeta que los componentes se comunican solo por contrato.

## 12. Matriz final

| Requisito | Estado |
|---|---|
| Persistencia PostgreSQL detrás de `TelemetryStore`, con la suite de contrato | Implementado y validado |
| Esquema, restricciones y migraciones atómicas con checksum | Implementado y validado |
| Roles con privilegios mínimos | Implementado y validado |
| Idempotencia, duplicados, conflictos, reportes desordenados y concurrencia | Implementado y validado |
| `lastContactAt` que nunca retrocede | Implementado y validado |
| Persistencia después del reinicio | Implementado y validado |
| 503 controlado, reintentos al iniciar y recuperación | Implementado y validado |
| Retención de 30 días, purga horaria, conservación de la última muestra | Implementado y validado |
| La purga no altera online/offline | Implementado y validado |
| Credenciales nunca expuestas | Implementado y validado (pruebas y logs) |
| Funcionamiento fuera de OneDrive | Validado |
| Demostración reproducible con un Daemon (simulado) | Implementado y validado |
| `STORAGE=postgres` como valor predeterminado | Implementado y validado (sección 10) |
| `glob` 14 para Postgrator | **Pendiente** (desde el 2026-11-11, con aprobación) |
| TLS hacia la base con un servidor real | Implementado, sin validar (R4) |
| Envío real desde `followup-daemon` | Fuera de alcance (Etapa 2 del Daemon) |
| Endpoint de historial, dashboard, TLS de la API, autenticación de lectura, claves por Daemon, límite de solicitudes, Docker | Fuera de alcance de A2 |

## 13. Conclusión

La Etapa A2 cumple su objetivo: FollowUP persiste la telemetría en PostgreSQL 18.6, que es ahora el almacenamiento predeterminado, sin cambiar los contratos HTTP ni las reglas de A1. Cuenta con migraciones versionadas, privilegios mínimos, retención y un comportamiento controlado ante fallos de la base. Todo está validado con ejecuciones reales sobre la base de pruebas.

**A2 está terminada** en su alcance aprobado. Queda una tarea programada que no bloquea el cierre: evaluar `glob` 14 para Postgrator a partir del 2026-11-11, con aprobación. Los riesgos residuales están documentados (sección 8.3), y ninguno es un defecto de la implementación.
