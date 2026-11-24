// Verificación de solo lectura de la conexión y del esquema de PostgreSQL (A2.2, ampliada en B5).
//
// Uso:  npm run build  y luego  npm run db:check
//
// - Lee PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD y PGSSLMODE del entorno (o de .env)
//   con la misma validación que la API. No necesita DAEMON_API_KEY ni STORAGE.
// - Abre una sola conexión y consulta dentro de BEGIN READ ONLY … ROLLBACK: no crea ni
//   modifica nada, aunque una consulta lo intentara.
// - Comprueba el servidor (versión, UTF8, intercalación "C") y, desde B5, el esquema que usa la
//   API con el rol conectado (PGUSER): versión de las migraciones, tablas servers, reports y
//   alerts, el índice de alertas activas y los permisos que la API necesita. Informa además
//   cuántas filas tiene cada tabla (solo conteos, nunca datos).
// - Nunca muestra la contraseña: tampoco en los mensajes de error.
// - Termina con código 0 si los requisitos se cumplen, o 1 si alguno falla (por ejemplo, si
//   faltan migraciones: es lo esperado antes de npm run db:migrate).

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';

const require = createRequire(import.meta.url);
const DIST_CONFIG = '../dist/config/postgres-config.js';

// Requisitos del diseño de A2: D14 (date_bin), I4 (codificación) y D1 (orden de daemon_id).
const MIN_SERVER_VERSION_NUM = 140000;

let failures = 0;

function check(description, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(
    `  ${ok ? 'OK   ' : 'FALLA'} ${description}${detail ? ` — ${detail}` : ''}`,
  );
}

function warn(description) {
  console.log(`  AVISO ${description}`);
}

// Traduce los errores habituales a un motivo comprensible. El texto original de pg no
// incluye la contraseña, pero se oculta igualmente por si apareciera.
function explain(error, connection, password) {
  const where = `${connection.host}:${connection.port}`;
  const known = {
    ECONNREFUSED: `no hay un servidor escuchando en ${where}; revise que PostgreSQL esté iniciado, PGHOST y PGPORT`,
    ENOTFOUND: `no se encontró el servidor ${connection.host}; revise PGHOST`,
    ETIMEDOUT: `${where} no respondió a tiempo`,
    '28P01': `autenticación fallida para el usuario ${connection.user}; revise PGUSER y PGPASSWORD`,
    28000: `el servidor rechazó la conexión del usuario ${connection.user} (pg_hba.conf)`,
    '3D000': `la base de datos ${connection.database} no existe`,
    '57P03': 'el servidor se está iniciando; intente de nuevo en unos segundos',
    DEPTH_ZERO_SELF_SIGNED_CERT:
      'el certificado TLS del servidor es autofirmado y no es de confianza',
    SELF_SIGNED_CERT_IN_CHAIN:
      'el certificado TLS del servidor no es de una autoridad de confianza',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE:
      'no se pudo verificar el certificado TLS del servidor',
    ERR_TLS_CERT_ALTNAME_INVALID: `el certificado TLS no corresponde a ${connection.host}`,
  };
  const message = String(error?.message ?? error).replaceAll(
    password,
    '[contraseña oculta]',
  );
  const code = error?.code === undefined ? '' : ` [${error.code}]`;
  if (/does not support SSL/i.test(message)) {
    return 'el servidor no acepta TLS; con un servidor local use PGSSLMODE=disable';
  }
  if (/timeout/i.test(message)) {
    return `${where} no respondió a tiempo (5 s)`;
  }
  return `${known[error?.code] ?? message}${code}`;
}

async function main() {
  if (!existsSync(new URL(DIST_CONFIG, import.meta.url))) {
    console.error('Falta dist/: ejecute primero  npm run build');
    return 1;
  }
  const { loadPostgresConfig, toPgConnectionOptions } = require(DIST_CONFIG);
  const { ConfigError } = require('../dist/config/env-reader.js');
  const { checkSchema } = require('../dist/storage/schema-check.js');

  let config;
  try {
    config = loadPostgresConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error('Configuración de PostgreSQL inválida:');
    for (const issue of error.issues) console.error(`  - ${issue}`);
    return 1;
  }

  const { connection } = config;
  const password = connection.password.reveal();
  console.log(
    `Verificando ${connection.user}@${connection.host}:${connection.port}/${connection.database} (PGSSLMODE=${connection.sslMode})`,
  );

  const client = new pg.Client({
    ...toPgConnectionOptions(connection, 'followup-api-db-check'),
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 5000,
  });
  // Sin este manejador, un error de la conexión ya abierta terminaría el proceso.
  client.on('error', () => {});

  try {
    await client.connect();
  } catch (error) {
    check('conexión', false, explain(error, connection, password));
    return 1;
  }

  try {
    await client.query('BEGIN READ ONLY');
    const { rows } = await client.query(`
      SELECT current_setting('server_version') AS server_version,
             current_setting('server_version_num')::int AS server_version_num,
             pg_encoding_to_char(d.encoding) AS encoding,
             d.datcollate AS collate,
             current_setting('password_encryption') AS password_encryption,
             (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl,
             r.rolsuper AS superuser,
             EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'C') AS has_c_collation
      FROM pg_database d, pg_roles r
      WHERE d.datname = current_database() AND r.rolname = current_user`);
    // Esquema de la API (B5), en la misma transacción de solo lectura.
    const schema = await checkSchema(client);
    await client.query('ROLLBACK');
    const info = rows[0];

    check('conexión', true, `TLS: ${info.ssl ? 'sí' : 'no'}`);
    check(
      `PostgreSQL ${MIN_SERVER_VERSION_NUM / 10000} o superior (D14)`,
      info.server_version_num >= MIN_SERVER_VERSION_NUM,
      `versión ${info.server_version}`,
    );
    check(
      'codificación UTF8 de la base (I4)',
      info.encoding === 'UTF8',
      `${info.encoding}, intercalación ${info.collate}`,
    );
    check('intercalación "C" disponible (D1)', info.has_c_collation);
    if (connection.sslMode === 'verify-full') {
      check('la conexión usa TLS (PGSSLMODE=verify-full)', info.ssl === true);
    }
    if (info.password_encryption !== 'scram-sha-256') {
      warn(
        `password_encryption=${info.password_encryption}: use scram-sha-256 (MD5 está obsoleto en PostgreSQL 18, I3)`,
      );
    }
    if (info.superuser) {
      warn(
        `${connection.user} es superusuario: la API debe usar un rol solo con permisos de datos (D4)`,
      );
    }

    console.log(`\nEsquema de la API para el rol ${connection.user}:`);
    for (const item of schema.checks) {
      check(item.description, item.ok, item.detail);
    }
    for (const message of schema.warnings) warn(message);
    const counts = Object.entries(schema.counts)
      .map(([table, n]) => `${table}=${n === null ? 'n/d' : n}`)
      .join(', ');
    console.log(`  INFO  filas: ${counts}`);
  } catch (error) {
    check(
      'consulta de solo lectura',
      false,
      explain(error, connection, password),
    );
  } finally {
    await client.end().catch(() => {});
  }

  console.log(
    failures === 0
      ? '\nResultado: PostgreSQL y el esquema cumplen los requisitos de la API.'
      : `\nResultado: ${failures} requisito(s) no se cumplen.`,
  );
  return failures === 0 ? 0 : 1;
}

process.exitCode = await main();
