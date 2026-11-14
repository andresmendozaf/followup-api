export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: string[]) {
    super(
      `Configuración inválida:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`,
    );
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

// Resultado de un parser: el valor válido o el motivo del rechazo.
export type ParseResult<T> =
  { ok: true; value: T } | { ok: false; reason: string };

export function integerInRange(
  min: number,
  max: number,
): (raw: string) => ParseResult<number> {
  return (raw) => {
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || value > max) {
      return {
        ok: false,
        reason: `debe ser un entero entre ${min} y ${max}; se recibió ${JSON.stringify(raw)}`,
      };
    }
    return { ok: true, value };
  };
}

export interface ReadOptions {
  /**
   * Quitar los espacios alrededor del valor (predeterminado). Se desactiva para los
   * secretos: recortarlos cambiaría el valor sin aviso, por lo que el parser los rechaza.
   */
  readonly trim?: boolean;
}

/**
 * Lee una variable y la valida. Sin valor predeterminado (undefined), la variable es
 * obligatoria. Ante un problema lo agrega a la lista y devuelve undefined: quien llama
 * reúne todos los problemas y lanza ConfigError al final.
 */
export type EnvReader = <T>(
  name: string,
  defaultRaw: string | undefined,
  parse: (raw: string) => ParseResult<T>,
  options?: ReadOptions,
) => T;

/**
 * Los valores predeterminados se aplican solo cuando la variable no está definida;
 * una variable definida pero vacía se considera inválida.
 */
export function createEnvReader(env: Env, issues: string[]): EnvReader {
  return <T>(
    name: string,
    defaultRaw: string | undefined,
    parse: (raw: string) => ParseResult<T>,
    { trim = true }: ReadOptions = {},
  ): T => {
    const value = env[name];
    if (value === undefined && defaultRaw === undefined) {
      issues.push(`${name}: es obligatoria`);
      return undefined as T;
    }
    const raw =
      value === undefined
        ? (defaultRaw as string)
        : trim
          ? value.trim()
          : value;
    if (raw.trim() === '') {
      issues.push(`${name}: está definida pero vacía`);
      return undefined as T;
    }
    const result = parse(raw);
    if (!result.ok) {
      issues.push(`${name}: ${result.reason}`);
      return undefined as T;
    }
    return result.value;
  };
}
