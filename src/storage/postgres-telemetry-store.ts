import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, PoolClient, PoolConfig } from 'pg';
import type { Clock } from '../common/clock';
import {
  PostgresConnectionConfig,
  toPgConnectionOptions,
} from '../config/postgres-config';
import {
  isRetryableError,
  isUnavailableError,
  toStorageError,
} from './postgres-errors';
import {
  AggregateReportsQuery,
  assertStorableReport,
  HistoryBounds,
  ListReportsQuery,
  normalizeAggregateQuery,
  normalizeSamplePointsQuery,
  ReportBucketAggregate,
  SamplePoint,
  SamplePointsQuery,
  SaveReportResult,
  ServerRecord,
  StorageUnavailableError,
  StoredReport,
  TelemetryStore,
} from './telemetry-store';

/** Versión del esquema (migraciones de db/migrations) que necesita esta versión de la API. */
// 2: tabla alerts (B3).
export const REQUIRED_SCHEMA_VERSION = 2;
/** Tabla de control de Postgrator (N10). */
export const DEFAULT_SCHEMA_TABLE = 'followup_migrations.schemaversion';

/** Cada cuánto se purga el historial vencido (D7). */
export const PURGE_INTERVAL_MS = 60 * 60_000;
/** Filas que borra cada sentencia de la purga: transacciones cortas, sin bloquear la recepción. */
export const PURGE_BATCH_SIZE = 5000;
const DAY_MS = 24 * 60 * 60_000;

// Clave del bloqueo consultivo que serializa solo el alta de servidores nuevos (D5).
const NEW_SERVER_LOCK = 'followup:new-server';
// Clave del bloqueo consultivo que impide dos purgas a la vez (varias instancias de la API).
const PURGE_LOCK = 'followup:purge';

// Un lote de muestras vencidas de un servidor (D7, D8):
// - estrictamente anteriores al corte (una muestra justo en el corte se conserva), y
// - nunca las `keepLatest` muestras más recientes del servidor ($4), aunque estén vencidas: un
//   servidor inactivo sigue apareciendo, offline, con su última medición, y el motor de
//   anomalías (B3) conserva las muestras que necesita para sus rachas. Con keepLatest = 1 es
//   la regla original de A2 (la muestra $4 − 1 posiciones antes de la más reciente es la máxima).
//   Si el servidor tiene menos de keepLatest muestras, no se borra ninguna.
// Cada sentencia es su propia transacción; usa el índice de la clave primaria.
const PURGE_BATCH_SQL = `
  DELETE FROM reports r
  USING (
    SELECT measured_at FROM reports
    WHERE daemon_id = $1
      AND measured_at < $2
      AND measured_at < COALESCE((
        SELECT measured_at FROM reports WHERE daemon_id = $1
        ORDER BY measured_at DESC OFFSET $4 - 1 LIMIT 1
      ), '-infinity'::timestamptz)
    ORDER BY measured_at
    LIMIT $3
  ) expired
  WHERE r.daemon_id = $1 AND r.measured_at = expired.measured_at`;
const QUALIFIED_TABLE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export interface PostgresPoolOptions {
  /** Esquema de las tablas; las pruebas usan uno temporal. Por defecto public. */
  readonly searchPath?: string;
  readonly applicationName?: string;
}

/**
 * Pool de conexiones de la API. Los tiempos de espera acotan cuánto puede tardar una
 * solicitud cuando PostgreSQL no responde (D9): conseguir conexión (5 s), ejecutar una
 * sentencia (5 s, en el servidor) y esperar la respuesta por la red (10 s, en el cliente).
 */
export function createPostgresPool(
  connection: PostgresConnectionConfig,
  {
    searchPath = 'public',
    applicationName = 'followup-api',
  }: PostgresPoolOptions = {},
): Pool {
  if (!IDENTIFIER.test(searchPath)) {
    throw new RangeError(
      `searchPath no es un identificador válido: ${searchPath}`,
    );
  }
  const config: PoolConfig = {
    ...toPgConnectionOptions(connection, applicationName),
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 5000,
    query_timeout: 10_000,
    idle_in_transaction_session_timeout: 10_000,
    // search_path explícito: ningún esquema con el nombre del usuario puede ocultar las tablas.
    options: `-c search_path=${searchPath}`,
  };
  return new Pool(config);
}

