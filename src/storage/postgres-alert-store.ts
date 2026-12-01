import type { Pool, PoolClient } from 'pg';
import {
  AlertKind,
  AlertStore,
  ExclusiveResult,
  ListAlertsQuery,
  normalizeListAlertsQuery,
  OpenAlertInput,
  OpenAlertResult,
  ResolveAlertResult,
  StoredAlert,
} from './alert-store';
import { toStorageError } from './postgres-errors';

interface AlertRow {
  id: string;
  daemon_id: string;
  kind: StoredAlert['kind'];
  severity: StoredAlert['severity'];
  status: StoredAlert['status'];
  detected_at: Date;
  resolved_at: Date | null;
  observed_value: number | null;
  threshold: number | null;
}

const ALERT_COLUMNS = `id, daemon_id, kind, severity, status, detected_at, resolved_at,
  observed_value, threshold`;

// Una alerta activa puede resolverse entre el INSERT (que no insertó por existir) y el SELECT
// que la busca: en ese caso se vuelve a intentar la apertura.
const OPEN_ATTEMPTS = 3;

function toStoredAlert(row: AlertRow): StoredAlert {
  return {
    id: row.id,
    daemonId: row.daemon_id,
    kind: row.kind,
    severity: row.severity,
    status: row.status,
    detectedAt: row.detected_at.toISOString(),
    resolvedAt: row.resolved_at === null ? null : row.resolved_at.toISOString(),
    observedValue: row.observed_value,
    threshold: row.threshold,
  };
}

/**
 * AlertStore sobre PostgreSQL (B3). Usa el mismo pool que PostgresTelemetryStore (StorageModule
 * lo comparte): no abre conexiones propias ni cierra el pool, cuyo ciclo de vida sigue a cargo
 * del almacenamiento de telemetría. Cada operación es una sola sentencia atómica:
 * - openAlert: INSERT … ON CONFLICT sobre el índice único parcial alerts_one_active.
 * - resolveAlert: UPDATE … WHERE status = 'active': solo una resolución concurrente gana.
 */
export class PostgresAlertStore implements AlertStore {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Pool que usa (el compartido con la telemetría); permite verificar que no se duplica. */
  get pool(): Pool {
    return this.#pool;
  }

