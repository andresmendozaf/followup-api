import { inspect } from 'node:util';

export const MAX_DATABASE_PASSWORD_LENGTH = 1024;

const REDACTED = '[contraseña oculta]';

/**
 * Motivo por el que una contraseña no es aceptable, o null si es válida.
 * No se exige complejidad: la define quien administra la base de datos.
 * Los motivos nunca incluyen la contraseña ni fragmentos de ella.
 */
export function databasePasswordProblem(raw: string): string | null {
  if (raw.length > MAX_DATABASE_PASSWORD_LENGTH) {
    return `debe tener como máximo ${MAX_DATABASE_PASSWORD_LENGTH} caracteres`;
  }
  // No se recorta: quitar espacios cambiaría el secreto sin aviso.
  if (raw.trim() !== raw) {
    return 'no puede empezar ni terminar con espacios';
  }
  return null;
}

/**
 * Contraseña de PostgreSQL. A diferencia de DaemonApiKey, no basta con un hash:
 * hay que enviarla al servidor. Se guarda en un campo privado y solo reveal()
 * entrega el valor; convertirla a texto, a JSON o inspeccionarla no lo revela.
 */
export class DatabasePassword {
  readonly #value: string;

  constructor(raw: string) {
    const problem = raw === '' ? 'está vacía' : databasePasswordProblem(raw);
    if (problem !== null) {
      throw new RangeError(`La contraseña no es válida: ${problem}`);
    }
    this.#value = raw;
  }

  /** Valor real, solo para entregarlo al driver al abrir la conexión. */
  reveal(): string {
    return this.#value;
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
