export const TELEMETRY_STORE = Symbol('TELEMETRY_STORE');

/**
 * Métricas de una muestra (contrato SystemMetrics del Daemon).
 * Todas las fechas del almacenamiento están normalizadas con Date.prototype.toISOString()
 * (UTC, 3 decimales), por lo que se pueden comparar y ordenar como texto.
 */
export interface StoredMetrics {
  readonly cpuUsagePercent: number;
  readonly memoryUsagePercent: number;
  readonly diskUsagePercent: number;
  /** Momento de la muestra según el reloj del Daemon. Identifica al reporte junto con daemonId. */
  readonly timestamp: string;
}

export interface StoredReport {
  readonly daemonId: string;
  readonly schemaVersion: 1;
  readonly intervalMs: number;
  /** Momento del envío según el reloj del Daemon. */
  readonly sentAt: string;
  /** Momento de recepción según el reloj de la API. */
  readonly receivedAt: string;
  /** receivedAt − sentAt, en milisegundos: desfase de reloj más latencia de red. */
  readonly clockSkewMs: number;
  readonly resources: StoredMetrics;
}

export interface ServerRecord {
  readonly daemonId: string;
  /** receivedAt del primer reporte aceptado. */
  readonly firstSeenAt: string;
  /**
   * Mayor receivedAt de los reportes aceptados o duplicados (base de la regla de estado).
   * Nunca retrocede, aunque un reporte llegue con un receivedAt anterior.
   */
  readonly lastContactAt: string;
  /** Intervalo declarado en esa última comunicación (la del mayor receivedAt). */
  readonly intervalMs: number;
  /** Reporte con la muestra más reciente (mayor resources.timestamp). */
  readonly latestReport: StoredReport;
}

export type SaveReportResult =
  /** Reporte nuevo guardado; latest indica si pasó a ser la muestra más reciente. */
  | { readonly outcome: 'created'; readonly latest: boolean }
  /** Ya existía la misma muestra con las mismas métricas; solo se actualizó la última comunicación. */
  | {
      readonly outcome: 'duplicate';
      readonly original: StoredReport;
      readonly latest: boolean;
    }
  /** Ya existía la misma muestra con métricas distintas; no se modificó nada. */
  | { readonly outcome: 'conflict' }
  /**
   * El historial está lleno y la muestra es más antigua que todo lo conservado; no se modificó
   * nada. Solo lo producen implementaciones con límite por cantidad (la memoria): con retención
   * por tiempo, la regla de 24 h de la API rechaza antes cualquier muestra fuera de la ventana.
   */
  | { readonly outcome: 'outside-retention' }
  /** Servidor nuevo y se alcanzó el máximo de servidores; no se modificó nada. */
  | { readonly outcome: 'server-limit' };

export interface ListReportsQuery {
  /** Límite inferior inclusivo de resources.timestamp (ISO normalizado). */
  readonly from?: string;
  /** Límite superior inclusivo de resources.timestamp (ISO normalizado). */
  readonly to?: string;
  /**
   * Límite superior **exclusivo** de resources.timestamp (ISO normalizado), EA3-A2: el histórico
   * lo usa para rangos semiabiertos [from, to) y como cursor. Se combina con `to` si ambos están.
   */
  readonly before?: string;
  /** Máximo de reportes; se devuelven los más recientes del rango. */
  readonly limit?: number;
}

/**
 * Límites del historial conservado de un servidor (EA3-A2). Solo lectura: no crea servidores.
 * Invariante de ambas implementaciones: ninguna muestra con timestamp ≥ oldestMeasuredAt recibida
 * por esta instancia del almacenamiento fue descartada (la memoria descarta solo la más antigua; la
 * purga borra solo lo anterior a las muestras que conserva). Supone que el reloj de la API no
 * retrocede; en memoria no abarca lo recibido antes de un reinicio (ver history-rules.ts).
 */
export interface HistoryBounds {
  /** receivedAt del primer reporte aceptado (reloj de la API). */
  readonly firstSeenAt: string;
  /** resources.timestamp de la muestra más antigua conservada; null si no hay ninguna. */
  readonly oldestMeasuredAt: string | null;
  /** resources.timestamp de la muestra más reciente conservada; null si no hay ninguna. */
  readonly newestMeasuredAt: string | null;
}