  async openAlert(input: OpenAlertInput): Promise<OpenAlertResult> {
    try {
      for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt += 1) {
        const inserted = await this.#pool.query<AlertRow>(
          `INSERT INTO alerts (${ALERT_COLUMNS})
           VALUES ($1, $2, $3, $4, 'active', $5, NULL, $6, $7)
           ON CONFLICT (daemon_id, kind) WHERE status = 'active' DO NOTHING
           RETURNING ${ALERT_COLUMNS}`,
          [
            input.id,
            input.daemonId,
            input.kind,
            input.severity,
            input.detectedAt,
            input.observedValue,
            input.threshold,
          ],
        );
        if (inserted.rows.length === 1) {
          return { outcome: 'opened', alert: toStoredAlert(inserted.rows[0]) };
        }
        const existing = await this.#pool.query<AlertRow>(
          `SELECT ${ALERT_COLUMNS} FROM alerts
           WHERE daemon_id = $1 AND kind = $2 AND status = 'active'`,
          [input.daemonId, input.kind],
        );
        if (existing.rows.length === 1) {
          return {
            outcome: 'already-active',
            alert: toStoredAlert(existing.rows[0]),
          };
        }
      }
    } catch (error) {
      throw toStorageError(error, 'la apertura de una alerta');
    }
    throw new Error(
      `No se pudo abrir la alerta ${input.kind} de ${input.daemonId}: cambió ${OPEN_ATTEMPTS} veces durante la operación`,
    );
  }

  async resolveAlert(
    daemonId: string,
    kind: AlertKind,
    resolvedAt: string,
  ): Promise<ResolveAlertResult> {
    try {
      const { rows } = await this.#pool.query<AlertRow>(
        `UPDATE alerts
         SET status = 'resolved', resolved_at = GREATEST($3::timestamptz, detected_at)
         WHERE daemon_id = $1 AND kind = $2 AND status = 'active'
         RETURNING ${ALERT_COLUMNS}`,
        [daemonId, kind, resolvedAt],
      );
      return rows.length === 1
        ? { outcome: 'resolved', alert: toStoredAlert(rows[0]) }
        : { outcome: 'not-active' };
    } catch (error) {
      throw toStorageError(error, 'la resolución de una alerta');
    }
  }

  async listActiveAlerts(daemonId?: string): Promise<StoredAlert[]> {
    try {
      const { rows } = await this.#pool.query<AlertRow>(
        `SELECT ${ALERT_COLUMNS} FROM alerts
         WHERE status = 'active' AND ($1::text IS NULL OR daemon_id = $1)
         ORDER BY daemon_id, kind COLLATE "C"`,
        [daemonId ?? null],
      );
      return rows.map(toStoredAlert);
    } catch (error) {
      throw toStorageError(error, 'la consulta de alertas activas');
    }
  }

  /**
   * Una sola consulta de solo lectura con parámetros (sin SQL dinámico). Fechas inclusivas sobre
   * detected_at; orden detected_at DESC, id DESC, el mismo que la memoria (el orden del tipo uuid
   * coincide con el del texto en minúsculas). Usa alerts_by_server, alerts_by_status o
   * alerts_one_active según los filtros.
   */
  async listAlerts(query: ListAlertsQuery = {}): Promise<StoredAlert[]> {
    const {
      daemonId,
      status,
      kind,
      severity,
      from,
      to,
      limit,
      after,
      activeFrom,
      activeTo,
    } = normalizeListAlertsQuery(query);
    try {
      // EA3-A3: la posición del cursor es una comparación de filas exclusiva,
      // (detected_at, id) < ($8, $9), coherente con ORDER BY detected_at DESC, id DESC. La fecha
      // y el uuid llegan solo como parámetros. EA3-A4: $10 y $11 son el solapamiento
      // [activeFrom, activeTo) con [detected_at, resolved_at), igual que overlapsActivePeriod.
      const { rows } = await this.#pool.query<AlertRow>(
        `SELECT ${ALERT_COLUMNS} FROM alerts
         WHERE ($1::text IS NULL OR daemon_id = $1)
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR kind = $3)
           AND ($4::text IS NULL OR severity = $4)
           AND ($5::timestamptz IS NULL OR detected_at >= $5)
           AND ($6::timestamptz IS NULL OR detected_at <= $6)
           AND ($8::timestamptz IS NULL OR (detected_at, id) < ($8::timestamptz, $9::uuid))
           AND ($10::timestamptz IS NULL OR resolved_at IS NULL OR resolved_at > $10
                OR (resolved_at = detected_at AND detected_at >= $10))
           AND ($11::timestamptz IS NULL OR detected_at < $11)
         ORDER BY detected_at DESC, id DESC
         LIMIT $7`,
        [
          daemonId ?? null,
          status ?? null,
          kind ?? null,
          severity ?? null,
          from ?? null,
          to ?? null,
          limit ?? null,
          after?.detectedAt ?? null,
          after?.id ?? null,
          activeFrom ?? null,
          activeTo ?? null,
        ],
      );
      return rows.map(toStoredAlert);
    } catch (error) {
      throw toStorageError(error, 'la consulta del historial de alertas');
    }
  }

  /**
   * Bloqueo consultivo de sesión en una conexión dedicada: si otra instancia de la API lo tiene,
   * no espera. La conexión se descarta al terminar, así PostgreSQL libera el bloqueo aunque el
   * trabajo falle y nunca queda tomado en una conexión reutilizada (igual que la purga).
   */
  async runExclusive<T>(
    name: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveResult<T>> {
    let client: PoolClient;
    try {
      client = await this.#pool.connect();
    } catch (error) {
      throw toStorageError(error, 'la obtención de un bloqueo');
    }
    const onError = () => {};
    client.on('error', onError);
    try {
      let locked: boolean;
      try {
        const { rows } = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
          [`followup:${name}`],
        );
        locked = rows[0].locked;
      } catch (error) {
        throw toStorageError(error, 'la obtención de un bloqueo');
      }
      if (!locked) return { acquired: false };
      return { acquired: true, value: await work() };
    } finally {
      client.off('error', onError);
      client.release(true);
    }
  }
}
