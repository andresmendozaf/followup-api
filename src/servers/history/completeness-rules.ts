import type { SamplePoint } from '../../storage/telemetry-store';
import { roundTo2, type TimeRange } from './history-rules';

/**
 * Reglas puras de la completitud del monitoreo (EA3-A4). No dependen de HTTP, del almacenamiento ni
 * del reloj: `now` lo entrega quien llama (CLOCK).
 *
 * Qué se mide y qué se estima:
 * - availableSamples es una medición: las muestras conservadas con from ≤ timestamp < to.
 * - expectedSamples y missingSamples son una inferencia determinista a partir del intervalo que el
 *   Daemon declaró en cada reporte (intervalMs se guarda por reporte). No hay un calendario de
 *   muestras: el Daemon programa la siguiente al terminar la anterior y la API no registra la fase.
 *
 * Regla de un tramo entre dos muestras consecutivas A y B (g = B − A, I = intervalo declarado por A):
 * - r = Math.round(g / I) es la cantidad de intervalos transcurridos (tolerancia de medio intervalo);
 * - r = 0: B llegó antes de medio intervalo; es una muestra adicional (no cubre ninguna esperada);
 * - r ≥ 1: B cubre una muestra esperada y faltan r − 1, en las posiciones A + k·g/r (k = 1…r−1);
 * - si B declara otro intervalo, el cambio ocurrió en algún momento del tramo y no se sabe cuándo:
 *   se usa el mayor de los dos (cota inferior de faltantes) y el resultado se marca como estimado.
 * Tramo final, de la última muestra L hasta el fin de la evaluación E (todavía sin muestra que lo
 * cierre): faltan las posiciones L + k·I con L + (k + ½)·I ≤ E, la misma tolerancia de medio
 * intervalo. Solo cuentan las posiciones dentro de la ventana evaluada [inicio, fin).
 *
 * Ventana evaluada:
 * - fin = el menor entre to y el instante actual; una muestra del rango con timestamp posterior al
 *   reloj de la API (el Daemon puede adelantarse hasta 5 min) lo extiende hasta justo después de ella;
 * - inicio = from si existe una muestra conservada anterior a from (ancla). Por la invariante de
 *   retención de EA3-A2, entonces no se descartó nada del rango y todo él es evaluable;
 * - sin ancla, el inicio es la primera muestra del rango: antes de ella no hay información (no se
 *   puede distinguir entre muestras purgadas, monitoreo que no había empezado o desconexión);
 * - sin ancla y sin muestras, o con la ventana vacía, la completitud es indeterminada.
 * Nunca se usa 0 para lo desconocido: lo que no se puede calcular es null.
 */

/** Máximo del rango [from, to) de una consulta de completitud: 31 días. */
export const MAX_COMPLETENESS_RANGE_MS = 31 * 24 * 60 * 60_000;
/** Máximo de muestras del rango que se procesan (31 días a 30 s son 89 280). */
export const MAX_COMPLETENESS_SAMPLES = 100_000;
/** Máximo de períodos sin reportes devueltos (los más recientes); gapCount informa el total. */
export const MAX_COMPLETENESS_GAPS = 100;

export const COMPLETENESS_RANGE_MESSAGE =
  'el período (from, to) de la completitud no puede superar 31 días';

export function tooManySamplesMessage(): string {
  return `el período contiene más de ${MAX_COMPLETENESS_SAMPLES} muestras: reduzca el período (from, to)`;
}

/** Cómo se pudo evaluar el rango pedido. */
export type CompletenessEvaluation = 'full' | 'partial' | 'indeterminate';
export const COMPLETENESS_EVALUATIONS: readonly CompletenessEvaluation[] = [
  'full',
  'partial',
  'indeterminate',
];

/** Limitaciones del cálculo, en un orden fijo. */
export const COMPLETENESS_LIMITATIONS = [
  /** No hay muestras conservadas anteriores a from: la evaluación empieza en la primera del rango. */
  'history-starts-within-range',
  /** No hay muestras conservadas en el rango ni antes de él: no se puede evaluar. */
  'no-history-for-range',
  /** to es posterior al reloj de la API: lo que aún no ocurrió no se evalúa. */
  'range-extends-into-future',
  /** El intervalo declarado cambió dentro de un tramo: los faltantes de ese tramo son estimados. */
  'interval-changed',
  /** La ventana evaluada es más corta que medio intervalo: no se esperaba ninguna muestra. */
  'no-expected-samples',
  /**
   * Almacenamiento en memoria: el historial solo abarca lo recibido desde el último inicio de la
   * API; lo anterior no se reconstruye (ESC-11).
   */
  'history-since-process-start',
] as const;
export type CompletenessLimitation = (typeof COMPLETENESS_LIMITATIONS)[number];

