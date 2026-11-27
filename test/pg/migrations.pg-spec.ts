import { appendFile, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  dropTestSchema,
  newSchemaName,
  runMigrate,
  withTestClient,
} from '../support/pg-test-env';

const INITIAL = path.resolve(
  __dirname,
  '../../db/migrations/001.do.esquema-inicial.sql',
);

// Carpeta temporal con la 001 real y, si se indica, una 002 de ejemplo.
async function migrationsDir(second?: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'followup-migraciones-'));
  await copyFile(INITIAL, path.join(dir, '001.do.esquema-inicial.sql'));
  if (second !== undefined) {
    await writeFile(path.join(dir, '002.do.ejemplo.sql'), second);
  }
  return dir;
}

async function versionsOf(schema: string): Promise<number[] | null> {
  return withTestClient(async (client) => {
    const exists = await client.query(
      'SELECT to_regclass($1) IS NOT NULL AS ok',
      [`${schema}.schemaversion`],
    );
    if (!exists.rows[0].ok) return null;
    const { rows } = await client.query<{ version: string }>(
      `SELECT version FROM ${schema}.schemaversion ORDER BY version`,
    );
    return rows.map((row) => Number(row.version));
  });
}

async function schemaExists(schema: string): Promise<boolean> {
  return withTestClient(async (client) => {
    const { rows } = await client.query(
      'SELECT to_regnamespace($1) IS NOT NULL AS ok',
      [schema],
    );
    return rows[0].ok as boolean;
  });
}

