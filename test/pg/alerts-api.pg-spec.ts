import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConnectivitySweep } from '../../src/alerts/connectivity-sweep';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CLOCK } from '../../src/common/clock';
import { ALERT_STORE } from '../../src/storage/alert-store';
import { PostgresAlertStore } from '../../src/storage/postgres-alert-store';
import { PostgresTelemetryStore } from '../../src/storage/postgres-telemetry-store';
import { TELEMETRY_STORE } from '../../src/storage/telemetry-store';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  testConnection,
  withTestClient,
} from '../support/pg-test-env';
import { isoPlus, NOW, reportBody } from '../support/report-fixtures';
import { TcpProxy } from '../support/tcp-proxy';
import { AUTH_HEADER, testConfig } from '../support/test-config';

// Identificadores que deriva followup-daemon con su prefijo por defecto.
const PREFIX = 'followup-local-01';
const DEVICES = [
  `${PREFIX}-pc-01`,
  `${PREFIX}-pc-02`,
  ...Array.from({ length: 8 }, (_, i) => `${PREFIX}-cam-0${i + 1}`),
];
const INTERVAL = 30_000;
const E = 95;

type Values = { cpu?: number; memory?: number; disk?: number };

interface Instance {
  readonly app: INestApplication<App>;
  readonly telemetry: PostgresTelemetryStore;
  readonly alertPool: Pool;
}

let schema: string;
let proxy: TcpProxy;
let clock: FakeClock;
let instances: Instance[] = [];

/**
 * Una instancia de la API sobre el esquema temporal. La telemetría usa una conexión directa y
 * las alertas pasan por el proxy, para poder simular la caída de PostgreSQL justo después de
 * guardar un reporte. Varias instancias simulan varias APIs sobre la misma base.
 */
async function startInstance(): Promise<Instance> {
  const telemetry = new PostgresTelemetryStore({
    pool: createTestPool(schema),
    maxServers: 100,
    schemaTable: `${schema}.schemaversion`,
    startupAttempts: 1,
  });
  await telemetry.onModuleInit();
  const alertPool = createTestPool(schema, {
    host: '127.0.0.1',
    port: proxy.port,
  });
  alertPool.on('error', () => {});
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register(testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000' })),
    ],
  })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(TELEMETRY_STORE)
    .useValue(telemetry)
    .overrideProvider(ALERT_STORE)
    .useValue(new PostgresAlertStore(alertPool))
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    logger: false,
  });
  configureApp(app);
  await app.init();
  // Espera el barrido de arranque (onApplicationBootstrap): si no, un runOnce() posterior de la
  // prueba podría devolver ese barrido en curso, que leyó el estado anterior.
  await app
    .get(ConnectivitySweep)
    .runOnce()
    .catch(() => {});
  const instance = { app, telemetry, alertPool };
  instances.push(instance);
  return instance;
}

async function stopInstance(instance: Instance): Promise<void> {
  instances = instances.filter((i) => i !== instance);
  await instance.app.close();
  await instance.telemetry.onModuleDestroy().catch(() => {});
  await instance.alertPool.end().catch(() => {});
}

function body(daemonId: string, values: Values, timestamp: string) {
  return reportBody({
    daemonId,
    sentAt: timestamp,
    intervalMs: INTERVAL,
    resources: {
      cpuUsagePercent: values.cpu ?? 20,
      memoryUsagePercent: values.memory ?? 30,
      diskUsagePercent: values.disk ?? 40,
      timestamp,
    },
  });
}

const post = (app: INestApplication<App>, payload: object) =>
  request(app.getHttpServer())
    .post('/api/v1/reports')
    .set('Authorization', AUTH_HEADER)
    .send(payload);

/** Un tick del Daemon en la instancia indicada. */
async function tick(
  app: INestApplication<App>,
  devices: readonly string[],
  values: (id: string) => Values = () => ({}),
) {
  clock.advance(INTERVAL);
  const ts = isoPlus(clock.now().toISOString(), -1);
  for (const id of devices) {
    await post(app, body(id, values(id), ts)).expect(201);
  }
}

interface AlertRow {
  daemon_id: string;
  kind: string;
  status: string;
  detected_at: Date;
  resolved_at: Date | null;
}

async function alertRows(): Promise<AlertRow[]> {
  return withTestClient(async (client) => {
    const { rows } = await client.query<AlertRow>(
      `SELECT daemon_id, kind, status, detected_at, resolved_at FROM ${schema}.alerts
       ORDER BY detected_at, daemon_id, kind`,
    );
    return rows;
  });
}

const summary = (rows: AlertRow[]) =>
  rows.map(
    (r) => `${r.daemon_id.replace(`${PREFIX}-`, '')}:${r.kind}:${r.status}`,
  );

beforeAll(async () => {
  schema = await createMigratedSchema('alertasapi');
  const { host, port } = testConnection();
  proxy = new TcpProxy({ host, port });
  await proxy.start();
});

