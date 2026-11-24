/**
 * Motor de detección de anomalías de rendimiento (B2). Lógica pura: no depende de
 * PostgreSQL, HTTP, NestJS ni del reloj. Con la misma entrada siempre produce la misma salida.
 *
 * Reglas (aprobadas en B1/B2):
 * - Una métrica está "elevada" en una muestra si su valor es mayor o igual que su umbral.
 * - Se abre una anomalía cuando las `openAfterSamples` muestras más recientes están elevadas.
 * - Se resuelve cuando las `resolveAfterSamples` muestras más recientes están por debajo del umbral.
 * - En cualquier otro caso se mantiene el estado actual (activa o sin anomalía).
 * - Cada métrica se evalúa por separado: puede haber varias anomalías a la vez.
 * - Las muestras se ordenan por su timestamp y las repetidas cuentan una sola vez.
 * - "Consecutivas" se refiere a la secuencia de muestras recibidas, no al tiempo: un periodo
 *   sin contacto no corta ni completa una racha. La falta de muestras nunca resuelve una
 *   anomalía (la conectividad se evalúa aparte, en connectivity-rules.ts).
 */

export const ANOMALY_METRICS = ['cpu', 'memory', 'disk'] as const;
export type AnomalyMetric = (typeof ANOMALY_METRICS)[number];

/** Umbral (porcentaje) de cada métrica. */
export type AnomalyThresholds = Readonly<Record<AnomalyMetric, number>>;

export interface AnomalyRulesConfig {
  readonly thresholds: AnomalyThresholds;
  /** Muestras consecutivas elevadas necesarias para abrir una anomalía. */
  readonly openAfterSamples: number;
  /** Muestras consecutivas normales necesarias para resolverla. */
  readonly resolveAfterSamples: number;
}

/**
 * Muestra de métricas. Tiene la forma de StoredMetrics (contrato SystemMetrics del Daemon),
 * así B3 puede entregar directamente `resources` de los reportes guardados.
 */
export interface MetricSample {
  readonly cpuUsagePercent: number;
  readonly memoryUsagePercent: number;
  readonly diskUsagePercent: number;
  /** Momento de la muestra (ISO 8601). Identifica la muestra de un dispositivo. */
  readonly timestamp: string;
}

/** Métricas con una anomalía activa (en B3 provendrá de las alertas guardadas). */
export type ActiveAnomalies = ReadonlySet<AnomalyMetric>;

interface DecisionBase {
  readonly metric: AnomalyMetric;
  readonly threshold: number;
  /** Valor de la métrica en la muestra más reciente; null si no hay muestras. */
  readonly observedValue: number | null;
  /** timestamp de la muestra más reciente (normalizado); null si no hay muestras. */
  readonly latestTimestamp: string | null;
}

/**
 * Resultado por métrica:
 * - open: no había anomalía y la racha elevada alcanzó openAfterSamples.
 * - keep-active: había anomalía y no hay evidencia suficiente para resolverla.
 * - resolve: había anomalía y la racha normal alcanzó resolveAfterSamples.
 * - none: no había anomalía y no hay evidencia suficiente para abrirla.
 */
export type AnomalyDecision =
  | (DecisionBase & { readonly action: 'open' })
  | (DecisionBase & { readonly action: 'keep-active' })
  | (DecisionBase & { readonly action: 'resolve' })
  | (DecisionBase & { readonly action: 'none' });

export type AnomalyAction = AnomalyDecision['action'];

export interface AnomalyEvaluation {
  /** Una decisión por métrica, en el orden de ANOMALY_METRICS. */
  readonly decisions: readonly AnomalyDecision[];
  /** Muestras distintas consideradas, después de quitar duplicados. */
  readonly distinctSamples: number;
}

const VALUE_OF: Readonly<
  Record<AnomalyMetric, (sample: MetricSample) => number>
> = {
  cpu: (sample) => sample.cpuUsagePercent,
  memory: (sample) => sample.memoryUsagePercent,
  disk: (sample) => sample.diskUsagePercent,
};

/** Valor de una métrica en una muestra. */
export function metricValue(
  sample: MetricSample,
  metric: AnomalyMetric,
): number {
  return VALUE_OF[metric](sample);
}

/** Una muestra está elevada para la métrica si su valor es mayor o igual que el umbral. */
export function isElevated(value: number, threshold: number): boolean {
  return value >= threshold;
}

/**
 * Cantidad de muestras recientes que necesita evaluateAnomalies para decidir:
 * B3 la usará como límite al leer el historial de un dispositivo.
 */
