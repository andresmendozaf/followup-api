import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkSchema,
  REQUIRED_TABLE_PRIVILEGES,
  SchemaCheckResult,
} from '../../src/storage/schema-check';
import {
  createMigratedSchema,
  dropTestSchema,
  newSchemaName,
  runMigrate,
  testConnection,
  withTestClient,
} from '../support/pg-test-env';

const ROOT = path.resolve(__dirname, '../..');

// Ejecuta checkSchema como lo hace db:check: dentro de una transacción de solo lectura.
function check(
  schema: string,
  requiredVersion?: number,
): Promise<SchemaCheckResult> {
  return withTestClient(async (client) => {
    await client.query('BEGIN READ ONLY');
    try {
      return await checkSchema(client, {
        schema,
        schemaTable: `${schema}.schemaversion`,
        requiredVersion,
      });
    } finally {
      await client.query('ROLLBACK');
    }
  });
}

const failed = (result: SchemaCheckResult) =>
  result.checks
    .filter((c) => !c.ok)
    .map((c) => `${c.description}: ${c.detail}`);

describe('Verificación del esquema (db:check, B5)', () => {
  const schemas: string[] = [];
  const dirs: string[] = [];

  afterAll(async () => {
    for (const name of schemas) await dropTestSchema(name);
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('esquema completo (versión 2): todos los requisitos se cumplen e informa los conteos', async () => {
    const schema = await createMigratedSchema('chk');
    schemas.push(schema);
    await withTestClient((client) =>
      client.query(
        `INSERT INTO ${schema}.servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
         VALUES ('srv-a', now(), now(), 30000)`,
      ),
    );

    const result = await check(schema);

    expect(failed(result)).toEqual([]);
    expect(result.checks.map((c) => c.description)).toEqual([
      'migraciones aplicadas (versión 2)',
      'permisos del rol sobre servers (SELECT, INSERT, UPDATE)',
      'permisos del rol sobre reports (SELECT, INSERT, DELETE)',
      'permisos del rol sobre alerts (SELECT, INSERT, UPDATE)',
      'índice alerts_one_active (una alerta activa por servidor y tipo)',
    ]);
    expect(result.checks[0].detail).toBe('versión 2');
    expect(result.counts).toEqual({ servers: 1, reports: 0, alerts: 0 });
    // El rol de pruebas es dueño del esquema: se avisa que no es un rol solo de datos.
    expect(result.warnings).toEqual([
      expect.stringContaining('el rol puede crear tablas'),
    ]);
  });

  it('esquema solo con la 001 (como la base real antes de migrar): falla la versión y falta alerts', async () => {
    const schema = newSchemaName('chk1');
    schemas.push(schema);
    const dir = await mkdtemp(path.join(tmpdir(), 'followup-chk-'));
    dirs.push(dir);
    await copyFile(
      path.join(ROOT, 'db/migrations/001.do.esquema-inicial.sql'),
      path.join(dir, '001.do.esquema-inicial.sql'),
    );
    expect(
      (await runMigrate(['--test', '--schema', schema, '--dir', dir])).code,
    ).toBe(0);

    const result = await check(schema);

    expect(failed(result)).toEqual([
      'migraciones aplicadas (versión 2): versión 1: falta aplicar las migraciones con npm run db:migrate',
      'tabla alerts: no existe: aplique las migraciones con npm run db:migrate',
    ]);
    expect(result.counts).toEqual({ servers: 0, reports: 0, alerts: null });
  });

  it('esquema sin migraciones: informa que falta la tabla de control y cada tabla', async () => {
    const schema = newSchemaName('chk0');
    schemas.push(schema);
    await withTestClient((client) => client.query(`CREATE SCHEMA ${schema}`));

    const result = await check(schema);

    expect(failed(result)).toEqual([
      `migraciones aplicadas (versión 2): no existe ${schema}.schemaversion: aplique las migraciones con npm run db:migrate`,
      'tabla servers: no existe: aplique las migraciones con npm run db:migrate',
      'tabla reports: no existe: aplique las migraciones con npm run db:migrate',
      'tabla alerts: no existe: aplique las migraciones con npm run db:migrate',
    ]);
  });

  it('avisa si el esquema es más nuevo que el que conoce la API', async () => {
    const schema = await createMigratedSchema('chkn');
    schemas.push(schema);
    const result = await check(schema, 1);
    expect(failed(result)).toEqual([]);
    expect(result.warnings).toContainEqual(
      'el esquema está en la versión 2, más nueva que la 1 que conoce esta versión de la API',
    );
  });

  it('exige exactamente los permisos que usa la API', () => {
    expect(REQUIRED_TABLE_PRIVILEGES).toEqual({
      servers: ['SELECT', 'INSERT', 'UPDATE'],
      reports: ['SELECT', 'INSERT', 'DELETE'],
      alerts: ['SELECT', 'INSERT', 'UPDATE'],
    });
  });

  it('rechaza identificadores inválidos antes de consultar', async () => {
    const fake = { query: jest.fn() };
    await expect(checkSchema(fake, { schema: 'public; DROP' })).rejects.toThrow(
      RangeError,
    );
    await expect(
      checkSchema(fake, { schemaTable: 'sin_esquema' }),
    ).rejects.toThrow(RangeError);
    expect(fake.query).not.toHaveBeenCalled();
  });

  it('npm run db:check de punta a punta (base de pruebas, esquema public): código 0 y sin la contraseña', async () => {
    const connection = testConnection();
    const password = connection.password.reveal();
    const { code, output } = await new Promise<{
      code: number | null;
      output: string;
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(ROOT, 'scripts/db-check.mjs')],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            PGHOST: connection.host,
            PGPORT: String(connection.port),
            PGDATABASE: connection.database,
            PGUSER: connection.user,
            PGPASSWORD: password,
            PGSSLMODE: connection.sslMode,
          },
        },
      );
      let text = '';
      child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (text += chunk.toString()));
      child.on('error', reject);
      child.on('close', (exit) => resolve({ code: exit, output: text }));
    });

    expect(output).not.toContain(password);
    expect(code).toBe(0);
    expect(output).toContain(
      'OK    migraciones aplicadas (versión 2) — versión 2',
    );
    expect(output).toContain('OK    permisos del rol sobre alerts');
    expect(output).toContain('OK    índice alerts_one_active');
    expect(output).toMatch(
      /INFO {2}filas: servers=\d+, reports=\d+, alerts=\d+/,
    );
    expect(output).toContain('Resultado: PostgreSQL y el esquema cumplen');
  });
});
