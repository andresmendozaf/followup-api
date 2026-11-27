import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConnectivitySweep } from '../src/alerts/connectivity-sweep';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { ALERT_STORE } from '../src/storage/alert-store';
import { InMemoryAlertStore } from '../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import { TELEMETRY_STORE } from '../src/storage/telemetry-store';
import { FakeClock } from './support/fake-clock';
import { FlakyAlertStore } from './support/flaky-alert-store';
import { isoPlus, NOW, reportBody } from './support/report-fixtures';
import { AUTH_HEADER, testConfig } from './support/test-config';

// Identificadores que deriva followup-daemon (deviceRegistry.ts) con su prefijo por defecto.
const PREFIX = 'followup-local-01';
const DEVICES = [
  `${PREFIX}-pc-01`,
  `${PREFIX}-pc-02`,
  ...Array.from({ length: 8 }, (_, i) => `${PREFIX}-cam-0${i + 1}`),
];
const INTERVAL = 30_000;
const E = 95;

type Values = { cpu?: number; memory?: number; disk?: number };

describe('Alertas integradas con la recepción de reportes (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let alerts: FlakyAlertStore;
  let telemetry: InMemoryTelemetryStore;

  // API completa con reloj controlado. La telemetría y las alertas se pueden compartir entre
  // dos instancias para simular un reinicio sin perder los datos.
  async function startApp(): Promise<INestApplication<App>> {
    const moduleRef = await Test.createTestingModule({
      // Barrido manual: el intervalo máximo evita ejecuciones automáticas durante la prueba.
      imports: [
        AppModule.register(testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000' })),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .overrideProvider(TELEMETRY_STORE)
      .useValue(telemetry)
      .overrideProvider(ALERT_STORE)
      .useValue(alerts)
      .compile();
    const instance = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(instance);
    await instance.init();
    return instance;
  }

  beforeEach(async () => {
    clock = new FakeClock(NOW);
    alerts = new FlakyAlertStore();
    telemetry = new InMemoryTelemetryStore({
      historyLimit: 100,
      maxServers: 100,
    });
    app = await startApp();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', AUTH_HEADER)
      .send(body);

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

  /** Un tick del Daemon: avanza un intervalo y cada dispositivo indicado envía su reporte. */
  async function tick(
    devices: readonly string[],
    values: (id: string) => Values = () => ({}),
  ) {
    clock.advance(INTERVAL);
    const ts = isoPlus(clock.now().toISOString(), -1);
    for (const id of devices) {
      await post(body(id, values(id), ts)).expect(201);
    }
  }

  const active = async () =>
    (await alerts.inner.listActiveAlerts()).map(
      (a) => `${a.daemonId}:${a.kind}`,
    );

  it('10 dispositivos: solo el escenario de CPU alta abre una alerta, sin colisiones', async () => {
    const hot = `${PREFIX}-cam-03`;
    for (let i = 0; i < 5; i += 1) {
      await tick(DEVICES, (id) => (id === hot ? { cpu: 90 + i } : {}));
    }
    expect(await active()).toEqual([`${hot}:cpu_high`]);
    const [alert] = await alerts.inner.listAlerts();
    expect(alert).toMatchObject({
      observedValue: 94,
      threshold: 85,
      severity: 'warning',
    });
  });

  it('escenario de desconexión (cam-07): offline tras 3 intervalos y resolución al reconectar', async () => {
    const off = `${PREFIX}-cam-07`;
    const sweep = app.get(ConnectivitySweep);
    await tick(DEVICES);
    const others = DEVICES.filter((id) => id !== off);
    // cam-07 deja de reportar: 3 ticks = exactamente el límite, sigue online.
    for (let i = 0; i < 3; i += 1) await tick(others);
    await sweep.runOnce();
    expect(await active()).toEqual([]);
    await tick(others);
    await sweep.runOnce();
    expect(await active()).toEqual([`${off}:offline`]);

    // GET /servers mantiene su contrato y coincide con la alerta.
    const { body: list } = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .expect(200);
    expect(Object.keys(list)).toEqual([
      'generatedAt',
      'offlineAfterMissedIntervals',
      'servers',
    ]);
    const offServer = list.servers.find(
      (s: { daemonId: string }) => s.daemonId === off,
    );
    expect(offServer.status).toBe('offline');

    await tick(DEVICES);
    expect(await active()).toEqual([]);
    const [resolved] = await alerts.inner.listAlerts({ daemonId: off });
    expect(resolved).toMatchObject({ kind: 'offline', status: 'resolved' });
  });

  it('los contratos HTTP no cambian: 201, 200, 409 y 422 con los mismos cuerpos', async () => {
    const ts = isoPlus(NOW, -1);
    const created = await post(body(DEVICES[0], { cpu: E }, ts)).expect(201);
    expect(Object.keys(created.body).sort()).toEqual([
      'daemonId',
      'latest',
      'measuredAt',
      'outcome',
      'receivedAt',
    ]);
    await post(body(DEVICES[0], { cpu: E }, ts))
      .expect(200)
      .expect(({ body: b }) => expect(b.outcome).toBe('duplicate'));
    await post(body(DEVICES[0], { cpu: 50 }, ts)).expect(409);
    await post(body(DEVICES[0], {}, isoPlus(NOW, -25 * 3600))).expect(422);
  });

  it('un daemonId de 64 caracteres (prefijo máximo de 57) se acepta y recibe alertas', async () => {
    const id = `${'p'.repeat(57)}-cam-08`;
    expect(id).toHaveLength(64);
    for (let i = 0; i < 5; i += 1) await tick([id], () => ({ memory: E }));
    expect(await active()).toEqual([`${id}:memory_high`]);
  });

  it('si la evaluación falla (almacenamiento caído), el reporte responde 201 igual y el barrido lo recupera', async () => {
    const id = DEVICES[1];
    for (let i = 0; i < 4; i += 1) await tick([id], () => ({ disk: E }));
    alerts.failing = true;
    await tick([id], () => ({ disk: E })); // 201: tick() lo verifica
    alerts.failing = false;
    expect(await active()).toEqual([]);

    await app.get(ConnectivitySweep).runOnce();
    expect(await active()).toEqual([`${id}:disk_high`]);
  });

  it('reinicio durante una evaluación: al iniciar, la nueva instancia barre y recupera lo pendiente', async () => {
    const id = DEVICES[0];
    // Los reportes se guardan, pero la evaluación no llega a aplicarse (falla o la API se detiene).
    alerts.failing = true;
    for (let i = 0; i < 5; i += 1) await tick([id], () => ({ cpu: E }));
    alerts.failing = false;
    await app.close();
    expect(await active()).toEqual([]);

    // Nueva instancia sobre los mismos datos: onApplicationBootstrap lanza el barrido;
    // runOnce() devuelve ese mismo barrido en curso (o uno nuevo, con igual resultado).
    app = await startApp();
    await app.get(ConnectivitySweep).runOnce();
    expect(await active()).toEqual([`${id}:cpu_high`]);
  });

  it('con la fábrica real (sin reemplazos) se usa InMemoryAlertStore', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(testConfig())],
    }).compile();
    expect(moduleRef.get(ALERT_STORE)).toBeInstanceOf(InMemoryAlertStore);
    await moduleRef.close();
  });
});
