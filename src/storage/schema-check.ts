import {
  DEFAULT_SCHEMA_TABLE,
  REQUIRED_SCHEMA_VERSION,
} from './postgres-telemetry-store';

/** Lo mínimo de un cliente de `pg` que necesita la verificación (Client, PoolClient o Pool). */
export interface Queryable {
  query<R extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface SchemaCheckItem {
  readonly description: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface SchemaCheckResult {
  /** Requisitos: si alguno falla, la API no puede funcionar con este rol y esquema. */
  readonly checks: readonly SchemaCheckItem[];
  /** Avisos que no impiden funcionar. */
  readonly warnings: readonly string[];
  /** Filas de cada tabla existente (solo informativo); null si la tabla no existe. */
  readonly counts: Readonly<Record<string, number | null>>;
}

export interface SchemaCheckOptions {
  /** Esquema de las tablas de datos. Por defecto public. */
  readonly schema?: string;
  /** Tabla de control de Postgrator, con su esquema. */
  readonly schemaTable?: string;
  readonly requiredVersion?: number;
}

/**
 * Permisos que la API necesita sobre cada tabla, según lo que realmente ejecuta:
 * servers (alta y última comunicación), reports (guardado y purga) y alerts (apertura y
 * resolución; nunca se borran). Lo que la API no usa no se exige.
 */
export const REQUIRED_TABLE_PRIVILEGES: Readonly<
  Record<string, readonly string[]>
> = {
  servers: ['SELECT', 'INSERT', 'UPDATE'],
  reports: ['SELECT', 'INSERT', 'DELETE'],
  alerts: ['SELECT', 'INSERT', 'UPDATE'],
};

/** Índice que garantiza una sola alerta activa por servidor y tipo (B3). */
export const ONE_ACTIVE_ALERT_INDEX = 'alerts_one_active';

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const QUALIFIED_TABLE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/**
 * Verificación de solo lectura del esquema para el rol conectado (B5): versión de las
 * migraciones, tablas, índice de alertas activas y permisos que necesita la API. Solo usa
 * SELECT sobre catálogos y funciones de consulta (to_regclass, has_table_privilege...):
 * quien llama debe ejecutarla dentro de BEGIN READ ONLY. Los identificadores se validan
 * antes de usarlos en SQL; los valores van como parámetros.
 */
export async function checkSchema(
  client: Queryable,
  {
    schema = 'public',
    schemaTable = DEFAULT_SCHEMA_TABLE,
    requiredVersion = REQUIRED_SCHEMA_VERSION,
  }: SchemaCheckOptions = {},
): Promise<SchemaCheckResult> {
  if (!IDENTIFIER.test(schema)) {
    throw new RangeError(`schema no es un identificador válido: ${schema}`);
  }
  if (!QUALIFIED_TABLE.test(schemaTable)) {
    throw new RangeError(
      `schemaTable debe tener la forma esquema.tabla: ${schemaTable}`,
    );
  }
  const checks: SchemaCheckItem[] = [];
  const warnings: string[] = [];
  const counts: Record<string, number | null> = {};

  // 1. Versión del esquema (tabla de control de Postgrator).
  const control = await exists(client, schemaTable);
  if (!control) {
    checks.push({
      description: `migraciones aplicadas (versión ${requiredVersion})`,
      ok: false,
      detail: `no existe ${schemaTable}: aplique las migraciones con npm run db:migrate`,
    });
  } else {
    const canRead = await privilege(client, schemaTable, 'SELECT');
    if (!canRead) {
      checks.push({
        description: `migraciones aplicadas (versión ${requiredVersion})`,
        ok: false,
        detail: `el rol no puede leer ${schemaTable}`,
      });
    } else {
      const { rows } = await client.query<{ version: string | null }>(
        `SELECT max(version)::text AS version FROM ${schemaTable}`,
      );
      const version = rows[0].version === null ? 0 : Number(rows[0].version);
      checks.push({
        description: `migraciones aplicadas (versión ${requiredVersion})`,
        ok: version >= requiredVersion,
        detail:
          version >= requiredVersion
            ? `versión ${version}`
            : `versión ${version}: falta aplicar las migraciones con npm run db:migrate`,
      });
      if (version > requiredVersion) {
        warnings.push(
          `el esquema está en la versión ${version}, más nueva que la ${requiredVersion} que conoce esta versión de la API`,
        );
      }
    }
  }

  // 2. Tablas y permisos que necesita la API.
  for (const [table, privileges] of Object.entries(REQUIRED_TABLE_PRIVILEGES)) {
    const qualified = `${schema}.${table}`;
    if (!(await exists(client, qualified))) {
      checks.push({
        description: `tabla ${table}`,
        ok: false,
        detail: 'no existe: aplique las migraciones con npm run db:migrate',
      });
      counts[table] = null;
      continue;
    }
    const missing: string[] = [];
    for (const name of privileges) {
      if (!(await privilege(client, qualified, name))) missing.push(name);
    }
    checks.push({
      description: `permisos del rol sobre ${table} (${privileges.join(', ')})`,
      ok: missing.length === 0,
      detail:
        missing.length === 0 ? undefined : `faltan: ${missing.join(', ')}`,
    });
    if (missing.includes('SELECT')) {
      counts[table] = null;
    } else {
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${qualified}`,
      );
      counts[table] = Number(rows[0].n);
    }
  }

  // 3. Integridad de las alertas: el índice único parcial de B3 (solo si la tabla existe).
  if (await exists(client, `${schema}.alerts`)) {
    checks.push({
      description: `índice ${ONE_ACTIVE_ALERT_INDEX} (una alerta activa por servidor y tipo)`,
      ok: await exists(client, `${schema}.${ONE_ACTIVE_ALERT_INDEX}`),
    });
  }

  // 4. Aviso: el rol de la API no debería poder crear tablas (privilegios mínimos, D4).
  const { rows } = await client.query<{ can_create: boolean }>(
    `SELECT has_schema_privilege(current_user, $1, 'CREATE') AS can_create`,
    [schema],
  );
  if (rows[0].can_create) {
    warnings.push(
      `el rol puede crear tablas en ${schema}: la API debe usar un rol solo con permisos de datos (followup_app)`,
    );
  }

  return { checks, warnings, counts };
}

async function exists(client: Queryable, qualified: string): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS ok',
    [qualified],
  );
  return rows[0].ok;
}

async function privilege(
  client: Queryable,
  qualified: string,
  name: string,
): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(
    'SELECT has_table_privilege(current_user, $1, $2) AS ok',
    [qualified, name],
  );
  return rows[0].ok;
}