/**
 * Punto mínimo de una muestra para la completitud del monitoreo (EA3-A4): solo el momento de la
 * muestra y el intervalo que el Daemon declaró en ese reporte (se guarda por reporte).
 */
export interface SamplePoint {
  /** resources.timestamp (ISO normalizado). */
  readonly timestamp: string;
  /** intervalMs declarado en el mismo reporte. */
  readonly intervalMs: number;
}

export interface SamplePointsQuery {
  /** Límite inferior inclusivo de resources.timestamp (ISO normalizado); sin él, desde el inicio. */
  readonly from?: string;
  /** Límite superior exclusivo de resources.timestamp (ISO normalizado). */
  readonly before: string;
  /** Máximo de puntos (entero positivo); se devuelven los más recientes del rango. */
  readonly limit: number;
}

/** Valores de una métrica por intervalo: CPU, RAM y disco. */
export interface MetricTriple {
  readonly cpu: number;
  readonly memory: number;
  readonly disk: number;
}

/**
 * Agregado de un intervalo con al menos una muestra (EA3-A2). `sum` se acumula en orden
 * cronológico de la muestra (suma de coma flotante secuencial), igual en ambas
 * implementaciones, para que el promedio que calcula el servicio coincida exactamente.
 */
export interface ReportBucketAggregate {
  /** Inicio del intervalo, alineado a múltiplos de bucketMs desde 1970-01-01T00:00:00Z. */
  readonly start: string;
  readonly count: number;
  readonly sum: MetricTriple;
  readonly min: MetricTriple;
  readonly max: MetricTriple;
}

export interface AggregateReportsQuery {
  /** Límite inferior inclusivo de resources.timestamp (ISO normalizado). */
  readonly from: string;
  /** Límite superior exclusivo de resources.timestamp (ISO normalizado). */
  readonly to: string;
  /** Tamaño del intervalo en milisegundos (entero positivo). */
  readonly bucketMs: number;
}

/**
 * Valida y normaliza la consulta de agregados, igual en todas las implementaciones: fechas ISO con
 * 3 decimales, from < to y bucketMs entero positivo. Lanza RangeError ante un valor inválido (la API
 * ya los valida antes; esto protege al almacenamiento).
 */
export function normalizeAggregateQuery(
  query: AggregateReportsQuery,
): AggregateReportsQuery {
  const from = Date.parse(query.from);
  const to = Date.parse(query.to);
  if (Number.isNaN(from) || Number.isNaN(to) || from >= to) {
    throw new RangeError('from y to deben ser fechas válidas con from < to');
  }
  if (!Number.isInteger(query.bucketMs) || query.bucketMs < 1) {
    throw new RangeError(
      `bucketMs debe ser un entero positivo; se recibió ${query.bucketMs}`,
    );
  }
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    bucketMs: query.bucketMs,
  };
}

const DAEMON_ID_FORMAT = /^[A-Za-z0-9._-]{1,64}$/;
const isPercent = (value: number) =>
  Number.isFinite(value) && value >= 0 && value <= 100;

/**
 * Reglas de un reporte guardable, iguales en todas las implementaciones (EA3-A5): las mismas que
 * las restricciones CHECK de la tabla reports (migración 001). La API ya las garantiza antes
 * (DTO y ReportsService, 400/422); esto evita que la memoria acepte lo que PostgreSQL rechaza.
 * Lanza RangeError, sin modificar nada.
 */
export function assertStorableReport(report: StoredReport): void {
  const { resources } = report;
  const measured = Date.parse(resources.timestamp);
  const sent = Date.parse(report.sentAt);
  const problems = [
    !DAEMON_ID_FORMAT.test(report.daemonId) && 'daemonId con formato inválido',
    report.schemaVersion !== 1 && 'schemaVersion distinto de 1',
    !(
      Number.isInteger(report.intervalMs) &&
      report.intervalMs >= 1000 &&
      report.intervalMs <= 86_400_000
    ) && 'intervalMs fuera de 1000…86400000',
    !isPercent(resources.cpuUsagePercent) && 'cpuUsagePercent fuera de 0…100',
    !isPercent(resources.memoryUsagePercent) &&
      'memoryUsagePercent fuera de 0…100',
    !isPercent(resources.diskUsagePercent) && 'diskUsagePercent fuera de 0…100',
    (Number.isNaN(measured) || Number.isNaN(sent)) && 'fechas inválidas',
    measured > sent && 'resources.timestamp posterior a sentAt',
  ].filter((problem): problem is string => typeof problem === 'string');
  if (problems.length > 0) {
    throw new RangeError(`Reporte no guardable: ${problems.join('; ')}`);
  }
}

