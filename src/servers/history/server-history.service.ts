import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock';
import {
  type HistoryBounds,
  type ReportBucketAggregate,
  type StoredReport,
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../../storage/telemetry-store';
import type { LatestReportView } from '../servers.service';
import {
  COMPLETENESS_RANGE_MESSAGE,
  type CompletenessResult,
  computeCompleteness,
  MAX_COMPLETENESS_RANGE_MS,
  MAX_COMPLETENESS_SAMPLES,
  tooManySamplesMessage,
} from './completeness-rules';
import {
  availabilityOf,
  bucketWindows,
  countBuckets,
  DEFAULT_REPORTS_LIMIT,
  DEFAULT_STATISTICS_BUCKET,
  encodeCursor,
  type HistoryAvailability,
  HistoryQueryError,
  MAX_STATISTICS_BUCKETS,
  maxBucketsMessage,
  resolvePageRange,
  resolveRange,
  roundTo2,
  STATISTICS_BUCKETS,
  type StatisticsBucket,
} from './history-rules';

/** Cuerpo de GET /api/v1/servers/:daemonId/reports. */
export interface ReportHistoryView {
  readonly daemonId: string;
  /** Rango efectivo [from, to) de la consulta (con los valores predeterminados aplicados). */
  readonly from: string;
  readonly to: string;
  readonly availability: HistoryAvailability;
  /** Reportes del rango, del más reciente al más antiguo; misma forma que latestReport de /servers. */
  readonly reports: readonly LatestReportView[];
  /** Cursor para la página siguiente (parámetro before), o null si no hay más. */
  readonly nextCursor: string | null;
}

export interface MetricStatisticsView {
  readonly avg: number | null;
  readonly min: number | null;
  readonly max: number | null;
}

export interface StatisticsBucketView {
  /** Cobertura efectiva del intervalo dentro del rango pedido: [from, to). */
  readonly from: string;
  readonly to: string;
  /** true si el rango pedido recorta el intervalo alineado (solo en los extremos). */
  readonly partial: boolean;
  readonly count: number;
  readonly cpu: MetricStatisticsView;
  readonly memory: MetricStatisticsView;
  readonly disk: MetricStatisticsView;
}

/** Cuerpo de GET /api/v1/servers/:daemonId/statistics. */
export interface StatisticsView {
  readonly daemonId: string;
  readonly from: string;
  readonly to: string;
  readonly bucket: StatisticsBucket;
  readonly availability: HistoryAvailability;
  readonly buckets: readonly StatisticsBucketView[];
}

/**
 * Cuerpo de GET /api/v1/servers/:daemonId/completeness (EA3-A4): rango pedido, resultado del
 * cálculo (completeness-rules.ts) y la disponibilidad del historial de EA3-A2, sin cambios.
 */
export interface CompletenessView extends CompletenessResult {
  readonly daemonId: string;
  readonly from: string;
  readonly to: string;
  readonly availability: HistoryAvailability;
}

// Misma selección explícita de campos que GET /servers (latestReport).
function toReportView(report: StoredReport): LatestReportView {
  const { sentAt, receivedAt, clockSkewMs, resources } = report;
  return {
    sentAt,
    receivedAt,
    clockSkewMs,
    resources: {
      cpuUsagePercent: resources.cpuUsagePercent,
      memoryUsagePercent: resources.memoryUsagePercent,
      diskUsagePercent: resources.diskUsagePercent,
      timestamp: resources.timestamp,
    },
  };
}

const EMPTY: MetricStatisticsView = { avg: null, min: null, max: null };

function metricView(
  aggregate: ReportBucketAggregate,
  key: 'cpu' | 'memory' | 'disk',
): MetricStatisticsView {
  return {
    // Promedio simple de las muestras disponibles (no ponderado por tiempo).
    avg: roundTo2(aggregate.sum[key] / aggregate.count),
    min: roundTo2(aggregate.min[key]),
    max: roundTo2(aggregate.max[key]),
  };
}

/**
 * Histórico y estadísticas por dispositivo (EA3-A2). Solo lee: ninguna consulta crea servidores
 * ni modifica el almacenamiento. El tiempo de los valores predeterminados lo da CLOCK.
 */
@Injectable()
export class ServerHistoryService {
  constructor(
    @Inject(TELEMETRY_STORE) private readonly store: TelemetryStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async reports(
    daemonId: string,
    query: { from?: string; to?: string; limit?: number; before?: string },
  ): Promise<ReportHistoryView> {
    const { range, before } = this.#validated(() =>
      resolvePageRange(daemonId, query, this.clock.now()),
    );
    const bounds = await this.#boundsOrNotFound(daemonId);
    const limit = query.limit ?? DEFAULT_REPORTS_LIMIT;
    // Uno más que el límite: indica si hay otra página sin contar todo el rango.
    const found = await this.store.listReports(daemonId, {
      from: range.from,
      before: before ?? range.to,
      limit: limit + 1,
    });
    const newestFirst = [...found].reverse();
    const page = newestFirst.slice(0, limit);
    const nextCursor =
      newestFirst.length > limit
        ? encodeCursor(
            daemonId,
            range,
            page[page.length - 1].resources.timestamp,
          )
        : null;
    return {
      daemonId,
      from: range.from,
      to: range.to,
      availability: availabilityOf(bounds, range),
      reports: page.map(toReportView),
      nextCursor,
    };
  }

  async statistics(
    daemonId: string,
    query: { from?: string; to?: string; bucket?: StatisticsBucket },
  ): Promise<StatisticsView> {
    const bucket = query.bucket ?? DEFAULT_STATISTICS_BUCKET;
    const bucketMs = STATISTICS_BUCKETS[bucket];
    const range = this.#validated(() =>
      resolveRange(query.from, query.to, this.clock.now()),
    );
    // El límite se comprueba antes de consultar el almacenamiento o generar los intervalos.
    const count = countBuckets(range, bucketMs);
    if (count > MAX_STATISTICS_BUCKETS) {
      throw new BadRequestException([maxBucketsMessage(count)]);
    }
    const bounds = await this.#boundsOrNotFound(daemonId);
    const aggregates = await this.store.aggregateReports(daemonId, {
      ...range,
      bucketMs,
    });
    const byStart = new Map(aggregates.map((a) => [a.start, a]));
    return {
      daemonId,
      from: range.from,
      to: range.to,
      bucket,
      availability: availabilityOf(bounds, range),
      buckets: bucketWindows(range, bucketMs).map((window) => {
        const aggregate = byStart.get(window.start);
        return {
          from: window.from,
          to: window.to,
          partial: window.partial,
          count: aggregate?.count ?? 0,
          cpu: aggregate ? metricView(aggregate, 'cpu') : EMPTY,
          memory: aggregate ? metricView(aggregate, 'memory') : EMPTY,
          disk: aggregate ? metricView(aggregate, 'disk') : EMPTY,
        };
      }),
    };
  }

  /**
   * Completitud del monitoreo (EA3-A4). Solo lee: no crea dispositivos, no abre ni resuelve
   * alertas y no usa las alertas de conectividad para el cálculo. Dos lecturas de puntos livianos:
   * la última muestra anterior a from (ancla) y las del rango, como máximo MAX_COMPLETENESS_SAMPLES.
   */
  async completeness(
    daemonId: string,
    query: { from?: string; to?: string },
  ): Promise<CompletenessView> {
    const now = this.clock.now();
    const range = this.#validated(() =>
      resolveRange(query.from, query.to, now),
    );
    if (
      Date.parse(range.to) - Date.parse(range.from) >
      MAX_COMPLETENESS_RANGE_MS
    ) {
      throw new BadRequestException([COMPLETENESS_RANGE_MESSAGE]);
    }
    const bounds = await this.#boundsOrNotFound(daemonId);
    const [anchor] = await this.store.listSamplePoints(daemonId, {
      before: range.from,
      limit: 1,
    });
    const samples = await this.store.listSamplePoints(daemonId, {
      from: range.from,
      before: range.to,
      limit: MAX_COMPLETENESS_SAMPLES + 1,
    });
    if (samples.length > MAX_COMPLETENESS_SAMPLES) {
      throw new BadRequestException([tooManySamplesMessage()]);
    }
    const result = computeCompleteness({
      range,
      now,
      anchor: anchor ?? null,
      samples,
      historyScope: this.store.historyScope,
    });
    return {
      daemonId,
      from: range.from,
      to: range.to,
      ...result,
      availability: availabilityOf(bounds, range),
    };
  }

  #validated<T>(resolve: () => T): T {
    try {
      return resolve();
    } catch (error) {
      if (error instanceof HistoryQueryError) {
        throw new BadRequestException([error.message]);
      }
      throw error;
    }
  }

  async #boundsOrNotFound(daemonId: string): Promise<HistoryBounds> {
    const bounds = await this.store.getHistoryBounds(daemonId);
    if (bounds === null) {
      throw new NotFoundException([
        `No existe el dispositivo ${daemonId}: no ha enviado ningún reporte aceptado`,
      ]);
    }
    return bounds;
  }
}
