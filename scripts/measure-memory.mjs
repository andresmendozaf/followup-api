// Medición del consumo de memoria del almacenamiento en memoria (Etapa A1), sin dependencias.
//
// Uso:  npm run build  y luego  npm run memory:measure   (equivale a node --expose-gc scripts/measure-memory.mjs)
//       Agregar -- --skip-http para omitir la parte B.
//
// Parte A — almacenamiento aislado: usa InMemoryTelemetryStore compilado (dist/) dentro de este
//   proceso, fuerza la recolección de basura (gc) y mide heapUsed y rss con process.memoryUsage().
// Parte B — API real: levanta dist/main.js, la llena con POST /api/v1/reports autenticados y mide el
//   RSS del proceso desde el sistema operativo (el heap de otro proceso no es observable sin herramientas).
//
// La clave de la parte B se genera al azar para esta ejecución y nunca se imprime.

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const HISTORY_LIMIT = 2880;
const SAMPLE_SPACING_MS = 29_000; // 2880 muestras ≈ 23,2 h: dentro de la antigüedad máxima de 24 h
const MB = 1024 * 1024;

const mb = (bytes) => (bytes / MB).toFixed(1);

if (typeof globalThis.gc !== 'function') {
  console.error('Ejecute con node --expose-gc (npm run memory:measure).');
  process.exit(1);
}
if (!existsSync('dist/storage/in-memory-telemetry-store.js')) {
  console.error('No existe dist/: ejecute primero "npm run build".');
  process.exit(1);
}

const require = createRequire(resolve('dist/package.json'));
const {
  InMemoryTelemetryStore,
} = require('./storage/in-memory-telemetry-store.js');

async function settledMemory() {
  for (let i = 0; i < 3; i += 1) {
    globalThis.gc();
    await sleep(20);
  }
  return process.memoryUsage();
}

// Reporte normalizado como lo construye ReportsService (cadenas nuevas en cada muestra).
function storedReport(daemonId, timestampMs, receivedAtMs) {
  return {
    daemonId,
    schemaVersion: 1,
    intervalMs: 30000,
    sentAt: new Date(timestampMs + 100).toISOString(),
    receivedAt: new Date(receivedAtMs).toISOString(),
    clockSkewMs: receivedAtMs - (timestampMs + 100),
    resources: {
      cpuUsagePercent: Math.round(Math.random() * 1000) / 10,
      memoryUsagePercent: Math.round(Math.random() * 1000) / 10,
      diskUsagePercent: Math.round(Math.random() * 1000) / 10,
      timestamp: new Date(timestampMs).toISOString(),
    },
  };
}

async function fill(store, servers, perServer, startMs, offsetMs = 0) {
  for (let s = 0; s < servers; s += 1) {
    const daemonId = `tienda-${String(s).padStart(3, '0')}`;
    for (let i = 0; i < perServer; i += 1) {
      const ts = startMs + i * SAMPLE_SPACING_MS + offsetMs;
      const result = await store.saveReport(
        storedReport(daemonId, ts, ts + 500),
      );
      if (result.outcome !== 'created') {
        throw new Error(`resultado inesperado: ${result.outcome}`);
      }
    }
  }
}

async function partA() {
  console.log('\n## Parte A — almacenamiento aislado (heap tras gc forzado)\n');
  console.log(
    '| Escenario | Reportes guardados | heapUsed (MB) | rss (MB) | Δ heap vs. vacío (MB) | Bytes de heap por reporte |',
  );
  console.log('|---|---:|---:|---:|---:|---:|');
  const start = Date.now() - 24 * 3600_000;

  let store = new InMemoryTelemetryStore({
    historyLimit: HISTORY_LIMIT,
    maxServers: 100,
  });
  const base = await settledMemory();
  const row = (name, count, mem) => {
    const delta = mem.heapUsed - base.heapUsed;
    const perReport =
      count === 0 ? '—' : Math.round(delta / count).toLocaleString('es-CL');
    console.log(
      `| ${name} | ${count.toLocaleString('es-CL')} | ${mb(mem.heapUsed)} | ${mb(mem.rss)} | ${mb(delta)} | ${perReport} |`,
    );
  };
  row('Almacenamiento vacío', 0, base);

  for (const servers of [1, 10, 100]) {
    store = new InMemoryTelemetryStore({
      historyLimit: HISTORY_LIMIT,
      maxServers: 100,
    });
    await settledMemory();
    await fill(store, servers, HISTORY_LIMIT, start);
    row(
      `${servers} servidor(es) × ${HISTORY_LIMIT} (historial lleno)`,
      servers * HISTORY_LIMIT,
      await settledMemory(),
    );
    if (servers === 10) {
      // Después del límite: cada ronda simula ~23 h más de operación continua (muestras más nuevas
      // que todo el historial), por lo que inserta 2880 muestras por servidor y descarta otras tantas.
      // En esta parte no rigen las reglas temporales de ReportsService: se prueba solo el almacenamiento.
      for (let round = 1; round <= 3; round += 1) {
        await fill(
          store,
          servers,
          HISTORY_LIMIT,
          start,
          round * HISTORY_LIMIT * SAMPLE_SPACING_MS,
        );
        const kept = (await store.listReports('tienda-000')).length;
        const mem = await settledMemory();
        row(
          `10 servidores tras ${round} ronda(s) extra de ${HISTORY_LIMIT} (descartes); conservados por servidor: ${kept}`,
          servers * kept,
          mem,
        );
      }
    }
    store = undefined;
  }
}

