import { isIP } from 'node:net';
import { apiKeyProblem, DaemonApiKey } from '../auth/daemon-api-key';
import { requiredSamples } from '../alerts/anomaly-rules';
import { AlertConfig, readAlertConfig } from './alert-config';
import {
  ConfigError,
  createEnvReader,
  Env,
  integerInRange,
  ParseResult,
} from './env-reader';
import { PostgresStorageConfig, readPostgresConfig } from './postgres-config';

// Se reexporta para no cambiar los imports existentes (main.ts, pruebas).
export { ConfigError } from './env-reader';

/**
 * Implementación de TelemetryStore. Con memory no se lee ninguna variable de
 * PostgreSQL, por lo que la API funciona sin una base de datos.
 */
export type StorageConfig = { readonly kind: 'memory' } | PostgresStorageConfig;

export const STORAGE_KINDS = ['memory', 'postgres'] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];
// Desde el cierre de A2 (D11, opción A): PostgreSQL por defecto. Si falta la configuración de la
// base, la API no arranca y lo dice, en lugar de guardar en memoria y perder los datos en silencio.
// Para trabajar sin base de datos (desarrollo, pruebas, demo) se indica STORAGE=memory.
export const DEFAULT_STORAGE: StorageKind = 'postgres';

export const STORAGE_DEFAULT_HINT =
  'STORAGE: no está definida y por defecto es postgres; complete las variables PG* o, para trabajar sin base de datos (los datos se pierden al reiniciar), defina STORAGE=memory';

export interface AppConfig {
  readonly port: number;
  /** Dirección IP en la que escucha la API. */
  readonly host: string;
  /** Orígenes de navegador autorizados por CORS (normalizados, sin comodines). */
  readonly corsOrigins: readonly string[];
  /** Clave compartida que exige POST /api/v1/reports. Nunca expone su valor. */
  readonly daemonApiKey: DaemonApiKey;
  /**
   * Clave de lectura opcional (B4). null: GET /api/v1/servers y GET /api/v1/alerts son
   * públicos. Si está configurada, ambos exigen Authorization: Bearer con ella. Usa la misma
   * clase que la clave del Daemon (solo guarda el hash SHA-256 y compara en tiempo constante).
   */
  readonly dashboardApiKey: DaemonApiKey | null;
  /** Reportes que se conservan por servidor (solo en el almacenamiento en memoria). */
  readonly reportHistoryLimit: number;
  /** Servidores distintos que se aceptan, en cualquier almacenamiento. */
  readonly maxServers: number;
  readonly storage: StorageConfig;
  /** Umbrales y rachas de la detección de anomalías (B2), con cualquier almacenamiento. */
  readonly alerts: AlertConfig;
}

// 3001 deja libre el puerto 3000 para el dashboard (Next.js).
export const DEFAULT_PORT = 3001;
// Solo la propia máquina: la API no queda expuesta a la red por defecto.
export const DEFAULT_HOST = '127.0.0.1';
// Servidor de desarrollo de Next.js (followup-dashboard).
export const DEFAULT_CORS_ORIGINS = 'http://localhost:3000';
// 2880 reportes = 24 horas con el intervalo predeterminado del Daemon (30 s).
export const DEFAULT_REPORT_HISTORY_LIMIT = 2880;
export const DEFAULT_MAX_SERVERS = 100;

function parseHost(raw: string): ParseResult<string> {
  if (isIP(raw) === 0) {
    return {
      ok: false,
      reason: `debe ser una dirección IPv4 o IPv6 (por ejemplo 127.0.0.1); se recibió ${JSON.stringify(raw)}`,
    };
  }
  return { ok: true, value: raw };
}

function parseOrigin(entry: string): string | null {
  if (entry === '*') {
    return 'no se permite el comodín "*"; indique cada origen de forma explícita';
  }
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return `${JSON.stringify(entry)} no es un origen válido (ejemplo: http://localhost:3000)`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `${JSON.stringify(entry)} debe usar http o https`;
  }
  // El navegador envía el encabezado Origin normalizado: sin ruta, en minúsculas y sin puerto por defecto.
  if (url.origin !== entry) {
    return `${JSON.stringify(entry)} debe escribirse como origen normalizado, sin ruta ni barra final: ${JSON.stringify(url.origin)}`;
  }
  return null;
}

function parseStorage(raw: string): ParseResult<StorageKind> {
  return (STORAGE_KINDS as readonly string[]).includes(raw)
    ? { ok: true, value: raw as StorageKind }
    : {
        ok: false,
        reason: `debe ser ${STORAGE_KINDS.join(' o ')} (en minúsculas); se recibió ${JSON.stringify(raw)}`,
      };
}

