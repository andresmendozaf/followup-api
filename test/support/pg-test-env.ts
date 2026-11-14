import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool } from 'pg';
import {
  loadPostgresConfig,
  PostgresConnectionConfig,
  toPgConnectionOptions,
} from '../../src/config/postgres-config';
import { createPostgresPool } from '../../src/storage/postgres-telemetry-store';

// Utilidades de `npm run test:pg` (decisiones D12 y Z3). Usan solo la base de pruebas
// (TEST_PGDATABASE, que debe terminar en _test) con su propio rol (TEST_PGUSER), y cada
// archivo trabaja en un esquema temporal t_<aleatorio> que se elimina al terminar.

const ROOT = path.resolve(__dirname, '../..');
const TEMP_SCHEMA = /^t_[a-z0-9_]{1,40}$/;

let cached: PostgresConnectionConfig | undefined;

/**
 * Conexión de pruebas, validada como la de la API. Falla (no se omite) si faltan las
 * variables: una suite que no se ejecuta no puede contar como validada.
 */
export function testConnection(): PostgresConnectionConfig {
  if (cached === undefined) {
    const { connection } = loadPostgresConfig({
      PGHOST: process.env.PGHOST,
      PGPORT: process.env.PGPORT,
      PGSSLMODE: process.env.PGSSLMODE,
      PGDATABASE: process.env.TEST_PGDATABASE,
      PGUSER: process.env.TEST_PGUSER,
      PGPASSWORD: process.env.TEST_PGPASSWORD,
    });
    if (!connection.database.endsWith('_test')) {
      throw new Error(
        `TEST_PGDATABASE debe terminar en _test; se recibió ${connection.database}`,
      );
    }
    cached = connection;
  }
  return cached;
}

export function newSchemaName(prefix: string): string {
  return `t_${prefix}_${randomBytes(4).toString('hex')}`;
}

export interface MigrateResult {
  readonly code: number | null;
  readonly output: string;
}

/** Ejecuta `node scripts/migrate.mjs --test ...` (requiere `npm run build`). */
export function runMigrate(args: readonly string[]): Promise<MigrateResult> {
  if (!existsSync(path.join(ROOT, 'dist/config/postgres-config.js'))) {
    throw new Error(
      'Falta dist/: ejecute npm run build antes de npm run test:pg',
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(ROOT, 'scripts/migrate.mjs'), ...args],
      { cwd: ROOT, env: process.env },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

/** Crea un esquema temporal y le aplica las migraciones reales de db/migrations. */
export async function createMigratedSchema(prefix: string): Promise<string> {
  const schema = newSchemaName(prefix);
  const result = await runMigrate(['--test', '--schema', schema]);
  if (result.code !== 0) {
    throw new Error(`No se pudo migrar ${schema}:\n${result.output}`);
  }
  return schema;
}

/** Consulta directa como el rol de pruebas, fuera de cualquier almacenamiento. */
export async function withTestClient<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    ...toPgConnectionOptions(testConnection(), 'followup-api-test-admin'),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Elimina un esquema temporal de las pruebas; nunca otro (guarda Z3). */
export async function dropTestSchema(schema: string): Promise<void> {
  if (!TEMP_SCHEMA.test(schema)) {
    throw new Error(`Solo se eliminan esquemas temporales t_*: ${schema}`);
  }
  await withTestClient((client) =>
    client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`),
  );
}

/** Pool como el de la API, apuntando al esquema temporal (y opcionalmente a otro host:puerto). */
export function createTestPool(
  schema: string,
  target?: { host: string; port: number },
): Pool {
  return createPostgresPool(
    { ...testConnection(), ...target },
    { searchPath: schema, applicationName: 'followup-api-test' },
  );
}
