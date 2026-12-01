import type { HistoryBounds } from '../../storage/telemetry-store';

/**
 * Reglas puras de las consultas históricas de EA3-A2 (histórico y estadísticas por dispositivo):
 * rangos semiabiertos [from, to), cursor, intervalos alineados en UTC, redondeo y disponibilidad.
 * No dependen de HTTP, del almacenamiento ni del reloj: `now` lo entrega quien llama (CLOCK).
 */

const HOUR_MS = 60 * 60_000;

/** Ventana predeterminada de ambos endpoints cuando falta from (EA3-A2): 24 horas. */
export const DEFAULT_HISTORY_WINDOW_MS = 24 * HOUR_MS;
export const DEFAULT_REPORTS_LIMIT = 100;
/** 2880 = 24 h de un dispositivo que reporta cada 30 s, en una sola página. */
export const MAX_REPORTS_LIMIT = 2880;
/** Máximo de intervalos por consulta de estadísticas, contando los parciales de los extremos. */
export const MAX_STATISTICS_BUCKETS = 1000;

/** Intervalos de agrupación admitidos: duración fija, alineados a la época Unix (UTC). */
export const STATISTICS_BUCKETS = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': HOUR_MS,
  '6h': 6 * HOUR_MS,
  '1d': 24 * HOUR_MS,
} as const;
export type StatisticsBucket = keyof typeof STATISTICS_BUCKETS;
export const STATISTICS_BUCKET_NAMES = Object.keys(
  STATISTICS_BUCKETS,
) as StatisticsBucket[];
export const DEFAULT_STATISTICS_BUCKET: StatisticsBucket = '15m';

export const RANGE_ORDER_MESSAGE = 'from debe ser anterior a to';
export const INVALID_CURSOR_MESSAGE =
  'before no es un cursor válido: use el valor de nextCursor de la respuesta anterior';
export const CURSOR_MISMATCH_MESSAGE =
  'before corresponde a otra consulta: el cursor solo sirve con el mismo dispositivo y el mismo rango (from, to)';

/** Rango semiabierto [from, to) normalizado (ISO con 3 decimales). */
export interface TimeRange {
  readonly from: string;
  readonly to: string;
}

export class HistoryQueryError extends Error {}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Resuelve el rango efectivo [from, to):
 * - sin to: to = now; sin from: from = to − windowMs;
 * - from ≥ to (invertido o vacío, también un from futuro sin to) → error.
 * Las fechas ya pasaron la validación ISO 8601 UTC estricta del DTO.
 */
export function resolveRange(
  from: string | undefined,
  to: string | undefined,
  now: Date,
  windowMs: number = DEFAULT_HISTORY_WINDOW_MS,
): TimeRange {
  const toMs = to === undefined ? now.getTime() : Date.parse(to);
  const fromMs = from === undefined ? toMs - windowMs : Date.parse(from);
  if (!(fromMs < toMs)) {
    throw new HistoryQueryError(RANGE_ORDER_MESSAGE);
  }
  return { from: iso(fromMs), to: iso(toMs) };
}

// --- Cursor del histórico -------------------------------------------------------------------

/**
 * Contenido del cursor: versión, dispositivo, rango efectivo y la muestra más antigua ya devuelta
 * (cursor exclusivo). Se codifica en base64url para que el cliente lo trate como opaco: **no está
 * firmado ni cifrado** y no contiene secretos. Alterarlo solo puede producir otra consulta válida
 * sobre datos que el mismo cliente ya puede leer, o un 400.
 */
interface CursorPayload {
  readonly v: 1;
  readonly d: string;
  readonly f: string;
  readonly t: string;
  readonly b: string;
}

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** Longitud máxima aceptada para un cursor (los generados miden unos 200 caracteres). */
export const MAX_CURSOR_LENGTH = 512;

