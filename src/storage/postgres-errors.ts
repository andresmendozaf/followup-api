import { StorageUnavailableError } from './telemetry-store';

// Errores de red de Node.js: el servidor no es alcanzable o cortó la conexión.
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

// SQLSTATE transitorios (https://www.postgresql.org/docs/current/errcodes-appendix.html):
// 08 excepción de conexión, 53 recursos insuficientes (53300: demasiadas conexiones),
// 58 error de sistema (E/S) y del 57 solo los de cancelación y apagado.
const TRANSIENT_SQLSTATE_CLASSES = ['08', '53', '58'];
const TRANSIENT_SQLSTATES = new Set([
  '57014', // query_canceled: superó statement_timeout
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now: el servidor se está iniciando o deteniendo
]);

/** Conflicto entre transacciones: la operación puede repetirse tal cual. */
const RETRYABLE_SQLSTATES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
]);

// Errores de `pg` sin código: el pool no consiguió conexión o la conexión se cortó.
const DRIVER_MESSAGES =
  /timeout exceeded when trying to connect|Connection terminated|Query read timeout|connection error|Cannot use a pool after calling end/i;

interface ErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly constraint?: unknown;
  readonly errors?: unknown;
}

function asErrorLike(error: unknown): ErrorLike {
  return typeof error === 'object' && error !== null
    ? (error as ErrorLike)
    : {};
}

function codeOf(error: unknown): string | undefined {
  const { code } = asErrorLike(error);
  return typeof code === 'string' ? code : undefined;
}

/**
 * Indica si el error se debe a que PostgreSQL no está disponible en este momento,
 * y no a un defecto de la consulta o de los datos.
 */
export function isUnavailableError(error: unknown): boolean {
  const code = codeOf(error);
  if (code !== undefined) {
    if (
      NETWORK_CODES.has(code) ||
      TRANSIENT_SQLSTATES.has(code) ||
      TRANSIENT_SQLSTATE_CLASSES.includes(code.slice(0, 2))
    ) {
      return true;
    }
  }
  // Con "localhost", Node intenta IPv6 e IPv4 y, si ambas fallan, entrega un AggregateError.
  const { errors, message } = asErrorLike(error);
  if (
    Array.isArray(errors) &&
    errors.some((inner) => isUnavailableError(inner))
  ) {
    return true;
  }
  return (
    code === undefined &&
    typeof message === 'string' &&
    DRIVER_MESSAGES.test(message)
  );
}

/** Indica si la transacción falló por un conflicto con otra y puede repetirse. */
export function isRetryableError(error: unknown): boolean {
  const code = codeOf(error);
  return code !== undefined && RETRYABLE_SQLSTATES.has(code);
}

/**
 * Convierte un error de `pg` en uno de la API. El mensaje solo incluye la operación,
 * el código y, si existe, el nombre de la restricción: nunca valores de los datos
 * (el texto de PostgreSQL puede incluirlos, por ejemplo "Key (daemon_id)=(...)")
 * ni datos de la conexión. El error original queda en `cause` para depurar.
 */
export function toStorageError(error: unknown, operation: string): Error {
  const code = codeOf(error) ?? 'sin código';
  if (isUnavailableError(error)) {
    return new StorageUnavailableError(
      `PostgreSQL no está disponible (${code}) durante ${operation}`,
      { cause: error },
    );
  }
  const { constraint } = asErrorLike(error);
  const detail =
    typeof constraint === 'string' ? `, restricción ${constraint}` : '';
  return new Error(
    `Error de PostgreSQL (${code}${detail}) durante ${operation}`,
    {
      cause: error,
    },
  );
}