/** Período sin reportes con al menos una muestra faltante, recortado a la ventana evaluada. */
export interface CompletenessGap {
  /** Última muestra antes del período (o el inicio de la ventana evaluada, si es posterior). */
  readonly from: string;
  /** Muestra que cerró el período, o el fin de la ventana evaluada si sigue abierto. */
  readonly to: string;
  readonly durationMs: number;
  readonly missingSamples: number;
  /** Intervalo usado para el tramo (el declarado; el mayor de los dos si cambió). */
  readonly intervalMs: number;
  /** false si el período sigue abierto al final de la ventana evaluada. */
  readonly endedByReport: boolean;
  /** true si el intervalo declarado cambió dentro del período (faltantes estimados). */
  readonly intervalChanged: boolean;
}

export interface CompletenessResult {
  /** Ventana efectivamente evaluada [from, to), o null si no se pudo evaluar nada. */
  readonly evaluated: TimeRange | null;
  readonly evaluation: CompletenessEvaluation;
  /** Muestras conservadas en [from, to) (medición). */
  readonly availableSamples: number;
  /** Muestras esperadas en la ventana evaluada (inferencia); null si no se pudo evaluar. */
  readonly expectedSamples: number | null;
  /** Muestras disponibles que cubren una esperada. */
  readonly coveredSamples: number | null;
  /** Muestras disponibles llegadas antes de medio intervalo (no cubren ninguna esperada). */
  readonly additionalSamples: number | null;
  readonly missingSamples: number | null;
  /** coveredSamples / expectedSamples × 100, a 2 decimales; null sin muestras esperadas. */
  readonly completenessPct: number | null;
  /** Intervalos declarados por las muestras usadas (ancla incluida), de menor a mayor. */
  readonly declaredIntervalsMs: readonly number[];
  /** true si algún tramo cambió de intervalo y sus faltantes son una estimación. */
  readonly estimated: boolean;
  readonly limitations: readonly CompletenessLimitation[];
  /** Períodos sin reportes, del más reciente al más antiguo; como máximo MAX_COMPLETENESS_GAPS. */
  readonly gaps: readonly CompletenessGap[];
  readonly gapCount: number;
  readonly gapsTruncated: boolean;
}

