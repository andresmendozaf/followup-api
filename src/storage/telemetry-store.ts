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
  /** Máximo de reportes; se devuelven los más recientes del rango. */
  readonly limit?: number;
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

/**
 * Almacenamiento de la telemetría, con dos implementaciones: en memoria y PostgreSQL.
 * Los métodos son asíncronos y saveReport decide de forma atómica el resultado
 * (creado, duplicado, conflicto...). Pueden rechazar con StorageUnavailableError;
 * cualquier otro error es un defecto y termina en una respuesta 500.
 */
export interface TelemetryStore {
  saveReport(report: StoredReport): Promise<SaveReportResult>;
  /** Servidores conocidos, ordenados por daemonId. */
  listServers(): Promise<ServerRecord[]>;
  /** Historial de un servidor en orden cronológico de la muestra; vacío si el servidor no existe. */
  listReports(
    daemonId: string,
    query?: ListReportsQuery,
  ): Promise<StoredReport[]>;
}
