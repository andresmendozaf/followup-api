// Prueba de persistencia después del reinicio (A2.4, autorización Z4: solo la base de pruebas).
//
// Uso:  npm run build  y luego  npm run db:persistence-check
//
// - Levanta la API compilada (dist/main.js) con STORAGE=postgres contra TEST_PGDATABASE, que
//   debe terminar en _test, usando las credenciales de la API (PGUSER/PGPASSWORD: followup_app),
//   así se prueban también sus permisos mínimos. Nunca toca la base real (PGDATABASE).
// - Envía reportes con daemonId "prueba-a2-<aleatorio>-…", termina la API de forma abrupta
//   (sin cierre ordenado), la vuelve a levantar y comprueba que los datos siguen ahí.
// - Al terminar borra solo las filas con ese prefijo. Genera una DAEMON_API_KEY aleatoria
//   que nunca imprime, y comprueba que ni la clave ni la contraseña aparezcan en los logs.
// - Termina con código 0 si todas las comprobaciones pasan, o 1 si alguna falla.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const require = createRequire(import.meta.url);
const PORT = Number(process.env.PERSISTENCE_PORT ?? 3104);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = randomBytes(32).toString('base64url');
const PREFIX = `prueba-a2-${randomBytes(3).toString('hex')}`;
const A = `${PREFIX}-a`;
const B = `${PREFIX}-b`;

let failures = 0;
let apiLog = '';

function check(description, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(
    `  ${ok ? 'OK   ' : 'FALLA'} ${description}${detail ? ` — ${detail}` : ''}`,
  );
}

function step(title) {
  console.log(`\n${title}`);
}

const database = process.env.TEST_PGDATABASE ?? '';
const apiEnv = {
  ...process.env,
  STORAGE: 'postgres',
  PGDATABASE: database,
  DAEMON_API_KEY: KEY,
  PORT: String(PORT),
  HOST: '127.0.0.1',
};

async function startApi() {
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: apiEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => (apiLog += chunk));
  child.stderr.on('data', (chunk) => (apiLog += chunk));
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null)
      throw new Error(`la API terminó al iniciar (código ${child.exitCode})`);
    try {
      const response = await fetch(`${BASE}/api/v1/servers`);
      if (response.ok) return child;
    } catch {
      // Todavía no escucha.
    }
    await sleep(250);
  }
  child.kill();
  throw new Error('la API no respondió en 15 s');
}

async function killApi(child) {
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill(); // En Windows termina el proceso de inmediato: no hay cierre ordenado.
  await exited;
}