export interface PostgresTelemetryStoreOptions {
  readonly pool: Pool;
  readonly maxServers: number;
  /** Tabla de control de Postgrator, con su esquema. */
  readonly schemaTable?: string;
  /** Intentos de conexión al iniciar antes de rendirse (D9). */
  readonly startupAttempts?: number;
  /** Espera antes del segundo intento; se duplica en cada uno. */
  readonly startupDelayMs?: number;
  /**
   * Retención del historial (D7). Sin ella no hay purga (por ejemplo, en la suite de contrato).
   * El corte se calcula con el reloj de la API: now − days.
   */
  readonly retention?: {
    readonly days: number;
    readonly clock: Clock;
    /** Cada cuánto se purga; 0 = sin purga automática (solo purgeExpired()). */
    readonly intervalMs?: number;
    readonly batchSize?: number;
    /**
     * Muestras más recientes de cada servidor que la purga nunca borra, aunque estén vencidas.
     * Por defecto 1 (regla D8). La API usa la racha más larga del motor de anomalías (B3).
     */
    readonly keepLatest?: number;
  };
}

/** Resultado de una purga del historial. */
export interface PurgeResult {
  /** Otra instancia estaba purgando: esta no hizo nada. */
  readonly skipped: boolean;
  /** Se borraron las muestras anteriores a este instante (ISO), salvo la última de cada servidor. */
  readonly cutoff: string;
  readonly deletedReports: number;
  /** Servidores revisados. */
  readonly servers: number;
}

interface ReportRow {
  daemon_id: string;
  measured_at: Date;
  sent_at: Date;
  received_at: Date;
  interval_ms: number;
  clock_skew_ms: number;
  schema_version: number;
  cpu_usage_percent: number;
  memory_usage_percent: number;
  disk_usage_percent: number;
}

interface AggregateRow {
  bucket_start: Date;
  count: number;
  cpu_sum: number;
  cpu_min: number;
  cpu_max: number;
  memory_sum: number;
  memory_min: number;
  memory_max: number;
  disk_sum: number;
  disk_min: number;
  disk_max: number;
}

interface ServerRow extends ReportRow {
  first_seen_at: Date;
  last_contact_at: Date;
  server_interval_ms: number;
}

const REPORT_COLUMNS = `daemon_id, measured_at, sent_at, received_at, interval_ms, clock_skew_ms,
  schema_version, cpu_usage_percent, memory_usage_percent, disk_usage_percent`;

// pg entrega timestamptz como Date, float8 como number exacto e int4/int2 como number.
function toStoredReport(row: ReportRow): StoredReport {
  return {
    daemonId: row.daemon_id,
    schemaVersion: row.schema_version as 1,
    intervalMs: row.interval_ms,
    sentAt: row.sent_at.toISOString(),
    receivedAt: row.received_at.toISOString(),
    clockSkewMs: row.clock_skew_ms,
    resources: {
      cpuUsagePercent: row.cpu_usage_percent,
      memoryUsagePercent: row.memory_usage_percent,
      diskUsagePercent: row.disk_usage_percent,
      timestamp: row.measured_at.toISOString(),
    },
  };
}

