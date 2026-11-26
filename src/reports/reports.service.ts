import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AlertsService } from '../alerts/alerts.service';
import { CLOCK, type Clock } from '../common/clock';
import {
  type SaveReportResult,
  type StoredReport,
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../storage/telemetry-store';
import { ServerReportDto } from './dto/server-report.dto';

/** Tolerancia hacia el futuro de las fechas del Daemon respecto del reloj de la API. */
export const MAX_FUTURE_SKEW_MS = 5 * 60_000;
/** Antigüedad máxima de una muestra respecto del reloj de la API. */
export const MAX_REPORT_AGE_MS = 24 * 60 * 60_000;
/** Desfase (receivedAt − sentAt) a partir del cual se registra un aviso. */
export const CLOCK_SKEW_WARNING_MS = 5 * 60_000;

export interface ReportReceipt {
  readonly daemonId: string;
  /** resources.timestamp normalizado: identifica la muestra junto con daemonId. */
  readonly measuredAt: string;
  /** Recepción según la API; en un duplicado, la del reporte original. */
  readonly receivedAt: string;
  readonly outcome: 'created' | 'duplicate';
  /** Si la muestra es la más reciente del servidor. */
  readonly latest: boolean;
}

// Las fechas ya pasaron la validación estricta del DTO, por lo que siempre son válidas.
function toCanonicalIso(value: string): string {
  return new Date(value).toISOString();
}

@Injectable()
export class ReportsService {
  readonly #logger = new Logger('Reports');

  constructor(
    @Inject(TELEMETRY_STORE) private readonly store: TelemetryStore,
    @Inject(CLOCK) private readonly clock: Clock,
    // Opcional: sin él (pruebas unitarias del servicio) no se evalúan alertas.
    @Optional()
    @Inject(AlertsService)
    private readonly alerts?: AlertsService,
  ) {}

  /**
   * Aplica las reglas temporales, guarda el reporte y traduce el resultado del
   * almacenamiento. Lanza 422, 409 o 503 cuando el reporte no se acepta.
   * Después evalúa las alertas (B3) solo si el reporte es nuevo y es la muestra más reciente:
   * ni los duplicados ni los reportes desordenados cambian las alertas. Esa evaluación nunca
   * lanza, así que no altera la respuesta de un reporte ya guardado.
   */
  async receive(dto: ServerReportDto): Promise<ReportReceipt> {
    const now = this.clock.now();
    const report = this.#toStoredReport(dto, now);
    this.#assertTimeRules(report, now);

    const result = await this.store.saveReport(report);
    const receipt = this.#toReceipt(report, result);
    if (result.outcome === 'created' && result.latest) {
      await this.alerts?.onReportAccepted(report);
    }
    return receipt;
  }

  #toStoredReport(dto: ServerReportDto, now: Date): StoredReport {
    const sentAt = toCanonicalIso(dto.sentAt);
    return {
      daemonId: dto.daemonId,
      schemaVersion: dto.schemaVersion,
      intervalMs: dto.intervalMs,
      sentAt,
      receivedAt: now.toISOString(),
      clockSkewMs: now.getTime() - Date.parse(sentAt),
      resources: {
        cpuUsagePercent: dto.resources.cpuUsagePercent,
        memoryUsagePercent: dto.resources.memoryUsagePercent,
        diskUsagePercent: dto.resources.diskUsagePercent,
        timestamp: toCanonicalIso(dto.resources.timestamp),
      },
    };
  }

  #assertTimeRules(report: StoredReport, now: Date): void {
    const nowMs = now.getTime();
    const sentAtMs = Date.parse(report.sentAt);
    const measuredAtMs = Date.parse(report.resources.timestamp);
    const issues: string[] = [];

    if (measuredAtMs > sentAtMs) {
      issues.push('resources.timestamp no puede ser posterior a sentAt');
    }
    if (sentAtMs - nowMs > MAX_FUTURE_SKEW_MS) {
      issues.push(
        'sentAt está más de 5 minutos en el futuro respecto del reloj de la API',
      );
    }
    if (measuredAtMs - nowMs > MAX_FUTURE_SKEW_MS) {
      issues.push(
        'resources.timestamp está más de 5 minutos en el futuro respecto del reloj de la API',
      );
    }
    if (nowMs - measuredAtMs > MAX_REPORT_AGE_MS) {
      issues.push(
        'resources.timestamp tiene más de 24 horas de antigüedad respecto del reloj de la API',
      );
    }

    if (issues.length > 0) {
      this.#logger.warn(
        `Reporte rechazado (422) daemonId=${report.daemonId} muestra=${report.resources.timestamp}: ${issues.join('; ')}`,
      );
      throw new UnprocessableEntityException(issues);
    }

    // Un reloj atrasado se acepta para no ocultar al servidor; solo se deja constancia.
    if (Math.abs(report.clockSkewMs) > CLOCK_SKEW_WARNING_MS) {
      this.#logger.warn(
        `Desfase de reloj de ${report.clockSkewMs} ms en daemonId=${report.daemonId}`,
      );
    }
  }

  #toReceipt(report: StoredReport, result: SaveReportResult): ReportReceipt {
    const daemonId = report.daemonId;
    const measuredAt = report.resources.timestamp;

    switch (result.outcome) {
      case 'created':
        this.#logger.log(
          `Reporte guardado daemonId=${daemonId} muestra=${measuredAt} latest=${result.latest}`,
        );
        return {
          daemonId,
          measuredAt,
          receivedAt: report.receivedAt,
          outcome: 'created',
          latest: result.latest,
        };
      case 'duplicate':
        this.#logger.log(
          `Reporte duplicado daemonId=${daemonId} muestra=${measuredAt}`,
        );
        return {
          daemonId,
          measuredAt,
          receivedAt: result.original.receivedAt,
          outcome: 'duplicate',
          latest: result.latest,
        };
      case 'conflict':
        this.#logger.warn(
          `Reporte rechazado (409) daemonId=${daemonId} muestra=${measuredAt}: métricas distintas para la misma muestra`,
        );
        throw new ConflictException([
          `Ya existe un reporte de ${daemonId} con resources.timestamp ${measuredAt} y métricas distintas`,
        ]);
      case 'outside-retention':
        this.#logger.warn(
          `Reporte rechazado (422) daemonId=${daemonId} muestra=${measuredAt}: fuera del historial retenido`,
        );
        throw new UnprocessableEntityException([
          'resources.timestamp es anterior a todo el historial retenido para este servidor',
        ]);
      case 'server-limit':
        this.#logger.warn(
          `Reporte rechazado (503) daemonId=${daemonId}: se alcanzó el máximo de servidores`,
        );
        throw new ServiceUnavailableException([
          'Se alcanzó el máximo de servidores admitidos; no se pueden registrar servidores nuevos',
        ]);
    }
  }
}
