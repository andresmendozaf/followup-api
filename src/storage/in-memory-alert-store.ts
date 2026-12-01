import {
  AlertKind,
  AlertStore,
  compareAlertsByServerAndKind,
  compareAlertsNewestFirst,
  ExclusiveResult,
  isAfterPosition,
  overlapsActivePeriod,
  ListAlertsQuery,
  normalizeListAlertsQuery,
  OpenAlertInput,
  OpenAlertResult,
  ResolveAlertResult,
  StoredAlert,
} from './alert-store';

/** Alertas resueltas que se conservan por servidor; al superarlo se descarta la más antigua. */
export const DEFAULT_RESOLVED_ALERTS_PER_SERVER = 1000;

export interface InMemoryAlertStoreOptions {
  readonly resolvedPerServer?: number;
}

/**
 * Alertas en la memoria del proceso: se pierden al reiniciar, como la telemetría con
 * STORAGE=memory. Cada operación es síncrona por dentro, así que es atómica en el único hilo de
 * Node.js. No verifica que el servidor exista (en PostgreSQL lo hace la clave foránea): las
 * alertas solo se abren para servidores registrados. Las alertas se devuelven congeladas.
 */
export class InMemoryAlertStore implements AlertStore {
  readonly #resolvedPerServer: number;
  /** daemonId → tipo → alerta activa. */
  readonly #active = new Map<string, Map<AlertKind, StoredAlert>>();
  /** daemonId → alertas resueltas, de la más antigua a la más reciente resolución. */
  readonly #resolved = new Map<string, StoredAlert[]>();
  readonly #locks = new Set<string>();

  constructor({
    resolvedPerServer = DEFAULT_RESOLVED_ALERTS_PER_SERVER,
  }: InMemoryAlertStoreOptions = {}) {
    if (!Number.isInteger(resolvedPerServer) || resolvedPerServer < 1) {
      throw new RangeError(
        `resolvedPerServer debe ser un entero positivo; se recibió ${resolvedPerServer}`,
      );
    }
    this.#resolvedPerServer = resolvedPerServer;
  }

  openAlert(input: OpenAlertInput): Promise<OpenAlertResult> {
    let byKind = this.#active.get(input.daemonId);
    const existing = byKind?.get(input.kind);
    if (existing !== undefined) {
      return Promise.resolve({ outcome: 'already-active', alert: existing });
    }
    const alert: StoredAlert = Object.freeze({
      id: input.id,
      daemonId: input.daemonId,
      kind: input.kind,
      severity: input.severity,
      status: 'active',
      detectedAt: new Date(input.detectedAt).toISOString(),
      resolvedAt: null,
      observedValue: input.observedValue,
      threshold: input.threshold,
    });
    if (byKind === undefined) {
      byKind = new Map();
      this.#active.set(input.daemonId, byKind);
    }
    byKind.set(input.kind, alert);
    return Promise.resolve({ outcome: 'opened', alert });
  }

  resolveAlert(
    daemonId: string,
    kind: AlertKind,
    resolvedAt: string,
  ): Promise<ResolveAlertResult> {
    const byKind = this.#active.get(daemonId);
    const active = byKind?.get(kind);
    if (byKind === undefined || active === undefined) {
      return Promise.resolve({ outcome: 'not-active' });
    }
    const requested = new Date(resolvedAt).toISOString();
    const alert: StoredAlert = Object.freeze({
      ...active,
      status: 'resolved',
      // Nunca antes de la detección (CHECK alerts_resolved_after_detected en PostgreSQL).
      resolvedAt: requested < active.detectedAt ? active.detectedAt : requested,
    });
    byKind.delete(kind);
    if (byKind.size === 0) this.#active.delete(daemonId);
    const history = this.#resolved.get(daemonId) ?? [];
    history.push(alert);
    if (history.length > this.#resolvedPerServer) history.shift();
    this.#resolved.set(daemonId, history);
    return Promise.resolve({ outcome: 'resolved', alert });
  }

  listActiveAlerts(daemonId?: string): Promise<StoredAlert[]> {
    const groups =
      daemonId === undefined
        ? [...this.#active.values()]
        : [this.#active.get(daemonId) ?? new Map<AlertKind, StoredAlert>()];
    return Promise.resolve(
      groups
        .flatMap((byKind) => [...byKind.values()])
        .sort(compareAlertsByServerAndKind),
    );
  }

  listAlerts(query: ListAlertsQuery = {}): Promise<StoredAlert[]> {
    // Misma validación y normalización que PostgreSQL; las fechas ISO normalizadas se
    // comparan como texto.
    let normalized: ListAlertsQuery;
    try {
      normalized = normalizeListAlertsQuery(query);
    } catch (error) {
      return Promise.reject(error as Error);
    }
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
    } = normalized;
    const active =
      status === 'resolved'
        ? []
        : this.#activeOf(daemonId).flatMap((byKind) => [...byKind.values()]);
    const resolved =
      status === 'active'
        ? []
        : daemonId === undefined
          ? [...this.#resolved.values()].flat()
          : (this.#resolved.get(daemonId) ?? []);
    const all = [...active, ...resolved]
      .filter(
        (alert) =>
          (kind === undefined || alert.kind === kind) &&
          (severity === undefined || alert.severity === severity) &&
          (from === undefined || alert.detectedAt >= from) &&
          (to === undefined || alert.detectedAt <= to) &&
          // EA3-A4: solapamiento con [activeFrom, activeTo).
          overlapsActivePeriod(alert, activeFrom, activeTo) &&
          // EA3-A3: posición exclusiva del cursor, antes de ordenar y limitar.
          (after === undefined || isAfterPosition(alert, after)),
      )
      .sort(compareAlertsNewestFirst);
    return Promise.resolve(limit === undefined ? all : all.slice(0, limit));
  }

  async runExclusive<T>(
    name: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveResult<T>> {
    if (this.#locks.has(name)) {
      return { acquired: false };
    }
    this.#locks.add(name);
    try {
      return { acquired: true, value: await work() };
    } finally {
      this.#locks.delete(name);
    }
  }

  #activeOf(daemonId: string | undefined): Map<AlertKind, StoredAlert>[] {
    if (daemonId === undefined) return [...this.#active.values()];
    const byKind = this.#active.get(daemonId);
    return byKind === undefined ? [] : [byKind];
  }
}
