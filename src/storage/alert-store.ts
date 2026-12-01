export const ALERT_STORE = Symbol('ALERT_STORE');

/** Tipos de alerta: tres anomalías de rendimiento y la pérdida de conectividad. */
export const ALERT_KINDS = [
  'cpu_high',
  'memory_high',
  'disk_high',
  'offline',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_SEVERITIES = ['warning', 'critical'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_STATUSES = ['active', 'resolved'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** Alerta guardada. Las fechas están normalizadas con toISOString() (UTC, 3 decimales). */
export interface StoredAlert {
  /** UUID generado por la API. */
  readonly id: string;
  readonly daemonId: string;
  readonly kind: AlertKind;
  readonly severity: AlertSeverity;
  readonly status: AlertStatus;
  readonly detectedAt: string;
  /** null mientras la alerta está activa. */
  readonly resolvedAt: string | null;
  /** Valor que abrió la alerta; null en offline. */
  readonly observedValue: number | null;
  /** Umbral aplicado; null en offline. */
  readonly threshold: number | null;
}

export interface OpenAlertInput {
  readonly id: string;
  readonly daemonId: string;
  readonly kind: AlertKind;
  readonly severity: AlertSeverity;
  readonly detectedAt: string;
  readonly observedValue: number | null;
  readonly threshold: number | null;
}

export type OpenAlertResult =
  /** Se creó la alerta. */
  | { readonly outcome: 'opened'; readonly alert: StoredAlert }
  /** Ya había una activa del mismo tipo para el servidor: se devuelve esa, sin cambios. */
  | { readonly outcome: 'already-active'; readonly alert: StoredAlert };

export type ResolveAlertResult =
  | { readonly outcome: 'resolved'; readonly alert: StoredAlert }
  /** No había una alerta activa de ese tipo: no se modificó nada. */
  | { readonly outcome: 'not-active' };

/** Filtros del historial. Todos son opcionales y se combinan (Y lógico). */
export interface ListAlertsQuery {
  readonly daemonId?: string;
  readonly status?: AlertStatus;
  readonly kind?: AlertKind;
  readonly severity?: AlertSeverity;
  /** Límite inferior inclusivo de detectedAt (ISO 8601). */
  readonly from?: string;
  /** Límite superior inclusivo de detectedAt (ISO 8601). */
  readonly to?: string;
  /**
   * Solapamiento (EA3-A4): alertas cuyo período de actividad [detectedAt, resolvedAt) (abierto si
   * sigue activa) se cruza con [activeFrom, activeTo). Ver overlapsActivePeriod. Se combina (Y
   * lógico) con from/to, que siguen filtrando solo por detectedAt.
   */
  readonly activeFrom?: string;
  readonly activeTo?: string;
  /** Máximo de alertas (entero positivo); las más recientes por detectedAt. */
  readonly limit?: number;
  /**
   * Posición exclusiva (EA3-A3, cursor de /alerts): solo alertas posteriores a ella en el orden
   * detectedAt descendente e id descendente, es decir, con (detectedAt, id) < (after.detectedAt,
   * after.id). La alerta de la posición no necesita existir.
   */
  readonly after?: { readonly detectedAt: string; readonly id: string };
}

/** UUID en minúsculas: la forma en que la API genera los id y PostgreSQL los devuelve. */
const UUID_LOWER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Valida y normaliza los filtros del historial, igual en todas las implementaciones:
 * from y to pasan a ISO con 3 decimales y limit debe ser un entero positivo. Lanza RangeError
 * ante un valor inválido (la API ya los valida antes; esto protege al almacenamiento).
 */
export function normalizeListAlertsQuery(
  query: ListAlertsQuery,
): ListAlertsQuery {
  const { limit, from, to, activeFrom, activeTo } = query;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new RangeError(
      `limit debe ser un entero positivo; se recibió ${limit}`,
    );
  }
  const instant = (name: string, value: string | undefined) => {
    if (value === undefined) return undefined;
    const time = Date.parse(value);
    if (Number.isNaN(time)) {
      throw new RangeError(`${name} no es una fecha válida`);
    }
    return new Date(time).toISOString();
  };
  let after: ListAlertsQuery['after'];
  if (query.after !== undefined) {
    if (!UUID_LOWER.test(query.after.id)) {
      throw new RangeError('after.id debe ser un UUID en minúsculas');
    }
    after = {
      detectedAt: instant('after.detectedAt', query.after.detectedAt) as string,
      id: query.after.id,
    };
  }
  return {
    ...query,
    from: instant('from', from),
    to: instant('to', to),
    activeFrom: instant('activeFrom', activeFrom),
    activeTo: instant('activeTo', activeTo),
    after,
  };
}

/**
 * Solapamiento temporal (EA3-A4), igual en memoria y en PostgreSQL. El período de actividad de una
 * alerta es [detectedAt, resolvedAt), abierto mientras sigue activa; el de la consulta es
 * [activeFrom, activeTo), y cualquiera de los dos extremos puede faltar (sin límite):
 * - detectedAt < activeTo: una alerta detectada exactamente en activeTo queda fuera;
 * - resolvedAt > activeFrom, o sin resolver: una resuelta exactamente en activeFrom queda fuera;
 * - duración cero (resolvedAt = detectedAt, posible si el reloj retrocedió): su período está vacío,
 *   así que se trata como un instante y se incluye si activeFrom ≤ detectedAt < activeTo.
 * Fechas ISO normalizadas, comparadas como texto.
 */
export function overlapsActivePeriod(
  alert: { readonly detectedAt: string; readonly resolvedAt: string | null },
  activeFrom: string | undefined,
  activeTo: string | undefined,
): boolean {
  const { detectedAt, resolvedAt } = alert;
  const startsBeforeEnd = activeTo === undefined || detectedAt < activeTo;
  const endsAfterStart =
    activeFrom === undefined ||
    resolvedAt === null ||
    resolvedAt > activeFrom ||
    (resolvedAt === detectedAt && detectedAt >= activeFrom);
  return startsBeforeEnd && endsAfterStart;
}

/**
 * true si `alert` va después de la posición `after` en el orden del historial (detectedAt
 * descendente e id descendente): (detectedAt, id) < (after.detectedAt, after.id). Fechas ISO
 * normalizadas e id en minúsculas, comparados como texto: el mismo orden que PostgreSQL aplica a
 * timestamptz y uuid (bytes de los dígitos hexadecimales).
 */
export function isAfterPosition(
  alert: { readonly detectedAt: string; readonly id: string },
  after: { readonly detectedAt: string; readonly id: string },
): boolean {
  return (
    alert.detectedAt < after.detectedAt ||
    (alert.detectedAt === after.detectedAt && alert.id < after.id)
  );
}

export type ExclusiveResult<T> =
  { readonly acquired: false } | { readonly acquired: true; readonly value: T };

/**
 * Almacenamiento de alertas, con dos implementaciones (memoria y PostgreSQL) que cumplen la
 * suite de contrato test/support/alert-store-contract.ts. Garantías:
 * - Nunca hay dos alertas activas del mismo tipo para un servidor (openAlert es idempotente).
 * - resolveAlert es idempotente: solo la primera resolución modifica la alerta.
 * - resolvedAt nunca es anterior a detectedAt: si se pide uno anterior (reloj que retrocede),
 *   se usa detectedAt.
 * Los métodos pueden rechazar con StorageUnavailableError, como TelemetryStore.
 */
export interface AlertStore {
  openAlert(input: OpenAlertInput): Promise<OpenAlertResult>;
  resolveAlert(
    daemonId: string,
    kind: AlertKind,
    resolvedAt: string,
  ): Promise<ResolveAlertResult>;
  /** Alertas activas (de un servidor o de todos), ordenadas por daemonId y tipo. */
  listActiveAlerts(daemonId?: string): Promise<StoredAlert[]>;
  /** Historial (activas y resueltas), de la detección más reciente a la más antigua. */
  listAlerts(query?: ListAlertsQuery): Promise<StoredAlert[]>;
  /**
   * Ejecuta `work` solo si nadie más tiene el bloqueo `name` (en PostgreSQL, también entre
   * instancias de la API). Si otro lo tiene, no espera ni ejecuta nada: { acquired: false }.
   */
  runExclusive<T>(
    name: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveResult<T>>;
}

// Orden del historial: detectedAt descendente y, a igualdad, id descendente (determinista).
export function compareAlertsNewestFirst(
  a: StoredAlert,
  b: StoredAlert,
): number {
  if (a.detectedAt !== b.detectedAt) {
    return a.detectedAt < b.detectedAt ? 1 : -1;
  }
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
}

// Orden de las activas: daemonId y luego tipo, en unidades de código (igual que COLLATE "C").
export function compareAlertsByServerAndKind(
  a: StoredAlert,
  b: StoredAlert,
): number {
  if (a.daemonId !== b.daemonId) return a.daemonId < b.daemonId ? -1 : 1;
  return a.kind === b.kind ? 0 : a.kind < b.kind ? -1 : 1;
}
