import { isIP } from 'node:net';
import { databasePasswordProblem, DatabasePassword } from './database-password';
import {
  ConfigError,
  createEnvReader,
  Env,
  EnvReader,
  integerInRange,
  ParseResult,
} from './env-reader';

/**
 * disable: sin TLS, solo con un servidor local.
 * verify-full: TLS verificando el certificado y que corresponda al servidor.
 * Los demás modos de libpq se rechazan: prefer y allow pueden conectarse sin cifrar
 * en silencio, y require y verify-ca no comprueban la identidad del servidor.
 */
export type PostgresSslMode = 'disable' | 'verify-full';

export interface PostgresConnectionConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  /** Nunca expone su valor al convertirse a texto, a JSON o al inspeccionarse. */
  readonly password: DatabasePassword;
  readonly sslMode: PostgresSslMode;
}

export interface PostgresStorageConfig {
  readonly kind: 'postgres';
  readonly connection: PostgresConnectionConfig;
  /** Días de historial que conserva la purga periódica (D7). */
  readonly retentionDays: number;
}

export const DEFAULT_PGHOST = 'localhost';
export const DEFAULT_PGPORT = 5432;
export const DEFAULT_REPORT_RETENTION_DAYS = 30;
// Mínimo de 1 día: la retención nunca es menor que la ventana de aceptación de la API (24 h),
// así una muestra recién aceptada no puede purgarse ni una purgada volver a aceptarse.
export const MIN_REPORT_RETENTION_DAYS = 1;
export const MAX_REPORT_RETENTION_DAYS = 365;

/** Variables que solo se leen con STORAGE=postgres. */
export const POSTGRES_ENV_NAMES = [
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGSSLMODE',
  'REPORT_RETENTION_DAYS',
] as const;

// Límite de PostgreSQL para identificadores (63 bytes). El conjunto de caracteres es
// más estricto que el de PostgreSQL para evitar problemas de comillas y codificación.
const IDENTIFIER = /^[A-Za-z0-9_-]{1,63}$/;
// Segmento de un nombre de host (RFC 1123).
const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function parsePostgresHost(raw: string): ParseResult<string> {
  const reject = (reason: string): ParseResult<string> => ({
    ok: false,
    reason: `${reason}; se recibió ${JSON.stringify(raw)}`,
  });

  if (isIP(raw) !== 0) {
    return { ok: true, value: raw };
  }
  if (raw.includes('://')) {
    return reject(
      'debe ser solo el nombre o la IP del servidor, no una URL (el puerto, la base y el usuario van en PGPORT, PGDATABASE y PGUSER)',
    );
  }
  if (raw.includes(',')) {
    return reject('admite un solo servidor');
  }
  if (raw.startsWith('/') || raw.startsWith('\\')) {
    return reject('no se admiten rutas de socket; indique un nombre o una IP');
  }
  if (raw.startsWith('[')) {
    return reject('una dirección IPv6 se escribe sin corchetes');
  }
  if (raw.includes(':')) {
    return reject('no debe incluir el puerto (use PGPORT)');
  }
  const labels = raw.split('.');
  if (
    raw.length > 253 ||
    !labels.every((label) => HOST_LABEL.test(label)) ||
    // Un nombre cuyo último segmento es numérico solo puede ser una IPv4 mal escrita.
    /^\d+$/.test(labels[labels.length - 1])
  ) {
    return reject(
      'debe ser una dirección IP o un nombre de host válido (por ejemplo localhost)',
    );
  }
  return { ok: true, value: raw };
}

/**
 * Indica si el servidor de PostgreSQL está en la propia máquina. Ante cualquier duda
 * (por ejemplo, ::1 escrito en forma extendida) responde false, que exige TLS.
 * Se confía en que "localhost" no esté redirigido en el archivo hosts.
 */
export function isLoopbackPostgresHost(host: string): boolean {
  return (
    host.toLowerCase() === 'localhost' ||
    host === '::1' ||
    (isIP(host) === 4 && host.startsWith('127.'))
  );
}

function identifier(raw: string): ParseResult<string> {
  return IDENTIFIER.test(raw)
    ? { ok: true, value: raw }
    : {
        ok: false,
        reason: `debe tener entre 1 y 63 caracteres: letras sin tilde, dígitos, "_" o "-"; se recibió ${JSON.stringify(raw)}`,
      };
}

