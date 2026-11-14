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

- Arquitectura simple y explicable: módulos `config`, `reports`, `servers` y `storage`, más
  `common` (reloj inyectable y ValidationPipe propio).
- Rutas bajo `/api/v1` (prefijo global `api` + versionado por URI). Puerto por defecto 3001
  (variable `PORT`); el 3000 queda para el dashboard.
- El contrato `SystemMetrics` del Daemon no se modifica: se extiende por composición
  (`ServerReport.resources`).
- El almacenamiento va detrás de la interfaz `TelemetryStore`, con dos implementaciones:
  `InMemoryTelemetryStore` y `PostgresTelemetryStore` (A2.4). Los contratos HTTP no dependen de cuál.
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
  guarda solo como hash y nunca se registra. `GET /api/v1/servers` es público solo para la demo local.
- La API escucha en `127.0.0.1` por defecto (`HOST`). CORS (`CORS_ORIGINS`) no es autenticación.
- Swagger UI en `/api/docs` y OpenAPI en `/api/docs-json`; toda ruta nueva debe documentarse y
  quedar cubierta por `test/openapi.e2e-spec.ts`.
- Retención (D7, D8): `PostgresTelemetryStore` purga cada hora lo anterior a now − `REPORT_RETENTION_DAYS`
  según `CLOCK`, nunca la última muestra de un servidor y sin tocar la tabla `servers`. La retención
  mínima (1 día) no puede ser menor que la ventana de aceptación de `ReportsService` (24 h):
  `src/storage/retention-rules.spec.ts` lo comprueba.
- Sin aprobación posterior, no implementar WebSockets, almacenamiento de imágenes, procesamiento de
  imágenes, integración con Slack, endpoint de historial ni cambios en `followup-daemon`.
- Pruebas con Jest: unitarias en `src/**/*.spec.ts` (`npm test`), de integración en
  `test/**/*.e2e-spec.ts` (`npm run test:e2e`), ambas sin PostgreSQL, y contra PostgreSQL en
  `test/pg/**/*.pg-spec.ts` (`npm run test:pg`). Demostración reproducible en `scripts/demo.mjs`
  (`npm run demo`) y medición de memoria en `scripts/measure-memory.mjs` (`npm run memory:measure`),
  ambas sobre `dist/` y sin dependencias. Con PostgreSQL, sobre `followup_test`:
  `npm run db:persistence-check` y `npm run demo:postgres`.
- El cierre de A1 está en `docs/a1-cierre.md` y el de A2 (auditoría, riesgos residuales y decisiones
  pendientes) en `docs/a2-cierre.md`.