function sameMetrics(row: ReportRow, report: StoredReport): boolean {
  return (
    row.cpu_usage_percent === report.resources.cpuUsagePercent &&
    row.memory_usage_percent === report.resources.memoryUsagePercent &&
    row.disk_usage_percent === report.resources.diskUsagePercent
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resultado de una transacción y si debe confirmarse (COMMIT) o deshacerse (ROLLBACK). */
interface Outcome<T> {
  readonly value: T;
  readonly commit: boolean;
}
const commit = <T>(value: T): Outcome<T> => ({ value, commit: true });
const rollback = <T>(value: T): Outcome<T> => ({ value, commit: false });

/**
 * TelemetryStore sobre PostgreSQL (A2.4). Cada saveReport es una transacción
 * READ COMMITTED que bloquea la fila del servidor (FOR UPDATE): los reportes de un mismo
 * Daemon se procesan de a uno, igual que en la memoria, mientras que los de Daemons
 * distintos no se esperan entre sí. La clave primaria (daemon_id, measured_at) garantiza
 * la idempotencia aunque la lógica previa fallara.
 */
export class PostgresTelemetryStore
  implements TelemetryStore, OnModuleInit, OnModuleDestroy
{
  /** Sobrevive a los reinicios de la API (EA3-A4). */
  readonly historyScope = 'persistent' as const;
  readonly #logger = new Logger('PostgresTelemetryStore');
  readonly #pool: Pool;
  readonly #maxServers: number;
  readonly #schemaTable: string;
  readonly #startupAttempts: number;
  readonly #startupDelayMs: number;
  readonly #retention:
    | {
        days: number;
        clock: Clock;
        intervalMs: number;
        batchSize: number;
        keepLatest: number;
      }
    | undefined;
  #purgeTimer: NodeJS.Timeout | undefined;
  #purging: Promise<PurgeResult> | undefined;

  constructor({
    pool,
    maxServers,
    schemaTable = DEFAULT_SCHEMA_TABLE,
    startupAttempts = 5,
    startupDelayMs = 1000,
    retention,
  }: PostgresTelemetryStoreOptions) {
    if (!Number.isInteger(maxServers) || maxServers < 1) {
      throw new RangeError(
        `maxServers debe ser un entero positivo; se recibió ${maxServers}`,
      );
    }
    if (!QUALIFIED_TABLE.test(schemaTable)) {
      throw new RangeError(
        `schemaTable debe tener la forma esquema.tabla: ${schemaTable}`,
      );
    }
    this.#pool = pool;
    this.#maxServers = maxServers;
    this.#schemaTable = schemaTable;
    this.#startupAttempts = startupAttempts;
    this.#startupDelayMs = startupDelayMs;
    if (retention !== undefined) {
      const {
        days,
        clock,
        intervalMs = PURGE_INTERVAL_MS,
        batchSize = PURGE_BATCH_SIZE,
        keepLatest = 1,
      } = retention;
      if (!Number.isInteger(days) || days < 1) {
        throw new RangeError(
          `retention.days debe ser un entero positivo; se recibió ${days}`,
        );
      }
      if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new RangeError(
          `retention.batchSize debe ser un entero positivo; se recibió ${batchSize}`,
        );
      }
      if (!Number.isInteger(keepLatest) || keepLatest < 1) {
        throw new RangeError(
          `retention.keepLatest debe ser un entero positivo; se recibió ${keepLatest}`,
        );
      }
      this.#retention = { days, clock, intervalMs, batchSize, keepLatest };
    }
    // Sin este manejador, el error de una conexión inactiva terminaría el proceso.
    pool.on('error', (error) =>
      this.#logger.warn(toStorageError(error, 'una conexión inactiva').message),
    );
  }

  /** Pool que usa (y que cierra al detenerse); lo comparte con PostgresAlertStore. */
  get pool(): Pool {
    return this.#pool;
  }

  /**
   * Al iniciar la API: espera a PostgreSQL (con reintentos) y verifica que el esquema
   * tenga las migraciones necesarias. Si falla, la API no arranca.
   */
  async onModuleInit(): Promise<void> {
    let version: number | null = null;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { rows } = await this.#pool.query<{ version: string | null }>(
          `SELECT max(version) AS version FROM ${this.#schemaTable}`,
        );
        // version es bigint: pg lo entrega como texto.
        version = rows[0].version === null ? null : Number(rows[0].version);
        break;
      } catch (error) {
        if ((error as { code?: string }).code === '42P01') {
          throw new Error(
            `No existe la tabla de control ${this.#schemaTable}: aplique las migraciones con npm run db:migrate`,
            { cause: error },
          );
        }
        const storageError = toStorageError(error, 'la verificación inicial');
        if (
          !(storageError instanceof StorageUnavailableError) ||
          attempt >= this.#startupAttempts
        ) {
          throw storageError;
        }
        const delay = this.#startupDelayMs * 2 ** (attempt - 1);
        this.#logger.warn(
          `${storageError.message}; intento ${attempt} de ${this.#startupAttempts}, se reintenta en ${delay} ms`,
        );
        await sleep(delay);
      }
    }
    if (version === null || version < REQUIRED_SCHEMA_VERSION) {
      throw new Error(
        `El esquema de PostgreSQL está en la versión ${version ?? 0} y la API necesita la ${REQUIRED_SCHEMA_VERSION}: aplique las migraciones con npm run db:migrate`,
      );
    }
    if (version > REQUIRED_SCHEMA_VERSION) {
      this.#logger.warn(
        `El esquema está en la versión ${version}, más nueva que la ${REQUIRED_SCHEMA_VERSION} que conoce esta versión de la API`,
      );
    }

    // Purga: una vez al iniciar (sin demorar el arranque) y luego cada hora. unref(): el
    // temporizador no mantiene vivo el proceso.
    if (this.#retention !== undefined && this.#retention.intervalMs > 0) {
      void this.#scheduledPurge();
      this.#purgeTimer = setInterval(
        () => void this.#scheduledPurge(),
        this.#retention.intervalMs,
      );
      this.#purgeTimer.unref();
    }
  }

  /**
   * Cierra el pool al detener la API (app.close() o las señales de apagado), después de
   * detener la purga periódica y esperar a la que esté en curso.
   */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.#purgeTimer);
    this.#purgeTimer = undefined;
    await this.#purging?.catch(() => {});
    await this.#pool.end();
  }

  /**
   * Borra las muestras anteriores al corte (now − días de retención) de todos los servidores,
   * salvo la última de cada uno (D7, D8). Es idempotente: repetirla no borra nada más.
   * No modifica la tabla servers, así que firstSeenAt, lastContactAt e intervalMs (y con
   * ellos el estado online/offline) no cambian. Si ya hay una purga en curso en esta
   * instancia, devuelve esa misma; si la tiene otra instancia, no hace nada (skipped).
   */
  purgeExpired(): Promise<PurgeResult> {
    if (this.#retention === undefined) {
      return Promise.reject(
        new Error('La purga requiere configurar la retención (retention)'),
      );
    }
    this.#purging ??= this.#purge(this.#retention).finally(() => {
      this.#purging = undefined;
    });
    return this.#purging;
  }

  async #purge({
    days,
    clock,
    batchSize,
    keepLatest,
  }: {
    days: number;
    clock: Clock;
    batchSize: number;
    keepLatest: number;
  }): Promise<PurgeResult> {
    const cutoff = new Date(
      clock.now().getTime() - days * DAY_MS,
    ).toISOString();
    let client: PoolClient;
    try {
      client = await this.#pool.connect();
    } catch (error) {
      throw toStorageError(error, 'la purga del historial');
    }
    const onError = () => {};
    client.on('error', onError);
    try {
      // Bloqueo de sesión: si otra instancia purga, esta no espera ni repite el trabajo.
      const { rows } = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
        [PURGE_LOCK],
      );
      if (!rows[0].locked) {
        return { skipped: true, cutoff, deletedReports: 0, servers: 0 };
      }
      const servers = await client.query<{ daemon_id: string }>(
        'SELECT daemon_id FROM servers ORDER BY daemon_id',
      );
      let deletedReports = 0;
      for (const { daemon_id: daemonId } of servers.rows) {
        for (;;) {
          const { rowCount } = await client.query(PURGE_BATCH_SQL, [
            daemonId,
            cutoff,
            batchSize,
            keepLatest,
          ]);
          deletedReports += rowCount ?? 0;
          if ((rowCount ?? 0) < batchSize) break;
        }
      }
      return {
        skipped: false,
        cutoff,
        deletedReports,
        servers: servers.rowCount ?? 0,
      };
    } catch (error) {
      throw toStorageError(error, 'la purga del historial');
    } finally {
      client.off('error', onError);
      // La conexión de la purga se descarta siempre: al cerrarse la sesión, PostgreSQL libera
      // el bloqueo consultivo, así nunca queda tomado en una conexión reutilizada del pool.
      client.release(true);
    }
  }

  // La purga automática nunca afecta a la API: si falla, se registra y se reintenta en la
  // próxima ejecución.
  async #scheduledPurge(): Promise<void> {
    try {
      const result = await this.purgeExpired();
      if (result.skipped) {
        this.#logger.debug('Purga omitida: otra instancia está purgando');
      } else if (result.deletedReports > 0) {
        this.#logger.log(
          `Purga del historial: ${result.deletedReports} reportes anteriores a ${result.cutoff} en ${result.servers} servidores`,
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#logger.warn(
        `La purga del historial falló y se reintentará en la próxima ejecución: ${reason}`,
      );
    }
  }

  /**
   * Salud (EA3-A5): una consulta trivial con los tiempos de espera del pool (conexión 5 s,
   * sentencia 5 s). Cualquier fallo es indisponibilidad para quien consulta la salud: 503.
   */
  async ping(): Promise<void> {
    try {
      await this.#pool.query('SELECT 1');
    } catch (error) {
      const mapped = toStorageError(error, 'la verificación de salud');
      throw mapped instanceof StorageUnavailableError
        ? mapped
        : new StorageUnavailableError(mapped.message, { cause: error });
    }
  }

  async saveReport(report: StoredReport): Promise<SaveReportResult> {
    // EA3-A5: el mismo RangeError que la memoria, antes de abrir una transacción.
    assertStorableReport(report);
    // Con el diseño de bloqueos no debería ocurrir, pero un conflicto entre transacciones
    // (40001, 40P01) se repite una vez: la operación es idempotente.
    try {
      return await this.#transaction((client) => this.#save(client, report));
    } catch (error) {
      if (!isRetryableError(error)) {
        throw toStorageError(error, 'el guardado de un reporte');
      }
      try {
        return await this.#transaction((client) => this.#save(client, report));
      } catch (retryError) {
        throw toStorageError(retryError, 'el guardado de un reporte');
      }
    }
  }

  async listServers(): Promise<ServerRecord[]> {
    try {
      // Una sola consulta (instantánea coherente). LATERAL busca la última muestra de cada
      // servidor recorriendo el índice de la clave primaria hacia atrás.
      const { rows } = await this.#pool.query<ServerRow>(`
        SELECT s.first_seen_at, s.last_contact_at, s.interval_ms AS server_interval_ms, r.*
        FROM servers s
        JOIN LATERAL (
          SELECT ${REPORT_COLUMNS} FROM reports
          WHERE daemon_id = s.daemon_id
          ORDER BY measured_at DESC
          LIMIT 1
        ) r ON true
        ORDER BY s.daemon_id`);
      return rows.map((row) => ({
        daemonId: row.daemon_id,
        firstSeenAt: row.first_seen_at.toISOString(),
        lastContactAt: row.last_contact_at.toISOString(),
        intervalMs: row.server_interval_ms,
        latestReport: toStoredReport(row),
      }));
    } catch (error) {
      throw toStorageError(error, 'la consulta de servidores');
    }
  }

  async listReports(
    daemonId: string,
    { from, to, before, limit }: ListReportsQuery = {},
  ): Promise<StoredReport[]> {
    try {
      // Las más recientes del rango (LIMIT NULL = sin límite), devueltas en orden cronológico.
      // Recorre hacia atrás el índice de la clave primaria (daemon_id, measured_at).
      const { rows } = await this.#pool.query<ReportRow>(
        `SELECT * FROM (
           SELECT ${REPORT_COLUMNS} FROM reports
           WHERE daemon_id = $1
             AND ($2::timestamptz IS NULL OR measured_at >= $2)
             AND ($3::timestamptz IS NULL OR measured_at <= $3)
             AND ($5::timestamptz IS NULL OR measured_at < $5)
           ORDER BY measured_at DESC
           LIMIT $4
         ) recent
         ORDER BY measured_at`,
        [daemonId, from ?? null, to ?? null, limit ?? null, before ?? null],
      );
      return rows.map(toStoredReport);
    } catch (error) {
      throw toStorageError(error, 'la consulta del historial');
    }
  }

  /** Una sola consulta de solo lectura; min y max usan la clave primaria (EA3-A2). */
  async getHistoryBounds(daemonId: string): Promise<HistoryBounds | null> {
    try {
      const { rows } = await this.#pool.query<{
        first_seen_at: Date;
        oldest: Date | null;
        newest: Date | null;
      }>(
        `SELECT s.first_seen_at,
                (SELECT min(measured_at) FROM reports r WHERE r.daemon_id = s.daemon_id) AS oldest,
                (SELECT max(measured_at) FROM reports r WHERE r.daemon_id = s.daemon_id) AS newest
         FROM servers s
         WHERE s.daemon_id = $1`,
        [daemonId],
      );
      if (rows.length === 0) return null;
      const [row] = rows;
      return {
        firstSeenAt: row.first_seen_at.toISOString(),
        oldestMeasuredAt: row.oldest?.toISOString() ?? null,
        newestMeasuredAt: row.newest?.toISOString() ?? null,
      };
    } catch (error) {
      throw toStorageError(error, 'la consulta de los límites del historial');
    }
  }

  /**
   * Agregados por intervalo calculados en PostgreSQL (EA3-A2), sin transferir las muestras:
   * - date_bin alinea cada muestra a múltiplos del intervalo desde 'epoch' (UTC);
   * - el rango es semiabierto [from, to) y recorre la clave primaria (daemon_id, measured_at);
   * - sum(… ORDER BY measured_at) suma en orden cronológico, de a una muestra, igual que la
   *   memoria, para que el promedio (sum / count, calculado en el servicio) coincida exactamente.
   *   No se usa avg(float8), cuyo algoritmo de acumulación es otro.
   */
  async aggregateReports(
    daemonId: string,
    query: AggregateReportsQuery,
  ): Promise<ReportBucketAggregate[]> {
    const { from, to, bucketMs } = normalizeAggregateQuery(query);
    try {
      const { rows } = await this.#pool.query<AggregateRow>(
        `SELECT date_bin(make_interval(secs => $4::double precision / 1000),
                         measured_at, 'epoch'::timestamptz) AS bucket_start,
                count(*)::int AS count,
                sum(cpu_usage_percent ORDER BY measured_at) AS cpu_sum,
                min(cpu_usage_percent) AS cpu_min,
                max(cpu_usage_percent) AS cpu_max,
                sum(memory_usage_percent ORDER BY measured_at) AS memory_sum,
                min(memory_usage_percent) AS memory_min,
                max(memory_usage_percent) AS memory_max,
                sum(disk_usage_percent ORDER BY measured_at) AS disk_sum,
                min(disk_usage_percent) AS disk_min,
                max(disk_usage_percent) AS disk_max
         FROM reports
         WHERE daemon_id = $1 AND measured_at >= $2 AND measured_at < $3
         GROUP BY bucket_start
         ORDER BY bucket_start`,
        [daemonId, from, to, bucketMs],
      );
      return rows.map((row) => ({
        start: row.bucket_start.toISOString(),
        count: row.count,
        sum: { cpu: row.cpu_sum, memory: row.memory_sum, disk: row.disk_sum },
        min: { cpu: row.cpu_min, memory: row.memory_min, disk: row.disk_min },
        max: { cpu: row.cpu_max, memory: row.memory_max, disk: row.disk_max },
      }));
    } catch (error) {
      throw toStorageError(error, 'la consulta de estadísticas del historial');
    }
  }

  /**
   * Puntos de la completitud (EA3-A4): solo measured_at e interval_ms, los `limit` más recientes
   * de [from, before), devueltos en orden cronológico. Recorre hacia atrás la clave primaria
   * (daemon_id, measured_at), igual que listReports; no usa índices nuevos.
   */
  async listSamplePoints(
    daemonId: string,
    query: SamplePointsQuery,
  ): Promise<SamplePoint[]> {
    const { from, before, limit } = normalizeSamplePointsQuery(query);
    try {
      const { rows } = await this.#pool.query<{
        measured_at: Date;
        interval_ms: number;
      }>(
        `SELECT * FROM (
           SELECT measured_at, interval_ms FROM reports
           WHERE daemon_id = $1
             AND ($2::timestamptz IS NULL OR measured_at >= $2)
             AND measured_at < $3
           ORDER BY measured_at DESC
           LIMIT $4
         ) recent
         ORDER BY measured_at`,
        [daemonId, from ?? null, before, limit],
      );
      return rows.map((row) => ({
        timestamp: row.measured_at.toISOString(),
        intervalMs: row.interval_ms,
      }));
    } catch (error) {
      throw toStorageError(
        error,
        'la consulta de la completitud del historial',
      );
    }
  }

  // Ejecuta `work` en una transacción y la confirma o la deshace según lo que indique.
  async #transaction<T>(
    work: (client: PoolClient) => Promise<Outcome<T>>,
  ): Promise<T> {
    const client = await this.#pool.connect();
    let broken: Error | undefined;
    // Si la conexión se corta mientras el cliente está fuera del pool, pg emite 'error' en
    // el cliente; sin este manejador, Node lo trataría como una excepción no capturada y
    // terminaría la API. La consulta en curso igualmente rechaza y se informa como 503.
    const onError = (error: Error) => {
      broken = error;
    };
    client.on('error', onError);
    try {
      await client.query('BEGIN');
      const { value, commit } = await work(client);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      // Una conexión cortada no vuelve al pool: se descarta y el pool abre otra.
      if (isUnavailableError(error)) {
        broken ??= error instanceof Error ? error : new Error(String(error));
      }
      throw error;
    } finally {
      client.off('error', onError);
      client.release(broken);
    }
  }

  // created y duplicate se confirman; conflict y server-limit se deshacen sin modificar nada.
  async #save(
    client: PoolClient,
    report: StoredReport,
  ): Promise<Outcome<SaveReportResult>> {
    const { daemonId, receivedAt, intervalMs } = report;
    const measuredAt = report.resources.timestamp;

    // 1. Bloquear la fila del servidor: los reportes del mismo Daemon esperan aquí.
    let exists = await this.#lockServer(client, daemonId);

    // 2. Servidor nuevo: el bloqueo consultivo serializa las altas, así el límite es exacto.
    if (!exists) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        NEW_SERVER_LOCK,
      ]);
      // Otra transacción pudo darlo de alta mientras se esperaba el bloqueo.
      exists = await this.#lockServer(client, daemonId);
      if (!exists) {
        const { rows } = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM servers',
        );
        if (rows[0].count >= this.#maxServers) {
          return rollback({ outcome: 'server-limit' });
        }
        await client.query(
          `INSERT INTO servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
           VALUES ($1, $2, $2, $3)`,
          [daemonId, receivedAt, intervalMs],
        );
      }
    }

    // 3. Insertar la muestra; la clave primaria detecta un reenvío.
    const inserted = await client.query(
      `INSERT INTO reports (${REPORT_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (daemon_id, measured_at) DO NOTHING
       RETURNING 1`,
      [
        daemonId,
        measuredAt,
        report.sentAt,
        receivedAt,
        intervalMs,
        report.clockSkewMs,
        report.schemaVersion,
        report.resources.cpuUsagePercent,
        report.resources.memoryUsagePercent,
        report.resources.diskUsagePercent,
      ],
    );

    let original: StoredReport | undefined;
    if (inserted.rowCount === 0) {
      // 4b. La muestra ya existía: duplicado si las métricas coinciden; si no, conflicto.
      const { rows } = await client.query<ReportRow>(
        `SELECT ${REPORT_COLUMNS} FROM reports WHERE daemon_id = $1 AND measured_at = $2`,
        [daemonId, measuredAt],
      );
      if (!sameMetrics(rows[0], report)) {
        return rollback({ outcome: 'conflict' });
      }
      original = toStoredReport(rows[0]);
    }

    // 4. Renovar la última comunicación sin que retroceda (D6). En un UPDATE, todas las
    //    expresiones leen los valores anteriores de la fila.
    await client.query(
      `UPDATE servers
       SET last_contact_at = GREATEST(last_contact_at, $2),
           interval_ms = CASE WHEN $2 >= last_contact_at THEN $3 ELSE interval_ms END
       WHERE daemon_id = $1`,
      [daemonId, receivedAt, intervalMs],
    );

    // La fila del servidor sigue bloqueada: ningún reporte suyo puede insertarse entretanto.
    const { rows } = await client.query<{ latest: boolean }>(
      `SELECT NOT EXISTS (
         SELECT 1 FROM reports WHERE daemon_id = $1 AND measured_at > $2
       ) AS latest`,
      [daemonId, measuredAt],
    );
    const latest = rows[0].latest;
    return commit(
      original === undefined
        ? { outcome: 'created', latest }
        : { outcome: 'duplicate', original, latest },
    );
  }

  async #lockServer(client: PoolClient, daemonId: string): Promise<boolean> {
    const { rowCount } = await client.query(
      'SELECT 1 FROM servers WHERE daemon_id = $1 FOR UPDATE',
      [daemonId],
    );
    return rowCount === 1;
  }
}