export function requiredSamples(config: AnomalyRulesConfig): number {
  return Math.max(config.openAfterSamples, config.resolveAfterSamples);
}

function assertConfig(config: AnomalyRulesConfig): void {
  for (const metric of ANOMALY_METRICS) {
    const threshold = config.thresholds[metric];
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      throw new RangeError(
        `El umbral de ${metric} debe ser un número entre 0 y 100; se recibió ${threshold}`,
      );
    }
  }
  for (const key of ['openAfterSamples', 'resolveAfterSamples'] as const) {
    if (!Number.isInteger(config[key]) || config[key] < 1) {
      throw new RangeError(
        `${key} debe ser un entero positivo; se recibió ${config[key]}`,
      );
    }
  }
}

function sameValues(a: MetricSample, b: MetricSample): boolean {
  return ANOMALY_METRICS.every(
    (metric) => metricValue(a, metric) === metricValue(b, metric),
  );
}

/**
 * Ordena las muestras por timestamp (de la más antigua a la más reciente) y quita los
 * duplicados: una muestra repetida (mismo timestamp, mismas métricas) cuenta una sola vez.
 * Dos muestras con el mismo timestamp y métricas distintas son una entrada incoherente
 * (la API las rechaza con 409), por lo que se lanza un error en lugar de elegir una.
 */
export function normalizeSamples(
  samples: readonly MetricSample[],
): MetricSample[] {
  const byInstant = new Map<number, MetricSample>();
  for (const sample of samples) {
    const instant = Date.parse(sample.timestamp);
    if (Number.isNaN(instant)) {
      throw new RangeError(
        `timestamp no es una fecha válida: ${JSON.stringify(sample.timestamp)}`,
      );
    }
    for (const metric of ANOMALY_METRICS) {
      const value = metricValue(sample, metric);
      if (!Number.isFinite(value)) {
        throw new RangeError(
          `La métrica ${metric} de la muestra ${sample.timestamp} no es un número finito`,
        );
      }
    }
    const existing = byInstant.get(instant);
    if (existing === undefined) {
      byInstant.set(instant, sample);
    } else if (!sameValues(existing, sample)) {
      throw new RangeError(
        `Hay dos muestras con el timestamp ${sample.timestamp} y métricas distintas`,
      );
    }
  }
  return [...byInstant.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, sample]) => sample);
}

// Longitud de la racha final (desde la muestra más reciente hacia atrás) que cumple la condición.
function trailingRun(
  values: readonly number[],
  matches: (value: number) => boolean,
): number {
  let run = 0;
  for (let i = values.length - 1; i >= 0 && matches(values[i]); i -= 1) {
    run += 1;
  }
  return run;
}

function decideMetric(
  metric: AnomalyMetric,
  ordered: readonly MetricSample[],
  active: boolean,
  config: AnomalyRulesConfig,
): AnomalyDecision {
  const threshold = config.thresholds[metric];
  const values = ordered.map((sample) => metricValue(sample, metric));
  const latest = ordered.length > 0 ? ordered[ordered.length - 1] : undefined;
  const base: DecisionBase = {
    metric,
    threshold,
    observedValue: latest === undefined ? null : metricValue(latest, metric),
    latestTimestamp:
      latest === undefined ? null : new Date(latest.timestamp).toISOString(),
  };

  if (active) {
    const normalRun = trailingRun(
      values,
      (value) => !isElevated(value, threshold),
    );
    return normalRun >= config.resolveAfterSamples
      ? { ...base, action: 'resolve' }
      : { ...base, action: 'keep-active' };
  }
  const elevatedRun = trailingRun(values, (value) =>
    isElevated(value, threshold),
  );
  return elevatedRun >= config.openAfterSamples
    ? { ...base, action: 'open' }
    : { ...base, action: 'none' };
}

/**
 * Evalúa las anomalías de rendimiento de un dispositivo.
 *
 * @param samples Muestras recientes del dispositivo, en cualquier orden y con posibles
 *   duplicados. Basta con las requiredSamples(config) más recientes; más muestras no cambian
 *   el resultado.
 * @param active Métricas que ya tienen una anomalía activa.
 * @param config Umbrales y rachas (validados por la configuración de la API).
 */
export function evaluateAnomalies(
  samples: readonly MetricSample[],
  active: ActiveAnomalies,
  config: AnomalyRulesConfig,
): AnomalyEvaluation {
  assertConfig(config);
  const ordered = normalizeSamples(samples);
  return {
    decisions: ANOMALY_METRICS.map((metric) =>
      decideMetric(metric, ordered, active.has(metric), config),
    ),
    distinctSamples: ordered.length,
  };
}
