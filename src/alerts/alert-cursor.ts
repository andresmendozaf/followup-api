import {
  ALERT_KINDS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  type AlertKind,
  type AlertSeverity,
  type AlertStatus,
} from '../storage/alert-store';

/**
 * Cursor de GET /api/v1/alerts (EA3-A3). Lógica pura, sin HTTP ni almacenamiento.
 *
 * Posición: (detectedAt, id) de la última alerta devuelta, en el orden detectedAt descendente e id
 * descendente. La clave es única (id) e inmutable (resolver una alerta solo cambia status y
 * resolvedAt), así que el cursor es estable aunque la alerta cambie de estado o deje de existir.
 *
 * Contenido { v, q, d, i } en base64url:
 * - v: versión (1);
 * - q: los filtros normalizados de la consulta (null si no se usan). limit NO forma parte: puede
 *   cambiar entre páginas, como en el histórico de EA3-A2. Sin solapamiento (activeFrom y activeTo
 *   ausentes), q tiene exactamente las 6 claves de EA3-A3, así que el cursor es idéntico al que
 *   emitía A3 y los cursores de A3 siguen siendo válidos; con solapamiento (EA3-A4), q agrega
 *   activeFrom y activeTo (8 claves);
 * - d: detectedAt (ISO 8601 con 3 decimales) e i: id (UUID en minúsculas).
 *
 * Base64url es una codificación, no un cifrado, y el cursor no está firmado: un consumidor puede
 * leerlo, construirlo o modificarlo. No es una credencial ni concede permisos: la API lo valida
 * estrictamente (forma y tipos), pero eso no prueba que lo haya emitido ella. Alterarlo solo
 * produce otra consulta válida sobre alertas que el mismo cliente ya puede leer, o un 400.
 */

/** Filtros de /alerts que identifican la consulta; todos null cuando no se usan. */
export interface AlertFilters {
  readonly status: AlertStatus | null;
  readonly daemonId: string | null;
  readonly kind: AlertKind | null;
  readonly severity: AlertSeverity | null;
  readonly from: string | null;
  readonly to: string | null;
  /** Solapamiento (EA3-A4), [activeFrom, activeTo). */
  readonly activeFrom: string | null;
  readonly activeTo: string | null;
}

/** Posición exclusiva: la página siguiente empieza después de esta alerta. */
export interface AlertPosition {
  readonly detectedAt: string;
  readonly id: string;
}

export const ALERT_CURSOR_VERSION = 1;
/** Igual que el histórico de EA3-A2. Un cursor máximo (filtros al límite) mide unos 400. */
export const MAX_ALERT_CURSOR_LENGTH = 512;
export const INVALID_ALERT_CURSOR_MESSAGE =
  'before no es un cursor válido: use el valor de nextCursor de la respuesta anterior';
export const ALERT_CURSOR_MISMATCH_MESSAGE =
  'before corresponde a otra consulta: el cursor solo sirve con los mismos filtros (status, daemonId, kind, severity, from, to, activeFrom y activeTo)';

export class AlertCursorError extends Error {}

/** UUID en minúsculas, la forma en que los genera la API (crypto.randomUUID) y los devuelve pg. */
export const UUID_LOWER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const DAEMON_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** Las 6 claves de EA3-A3, en orden alfabético. */
const FILTER_KEYS = [
  'daemonId',
  'from',
  'kind',
  'severity',
  'status',
  'to',
] as const;
/** Claves de solapamiento (EA3-A4): solo se codifican si alguna se usa. */
const OVERLAP_KEYS = ['activeFrom', 'activeTo'] as const;
const ALL_FILTER_KEYS = [...FILTER_KEYS, ...OVERLAP_KEYS];
const A3_KEYS = [...FILTER_KEYS].sort().join(',');
const A4_KEYS = [...ALL_FILTER_KEYS].sort().join(',');

/** Instante ISO normalizado a 3 decimales, o null. Las fechas ya pasaron la validación del DTO. */
const isoOrNull = (value: string | undefined): string | null =>
  value === undefined ? null : new Date(Date.parse(value)).toISOString();

const isIsoMs = (value: unknown): value is string =>
  typeof value === 'string' &&
  ISO_MS.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value;

/** Filtros normalizados de una consulta (fechas a 3 decimales; ausentes como null). */
export function normalizeAlertFilters(query: {
  status?: AlertStatus;
  daemonId?: string;
  kind?: AlertKind;
  severity?: AlertSeverity;
  from?: string;
  to?: string;
  activeFrom?: string;
  activeTo?: string;
}): AlertFilters {
  return {
    status: query.status ?? null,
    daemonId: query.daemonId ?? null,
    kind: query.kind ?? null,
    severity: query.severity ?? null,
    from: isoOrNull(query.from),
    to: isoOrNull(query.to),
    activeFrom: isoOrNull(query.activeFrom),
    activeTo: isoOrNull(query.activeTo),
  };
}

