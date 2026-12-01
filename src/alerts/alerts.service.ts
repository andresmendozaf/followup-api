import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';
import {
  ALERT_STORE,
  type AlertKind,
  type AlertSeverity,
  type AlertStore,
  type ListAlertsQuery,
  type StoredAlert,
} from '../storage/alert-store';
import {
  type ServerRecord,
  type StoredReport,
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../storage/telemetry-store';
import {
  ANOMALY_METRICS,
  type AnomalyMetric,
  evaluateAnomalies,
  requiredSamples,
} from './anomaly-rules';
import { encodeAlertCursor, normalizeAlertFilters } from './alert-cursor';
import { evaluateConnectivity } from './connectivity-rules';

/** Tipo de alerta de cada métrica del motor de anomalías. */
export const METRIC_ALERT_KIND: Readonly<Record<AnomalyMetric, AlertKind>> = {
  cpu: 'cpu_high',
  memory: 'memory_high',
  disk: 'disk_high',
};

/** Severidad fija por tipo (decisión DP4 de B1). */
export const ALERT_SEVERITY: Readonly<Record<AlertKind, AlertSeverity>> = {
  cpu_high: 'warning',
  memory_high: 'warning',
  disk_high: 'warning',
  offline: 'critical',
};

/** Cambio aplicado a una alerta durante una evaluación. */
export interface AlertChange {
  readonly action: 'opened' | 'resolved';
  readonly alert: StoredAlert;
}

export interface SweepResult {
  /** Otra instancia de la API estaba barriendo: esta no hizo nada. */
  readonly skipped: boolean;
  /** Servidores revisados. */
  readonly servers: number;
  /** Servidores cuya evaluación falló; se reintentan en el próximo barrido. */
  readonly failures: number;
  readonly changes: readonly AlertChange[];
}

/** Nombre del bloqueo que impide dos barridos a la vez (también entre instancias). */
export const SWEEP_LOCK = 'alert-sweep';

/** Alerta en la respuesta de GET /api/v1/alerts (B4). */
export interface AlertView {
  readonly id: string;
  readonly daemonId: string;
  readonly kind: AlertKind;
  readonly severity: AlertSeverity;
  readonly status: StoredAlert['status'];
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly observedValue: number | null;
  readonly threshold: number | null;
}

/** Cuerpo de GET /api/v1/alerts. */
export interface AlertListView {
  /** Instante del reloj de la API en que se generó la respuesta. */
  readonly generatedAt: string;
  readonly alerts: readonly AlertView[];
  /** EA3-A3: cursor (before) de la página siguiente, o null si no hay más. */
  readonly nextCursor: string | null;
}

// Campos elegidos de forma explícita: el contrato HTTP no depende del almacenamiento.
function toAlertView(alert: StoredAlert): AlertView {
  return {
    id: alert.id,
    daemonId: alert.daemonId,
    kind: alert.kind,
    severity: alert.severity,
    status: alert.status,
    detectedAt: alert.detectedAt,
    resolvedAt: alert.resolvedAt,
    observedValue: alert.observedValue,
    threshold: alert.threshold,
  };
}

/**
 * Aplica el motor de B2 sobre los datos guardados y mantiene las alertas.
 *
 * Consistencia (B3):
 * - Cada evaluación lee el estado desde el almacenamiento (últimas N muestras y alertas activas)
 *   en lugar de usar el reporte recibido: el resultado depende solo de los datos guardados, por
 *   lo que repetirla es idempotente y la última evaluación siempre deja el estado correcto.
 * - Las evaluaciones de un mismo servidor se ejecutan de a una en esta instancia (cola por
 *   daemonId), tanto las de POST /reports como las del barrido.
 * - El índice único parcial (o el mapa en memoria) impide dos alertas activas del mismo tipo,
 *   aunque evalúen a la vez varias instancias.
 * - El barrido periódico reevalúa todos los servidores: recupera cualquier evaluación que haya
 *   fallado o quedado a medias (caída de PostgreSQL, reinicio) sin esperar a otro reporte.
 */
@Injectable()
export class AlertsService {
  readonly #logger = new Logger('Alerts');
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(TELEMETRY_STORE) private readonly telemetry: TelemetryStore,
    @Inject(ALERT_STORE) private readonly alerts: AlertStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Después de guardar un reporte nuevo que es la muestra más reciente del servidor. Nunca
   * lanza: el reporte ya está guardado y su respuesta HTTP no depende de las alertas. Si falla,
   * lo registra y el próximo barrido vuelve a evaluar el servidor.
   */
  async onReportAccepted(report: StoredReport): Promise<void> {
    try {
      await this.#serialized(report.daemonId, async () => {
        const active = await this.alerts.listActiveAlerts(report.daemonId);
        return [
          ...(await this.#evaluatePerformance(report.daemonId, active)),
          ...(await this.#resolveOfflineOnContact(
            report.daemonId,
            report.receivedAt,
            active,
          )),
        ];
      });
    } catch (error) {
      this.#logger.warn(
        `Evaluación de alertas pendiente daemonId=${report.daemonId}: ${reasonOf(error)}; se reintentará en el próximo barrido`,
      );
    }
  }

  /**
   * Consulta del historial para GET /api/v1/alerts (B4). Solo lee: no evalúa, no abre ni
   * resuelve alertas. Los filtros ya fueron validados por AlertQueryDto.
   */
  async list(
    query: ListAlertsQuery & { readonly limit: number },
  ): Promise<AlertListView> {
    const generatedAt = this.clock.now().toISOString();
    // EA3-A3: limit + 1 indica si hay otra página sin contar el total. El cursor se construye con
    // la última alerta DEVUELTA (no con la adicional, que se omitiría en la página siguiente).
    const found = await this.alerts.listAlerts({
      ...query,
      limit: query.limit + 1,
    });
    const page = found.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor =
      found.length > query.limit && last !== undefined
        ? encodeAlertCursor(normalizeAlertFilters(query), {
            detectedAt: last.detectedAt,
            id: last.id,
          })
        : null;
    return { generatedAt, alerts: page.map(toAlertView), nextCursor };
  }

  /**
   * Reevalúa la conectividad y el rendimiento de todos los servidores con el reloj de la API.
   * Solo una instancia barre a la vez; si otra lo está haciendo, devuelve skipped. Lanza
   * StorageUnavailableError si no puede leer la lista de servidores.
   */
  async sweep(): Promise<SweepResult> {
    const result = await this.alerts.runExclusive(SWEEP_LOCK, () =>
      this.#sweepAll(),
    );
    return result.acquired
      ? result.value
      : { skipped: true, servers: 0, failures: 0, changes: [] };
  }

  async #sweepAll(): Promise<SweepResult> {
    const now = this.clock.now();
    const servers = await this.telemetry.listServers();
    const changes: AlertChange[] = [];
    let failures = 0;
    for (const server of servers) {
      try {
        changes.push(
          ...(await this.#serialized(server.daemonId, async () => {
            const active = await this.alerts.listActiveAlerts(server.daemonId);
            return [
              ...(await this.#evaluateConnectivity(server, active, now)),
              ...(await this.#evaluatePerformance(server.daemonId, active)),
            ];
          })),
        );
      } catch (error) {
        failures += 1;
        this.#logger.warn(
          `Barrido de alertas: no se pudo evaluar daemonId=${server.daemonId}: ${reasonOf(error)}`,
        );
      }
    }
    return { skipped: false, servers: servers.length, failures, changes };
  }

  // Anomalías de rendimiento a partir de las últimas N muestras guardadas.
  async #evaluatePerformance(
    daemonId: string,
    active: readonly StoredAlert[],
  ): Promise<AlertChange[]> {
    const rules = this.config.alerts;
    const reports = await this.telemetry.listReports(daemonId, {
      limit: requiredSamples(rules),
    });
    const activeMetrics = new Set(
      ANOMALY_METRICS.filter((metric) =>
        active.some((alert) => alert.kind === METRIC_ALERT_KIND[metric]),
      ),
    );
    const { decisions } = evaluateAnomalies(
      reports.map((report) => report.resources),
      activeMetrics,
      rules,
    );
    // listReports devuelve orden cronológico de la muestra: la última es la más reciente.
    const latest = reports.at(-1);
    const changes: AlertChange[] = [];
    for (const decision of decisions) {
      if (latest === undefined) break;
      const kind = METRIC_ALERT_KIND[decision.metric];
      if (decision.action === 'open') {
        const result = await this.alerts.openAlert({
          id: randomUUID(),
          daemonId,
          kind,
          severity: ALERT_SEVERITY[kind],
          // Momento de la API en que se recibió la muestra que completó la racha: el mismo
          // aunque la apertura la haga más tarde el barrido de recuperación.
          detectedAt: latest.receivedAt,
          observedValue: decision.observedValue,
          threshold: decision.threshold,
        });
        if (result.outcome === 'opened') {
          changes.push(this.#log({ action: 'opened', alert: result.alert }));
        }
      } else if (decision.action === 'resolve') {
        const result = await this.alerts.resolveAlert(
          daemonId,
          kind,
          latest.receivedAt,
        );
        if (result.outcome === 'resolved') {
          changes.push(this.#log({ action: 'resolved', alert: result.alert }));
        }
      }
    }
    return changes;
  }

  // Conectividad según la regla de 3 intervalos. Una alerta offline solo se resuelve con
  // evidencia de contacto posterior a su detección, nunca porque el reloj retroceda.
  async #evaluateConnectivity(
    server: ServerRecord,
    active: readonly StoredAlert[],
    now: Date,
  ): Promise<AlertChange[]> {
    const offline = active.find((alert) => alert.kind === 'offline');
    const decision = evaluateConnectivity(server, offline !== undefined, now);
    if (decision.action === 'open') {
      const result = await this.alerts.openAlert({
        id: randomUUID(),
        daemonId: server.daemonId,
        kind: 'offline',
        severity: ALERT_SEVERITY.offline,
        detectedAt: decision.offlineAt,
        observedValue: null,
        threshold: null,
      });
      return result.outcome === 'opened'
        ? [this.#log({ action: 'opened', alert: result.alert })]
        : [];
    }
    if (decision.action === 'resolve' && offline !== undefined) {
      return this.#resolveOfflineOnContact(
        server.daemonId,
        decision.lastContactAt,
        active,
      );
    }
    return [];
  }

  async #resolveOfflineOnContact(
    daemonId: string,
    contactAt: string,
    active: readonly StoredAlert[],
  ): Promise<AlertChange[]> {
    const offline = active.find((alert) => alert.kind === 'offline');
    if (
      offline === undefined ||
      Date.parse(contactAt) <= Date.parse(offline.detectedAt)
    ) {
      return [];
    }
    const result = await this.alerts.resolveAlert(
      daemonId,
      'offline',
      contactAt,
    );
    return result.outcome === 'resolved'
      ? [this.#log({ action: 'resolved', alert: result.alert })]
      : [];
  }

  #log(change: AlertChange): AlertChange {
    const { alert } = change;
    const value =
      alert.observedValue === null
        ? ''
        : ` valor=${alert.observedValue} umbral=${alert.threshold}`;
    this.#logger.log(
      change.action === 'opened'
        ? `Alerta abierta daemonId=${alert.daemonId} tipo=${alert.kind} severidad=${alert.severity} detectada=${alert.detectedAt}${value}`
        : `Alerta resuelta daemonId=${alert.daemonId} tipo=${alert.kind} resuelta=${alert.resolvedAt}`,
    );
    return change;
  }

  // Ejecuta `work` después de las evaluaciones anteriores del mismo servidor en esta instancia.
  #serialized<T>(daemonId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(daemonId) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(daemonId, tail);
    void tail.then(() => {
      if (this.#queues.get(daemonId) === tail) this.#queues.delete(daemonId);
    });
    return run;
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
