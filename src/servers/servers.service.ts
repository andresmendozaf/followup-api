import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock';
import {
  type ServerRecord,
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../storage/telemetry-store';
import {
  computeServerStatus,
  OFFLINE_AFTER_MISSED_INTERVALS,
  type ServerStatus,
} from './server-status';

/** Última muestra del servidor; `resources` respeta el contrato SystemMetrics. */
export interface LatestReportView {
  readonly sentAt: string;
  readonly receivedAt: string;
  readonly clockSkewMs: number;
  readonly resources: {
    readonly cpuUsagePercent: number;
    readonly memoryUsagePercent: number;
    readonly diskUsagePercent: number;
    readonly timestamp: string;
  };
}

export interface ServerView {
  readonly daemonId: string;
  readonly status: ServerStatus;
  readonly firstSeenAt: string;
  readonly lastContactAt: string;
  readonly intervalMs: number;
  readonly offlineAt: string;
  readonly latestReport: LatestReportView;
}

/** Cuerpo de GET /api/v1/servers. */
export interface ServerListView {
  /** Instante del reloj de la API con el que se calcularon los estados. */
  readonly generatedAt: string;
  readonly offlineAfterMissedIntervals: number;
  readonly servers: readonly ServerView[];
}

// Se eligen los campos de forma explícita para no exponer detalles del almacenamiento
// (schemaVersion, daemonId del reporte...) y mantener el contrato con cualquier implementación.
function toView(record: ServerRecord, now: Date): ServerView {
  const { status, offlineAt } = computeServerStatus(record, now);
  const { sentAt, receivedAt, clockSkewMs, resources } = record.latestReport;
  return {
    daemonId: record.daemonId,
    status,
    firstSeenAt: record.firstSeenAt,
    lastContactAt: record.lastContactAt,
    intervalMs: record.intervalMs,
    offlineAt,
    latestReport: {
      sentAt,
      receivedAt,
      clockSkewMs,
      resources: {
        cpuUsagePercent: resources.cpuUsagePercent,
        memoryUsagePercent: resources.memoryUsagePercent,
        diskUsagePercent: resources.diskUsagePercent,
        timestamp: resources.timestamp,
      },
    },
  };
}

@Injectable()
export class ServersService {
  constructor(
    @Inject(TELEMETRY_STORE) private readonly store: TelemetryStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Solo lee: consultar no modifica el almacenamiento. */
  async list(): Promise<ServerListView> {
    // Un único instante para todos los servidores: la respuesta es coherente consigo misma.
    const now = this.clock.now();
    const records = await this.store.listServers();
    return {
      generatedAt: now.toISOString(),
      offlineAfterMissedIntervals: OFFLINE_AFTER_MISSED_INTERVALS,
      servers: records.map((record) => toView(record, now)),
    };
  }
}
