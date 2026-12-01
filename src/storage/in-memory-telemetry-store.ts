import {
  AggregateReportsQuery,
  assertStorableReport,
  bucketStartMs,
  HistoryBounds,
  ListReportsQuery,
  MetricTriple,
  normalizeAggregateQuery,
  normalizeSamplePointsQuery,
  ReportBucketAggregate,
  SamplePoint,
  SamplePointsQuery,
  SaveReportResult,
  ServerRecord,
  StoredReport,
  TelemetryStore,
} from './telemetry-store';

type Triple = { -readonly [K in keyof MetricTriple]: number };
const TRIPLE_KEYS = ['cpu', 'memory', 'disk'] as const;

export interface InMemoryTelemetryStoreOptions {
  /** Reportes conservados por servidor; al superarlo se descarta la muestra más antigua. */
  historyLimit: number;
  /** Servidores distintos admitidos. */
  maxServers: number;
}

interface ServerState {
  readonly daemonId: string;
  readonly firstSeenAt: string;
  lastContactAt: string;
  intervalMs: number;
  /** Ordenado por resources.timestamp, de la muestra más antigua a la más reciente. */
  readonly history: StoredReport[];
  readonly byTimestamp: Map<string, StoredReport>;
}

function sameMetrics(a: StoredReport, b: StoredReport): boolean {
  return (
    a.resources.cpuUsagePercent === b.resources.cpuUsagePercent &&
    a.resources.memoryUsagePercent === b.resources.memoryUsagePercent &&
    a.resources.diskUsagePercent === b.resources.diskUsagePercent
  );
}

// La última comunicación nunca retrocede: un receivedAt anterior (una solicitud concurrente
// que llega tarde o un reloj corregido hacia atrás) no la reemplaza. Las fechas ISO
// normalizadas se comparan como texto.
function recordContact(
  state: ServerState,
  receivedAt: string,
  intervalMs: number,
): void {
  if (receivedAt >= state.lastContactAt) {
    state.lastContactAt = receivedAt;
    state.intervalMs = intervalMs;
  }
}

function freezeReport(report: StoredReport): StoredReport {
  return Object.freeze({
    ...report,
    resources: Object.freeze({ ...report.resources }),
  });
}

