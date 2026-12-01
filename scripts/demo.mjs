// Demostración reproducible de followup-api (Etapa A1), sin dependencias externas.
//
// Uso:  npm run build  y luego  npm run demo
//
// - Levanta la API compilada (dist/main.js) como proceso hijo, con el reloj real.
// - Genera una DAEMON_API_KEY aleatoria solo para esta ejecución; nunca la imprime.
// - Usa datos simulados: no depende del Daemon.
// - Escucha en 127.0.0.1:DEMO_PORT (3101 por defecto) para no chocar con una API ya levantada.
// - Termina con código 0 si todas las comprobaciones pasan, o 1 si alguna falla.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = Number(process.env.DEMO_PORT ?? 3101);
const BASE = `http://127.0.0.1:${PORT}`;
const INTERVAL_MS = 2000; // umbral de caída: 3 × 2 s = 6 s
const DASHBOARD = 'http://localhost:3000';
const KEY = randomBytes(32).toString('base64url');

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

async function call(method, path, { body, auth, headers = {} } = {}) {
  const init = {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(auth === undefined ? {} : { Authorization: `Bearer ${auth}` }),
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, json, text };
}

function report(
  daemonId,
  { cpu = 25.4, mem = 61.2, disk = 40.1, ageMs = 500 } = {},
) {
  const now = Date.now();
  return {
    schemaVersion: 1,
    daemonId,
    sentAt: new Date(now).toISOString(),
    intervalMs: INTERVAL_MS,
    resources: {
      cpuUsagePercent: cpu,
      memoryUsagePercent: mem,
      diskUsagePercent: disk,
      timestamp: new Date(now - ageMs).toISOString(),
    },
  };
}

async function serverStatus(daemonId) {
  const { json } = await call('GET', '/api/v1/servers');
  return json.servers.find((server) => server.daemonId === daemonId);
}

async function waitForApi(child) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`la API terminó al iniciar (código ${child.exitCode})`);
    }
    try {
      await fetch(`${BASE}/api/v1/servers`);
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('la API no respondió en 15 s');
}