afterAll(async () => {
  for (const instance of instances) await stopInstance(instance);
  await proxy.stop();
  await dropTestSchema(schema);
});

beforeEach(() => {
  clock = new FakeClock(NOW);
});

afterEach(async () => {
  for (const instance of instances) await stopInstance(instance);
  await proxy.start().catch(() => {});
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
});

describe('Alertas con la API sobre PostgreSQL (B3)', () => {
  it('10 dispositivos: CPU alta en cam-03 y desconexión de cam-07, con apertura, resolución e historial', async () => {
    const { app } = await startInstance();
    const sweep = app.get(ConnectivitySweep);
    const hot = `${PREFIX}-cam-03`;
    const off = `${PREFIX}-cam-07`;
    const others = DEVICES.filter((id) => id !== off);

    await tick(app, DEVICES);
    for (let i = 0; i < 4; i += 1) {
      await tick(app, others, (id) => (id === hot ? { cpu: E } : {}));
    }
    // 5 ticks: cam-03 llevaba 4 elevadas (el primero fue normal); cam-07 lleva 4 intervalos.
    expect(summary(await alertRows())).toEqual([]);
    await sweep.runOnce();
    expect(summary(await alertRows())).toEqual(['cam-07:offline:active']);
    await tick(app, others, (id) => (id === hot ? { cpu: E } : {}));
    expect(summary(await alertRows())).toEqual([
      'cam-07:offline:active',
      'cam-03:cpu_high:active',
    ]);

    // Recuperación: cam-07 vuelve y cam-03 normaliza durante 3 muestras.
    for (let i = 0; i < 3; i += 1) await tick(app, DEVICES);
    const rows = await alertRows();
    expect(summary(rows)).toEqual([
      'cam-07:offline:resolved',
      'cam-03:cpu_high:resolved',
    ]);
    // Fechas: offline detectada en lastContactAt + 3 intervalos; resuelta con el primer contacto.
    const lastContact = Date.parse(NOW) + INTERVAL;
    expect(rows[0].detected_at.toISOString()).toBe(
      new Date(lastContact + 3 * INTERVAL).toISOString(),
    );
    expect(rows[0].resolved_at?.toISOString()).toBe(
      new Date(Date.parse(NOW) + 7 * INTERVAL).toISOString(),
    );
  });

  it('PostgreSQL cae después de guardar el reporte: 201 igual, y el barrido recupera al volver', async () => {
    const { app } = await startInstance();
    const id = DEVICES[0];
    for (let i = 0; i < 4; i += 1) await tick(app, [id], () => ({ memory: E }));

    await proxy.stop();
    await tick(app, [id], () => ({ memory: E })); // 201: la telemetría está guardada
    const fifthReceived = clock.now().toISOString();
    const saved = await withTestClient((client) =>
      client.query(
        `SELECT count(*)::int AS n FROM ${schema}.reports WHERE daemon_id = $1`,
        [id],
      ),
    );
    expect(saved.rows[0].n).toBe(5);
    expect(await alertRows()).toEqual([]);

    // Mientras sigue caída, el barrido falla sin afectar a la API.
    await expect(app.get(ConnectivitySweep).runOnce()).rejects.toThrow(
      'PostgreSQL no está disponible',
    );
    await request(app.getHttpServer()).get('/api/v1/servers').expect(200);

    await proxy.start();
    await app.get(ConnectivitySweep).runOnce();
    const [row] = await alertRows();
    expect(summary([row])).toEqual(['pc-01:memory_high:active']);
    expect(row.detected_at.toISOString()).toBe(fifthReceived);
  });

  it('reinicio durante una evaluación: la nueva instancia la recupera al iniciar y las alertas persisten', async () => {
    const first = await startInstance();
    const id = DEVICES[1];
    // Una alerta de disco ya abierta antes del reinicio.
    for (let i = 0; i < 5; i += 1)
      await tick(first.app, [id], () => ({ disk: E }));
    for (let i = 0; i < 4; i += 1)
      await tick(first.app, [id], () => ({ cpu: E, disk: E }));
    // La 5.ª muestra de CPU se guarda, pero su evaluación no llega a aplicarse y la API se detiene.
    await proxy.stop();
    await tick(first.app, [id], () => ({ cpu: E, disk: E }));
    const fifthCpu = clock.now().toISOString();
    await stopInstance(first);
    await proxy.start();
    expect(summary(await alertRows())).toEqual(['pc-02:disk_high:active']);

    // Al iniciar, la nueva instancia barre (onApplicationBootstrap) y abre la alerta pendiente,
    // con la detección en la recepción de la muestra, no en la del barrido.
    clock.advance(5000);
    const second = await startInstance();
    await second.app.get(ConnectivitySweep).runOnce();
    const rows = await alertRows();
    expect(summary(rows)).toEqual([
      'pc-02:disk_high:active',
      'pc-02:cpu_high:active',
    ]);
    expect(rows[1].detected_at.toISOString()).toBe(fifthCpu);

    // Otro reinicio: las alertas siguen ahí y reconciliar no las duplica.
    await stopInstance(second);
    const third = await startInstance();
    await third.app.get(ConnectivitySweep).runOnce();
    expect(summary(await alertRows())).toEqual([
      'pc-02:disk_high:active',
      'pc-02:cpu_high:active',
    ]);
  });

  it('dos instancias de la API a la vez: reportes y barridos simultáneos no duplican alertas', async () => {
    const a = await startInstance();
    const b = await startInstance();
    const ids = DEVICES.slice(0, 4);
    for (let i = 0; i < 4; i += 1) await tick(a.app, ids, () => ({ cpu: E }));

    // El 5.º reporte de cada dispositivo llega a una instancia mientras ambas barren.
    clock.advance(INTERVAL);
    const ts = isoPlus(clock.now().toISOString(), -1);
    await Promise.all([
      ...ids.map((id, i) =>
        post(i % 2 ? a.app : b.app, body(id, { cpu: E }, ts)).expect(201),
      ),
      a.app.get(ConnectivitySweep).runOnce(),
      b.app.get(ConnectivitySweep).runOnce(),
      a.app.get(ConnectivitySweep).runOnce(),
    ]);
    // Reevaluar desde ambas instancias converge al mismo estado.
    await Promise.all([
      a.app.get(ConnectivitySweep).runOnce(),
      b.app.get(ConnectivitySweep).runOnce(),
    ]);
    expect(summary(await alertRows()).sort()).toEqual(
      ids.map((id) => `${id.replace(`${PREFIX}-`, '')}:cpu_high:active`).sort(),
    );

    // Offline detectado por las dos instancias a la vez: una sola alerta por dispositivo.
    clock.advance(10 * INTERVAL);
    await Promise.all([
      a.app.get(ConnectivitySweep).runOnce(),
      b.app.get(ConnectivitySweep).runOnce(),
    ]);
    await a.app.get(ConnectivitySweep).runOnce();
    await b.app.get(ConnectivitySweep).runOnce();
    const offline = (await alertRows()).filter((r) => r.kind === 'offline');
    expect(offline).toHaveLength(ids.length);
    expect(new Set(offline.map((r) => r.daemon_id)).size).toBe(ids.length);
  });

  it('un reloj que retrocede no resuelve la alerta offline sin contacto posterior', async () => {
    const { app } = await startInstance();
    const sweep = app.get(ConnectivitySweep);
    await tick(app, [DEVICES[0]]);
    clock.advance(10 * INTERVAL);
    await sweep.runOnce();
    clock.advance(-9 * INTERVAL); // vuelve a "online" según el reloj
    await sweep.runOnce();
    expect(summary(await alertRows())).toEqual(['pc-01:offline:active']);
  });

  it('B4: GET /api/v1/alerts sobre PostgreSQL: filtros, 503 con la base caída y recuperación', async () => {
    const { app } = await startInstance();
    const hot = `${PREFIX}-cam-03`;
    for (let i = 0; i < 5; i += 1) {
      await tick(app, DEVICES, (id) => (id === hot ? { cpu: E } : {}));
    }
    for (let i = 0; i < 3; i += 1) await tick(app, DEVICES);
    for (let i = 0; i < 5; i += 1) {
      await tick(app, DEVICES, (id) => (id === hot ? { cpu: E } : {}));
    }
    const read = (query = '') =>
      request(app.getHttpServer()).get(`/api/v1/alerts${query}`);

    // Historial del dispositivo: la segunda (activa) es la más reciente.
    const { body: all } = await read(`?daemonId=${hot}`).expect(200);
    expect(all.alerts.map((a: { status: string }) => a.status)).toEqual([
      'active',
      'resolved',
    ]);
    const [active, resolved] = all.alerts;
    expect(resolved.resolvedAt).toBe(isoPlus(NOW, 8 * 30));
    expect(active.detectedAt).toBe(isoPlus(NOW, 13 * 30));

    expect(
      (await read('?status=resolved&kind=cpu_high').expect(200)).body.alerts,
    ).toEqual([resolved]);
    const at = encodeURIComponent(resolved.detectedAt);
    expect(
      (await read(`?from=${at}&to=${at}`).expect(200)).body.alerts,
    ).toEqual([resolved]);
    expect((await read('?severity=critical').expect(200)).body.alerts).toEqual(
      [],
    );
    expect((await read('?limit=1').expect(200)).body.alerts).toEqual([active]);

    // Las alertas pasan por el proxy: con PostgreSQL caído, 503 controlado sin detalles.
    await proxy.stop();
    const { body: error } = await read().expect(503);
    expect(error).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: [
        'El almacenamiento no está disponible temporalmente; intente de nuevo más tarde',
      ],
    });
    await proxy.start();
    expect((await read().expect(200)).body.alerts).toEqual([active, resolved]);
  });
});