// Primera posición cuyo timestamp es mayor que el indicado (búsqueda binaria).
function upperBound(
  history: readonly StoredReport[],
  timestamp: string,
): number {
  let low = 0;
  let high = history.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (history[mid].resources.timestamp <= timestamp) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function lowerBound(
  history: readonly StoredReport[],
  timestamp: string,
): number {
  let low = 0;
  let high = history.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (history[mid].resources.timestamp < timestamp) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * Almacenamiento en memoria del proceso. Todo se pierde al reiniciar la API.
 * Cada operación es síncrona por dentro: en el único hilo de Node.js no hay
 * dos operaciones intercaladas, por lo que cada resultado es atómico.
 * Los reportes se guardan congelados y se devuelven sin copiar.
 */
export class InMemoryTelemetryStore implements TelemetryStore {
  /** Solo lo recibido desde el último inicio del proceso (EA3-A4). */
  readonly historyScope = 'process' as const;
  readonly #historyLimit: number;
  readonly #maxServers: number;
  readonly #servers = new Map<string, ServerState>();

  constructor({ historyLimit, maxServers }: InMemoryTelemetryStoreOptions) {
    if (!Number.isInteger(historyLimit) || historyLimit < 1) {
      throw new RangeError(
        `historyLimit debe ser un entero positivo; se recibió ${historyLimit}`,
      );
    }
    if (!Number.isInteger(maxServers) || maxServers < 1) {
      throw new RangeError(
        `maxServers debe ser un entero positivo; se recibió ${maxServers}`,
      );
    }
    this.#historyLimit = historyLimit;
    this.#maxServers = maxServers;
  }

  /** La memoria siempre está disponible mientras el proceso vive. */
  ping(): Promise<void> {
    return Promise.resolve();
  }

  saveReport(input: StoredReport): Promise<SaveReportResult> {
    // EA3-A5: las mismas reglas que las restricciones CHECK de PostgreSQL.
    try {
      assertStorableReport(input);
    } catch (error) {
      return Promise.reject(error as Error);
    }
    return Promise.resolve(this.#save(freezeReport(input)));
  }

  listServers(): Promise<ServerRecord[]> {
    const records = [...this.#servers.values()]
      .sort((a, b) => (a.daemonId < b.daemonId ? -1 : 1))
      .map((state) => this.#toRecord(state));
    return Promise.resolve(records);
  }

  listReports(
    daemonId: string,
    { from, to, before, limit }: ListReportsQuery = {},
  ): Promise<StoredReport[]> {
    const state = this.#servers.get(daemonId);
    if (state === undefined) {
      return Promise.resolve([]);
    }
    const start = from === undefined ? 0 : lowerBound(state.history, from);
    let end =
      to === undefined ? state.history.length : upperBound(state.history, to);
    // before es exclusivo: termina en la primera muestra con timestamp ≥ before.
    if (before !== undefined) {
      end = Math.min(end, lowerBound(state.history, before));
    }
    const range = state.history.slice(start, Math.max(start, end));
    return Promise.resolve(
      limit === undefined
        ? range
        : range.slice(Math.max(0, range.length - limit)),
    );
  }

  getHistoryBounds(daemonId: string): Promise<HistoryBounds | null> {
    const state = this.#servers.get(daemonId);
    if (state === undefined) {
      return Promise.resolve(null);
    }
    const { history } = state;
    return Promise.resolve({
      firstSeenAt: state.firstSeenAt,
      oldestMeasuredAt: history[0]?.resources.timestamp ?? null,
      newestMeasuredAt: history.at(-1)?.resources.timestamp ?? null,
    });
  }

  /** Búsqueda binaria sobre el historial ordenado; copia solo los dos campos (EA3-A4). */
  listSamplePoints(
    daemonId: string,
    query: SamplePointsQuery,
  ): Promise<SamplePoint[]> {
    let normalized: SamplePointsQuery;
    try {
      normalized = normalizeSamplePointsQuery(query);
    } catch (error) {
      return Promise.reject(error as Error);
    }
    const state = this.#servers.get(daemonId);
    if (state === undefined) {
      return Promise.resolve([]);
    }
    const { from, before, limit } = normalized;
    const start = from === undefined ? 0 : lowerBound(state.history, from);
    const end = Math.max(start, lowerBound(state.history, before));
    return Promise.resolve(
      state.history.slice(Math.max(start, end - limit), end).map((report) => ({
        timestamp: report.resources.timestamp,
        intervalMs: report.intervalMs,
      })),
    );
  }

  /**
   * Recorre solo las muestras del rango (búsqueda binaria sobre el historial ordenado del
   * servidor), sin copiarlo ni ordenarlo, y suma en orden cronológico como PostgreSQL.
   */
  aggregateReports(
    daemonId: string,
    query: AggregateReportsQuery,
  ): Promise<ReportBucketAggregate[]> {
    let normalized: AggregateReportsQuery;
    try {
      normalized = normalizeAggregateQuery(query);
    } catch (error) {
      return Promise.reject(error as Error);
    }
    const state = this.#servers.get(daemonId);
    if (state === undefined) {
      return Promise.resolve([]);
    }
    const { history } = state;
    const end = lowerBound(history, normalized.to);
    const buckets: ReportBucketAggregate[] = [];
    let current:
      | { start: number; count: number; sum: Triple; min: Triple; max: Triple }
      | undefined;
    const flush = () => {
      if (current === undefined) return;
      buckets.push({
        start: new Date(current.start).toISOString(),
        count: current.count,
        sum: { ...current.sum },
        min: { ...current.min },
        max: { ...current.max },
      });
    };
    for (let i = lowerBound(history, normalized.from); i < end; i += 1) {
      const { resources } = history[i];
      const start = bucketStartMs(
        Date.parse(resources.timestamp),
        normalized.bucketMs,
      );
      const values: Triple = {
        cpu: resources.cpuUsagePercent,
        memory: resources.memoryUsagePercent,
        disk: resources.diskUsagePercent,
      };
      if (current === undefined || current.start !== start) {
        flush();
        current = {
          start,
          count: 1,
          sum: { ...values },
          min: { ...values },
          max: { ...values },
        };
        continue;
      }
      current.count += 1;
      for (const key of TRIPLE_KEYS) {
        current.sum[key] += values[key];
        current.min[key] = Math.min(current.min[key], values[key]);
        current.max[key] = Math.max(current.max[key], values[key]);
      }
    }
    flush();
    return Promise.resolve(buckets);
  }

  #save(report: StoredReport): SaveReportResult {
    const { daemonId, receivedAt, intervalMs } = report;
    const timestamp = report.resources.timestamp;
    let state = this.#servers.get(daemonId);

    if (state !== undefined) {
      const existing = state.byTimestamp.get(timestamp);
      if (existing !== undefined) {
        if (!sameMetrics(existing, report)) {
          return { outcome: 'conflict' };
        }
        // Un reenvío de la misma muestra demuestra que el Daemon sigue comunicándose.
        recordContact(state, receivedAt, intervalMs);
        return {
          outcome: 'duplicate',
          original: existing,
          latest: existing === state.history[state.history.length - 1],
        };
      }
      if (
        state.history.length >= this.#historyLimit &&
        timestamp < state.history[0].resources.timestamp
      ) {
        return { outcome: 'outside-retention' };
      }
    } else {
      if (this.#servers.size >= this.#maxServers) {
        return { outcome: 'server-limit' };
      }
      state = {
        daemonId,
        firstSeenAt: receivedAt,
        lastContactAt: receivedAt,
        intervalMs,
        history: [],
        byTimestamp: new Map(),
      };
      this.#servers.set(daemonId, state);
    }

    // Lo habitual es que el reporte llegue en orden y se agregue al final.
    const index = upperBound(state.history, timestamp);
    state.history.splice(index, 0, report);
    state.byTimestamp.set(timestamp, report);
    recordContact(state, receivedAt, intervalMs);

    if (state.history.length > this.#historyLimit) {
      const evicted = state.history.shift();
      if (evicted !== undefined) {
        state.byTimestamp.delete(evicted.resources.timestamp);
      }
    }

    return {
      outcome: 'created',
      latest: report === state.history[state.history.length - 1],
    };
  }

  #toRecord(state: ServerState): ServerRecord {
    return Object.freeze({
      daemonId: state.daemonId,
      firstSeenAt: state.firstSeenAt,
      lastContactAt: state.lastContactAt,
      intervalMs: state.intervalMs,
      latestReport: state.history[state.history.length - 1],
    });
  }
}