async function main() {
  if (!existsSync('dist/main.js')) {
    console.error('No existe dist/main.js: ejecute primero "npm run build".');
    process.exitCode = 1;
    return;
  }

  step('1. Iniciar la API con configuración válida');
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      // La demo verifica el comportamiento en memoria (lista vacía al iniciar).
      STORAGE: 'memory',
      DAEMON_API_KEY: KEY,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      CORS_ORIGINS: DASHBOARD,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => (apiLog += chunk));
  child.stderr.on('data', (chunk) => (apiLog += chunk));

  try {
    await waitForApi(child);
    // EA3-A5: comprobación real (antes era constante): la salud operativa responde 200.
    const health = await call('GET', '/api/v1/health');
    check(
      `API escuchando en ${BASE} (GET /api/v1/health: 200 { status: "ok" })`,
      health.status === 200 && health.json?.status === 'ok',
    );

    step('2. Consultar la lista inicial de servidores');
    const empty = await call('GET', '/api/v1/servers');
    check('GET /api/v1/servers responde 200', empty.status === 200);
    check('la lista está vacía', empty.json?.servers.length === 0);

    step('3. Enviar un reporte válido con Bearer');
    const first = report('tienda-demo-01');
    const created = await call('POST', '/api/v1/reports', {
      body: first,
      auth: KEY,
    });
    check(
      'POST /api/v1/reports responde 201',
      created.status === 201,
      JSON.stringify(created.json),
    );
    check('outcome = created', created.json?.outcome === 'created');

    step('4 y 5. Consultar el servidor registrado y sus métricas');
    const server = await serverStatus('tienda-demo-01');
    check('el servidor aparece online', server?.status === 'online');
    const r = server?.latestReport.resources;
    console.log(
      `       CPU ${r?.cpuUsagePercent} % | RAM ${r?.memoryUsagePercent} % | Disco ${r?.diskUsagePercent} % | muestra ${r?.timestamp}`,
    );
    check(
      'las métricas coinciden con las enviadas',
      r?.cpuUsagePercent === 25.4 &&
        r?.memoryUsagePercent === 61.2 &&
        r?.diskUsagePercent === 40.1,
    );

    step('6. Reenviar el mismo reporte (duplicado)');
    const duplicate = await call('POST', '/api/v1/reports', {
      body: first,
      auth: KEY,
    });
    check(
      'responde 200 con outcome = duplicate',
      duplicate.status === 200 && duplicate.json?.outcome === 'duplicate',
    );
    check(
      'conserva la receivedAt original',
      duplicate.json?.receivedAt === created.json?.receivedAt,
    );

    step('7. Misma muestra con métricas distintas (conflicto)');
    const conflict = await call('POST', '/api/v1/reports', {
      body: {
        ...first,
        resources: { ...first.resources, cpuUsagePercent: 99 },
      },
      auth: KEY,
    });
    check('responde 409', conflict.status === 409, conflict.json?.message?.[0]);

    step('8. Validaciones de datos incorrectos');
    const invalid = await call('POST', '/api/v1/reports', {
      body: {
        ...first,
        daemonId: 'tienda demo',
        intervalMs: '30000',
        resources: {
          ...first.resources,
          diskUsagePercent: 120,
          timestamp: '2026-02-30T00:00:00Z',
        },
      },
      auth: KEY,
    });
    check('cuerpo inválido: 400', invalid.status === 400);
    for (const message of invalid.json?.message ?? [])
      console.log(`       · ${message}`);
    const future = new Date(Date.now() + 10 * 60_000).toISOString();
    const late = await call('POST', '/api/v1/reports', {
      body: {
        ...first,
        sentAt: future,
        resources: { ...first.resources, timestamp: future },
      },
      auth: KEY,
    });
    check(
      'fechas 10 min en el futuro: 422',
      late.status === 422,
      late.json?.message?.[0],
    );
    const unknown = await call('POST', '/api/v1/reports', {
      body: { ...first, tienda: 'T-07' },
      auth: KEY,
    });
    check(
      'propiedad desconocida: 400',
      unknown.status === 400,
      unknown.json?.message?.[0],
    );

    step(
      `9. Transición online → offline → online (intervalMs = ${INTERVAL_MS} ms, umbral ${3 * INTERVAL_MS} ms)`,
    );
    check(
      'antes de esperar: online',
      (await serverStatus('tienda-demo-01'))?.status === 'online',
    );
    console.log(
      `       esperando ${3 * INTERVAL_MS + 1500} ms sin reportes...`,
    );
    await sleep(3 * INTERVAL_MS + 1500);
    const down = await serverStatus('tienda-demo-01');
    check(
      'sin reportes durante más de 3 intervalos: offline',
      down?.status === 'offline',
      `offlineAt ${down?.offlineAt}`,
    );
    await call('POST', '/api/v1/reports', {
      body: report('tienda-demo-01', { cpu: 30.1 }),
      auth: KEY,
    });
    const back = await serverStatus('tienda-demo-01');
    check('al volver a reportar: online', back?.status === 'online');
    check(
      'la última medición se actualizó',
      back?.latestReport.resources.cpuUsagePercent === 30.1,
    );

    step('10. Swagger y restricciones de seguridad');
    const docs = await call('GET', '/api/docs');
    check(
      'Swagger UI en /api/docs: 200 HTML',
      docs.status === 200 && /swagger-ui/.test(docs.text),
    );
    const openapi = await call('GET', '/api/docs-json');
    const paths = Object.keys(openapi.json?.paths ?? {})
      .sort()
      .join(', ');
    // EA3-A5: la lista estaba desactualizada desde B4 (solo 2 rutas); son las 7 rutas actuales.
    check(
      'OpenAPI en /api/docs-json documenta las 7 rutas implementadas',
      paths ===
        [
          '/api/v1/alerts',
          '/api/v1/health',
          '/api/v1/reports',
          '/api/v1/servers',
          '/api/v1/servers/{daemonId}/completeness',
          '/api/v1/servers/{daemonId}/reports',
          '/api/v1/servers/{daemonId}/statistics',
        ].join(', '),
      paths,
    );
    const noKey = await call('POST', '/api/v1/reports', {
      body: report('intruso'),
    });
    check('POST sin clave: 401', noKey.status === 401);
    const badKey = await call('POST', '/api/v1/reports', {
      body: report('intruso'),
      auth: `${KEY}x`,
    });
    check('POST con clave incorrecta: 401', badKey.status === 401);
    check(
      'los intentos rechazados no registran servidores',
      (await serverStatus('intruso')) === undefined,
    );
    const allowed = await call('GET', '/api/v1/servers', {
      headers: { Origin: DASHBOARD },
    });
    check(
      'CORS autoriza al dashboard',
      allowed.headers.get('access-control-allow-origin') === DASHBOARD,
    );
    const denied = await call('GET', '/api/v1/servers', {
      headers: { Origin: 'http://evil.example' },
    });
    check(
      'CORS no autoriza otros orígenes',
      denied.headers.get('access-control-allow-origin') === null,
    );

    const lanIp = Object.values(networkInterfaces())
      .flat()
      .find(
        (address) => address?.family === 'IPv4' && !address.internal,
      )?.address;
    if (lanIp === undefined) {
      console.log(
        '       (sin interfaz de red externa: se omite la prueba de escucha local)',
      );
    } else {
      let reachable = true;
      try {
        await fetch(`http://${lanIp}:${PORT}/api/v1/servers`, {
          signal: AbortSignal.timeout(2000),
        });
      } catch {
        reachable = false;
      }
      check(
        `no es accesible por la IP de red ${lanIp} (escucha solo en 127.0.0.1)`,
        !reachable,
      );
    }
  } finally {
    child.kill();
    await new Promise((resolve) =>
      child.exitCode !== null ? resolve() : child.once('exit', resolve),
    );
  }

  // EA3-A5: no puede pasar en vacío; el log debe contener al menos el aviso de arranque.
  check(
    'la clave no aparece en ningún log de la API (log no vacío)',
    apiLog.includes('API escuchando') && !apiLog.includes(KEY),
  );
  console.log(
    `\nResultado: ${failures === 0 ? 'todas las comprobaciones pasaron' : `${failures} comprobación(es) fallaron`}.`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`La demostración no pudo completarse: ${error.message}`);
  process.exitCode = 1;
});