export interface CompletenessInput {
  readonly range: TimeRange;
  readonly now: Date;
  /** Muestra conservada más reciente con timestamp < from, o null. */
  readonly anchor: SamplePoint | null;
  /** Muestras con from ≤ timestamp < to, en orden cronológico. */
  readonly samples: readonly SamplePoint[];
  readonly maxGaps?: number;
  /** Alcance del historial del almacenamiento; 'process' agrega la limitación correspondiente. */
  readonly historyScope?: 'persistent' | 'process';
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Cantidad de k en 1…r−1 con A + k·g/r ≥ start (aritmética entera exacta). */
function missingInsideFrom(
  a: number,
  g: number,
  r: number,
  start: number,
): number {
  if (r <= 1) return 0;
  const d = start - a;
  if (d <= 0) return r - 1;
  // k·g/r ≥ d  ⇔  k ≥ ⌈d·r / g⌉ (BigInt: d·r puede superar Number.MAX_SAFE_INTEGER).
  const num = BigInt(d) * BigInt(r);
  const den = BigInt(g);
  const kMin = Number((num + den - 1n) / den);
  return Math.max(0, r - Math.max(1, kMin));
}

/** Posiciones L + k·I con L + (k + ½)·I ≤ end y L + k·I ≥ start. */
function missingTrailing(
  last: number,
  interval: number,
  start: number,
  end: number,
): number {
  // k ≤ (end − last)/I − ½  ⇔  2k·I ≤ 2(end − last) − I.
  const span = 2 * (end - last) - interval;
  if (span < 2 * interval) return 0;
  const kMax = Math.floor(span / (2 * interval));
  const kMin = Math.max(1, Math.ceil((start - last) / interval));
  return Math.max(0, kMax - kMin + 1);
}

export function computeCompleteness(
  input: CompletenessInput,
): CompletenessResult {
  const { range, anchor, samples } = input;
  const maxGaps = input.maxGaps ?? MAX_COMPLETENESS_GAPS;
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  const nowMs = input.now.getTime();
  const ms = samples.map((s) => Date.parse(s.timestamp));
  const lastMs = ms.at(-1);

  const limitations = new Set<CompletenessLimitation>();
  const endMs = Math.min(
    toMs,
    lastMs === undefined ? nowMs : Math.max(nowMs, lastMs + 1),
  );
  if (endMs < toMs) limitations.add('range-extends-into-future');
  if (input.historyScope === 'process') {
    limitations.add('history-since-process-start');
  }

  let startMs: number | null;
  if (anchor !== null) {
    startMs = fromMs;
  } else if (ms.length > 0) {
    startMs = ms[0];
    if (startMs > fromMs) limitations.add('history-starts-within-range');
  } else {
    startMs = null;
    limitations.add('no-history-for-range');
  }

  const intervals = new Set<number>(
    [...(anchor ? [anchor] : []), ...samples].map((s) => s.intervalMs),
  );
  const declaredIntervalsMs = [...intervals].sort((a, b) => a - b);
  const ordered = (set: Set<CompletenessLimitation>) =>
    COMPLETENESS_LIMITATIONS.filter((code) => set.has(code));

  if (startMs === null || startMs >= endMs) {
    return {
      evaluated: null,
      evaluation: 'indeterminate',
      availableSamples: samples.length,
      expectedSamples: null,
      coveredSamples: null,
      additionalSamples: null,
      missingSamples: null,
      completenessPct: null,
      declaredIntervalsMs,
      estimated: false,
      limitations: ordered(limitations),
      gaps: [],
      gapCount: 0,
      gapsTruncated: false,
    };
  }

  let covered = 0;
  let additional = 0;
  let missing = 0;
  let estimated = false;
  const gaps: CompletenessGap[] = [];
  let prev: { ms: number; intervalMs: number } | null = anchor
    ? { ms: Date.parse(anchor.timestamp), intervalMs: anchor.intervalMs }
    : null;

  samples.forEach((sample, index) => {
    const at = ms[index];
    if (prev === null) {
      // Primera muestra sin ancla: es el inicio de la ventana evaluada.
      covered += 1;
    } else {
      const g = at - prev.ms;
      const changed = sample.intervalMs !== prev.intervalMs;
      const interval = changed
        ? Math.max(sample.intervalMs, prev.intervalMs)
        : prev.intervalMs;
      if (changed) estimated = true;
      const r = Math.round(g / interval);
      if (r === 0) {
        additional += 1;
      } else {
        covered += 1;
        const m = missingInsideFrom(prev.ms, g, r, startMs);
        if (m > 0) {
          missing += m;
          const gapFrom = Math.max(prev.ms, startMs);
          gaps.push({
            from: iso(gapFrom),
            to: iso(at),
            durationMs: at - gapFrom,
            missingSamples: m,
            intervalMs: interval,
            endedByReport: true,
            intervalChanged: changed,
          });
        }
      }
    }
    prev = { ms: at, intervalMs: sample.intervalMs };
  });

  if (prev !== null) {
    const last: { ms: number; intervalMs: number } = prev;
    const m = missingTrailing(last.ms, last.intervalMs, startMs, endMs);
    if (m > 0) {
      missing += m;
      const gapFrom = Math.max(last.ms, startMs);
      gaps.push({
        from: iso(gapFrom),
        to: iso(endMs),
        durationMs: endMs - gapFrom,
        missingSamples: m,
        intervalMs: last.intervalMs,
        endedByReport: false,
        intervalChanged: false,
      });
    }
  }

  if (estimated) limitations.add('interval-changed');
  const expected = covered + missing;
  if (expected === 0) limitations.add('no-expected-samples');
  const evaluation: CompletenessEvaluation =
    expected === 0
      ? 'indeterminate'
      : startMs > fromMs || endMs < toMs
        ? 'partial'
        : 'full';
  const newestFirst = gaps.reverse();
  return {
    evaluated: { from: iso(startMs), to: iso(endMs) },
    evaluation,
    availableSamples: samples.length,
    expectedSamples: expected,
    coveredSamples: covered,
    additionalSamples: additional,
    missingSamples: missing,
    completenessPct:
      expected === 0 ? null : roundTo2((covered * 100) / expected),
    declaredIntervalsMs,
    estimated,
    limitations: ordered(limitations),
    gaps: newestFirst.slice(0, maxGaps),
    gapCount: newestFirst.length,
    gapsTruncated: newestFirst.length > maxGaps,
  };
}