export function sameAlertFilters(a: AlertFilters, b: AlertFilters): boolean {
  return ALL_FILTER_KEYS.every((key) => a[key] === b[key]);
}

export function encodeAlertCursor(
  filters: AlertFilters,
  position: AlertPosition,
): string {
  // Orden fijo de las claves: el mismo cursor para la misma consulta y posición. Sin
  // solapamiento, exactamente las claves de EA3-A3.
  const overlap = filters.activeFrom !== null || filters.activeTo !== null;
  const keys = overlap ? ALL_FILTER_KEYS : FILTER_KEYS;
  const q = Object.fromEntries(keys.map((key) => [key, filters[key]]));
  const payload = {
    v: ALERT_CURSOR_VERSION,
    q,
    d: position.detectedAt,
    i: position.id,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Filtros válidos del cursor, completados con null las claves de solapamiento si es un cursor de
 * EA3-A3 (6 claves). Con 8 claves, al menos una de solapamiento debe tener valor: es la única forma
 * que emite la API. null si la forma no es válida.
 */
function validFilters(q: unknown): AlertFilters | null {
  if (typeof q !== 'object' || q === null || Array.isArray(q)) return null;
  const f = q as Record<string, unknown>;
  const keys = Object.keys(f).sort().join(',');
  if (keys === A3_KEYS) {
    const filters = { ...f, activeFrom: null, activeTo: null };
    return isValidFilters(filters) ? filters : null;
  }
  if (keys !== A4_KEYS || (f.activeFrom === null && f.activeTo === null)) {
    return null;
  }
  return isValidFilters(f) ? f : null;
}

function isValidFilters(
  f: Record<string, unknown>,
): f is AlertFilters & Record<string, unknown> {
  const oneOf = (value: unknown, allowed: readonly string[]) =>
    value === null || (typeof value === 'string' && allowed.includes(value));
  return (
    oneOf(f.status, ALERT_STATUSES) &&
    oneOf(f.kind, ALERT_KINDS) &&
    oneOf(f.severity, ALERT_SEVERITIES) &&
    (f.daemonId === null ||
      (typeof f.daemonId === 'string' && DAEMON_ID.test(f.daemonId))) &&
    (f.from === null || isIsoMs(f.from)) &&
    (f.to === null || isIsoMs(f.to)) &&
    (f.from === null || f.to === null || f.from <= f.to) &&
    (f.activeFrom === null || isIsoMs(f.activeFrom)) &&
    (f.activeTo === null || isIsoMs(f.activeTo)) &&
    (f.activeFrom === null || f.activeTo === null || f.activeFrom < f.activeTo)
  );
}

/** Decodifica y valida un cursor; lanza AlertCursorError si no tiene la forma emitida por la API. */
export function decodeAlertCursor(cursor: string): {
  filters: AlertFilters;
  position: AlertPosition;
} {
  let payload: unknown;
  try {
    if (
      cursor.length === 0 ||
      cursor.length > MAX_ALERT_CURSOR_LENGTH ||
      !BASE64URL.test(cursor)
    ) {
      throw new Error('formato');
    }
    payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new AlertCursorError(INVALID_ALERT_CURSOR_MESSAGE);
  }
  const p = payload as Record<string, unknown> | null;
  const filters =
    typeof p === 'object' && p !== null && !Array.isArray(p)
      ? validFilters(p.q)
      : null;
  const valid =
    typeof p === 'object' &&
    p !== null &&
    !Array.isArray(p) &&
    Object.keys(p).sort().join(',') === 'd,i,q,v' &&
    p.v === ALERT_CURSOR_VERSION &&
    filters !== null &&
    isIsoMs(p.d) &&
    typeof p.i === 'string' &&
    UUID_LOWER.test(p.i);
  if (!valid) {
    throw new AlertCursorError(INVALID_ALERT_CURSOR_MESSAGE);
  }
  return {
    filters: filters as AlertFilters,
    position: { detectedAt: p.d as string, id: p.i as string },
  };
}

/**
 * Posición de la página siguiente para una consulta con cursor: decodifica y comprueba que los
 * filtros de la solicitud sean los mismos que los de la primera página.
 */
export function resolveAlertCursor(
  cursor: string,
  requestFilters: AlertFilters,
): AlertPosition {
  const { filters, position } = decodeAlertCursor(cursor);
  if (!sameAlertFilters(filters, requestFilters)) {
    throw new AlertCursorError(ALERT_CURSOR_MISMATCH_MESSAGE);
  }
  return position;
}
