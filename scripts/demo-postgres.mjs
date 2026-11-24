// Demostración reproducible de followup-api con PostgreSQL y un único Daemon (A2.8).
//
// Uso:  npm run build  y luego  npm run demo:postgres
//
// - Levanta la API compilada (dist/main.js) con STORAGE=postgres contra la base de pruebas
//   (TEST_PGDATABASE, debe terminar en _test) con las credenciales de la API (PGUSER/PGPASSWORD:
//   followup_app). Nunca usa la base real (PGDATABASE).
// - Simula UN Daemon (DAEMON_ID demo-daemon-<aleatorio>) que envía un ServerReport v1 cada 2 s
//   por HTTP, como lo hará followup-daemon en su Etapa 2 (hoy el Daemon real no envía reportes).
// - Muestra: registro automático, online, reinicio de la API sin pérdida de datos, reenvío
//   idempotente, caída del Daemon (offline tras 3 intervalos) y su regreso (online).
// - Al terminar borra solo las filas de su Daemon. Genera una DAEMON_API_KEY aleatoria que
//   nunca imprime. Termina con código 0 si todas las comprobaciones pasan, o 1 si alguna falla.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const require = createRequire(import.meta.url);
const PORT = Number(process.env.DEMO_PORT ?? 3106);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = randomBytes(32).toString('base64url');
const DAEMON_ID = `demo-daemon-${randomBytes(3).toString('hex')}`;
const INTERVAL_MS = 2000; // umbral de caída: 3 × 2 s = 6 s
const database = process.env.TEST_PGDATABASE ?? '';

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

async function startApi() {
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      STORAGE: 'postgres',
      PGDATABASE: database,
      DAEMON_API_KEY: KEY,
      PORT: String(PORT),
      HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => (apiLog += chunk));
  child.stderr.on('data', (chunk) => (apiLog += chunk));
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null)
      throw new Error(`la API terminó al iniciar (código ${child.exitCode})`);
    try {
      if ((await fetch(`${BASE}/api/v1/servers`)).ok) return child;
    } catch {
      // Todavía no escucha.
    }
    await sleep(250);
  }
  child.kill();
  throw new Error('la API no respondió en 15 s');
}

async function stopApi(child) {
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exited;
}

// El Daemon simulado: métricas plausibles y un reporte por intervalo.
class SimulatedDaemon {
  #timer;
  last;

  report() {
    const now = Date.now();
    const jitter = (base) => Math.round((base + Math.random() * 10) * 10) / 10;
    return {
      schemaVersion: 1,
      daemonId: DAEMON_ID,
      sentAt: new Date(now).toISOString(),
      intervalMs: INTERVAL_MS,
      resources: {
        cpuUsagePercent: jitter(20),
        memoryUsagePercent: jitter(55),
        diskUsagePercent: jitter(40),
        timestamp: new Date(now - 200).toISOString(),
      },
    };
  }

  async send(body = this.report()) {
    const response = await fetch(`${BASE}/api/v1/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${KEY}`,
      },
      body: JSON.stringify(body),
    });
    this.last = body;
    return { status: response.status, json: await response.json() };
  }

  start() {
    this.#timer = setInterval(
      () => void this.send().catch(() => {}),
      INTERVAL_MS,
    );
  }

  stop() {
    clearInterval(this.#timer);
  }
}

async function server() {
  const { servers } = await (await fetch(`${BASE}/api/v1/servers`)).json();
  return servers.find((s) => s.daemonId === DAEMON_ID);
}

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
    ...toPgConnectionOptions(connection, 'followup-demo-postgres'),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    // Primero sus alertas (B3): la clave foránea impide borrar un servidor que las tenga.
    await client.query('DELETE FROM alerts WHERE daemon_id = $1', [DAEMON_ID]);
    const reports = await client.query(
      'DELETE FROM reports WHERE daemon_id = $1',
      [DAEMON_ID],
    );
    await client.query('DELETE FROM servers WHERE daemon_id = $1', [DAEMON_ID]);
    await client.query('COMMIT');
    return reports.rowCount;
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
    `Demostración con PostgreSQL (${database}, PGUSER=${process.env.PGUSER}) y un Daemon: ${DAEMON_ID}`,
  );

  const daemon = new SimulatedDaemon();
  let api;
  try {
    step('1. Iniciar la API con STORAGE=postgres');
    api = await startApi();
    check(
      'la API inició con PostgreSQL y verificó el esquema',
      apiLog.includes('Almacenamiento PostgreSQL (STORAGE=postgres)'),
    );

    step('2. El Daemon empieza a reportar cada 2 s');
    const first = await daemon.send();
    check(
      'primer reporte: el servidor se registra solo (201)',
      first.status === 201 && first.json.outcome === 'created',
    );
    daemon.start();
    await sleep(4500);
    let current = await server();
    check(
      'el servidor aparece online',
      current?.status === 'online',
      current && `offlineAt ${current.offlineAt}`,
    );
    check(
      'la última medición es el último reporte enviado',
      current?.latestReport.resources.timestamp ===
        daemon.last.resources.timestamp,
      current &&
        `CPU ${current.latestReport.resources.cpuUsagePercent} % · RAM ${current.latestReport.resources.memoryUsagePercent} % · Disco ${current.latestReport.resources.diskUsagePercent} %`,
    );

    step('3. Reiniciar la API: los datos están en PostgreSQL');
    daemon.stop();
    const beforeRestart = await server();
    await stopApi(api);
    api = await startApi();
    const afterRestart = await server();
    check(
      'después del reinicio el servidor sigue con la misma primera y última comunicación',
      afterRestart?.firstSeenAt === beforeRestart.firstSeenAt &&
        afterRestart?.lastContactAt === beforeRestart.lastContactAt,
    );
    const retry = await daemon.send(daemon.last);
    check(
      'reenviar el último reporte es un duplicado (200), no se guarda dos veces',
      retry.status === 200 && retry.json.outcome === 'duplicate',
    );

    step('4. El Daemon se detiene: pasa a offline tras 3 intervalos (6 s)');
    await sleep(3 * INTERVAL_MS + 1500);
    current = await server();
    check(
      'el servidor aparece offline',
      current?.status === 'offline',
      current && `lastContactAt ${current.lastContactAt}`,
    );

    step('5. El Daemon vuelve');
    const back = await daemon.send();
    current = await server();
    check(
      'un reporte nuevo lo devuelve a online',
      back.status === 201 && current?.status === 'online',
    );
  } catch (error) {
    check('ejecución de la demostración', false, error.message);
  } finally {
    daemon.stop();
    if (api !== undefined) await stopApi(api);
  }

  step('6. Limpieza y secretos');
  try {
    const removed = await cleanup();
    check(
      `se borraron solo los ${removed} reportes y el servidor de ${DAEMON_ID}`,
      removed > 0,
    );
  } catch (error) {
    check('limpieza', false, error.message);
  }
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