/**
 * Valida y normaliza la consulta de puntos, igual en todas las implementaciones. Lanza RangeError
 * ante un valor inválido (la API ya los valida antes; esto protege al almacenamiento).
 */
export function normalizeSamplePointsQuery(
  query: SamplePointsQuery,
): SamplePointsQuery {
  const before = Date.parse(query.before);
  const from = query.from === undefined ? undefined : Date.parse(query.from);
  if (Number.isNaN(before) || (from !== undefined && Number.isNaN(from))) {
    throw new RangeError('from y before deben ser fechas válidas');
  }
  if (!Number.isInteger(query.limit) || query.limit < 1) {
    throw new RangeError(
      `limit debe ser un entero positivo; se recibió ${query.limit}`,
    );
  }
  return {
    from: from === undefined ? undefined : new Date(from).toISOString(),
    before: new Date(before).toISOString(),
    limit: query.limit,
  };
}

/** Inicio (ms) del intervalo alineado a múltiplos de bucketMs desde la época Unix (UTC). */
export function bucketStartMs(instantMs: number, bucketMs: number): number {
  return Math.floor(instantMs / bucketMs) * bucketMs;
}

/**
 * El almacenamiento no está disponible por un motivo transitorio (base de datos detenida,
 * red caída, tiempo de espera agotado...). La API responde 503 y el Daemon puede reintentar:
 * gracias a la idempotencia, un reintento de algo que sí se guardó resulta en un duplicado.
 * El mensaje solo describe la operación y el código del error, nunca datos ni credenciales.
 */
export class StorageUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageUnavailableError';
  }
}

export type HistoryScope = 'persistent' | 'process';

/**
 * Almacenamiento de la telemetría, con dos implementaciones: en memoria y PostgreSQL.
 * Los métodos son asíncronos y saveReport decide de forma atómica el resultado
 * (creado, duplicado, conflicto...). Pueden rechazar con StorageUnavailableError;
 * cualquier otro error es un defecto y termina en una respuesta 500.
 */
export interface TelemetryStore {
  /**
   * Alcance del historial (EA3-A4): 'persistent' sobrevive a los reinicios de la API (PostgreSQL);
   * 'process' solo abarca lo recibido desde el último inicio del proceso (memoria). La completitud
   * lo informa como limitación; no cambia ningún cálculo.
   */
  readonly historyScope: HistoryScope;
  /**
   * Verificación mínima de disponibilidad para GET /api/v1/health (EA3-A5). No lee ni escribe
   * datos. Rechaza con StorageUnavailableError si el almacenamiento no responde.
   */
  ping(): Promise<void>;
  saveReport(report: StoredReport): Promise<SaveReportResult>;
  /** Servidores conocidos, ordenados por daemonId. */
  listServers(): Promise<ServerRecord[]>;
  /** Historial de un servidor en orden cronológico de la muestra; vacío si el servidor no existe. */
  listReports(
    daemonId: string,
    query?: ListReportsQuery,
  ): Promise<StoredReport[]>;
  /** Límites del historial de un servidor; null si el servidor no existe (EA3-A2). */
  getHistoryBounds(daemonId: string): Promise<HistoryBounds | null>;
  /**
   * Agregados por intervalo de las muestras con from ≤ timestamp < to, solo de los intervalos con
   * muestras, en orden cronológico; vacío si el servidor no existe (EA3-A2).
   */
  aggregateReports(
    daemonId: string,
    query: AggregateReportsQuery,
  ): Promise<ReportBucketAggregate[]>;
  /**
   * Los `limit` puntos más recientes con from ≤ timestamp < before, en orden cronológico; vacío si
   * el servidor no existe (EA3-A4). Solo lee y transfiere dos campos por muestra.
   */
  listSamplePoints(
    daemonId: string,
    query: SamplePointsQuery,
  ): Promise<SamplePoint[]>;
}
