import { createHash, timingSafeEqual } from 'node:crypto';
import { inspect } from 'node:util';

export const MIN_API_KEY_LENGTH = 32;
export const MAX_API_KEY_LENGTH = 256;
// Al menos esta cantidad de caracteres distintos: descarta claves triviales como "aaaa…".
export const MIN_API_KEY_DISTINCT_CHARS = 10;
// Caracteres admitidos en un token Bearer (token68, RFC 6750).
const TOKEN68 = /^[A-Za-z0-9\-._~+/]+=*$/;

const REDACTED = '[clave oculta]';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Motivo por el que una clave no es aceptable, o null si es válida.
 * Los motivos nunca incluyen la clave ni fragmentos de ella.
 */
export function apiKeyProblem(raw: string): string | null {
  if (raw.length < MIN_API_KEY_LENGTH || raw.length > MAX_API_KEY_LENGTH) {
    return `debe tener entre ${MIN_API_KEY_LENGTH} y ${MAX_API_KEY_LENGTH} caracteres`;
  }
  if (!TOKEN68.test(raw)) {
    return 'solo admite letras sin tilde, dígitos y los caracteres - . _ ~ + / (y = al final)';
  }
  if (new Set(raw).size < MIN_API_KEY_DISTINCT_CHARS) {
    return `es demasiado simple: debe tener al menos ${MIN_API_KEY_DISTINCT_CHARS} caracteres distintos`;
  }
  return null;
}

/**
 * Clave compartida con los Daemons. Solo conserva el hash SHA-256 de la clave, por lo
 * que ni la configuración ni un log accidental del objeto pueden revelarla.
 */
export class DaemonApiKey {
  readonly #digest: Buffer;

  constructor(raw: string) {
    const problem = apiKeyProblem(raw);
    if (problem !== null) {
      throw new RangeError(`La clave no es válida: ${problem}`);
    }
    this.#digest = sha256(raw);
  }

  /**
   * Compara en tiempo constante. Ambos lados se reducen primero a su hash, que tiene
   * siempre 32 bytes: así timingSafeEqual no revela la longitud de la clave.
   */
  matches(candidate: string): boolean {
    return timingSafeEqual(sha256(candidate), this.#digest);
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}