async function post(body) {
  const response = await fetch(`${BASE}/api/v1/reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${KEY}`,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

async function servers() {
  const { servers: list } = await (
    await fetch(`${BASE}/api/v1/servers`)
  ).json();
  // Solo los de esta prueba, y sin lo que se calcula al consultar (status, offlineAt).
  return list
    .filter((s) => s.daemonId.startsWith(PREFIX))
    .map(
      ({ daemonId, firstSeenAt, lastContactAt, intervalMs, latestReport }) => ({
        daemonId,
        firstSeenAt,
        lastContactAt,
        intervalMs,
        latestReport,
      }),
    );
}

function report(daemonId, ageMs, cpu = 25.4) {
  const now = Date.now();
  return {
    schemaVersion: 1,
    daemonId,
    sentAt: new Date(now).toISOString(),
    intervalMs: 30000,
    resources: {
      cpuUsagePercent: cpu,
      memoryUsagePercent: 61.2,
      diskUsagePercent: 40.1,
      timestamp: new Date(now - ageMs).toISOString(),
    },
  };
}

// Borra solo las filas de esta prueba, con las credenciales de la API.
async function cleanup() {
  const {
    loadPostgresConfig,
    toPgConnectionOptions,
  } = require('../dist/config/postgres-config.js');
  const { connection } = loadPostgresConfig({
    ...process.env,
    PGDATABASE: database,
  });
  const client = new pg.Client({
    ...toPgConnectionOptions(connection, 'followup-persistence-check'),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    // Primero sus alertas (B3): la clave foránea impide borrar un servidor que las tenga.
    await client.query("DELETE FROM alerts WHERE daemon_id LIKE $1 || '%'", [
      PREFIX,
    ]);
    const reports = await client.query(
      "DELETE FROM reports WHERE daemon_id LIKE $1 || '%'",
      [PREFIX],
    );
    const serversDeleted = await client.query(
      "DELETE FROM servers WHERE daemon_id LIKE $1 || '%'",
      [PREFIX],
    );
    await client.query('COMMIT');
    const { rows } = await client.query(
      "SELECT (SELECT count(*) FROM servers WHERE daemon_id LIKE $1 || '%') + (SELECT count(*) FROM reports WHERE daemon_id LIKE $1 || '%') AS left",
      [PREFIX],
    );
    return {
      reports: reports.rowCount,
      servers: serversDeleted.rowCount,
      left: Number(rows[0].left),
    };
  } finally {
    await client.end();
  }
}

async function main() {
  if (!existsSync('dist/main.js')) {
    console.error('Falta dist/: ejecute primero  npm run build');
    return 1;
  }
  if (!database.endsWith('_test')) {
    console.error(
      `TEST_PGDATABASE debe terminar en _test; se recibió ${JSON.stringify(database)}`,
    );
    return 1;
  }
  console.log(
    `Prueba de persistencia en ${database} con PGUSER=${process.env.PGUSER} (prefijo ${PREFIX})`,
  );

  let api;
  let original;
  try {
    step('1. Iniciar la API con STORAGE=postgres y enviar reportes');
    api = await startApi();
    check(
      'la API inició con PostgreSQL',
      apiLog.includes('Almacenamiento PostgreSQL (STORAGE=postgres)'),
    );
    const first = await post(report(A, 60_000));
    const latestA = report(A, 1_000);
    const second = await post(latestA);
    const outOfOrder = await post(report(A, 30_000));
    const otherServer = await post(report(B, 2_000));
    check(
      'reportes nuevos (201)',
      [first, second, outOfOrder, otherServer].every((r) => r.status === 201),
    );
    check(
      'el reporte desordenado no reemplaza la última medición',
      outOfOrder.json.latest === false,
    );
    original = await post(latestA);
    check(
      'duplicado antes del reinicio (200)',
      original.status === 200 && original.json.outcome === 'duplicate',
    );
    const before = await servers();
    check('dos servidores de la prueba', before.length === 2);

    step('2. Terminar la API de forma abrupta y volver a iniciarla');
    await killApi(api);
    api = undefined;
    const closed = await fetch(`${BASE}/api/v1/servers`).then(
      () => false,
      () => true,
    );
    check('la API dejó de responder', closed);
    api = await startApi();

    step('3. Comprobar que los datos sobrevivieron al reinicio');
    const after = await servers();
    check(
      'mismos servidores, firstSeenAt, lastContactAt, intervalMs y última medición',
      JSON.stringify(after) === JSON.stringify(before),
    );
    const latest = after.find((s) => s.daemonId === A)?.latestReport.resources
      .timestamp;
    check(
      'la última medición es la más reciente, no la desordenada',
      latest === latestA.resources.timestamp,
    );
    const retry = await post(latestA);
    check(
      'un reenvío después del reinicio es duplicado y conserva el receivedAt original',
      retry.status === 200 &&
        retry.json.receivedAt === original.json.receivedAt,
      `receivedAt ${retry.json.receivedAt}`,
    );
    const conflict = await post({
      ...latestA,
      resources: { ...latestA.resources, cpuUsagePercent: 99 },
    });
    check(
      'una muestra repetida con otras métricas es conflicto (409)',
      conflict.status === 409,
    );
  } catch (error) {
    check('ejecución de la prueba', false, error.message);
  } finally {
    if (api !== undefined) await killApi(api);
  }

  step('4. Limpieza: solo las filas de esta prueba');
  try {
    const removed = await cleanup();
    check(
      `borradas ${removed.reports} filas de reports y ${removed.servers} de servers con el prefijo ${PREFIX}`,
      removed.left === 0,
    );
  } catch (error) {
    check('limpieza', false, error.message);
  }

  step('5. Secretos');
  check(
    'la DAEMON_API_KEY no aparece en los logs de la API',
    !apiLog.includes(KEY),
  );
  const password = process.env.PGPASSWORD ?? '';
  check(
    'la contraseña de PostgreSQL no aparece en los logs de la API',
    password !== '' && !apiLog.includes(password),
  );

  console.log(
    failures === 0
      ? '\nResultado: todas las comprobaciones pasaron.'
      : `\nResultado: ${failures} comprobación(es) fallaron.`,
  );
  return failures === 0 ? 0 : 1;
}

process.exitCode = await main();
