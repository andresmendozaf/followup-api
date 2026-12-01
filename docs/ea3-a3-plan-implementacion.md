# FollowUP `followup-api` — EA3-A3: plan de implementación propuesto (A3.3 a A3.5)

Fecha: 2026-11-29. Estado: **propuesta; no autorizado.** Depende de las decisiones DP-1 a DP-5 de [ea3-a3-diseno.md](ea3-a3-diseno.md). No se inició ninguna actividad de este plan.

## 1. Secuencia propuesta para A3.3

| Orden | Actividad | Archivos afectados | Dependencias | Riesgo | Validación |
|---|---|---|---|---|---|
| 1 | Respaldo acumulativo B5 + A1 + A2 + A3.1/A3.2 | Fuera del repositorio | Autorización de A3.3 | Bajo | SHA-256 y manifiesto que distingue archivos y directorios |
| 2 | Lógica pura del cursor | **Nuevos:** `src/alerts/alert-cursor.ts` y `alert-cursor.spec.ts` | DP-3, DP-5 | Bajo | Pruebas unitarias |
| 3 | Posición exclusiva en el almacenamiento | **Modificados:** `src/storage/alert-store.ts` (`ListAlertsQuery.after`, `normalizeListAlertsQuery`), `in-memory-alert-store.ts`, `postgres-alert-store.ts`, `test/support/alert-store-contract.ts` (casos nuevos) | 2 | Medio (equivalencia del desempate) | Contrato en memoria (`npm test`); en PostgreSQL, con autorización |
| 4 | DTO, servicio y controlador | **Modificados:** `src/alerts/dto/alert-query.dto.ts` (`before`), `dto/alert-list.dto.ts` (`nextCursor`), `alerts.service.ts` (`limit + 1`), `alerts.controller.ts` (validación del cursor) | 3 | Medio (contrato) | Unitarias y e2e |
| 5 | Pruebas e2e y OpenAPI | **Nuevo:** `test/alerts-pagination.e2e-spec.ts`. **Modificados, según DP-3:** `test/alerts-endpoint.e2e-spec.ts:137` (agregar `nextCursor: null`) y `test/openapi.e2e-spec.ts` (8 filtros y el campo `nextCursor`) | 4 | Bajo | `npm run test:e2e` |
| 6 | Documentación | **Modificados:** `README.md` (sección de `/alerts`), `AGENTS.md` (convención del cursor de alertas) | 5 | Bajo | Revisión |

**Deben permanecer intactos:**
- `anomaly-rules.ts`, `connectivity-rules.ts`, `connectivity-sweep.ts`;
- `openAlert` y `resolveAlert`;
- `read-api-key.guard.ts`, `app.setup.ts` (CORS);
- las migraciones 001 y 002;
- todo `src/servers/history/` y `src/reports/`;
- el Daemon y el Dashboard.

## 2. A3.4: validación técnica integral (propuesta)

- Regresión completa: unitarias, e2e, `tsc`, lint, Prettier, build y vigencia de `dist/` (emisión completa y heurística de las demostraciones del Daemon).
- PostgreSQL sobre `followup_test`, con autorización y el envoltorio de A2:
  - suite de contrato ampliada;
  - paginación por HTTP;
  - `EXPLAIN (ANALYZE, BUFFERS)` de la consulta con cursor, con y sin `status`, en un esquema temporal propio con datos sintéticos (por ejemplo 10 000 alertas con empates). La carga masiva de un millón de alertas queda para A5.
- Demostraciones del Daemon: `integration-demo` y `trends-demo`.
- Compatibilidad con el Dashboard: verificar con la API aislada que las respuestas de `status=active&limit=500` y `status=resolved&limit=20` pasan `validarRespuestaAlertas` (en lectura, sin modificar el Dashboard).

## 3. A3.5: documentación final y cierre (propuesta)

`docs/ea3-a3-cierre.md`, con: resultados, equivalencia entre almacenamientos, planes de ejecución, garantías ante cambios concurrentes, criterios de aceptación y decisiones tomadas.

## 4. Complejidad estimada

**Baja a media.** El diseño reutiliza el patrón del cursor de A2 y no toca el esquema ni las reglas de alertas. El riesgo principal es la equivalencia del desempate por `id` entre almacenamientos, que se cubre con la suite de contrato.

## 5. Decisiones necesarias antes de A3.3

DP-1, DP-3 y DP-5 son necesarias. DP-2 solo si se quiere ampliar el alcance. DP-4 no aplica a A3.

## 6. Ejecución (2026-11-29)

El plan se aprobó y se ejecutó en una sola orden de trabajo (A3.3 a A3.5). Los resultados están en [ea3-a3-cierre.md](ea3-a3-cierre.md).