function processRss(pid) {
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`],
      {
        encoding: 'utf8',
      },
    );
    return Number(out.trim());
  }
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  return Number(/VmRSS:\s+(\d+) kB/.exec(status)[1]) * 1024;
}

async function postAll(base, key, bodies, concurrency = 16) {
  let next = 0;
  let failures = 0;
  async function worker() {
    while (next < bodies.length) {
      const body = bodies[next++];
      const response = await fetch(`${base}/api/v1/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
      });
      await response.arrayBuffer();
      if (response.status !== 201) failures += 1;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return failures;
}

function reportBodies(servers, startMs, offsetMs = 0) {
  const bodies = [];
  for (let i = 0; i < HISTORY_LIMIT; i += 1) {
    for (let s = 0; s < servers.length; s += 1) {
      const ts = startMs + i * SAMPLE_SPACING_MS + offsetMs;
      bodies.push({
        schemaVersion: 1,
        daemonId: servers[s],
        sentAt: new Date(ts + 100).toISOString(),
        intervalMs: 30000,
        resources: {
          cpuUsagePercent: Math.round(Math.random() * 1000) / 10,
          memoryUsagePercent: Math.round(Math.random() * 1000) / 10,
          diskUsagePercent: Math.round(Math.random() * 1000) / 10,
          timestamp: new Date(ts).toISOString(),
        },
      });
    }
  }
  return bodies;
}

async function partB() {
  console.log(
    '\n## Parte B — API real por HTTP (RSS del proceso, sin gc forzado)\n',
  );
  const port = Number(process.env.MEASURE_PORT ?? 3102);
  const base = `http://127.0.0.1:${port}`;
  const key = randomBytes(32).toString('base64url');
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      // Se mide el almacenamiento en memoria.
      STORAGE: 'memory',
      DAEMON_API_KEY: key,
      PORT: String(port),
      HOST: '127.0.0.1',
    },
    stdio: 'ignore',
  });

  try {
    for (let i = 0; ; i += 1) {
      try {
        await fetch(`${base}/api/v1/servers`);
        break;
      } catch {
        if (i > 60) throw new Error('la API no respondió');
        await sleep(250);
      }
    }
    await sleep(2000);
    console.log(
      '| Escenario | Reportes aceptados (acumulado) | RSS (MB) | Duración de la carga (s) |',
    );
    console.log('|---|---:|---:|---:|');
    console.log(
      `| API recién iniciada | 0 | ${mb(processRss(child.pid))} | — |`,
    );

    const start = Date.now() - HISTORY_LIMIT * SAMPLE_SPACING_MS - 60_000;
    const all = Array.from(
      { length: 10 },
      (_, s) => `tienda-${String(s).padStart(3, '0')}`,
    );
    let accepted = 0;
    const load = async (name, bodies) => {
      const t0 = Date.now();
      const failures = await postAll(base, key, bodies);
      if (failures > 0)
        throw new Error(`${failures} reportes no fueron aceptados con 201`);
      accepted += bodies.length;
      await sleep(1000);
      console.log(
        `| ${name} | ${accepted.toLocaleString('es-CL')} | ${mb(processRss(child.pid))} | ${((Date.now() - t0) / 1000).toFixed(1)} |`,
      );
    };

    await load(
      `1 servidor × ${HISTORY_LIMIT} (historial lleno)`,
      reportBodies(all.slice(0, 1), start),
    );
    await load(
      `10 servidores × ${HISTORY_LIMIT} (historiales llenos)`,
      reportBodies(all.slice(1), start),
    );
    await load(
      `10 servidores tras 1 ronda extra de ${HISTORY_LIMIT} c/u (descartes)`,
      reportBodies(all, start, SAMPLE_SPACING_MS / 2),
    );

    const servers = await (await fetch(`${base}/api/v1/servers`)).json();
    console.log(
      `\nServidores registrados al final: ${servers.servers.length}; todos online: ${servers.servers.every((s) => s.status === 'online')}.`,
    );
  } finally {
    child.kill();
  }
}

console.log(
  `# Medición de memoria — Node ${process.version}, ${process.platform}/${process.arch}, ${new Date().toISOString()}`,
);
await partA();
if (!process.argv.includes('--skip-http')) {
  await partB();
}