// Los motivos de rechazo nunca incluyen el valor recibido.
function parsePassword(raw: string): ParseResult<DatabasePassword> {
  const problem = databasePasswordProblem(raw);
  return problem === null
    ? { ok: true, value: new DatabasePassword(raw) }
    : { ok: false, reason: problem };
}

const SSL_MODE_REJECTIONS: Record<string, string> = {
  prefer:
    'prefer puede conectarse sin cifrar en silencio; use disable (solo con un servidor local) o verify-full',
  allow:
    'allow puede conectarse sin cifrar en silencio; use disable (solo con un servidor local) o verify-full',
  require:
    'require cifra pero no verifica el certificado del servidor; use verify-full',
  'verify-ca':
    'verify-ca no comprueba que el certificado corresponda al servidor; use verify-full',
};

function parseSslMode(raw: string): ParseResult<PostgresSslMode> {
  if (raw === 'disable' || raw === 'verify-full') {
    return { ok: true, value: raw };
  }
  return {
    ok: false,
    reason:
      SSL_MODE_REJECTIONS[raw] ??
      `debe ser disable o verify-full; se recibió ${JSON.stringify(raw)}`,
  };
}

/** Lee la configuración de PostgreSQL agregando los problemas a `issues`. */
export function readPostgresConfig(
  read: EnvReader,
  issues: string[],
): PostgresStorageConfig {
  const host = read('PGHOST', DEFAULT_PGHOST, parsePostgresHost);
  const port = read(
    'PGPORT',
    String(DEFAULT_PGPORT),
    integerInRange(1, 65_535),
  );
  const database = read('PGDATABASE', undefined, identifier);
  const user = read('PGUSER', undefined, identifier);
  const password = read('PGPASSWORD', undefined, parsePassword, {
    trim: false,
  });
  const retentionDays = read(
    'REPORT_RETENTION_DAYS',
    String(DEFAULT_REPORT_RETENTION_DAYS),
    integerInRange(MIN_REPORT_RETENTION_DAYS, MAX_REPORT_RETENTION_DAYS),
  );

  // El modo predeterminado depende del servidor: sin TLS solo si es local.
  const local = host !== undefined && isLoopbackPostgresHost(host);
  const sslMode = read(
    'PGSSLMODE',
    local || host === undefined ? 'disable' : 'verify-full',
    parseSslMode,
  );
  if (host !== undefined && !local && sslMode === 'disable') {
    issues.push(
      `PGSSLMODE: disable solo se permite con un servidor local (localhost, 127.x o ::1); con PGHOST=${JSON.stringify(host)} use verify-full`,
    );
  }

  return Object.freeze({
    kind: 'postgres',
    connection: Object.freeze({
      host,
      port,
      database,
      user,
      password,
      sslMode,
    }),
    retentionDays,
  });
}

/**
 * Solo la configuración de PostgreSQL, sin DAEMON_API_KEY ni el resto de la API.
 * La usa scripts/db-check.mjs. Lanza ConfigError con todos los problemas.
 */
export function loadPostgresConfig(
  env: Env = process.env,
): PostgresStorageConfig {
  const issues: string[] = [];
  const config = readPostgresConfig(createEnvReader(env, issues), issues);
  if (issues.length > 0) {
    throw new ConfigError(issues);
  }
  return config;
}

/** Opciones de conexión en el formato de `pg` (Client o Pool). */
export interface PgConnectionOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl:
    false | { readonly rejectUnauthorized: true; readonly servername: string };
  readonly application_name: string;
}

/**
 * Traduce la configuración validada al formato de `pg`. Se entregan todos los campos
 * para que `pg` no complete ninguno por su cuenta con variables PG* sin validar. El TLS
 * se indica como objeto y no con sslmode, cuyo significado varía entre versiones de `pg`.
 * El resultado contiene la contraseña en claro: no debe registrarse.
 */
export function toPgConnectionOptions(
  connection: PostgresConnectionConfig,
  applicationName: string,
): PgConnectionOptions {
  return {
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    password: connection.password.reveal(),
    ssl:
      connection.sslMode === 'verify-full'
        ? { rejectUnauthorized: true, servername: connection.host }
        : false,
    application_name: applicationName,
  };
}

/** Variables de PostgreSQL definidas en el entorno (solo los nombres, nunca los valores). */
export function definedPostgresVariables(env: Env): string[] {
  return POSTGRES_ENV_NAMES.filter((name) => env[name] !== undefined);
}