describe('npm run db:migrate (PostgreSQL)', () => {
  const schemas: string[] = [];
  const dirs: string[] = [];

  function schema(prefix: string): string {
    const name = newSchemaName(prefix);
    schemas.push(name);
    return name;
  }

  afterAll(async () => {
    for (const name of schemas) await dropTestSchema(name);
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('aplica las migraciones reales y una segunda ejecución no aplica nada', async () => {
    const name = schema('mig');

    const first = await runMigrate(['--test', '--schema', name]);
    expect(first.code).toBe(0);
    expect(first.output).toContain('aplicando 1.do.esquema-inicial');
    expect(first.output).toContain('aplicando 2.do.alertas');
    expect(first.output).toContain('el esquema está en la versión 2');

    const second = await runMigrate(['--test', '--schema', name]);
    expect(second.code).toBe(0);
    expect(second.output).toContain('Sin migraciones pendientes');
    expect(await versionsOf(name)).toEqual([0, 1, 2]);

    const tables = await withTestClient(async (client) => {
      const { rows } = await client.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY 1`,
        [name],
      );
      return rows.map((row) => row.relname);
    });
    expect(tables).toEqual(['alerts', 'reports', 'schemaversion', 'servers']);
  });

  it('002 crea alerts con sus restricciones e índices, sin modificar servers ni reports', async () => {
    const name = schema('alertas');
    expect((await runMigrate(['--test', '--schema', name])).code).toBe(0);

    const { constraints, indexes, columns } = await withTestClient(
      async (client) => {
        const c = await client.query<{ conname: string }>(
          // PostgreSQL 18 también registra los NOT NULL (contype 'n'): se excluyen.
          `SELECT conname FROM pg_constraint
           WHERE conrelid = to_regclass($1) AND contype <> 'n' ORDER BY conname`,
          [`${name}.alerts`],
        );
        const i = await client.query<{ indexdef: string }>(
          `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'alerts'
           ORDER BY indexname`,
          [name],
        );
        const cols = await client.query<{ table_name: string; n: string }>(
          `SELECT table_name, count(*)::text AS n FROM information_schema.columns
           WHERE table_schema = $1 GROUP BY table_name ORDER BY table_name`,
          [name],
        );
        return {
          constraints: c.rows.map((r) => r.conname),
          indexes: i.rows.map((r) => r.indexdef.replace(`${name}.`, '')),
          columns: Object.fromEntries(
            cols.rows.map((r) => [r.table_name, Number(r.n)]),
          ),
        };
      },
    );
    expect(constraints).toEqual([
      'alerts_kind',
      'alerts_observed_value_range',
      'alerts_pkey',
      'alerts_resolution',
      'alerts_resolved_after_detected',
      'alerts_server_fkey',
      'alerts_severity',
      'alerts_status',
      'alerts_threshold_range',
      'alerts_values',
    ]);
    expect(indexes).toEqual([
      'CREATE INDEX alerts_by_server ON alerts USING btree (daemon_id, detected_at DESC)',
      'CREATE INDEX alerts_by_status ON alerts USING btree (status, detected_at DESC)',
      "CREATE UNIQUE INDEX alerts_one_active ON alerts USING btree (daemon_id, kind) WHERE (status = 'active'::text)",
      'CREATE UNIQUE INDEX alerts_pkey ON alerts USING btree (id)',
    ]);
    // servers y reports conservan exactamente las columnas de la 001.
    expect(columns).toMatchObject({ alerts: 9, reports: 10, servers: 4 });
  });

  it('atomicidad: si una migración falla no queda ninguna aplicada, ni siquiera el esquema', async () => {
    const name = schema('falla');
    const dir = await migrationsDir(
      'ALTER TABLE servers ADD COLUMN nota text;\nSELECT 1 / 0;\n',
    );
    dirs.push(dir);

    const result = await runMigrate(['--test', '--schema', name, '--dir', dir]);

    expect(result.code).toBe(1);
    expect(result.output).toContain('[22012]');
    expect(result.output).toContain('no se aplicó ninguna migración');
    // La 001 sí se había ejecutado dentro de la misma transacción: también se deshizo.
    expect(await schemaExists(name)).toBe(false);
  });

  it('dos ejecuciones simultáneas se esperan: cada migración se aplica una sola vez', async () => {
    const name = schema('conc');
    const dir = await migrationsDir(
      'SELECT pg_sleep(1.5);\nALTER TABLE servers ADD COLUMN nota text;\n',
    );
    dirs.push(dir);
    const args = ['--test', '--schema', name, '--dir', dir];

    const results = await Promise.all([runMigrate(args), runMigrate(args)]);

    expect(results.map((r) => r.code)).toEqual([0, 0]);
    const outputs = results.map((r) => r.output).join('\n');
    expect(outputs.match(/Aplicadas 2 migración/g)).toHaveLength(1);
    expect(outputs.match(/Sin migraciones pendientes/g)).toHaveLength(1);
    expect(await versionsOf(name)).toEqual([0, 1, 2]);
  });

  it('se detiene si una migración ya aplicada cambió (checksum) y no modifica nada', async () => {
    const name = schema('md5');
    const dir = await migrationsDir();
    dirs.push(dir);
    const args = ['--test', '--schema', name, '--dir', dir];
    expect((await runMigrate(args)).code).toBe(0);

    await appendFile(
      path.join(dir, '001.do.esquema-inicial.sql'),
      '\n-- cambio\n',
    );
    const result = await runMigrate(args);

    expect(result.code).toBe(1);
    expect(result.output).toContain('MD5 checksum failed for migration [1]');
    expect(await versionsOf(name)).toEqual([0, 1]);
  });

  it('las opciones de prueba solo se admiten con --test y los mensajes no muestran la contraseña', async () => {
    const result = await runMigrate(['--schema', 't_x']);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      '--schema y --dir solo se admiten junto con --test',
    );

    const failed = await runMigrate([
      '--test',
      '--schema',
      schema('pw'),
      '--dir',
      path.join(tmpdir(), 'no-existe-followup'),
    ]);
    const password = process.env.TEST_PGPASSWORD ?? '';
    expect(password).not.toBe('');
    expect(failed.output).not.toContain(password);
  });
});