function parseCorsOrigins(raw: string): ParseResult<readonly string[]> {
  const entries = raw.split(',').map((entry) => entry.trim());
  for (const entry of entries) {
    const problem =
      entry === '' ? 'contiene un origen vacío' : parseOrigin(entry);
    if (problem !== null) {
      return { ok: false, reason: problem };
    }
  }
  return { ok: true, value: Object.freeze([...new Set(entries)]) };
}

// Los motivos de rechazo nunca incluyen el valor recibido.
function parseApiKey(raw: string): ParseResult<DaemonApiKey> {
  const problem = apiKeyProblem(raw);
  return problem === null
    ? { ok: true, value: new DaemonApiKey(raw) }
    : { ok: false, reason: problem };
}

/**
 * Lee y valida la configuración de la API.
 * Los valores predeterminados se aplican solo cuando la variable no está definida;
 * una variable definida pero vacía se considera inválida. DAEMON_API_KEY es obligatoria,
 * y con STORAGE=postgres (el valor predeterminado) también PGDATABASE, PGUSER y PGPASSWORD.
 * Lanza ConfigError con todos los problemas encontrados.
 */
export function loadAppConfig(env: Env = process.env): AppConfig {
  const issues: string[] = [];
  const read = createEnvReader(env, issues);

  const storageKind = read('STORAGE', DEFAULT_STORAGE, parseStorage);
  const config: AppConfig = {
    port: read('PORT', String(DEFAULT_PORT), integerInRange(1, 65_535)),
    host: read('HOST', DEFAULT_HOST, parseHost),
    corsOrigins: read('CORS_ORIGINS', DEFAULT_CORS_ORIGINS, parseCorsOrigins),
    daemonApiKey: read('DAEMON_API_KEY', undefined, parseApiKey),
    // Opcional: sin definir, la lectura es pública. Definida (aunque esté vacía), se valida con
    // la misma política que DAEMON_API_KEY: una clave vacía o inválida es un error, nunca
    // equivale a "sin autenticación".
    dashboardApiKey:
      env.DASHBOARD_API_KEY === undefined
        ? null
        : read('DASHBOARD_API_KEY', undefined, parseApiKey),
    reportHistoryLimit: read(
      'REPORT_HISTORY_LIMIT',
      String(DEFAULT_REPORT_HISTORY_LIMIT),
      integerInRange(1, 10_000),
    ),
    maxServers: read(
      'MAX_SERVERS',
      String(DEFAULT_MAX_SERVERS),
      integerInRange(1, 10_000),
    ),
    // Las variables de PostgreSQL solo se leen y validan si se eligió PostgreSQL.
    storage:
      storageKind === 'postgres'
        ? readPostgresConfig(read, issues)
        : Object.freeze({ kind: 'memory' as const }),
    alerts: readAlertConfig(read),
  };

  // B4: una clave no puede conceder los permisos de la otra. Se compara con el hash de
  // DAEMON_API_KEY (en tiempo constante) y el motivo nunca incluye ninguno de los valores.
  if (
    config.daemonApiKey !== undefined &&
    config.dashboardApiKey !== null &&
    config.dashboardApiKey !== undefined &&
    config.daemonApiKey.matches((env.DASHBOARD_API_KEY ?? '').trim())
  ) {
    issues.push(
      'DASHBOARD_API_KEY: debe ser distinta de DAEMON_API_KEY (la clave de lectura no puede servir para escribir)',
    );
  }

  // B3: con memoria, el historial por servidor debe alcanzar para la racha más larga del motor
  // de anomalías; si no, las alertas de rendimiento nunca podrían abrirse o resolverse, sin
  // aviso. Solo se comprueba si ambos valores son válidos. Con PostgreSQL no hace falta: la
  // purga conserva siempre esa cantidad de muestras por servidor (retention.keepLatest).
  if (
    storageKind === 'memory' &&
    config.reportHistoryLimit !== undefined &&
    config.alerts.openAfterSamples !== undefined &&
    config.alerts.resolveAfterSamples !== undefined
  ) {
    const needed = requiredSamples(config.alerts);
    if (config.reportHistoryLimit < needed) {
      issues.push(
        `REPORT_HISTORY_LIMIT: con STORAGE=memory debe ser al menos ${needed} (la mayor de ALERT_OPEN_AFTER_SAMPLES y ALERT_RESOLVE_AFTER_SAMPLES) para poder detectar anomalías; se recibió ${config.reportHistoryLimit}`,
      );
    }
  }

  // Si PostgreSQL se eligió por omisión y su configuración falla, se explica cómo evitarlo.
  if (
    env.STORAGE === undefined &&
    issues.some((issue) => /^(PG[A-Z]+|REPORT_RETENTION_DAYS):/.test(issue))
  ) {
    issues.push(STORAGE_DEFAULT_HINT);
  }

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }
  return Object.freeze(config);
}

/** Indica si la dirección solo es accesible desde la propia máquina. */
export function isLoopbackHost(host: string): boolean {
  return host === '::1' || host.startsWith('127.');
}