const isIsoMs = (value: unknown): value is string =>
  typeof value === 'string' &&
  ISO_MS.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function encodeCursor(
  daemonId: string,
  range: TimeRange,
  before: string,
): string {
  const payload: CursorPayload = {
    v: 1,
    d: daemonId,
    f: range.from,
    t: range.to,
    b: before,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export interface DecodedCursor {
  readonly daemonId: string;
  readonly range: TimeRange;
  readonly before: string;
}

/** Decodifica y valida un cursor; lanza HistoryQueryError si no es uno generado por la API. */
export function decodeCursor(cursor: string): DecodedCursor {
  let payload: unknown;
  try {
    if (cursor.length > MAX_CURSOR_LENGTH || !BASE64URL.test(cursor)) {
      throw new Error('formato');
    }
    payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new HistoryQueryError(INVALID_CURSOR_MESSAGE);
  }
  const p = payload as Partial<CursorPayload> | null;
  const valid =
    typeof p === 'object' &&
    p !== null &&
    !Array.isArray(p) &&
    Object.keys(p).sort().join(',') === 'b,d,f,t,v' &&
    p.v === 1 &&
    typeof p.d === 'string' &&
    /^[A-Za-z0-9._-]{1,64}$/.test(p.d) &&
    isIsoMs(p.f) &&
    isIsoMs(p.t) &&
    isIsoMs(p.b) &&
    p.f < p.t &&
    p.f <= p.b &&
    p.b < p.t;
  if (!valid) {
    throw new HistoryQueryError(INVALID_CURSOR_MESSAGE);
  }
  return {
    daemonId: p.d as string,
    range: { from: p.f as string, to: p.t as string },
    before: p.b as string,
  };
}

/**
 * Rango de una página del histórico. Con cursor, el rango es el de la primera consulta (no se
 * desplaza una ventana predeterminada); from y to explícitos deben coincidir con él.
 */
export function resolvePageRange(
  daemonId: string,
  query: { from?: string; to?: string; before?: string },
  now: Date,
): { range: TimeRange; before: string | undefined } {
  if (query.before === undefined) {
    return {
      range: resolveRange(query.from, query.to, now),
      before: undefined,
    };
  }
  const cursor = decodeCursor(query.before);
  const sameInstant = (given: string | undefined, expected: string) =>
    given === undefined || Date.parse(given) === Date.parse(expected);
  if (
    cursor.daemonId !== daemonId ||
    !sameInstant(query.from, cursor.range.from) ||
    !sameInstant(query.to, cursor.range.to)
  ) {
    throw new HistoryQueryError(CURSOR_MISMATCH_MESSAGE);
  }
  return { range: cursor.range, before: cursor.before };
}

// --- Intervalos de las estadísticas ---------------------------------------------------------

export interface BucketWindow {
  /** Inicio alineado del intervalo (UTC). */
  readonly start: string;
  /** Cobertura efectiva dentro del rango pedido: [from, to). */
  readonly from: string;
  readonly to: string;
  /** true si el rango pedido recorta el intervalo (solo puede ocurrir en los extremos). */
  readonly partial: boolean;
}

/** Cantidad de intervalos alineados que toca [from, to), incluidos los parciales. */
export function countBuckets(range: TimeRange, bucketMs: number): number {
  const first = Math.floor(Date.parse(range.from) / bucketMs);
  const last = Math.ceil(Date.parse(range.to) / bucketMs);
  return last - first;
}

export function maxBucketsMessage(count: number): string {
  return `la consulta abarca ${count} intervalos y el máximo es ${MAX_STATISTICS_BUCKETS}: reduzca el período (from, to) o use un intervalo (bucket) mayor`;
}

/** Todos los intervalos de [from, to), en orden cronológico (serie densa). */
export function bucketWindows(
  range: TimeRange,
  bucketMs: number,
): BucketWindow[] {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  const windows: BucketWindow[] = [];
  for (
    let start = Math.floor(fromMs / bucketMs) * bucketMs;
    start < toMs;
    start += bucketMs
  ) {
    const effectiveFrom = Math.max(start, fromMs);
    const effectiveTo = Math.min(start + bucketMs, toMs);
    windows.push({
      start: iso(start),
      from: iso(effectiveFrom),
      to: iso(effectiveTo),
      partial: effectiveFrom !== start || effectiveTo !== start + bucketMs,
    });
  }
  return windows;
}

/**
 * Redondeo común de las estadísticas a 2 decimales (EA3-A2): mitad hacia arriba sobre la
 * representación decimal más corta del número (la que muestra JSON), no sobre su valor binario.
 * Así 1.005 → 1.01 y 45.225 → 45.23, como se leen. Los porcentajes son ≥ 0.
 */
export function roundTo2(value: number): number {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const shifted = Number(`${mantissa}e${Number(exponent) + 2}`);
  return Math.round(shifted) / 100;
}

// --- Disponibilidad del historial ------------------------------------------------------------

/**
 * Relación entre el rango pedido y el historial que conserva el almacenamiento:
 * - retained: todo el rango es posterior o igual a la muestra más antigua conservada. El
 *   almacenamiento no descartó ninguna muestra de ese rango; aun así puede tener huecos de
 *   muestras que nunca llegaron (desconexiones, pausas, reinicios).
 * - partially-retained: el rango empieza antes de la muestra más antigua conservada. Antes de
 *   ella pudo haber muestras descartadas por la retención o por el límite de la memoria, o
 *   simplemente no haber monitoreo: con los datos guardados no se puede distinguir.
 * - not-retained: todo el rango es anterior a la muestra más antigua conservada (o no hay
 *   ninguna): no puede devolverse nada de él.
 * No es una medida de completitud del monitoreo (eso corresponde a EA3-A4).
 *
 * Fundamento (validación complementaria de EA3-A2): ninguna muestra con timestamp ≥
 * oldestAvailableAt recibida por la instancia actual del almacenamiento fue descartada.
 * - PostgreSQL: la purga borra solo lo anterior al corte Y a la N-ésima muestra más reciente, así
 *   que en cada purga todo lo borrado es anterior a todo lo conservado; y un reporte nuevo nunca es
 *   anterior a now − 24 h, que es ≥ cualquier corte previo (retención mínima de 1 día).
 * - Memoria: solo se descarta la muestra más antigua, y con el historial lleno se rechaza (422)
 *   una muestra anterior a todo lo conservado.
 * Supuestos: el reloj de la API no retrocede (ni difiere entre instancias), y en memoria la
 * garantía se limita a lo recibido desde el último inicio del proceso.
 * Lo demuestran test/pg/history-availability.pg-spec.ts y in-memory-telemetry-store.spec.ts.
 */
export type RangeRetention = 'retained' | 'partially-retained' | 'not-retained';

export interface HistoryAvailability {
  readonly firstSeenAt: string;
  readonly oldestAvailableAt: string | null;
  readonly newestAvailableAt: string | null;
  readonly rangeRetention: RangeRetention;
}

export function availabilityOf(
  bounds: HistoryBounds,
  range: TimeRange,
): HistoryAvailability {
  const oldest = bounds.oldestMeasuredAt;
  const rangeRetention: RangeRetention =
    oldest === null || Date.parse(range.to) <= Date.parse(oldest)
      ? 'not-retained'
      : Date.parse(range.from) < Date.parse(oldest)
        ? 'partially-retained'
        : 'retained';
  return {
    firstSeenAt: bounds.firstSeenAt,
    oldestAvailableAt: oldest,
    newestAvailableAt: bounds.newestMeasuredAt,
    rangeRetention,
  };
}
