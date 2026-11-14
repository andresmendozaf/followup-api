// Aplica las migraciones SQL pendientes con Postgrator (A2.3, decisiones D3 y N2).
//
// Uso:  npm run build  y luego  npm run db:migrate            (base real, PGDATABASE)
//       npm run db:migrate -- --test                            (base de pruebas, TEST_PGDATABASE)
//
// - Base real: PGHOST, PGPORT, PGDATABASE y PGSSLMODE con las credenciales de migración
//   MIGRATION_PGUSER y MIGRATION_PGPASSWORD. La API nunca usa estas credenciales.
// - Con --test: TEST_PGDATABASE, TEST_PGUSER y TEST_PGPASSWORD; la base debe terminar en _test.
//   Solo con --test se admiten --schema <nombre> (esquema temporal de las pruebas automatizadas)
//   y --dir <carpeta> (migraciones de ejemplo de las pruebas).
// - Todas las pendientes se aplican en UNA transacción con un bloqueo consultivo: si una falla,
//   no queda ninguna aplicada, y dos ejecuciones simultáneas se esperan en lugar de mezclarse.
//   Por eso los archivos .sql no llevan BEGIN ni COMMIT.
// - No se ejecuta al arrancar la API. Nunca muestra contraseñas.
// - Termina con código 0 si el esquema quedó al día, o 1 ante cualquier error.

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import Postgrator from 'postgrator';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_CONFIG = path.join(ROOT, 'dist/config/postgres-config.js');
const DEFAULT_DIR = path.join(ROOT, 'db/migrations');
// Tabla de control de Postgrator (N10): separada de los datos; la API solo puede leerla.
const DEFAULT_SCHEMA_TABLE = 'followup_migrations.schemaversion';
// Clave del bloqueo consultivo; la misma en todas las ejecuciones.
const LOCK_KEY = 'followup:migrations';
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

function parseArgs(argv) {
  /** @type {{ test: boolean, schema: string | undefined, dir: string | undefined }} */
  const args = { test: false, schema: undefined, dir: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--test') args.test = true;
    else if (arg === '--schema') args.schema = argv[(i += 1)];
    else if (arg === '--dir') args.dir = argv[(i += 1)];
    else throw new Error(`Argumento desconocido: ${arg}`);
  }
  if (!args.test && (args.schema !== undefined || args.dir !== undefined)) {
    throw new Error('--schema y --dir solo se admiten junto con --test');
  }
  if (args.schema !== undefined && !IDENTIFIER.test(args.schema)) {
    throw new Error(
      '--schema debe ser un identificador en minúsculas (letras, dígitos y "_")',
    );
  }
  return args;
}

// Entorno con el que se valida la conexión: el mismo validador que la API, con las
// credenciales de migración (o las de prueba) en lugar de las de la API.
function connectionEnv(env, test) {
  const base = {
    PGHOST: env.PGHOST,
    PGPORT: env.PGPORT,
    PGSSLMODE: env.PGSSLMODE,
  };
  return test
    ? {
        ...base,
        PGDATABASE: env.TEST_PGDATABASE,
        PGUSER: env.TEST_PGUSER,
        PGPASSWORD: env.TEST_PGPASSWORD,
      }
    : {
        ...base,
        PGDATABASE: env.PGDATABASE,
        PGUSER: env.MIGRATION_PGUSER,
        PGPASSWORD: env.MIGRATION_PGPASSWORD,
      };
}

// Nombres de las variables tal como se configuran, para que los mensajes sean útiles.
function renameIssue(issue, test) {
  const names = test
    ? {
        PGDATABASE: 'TEST_PGDATABASE',
        PGUSER: 'TEST_PGUSER',
        PGPASSWORD: 'TEST_PGPASSWORD',
      }
    : { PGUSER: 'MIGRATION_PGUSER', PGPASSWORD: 'MIGRATION_PGPASSWORD' };
  return issue.replace(/^(PG[A-Z]+):/, (match, name) =>
    names[name] === undefined ? match : `${names[name]}:`,
  );
}

async function main() {
  if (!existsSync(DIST_CONFIG)) {
    console.error('Falta dist/: ejecute primero  npm run build');
    return 1;
  }
  const { loadPostgresConfig, toPgConnectionOptions } = require(DIST_CONFIG);
  const { ConfigError } = require(path.join(ROOT, 'dist/config/env-reader.js'));

  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    return 1;
  }

  let connection;
  try {
    ({ connection } = loadPostgresConfig(
      connectionEnv(process.env, args.test),
    ));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error('Configuración de migración inválida:');
    for (const issue of error.issues)
      console.error(`  - ${renameIssue(issue, args.test)}`);
    return 1;
  }
  if (args.test && !connection.database.endsWith('_test')) {
    console.error(
      `--test exige una base cuyo nombre termine en _test; TEST_PGDATABASE=${connection.database}`,
    );
    return 1;
  }

  const dir = path.resolve(args.dir ?? DEFAULT_DIR);
  const schemaTable =
    args.schema === undefined
      ? DEFAULT_SCHEMA_TABLE
      : `${args.schema}.schemaversion`;
  const searchPath = args.schema ?? 'public';
  const target = `${connection.user}@${connection.host}:${connection.port}/${connection.database}`;
  const password = connection.password.reveal();

  const client = new pg.Client({
    ...toPgConnectionOptions(connection, 'followup-api-migrate'),
    connectionTimeoutMillis: 5000,
  });
  client.on('error', () => {});

  const postgrator = new Postgrator({
    // Desde glob 9, "\" es un carácter de escape: el patrón debe usar "/" también en Windows.
    migrationPattern: `${dir.split(path.sep).join('/')}/*`,
    driver: 'pg',
    database: connection.database,
    schemaTable,
    validateChecksum: true,
    // Mismo checksum en Windows y Linux, aunque el archivo tenga CRLF.
    newline: 'LF',
    execQuery: (query) => client.query(query),
  });
  postgrator.on('migration-started', (migration) =>
    console.log(
      `  aplicando ${migration.version}.${migration.action}.${migration.name}`,
    ),
  );

  console.log(
    `Migrando ${target} (esquema ${searchPath}, control ${schemaTable})`,
  );
  try {
    await client.connect();
  } catch (error) {
    console.error(`No se pudo conectar: ${safeMessage(error, password)}`);
    return 1;
  }

  try {
    await client.query('BEGIN');
    // SET LOCAL: valen solo dentro de esta transacción.
    await client.query(`SET LOCAL search_path = ${searchPath}`);
    // Postgrator registra run_at sin zona horaria: se interpreta como UTC.
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    await client.query("SET LOCAL lock_timeout = '60s'");
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      LOCK_KEY,
    ]);
    const applied = await postgrator.migrate();
    await client.query('COMMIT');
    const version = await postgrator.getDatabaseVersion();
    console.log(
      applied.length === 0
        ? `Sin migraciones pendientes: el esquema está en la versión ${version}.`
        : `Aplicadas ${applied.length} migración(es); el esquema está en la versión ${version}.`,
    );
    return 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(
      `Error: ${safeMessage(error, password)}. Se deshizo la transacción: no se aplicó ninguna migración.`,
    );
    return 1;
  } finally {
    await client.end().catch(() => {});
  }
}

function safeMessage(error, password) {
  const code = error?.code === undefined ? '' : ` [${error.code}]`;
  return `${String(error?.message ?? error).replaceAll(password, '[contraseña oculta]')}${code}`;
}

process.exitCode = await main();
