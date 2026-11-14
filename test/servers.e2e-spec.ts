import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { CLOCK } from './../src/common/clock';
import { AUTH_HEADER, testConfig } from './support/test-config';
import { FakeClock } from './support/fake-clock';
import { NOW, isoPlus, reportBody } from './support/report-fixtures';

describe('GET /api/v1/servers (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;

  beforeEach(async () => {
    clock = new FakeClock(NOW);
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule.register(testConfig())],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();

    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  // Reporte enviado "ahora" según el reloj controlado, con la muestra 1 s antes.
  function report(
    overrides: { daemonId?: string; intervalMs?: number; cpu?: number } = {},
    sampleOffsetSeconds = -1,
  ): ReturnType<typeof reportBody> {
    const now = clock.now().toISOString();
    const body = reportBody({
      sentAt: now,
      resources: { timestamp: isoPlus(now, sampleOffsetSeconds) },
    });
    body.daemonId = overrides.daemonId ?? body.daemonId;
    body.intervalMs = overrides.intervalMs ?? body.intervalMs;
    body.resources.cpuUsagePercent =
      overrides.cpu ?? body.resources.cpuUsagePercent;
    return body;
  }

  async function post(body: object, status: number): Promise<void> {
    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', AUTH_HEADER)
      .send(body)
      .expect(status);
  }

  async function getServers(): Promise<any> {
    const response = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .expect(200)
      .expect('Content-Type', /application\/json/);
    return response.body;
  }

  async function statusOf(daemonId: string): Promise<string> {
    const body = await getServers();
    return body.servers.find((s: any) => s.daemonId === daemonId).status;
  }

  it('1. sin servidores: 200 con lista vacía', async () => {
    expect(await getServers()).toEqual({
      generatedAt: NOW,
      offlineAfterMissedIntervals: 3,
      servers: [],
    });
  });

  it('2 y 10. servidor recién registrado: online, con el contrato JSON completo', async () => {
    await post(report(), 201);

    expect(await getServers()).toEqual({
      generatedAt: NOW,
      offlineAfterMissedIntervals: 3,
      servers: [
        {
          daemonId: 'followup-local-01',
          status: 'online',
          firstSeenAt: NOW,
          lastContactAt: NOW,
          intervalMs: 30000,
          offlineAt: isoPlus(NOW, 90),
          latestReport: {
            sentAt: NOW,
            receivedAt: NOW,
            clockSkewMs: 0,
            resources: {
              cpuUsagePercent: 25.4,
              memoryUsagePercent: 89.3,
              diskUsagePercent: 9.5,
              timestamp: isoPlus(NOW, -1),
            },
          },
        },
      ],
    });
  });

  it('3. exactamente en el umbral: online', async () => {
    await post(report(), 201);
    clock.advance(90_000);
    expect(await statusOf('followup-local-01')).toBe('online');
  });

  it('4. un milisegundo después del umbral: offline, sin nuevos reportes', async () => {
    await post(report(), 201);
    clock.advance(90_001);

    const body = await getServers();
    expect(body.generatedAt).toBe(isoPlus(NOW, 90.001));
    expect(body.servers[0]).toMatchObject({
      status: 'offline',
      lastContactAt: NOW,
      offlineAt: isoPlus(NOW, 90),
    });
  });

  it('5. un servidor que vuelve a reportar retorna a online', async () => {
    await post(report(), 201);
    clock.advance(10 * 60_000);
    expect(await statusOf('followup-local-01')).toBe('offline');

    await post(report(), 201);

    const [server] = (await getServers()).servers;
    expect(server).toMatchObject({
      status: 'online',
      firstSeenAt: NOW,
      lastContactAt: isoPlus(NOW, 600),
    });
  });

  it('6. varios servidores con intervalos distintos, ordenados por daemonId', async () => {
    await post(report({ daemonId: 'tienda-b', intervalMs: 10_000 }), 201);
    await post(report({ daemonId: 'tienda-a', intervalMs: 60_000 }), 201);
    await post(report({ daemonId: 'tienda-c', intervalMs: 1_000 }), 201);

    clock.advance(3_000);
    expect(
      (await getServers()).servers.map((s: any) => [s.daemonId, s.status]),
    ).toEqual([
      ['tienda-a', 'online'],
      ['tienda-b', 'online'],
      ['tienda-c', 'online'],
    ]);

    clock.advance(28_000); // 31 s desde el reporte
    expect(
      (await getServers()).servers.map((s: any) => [s.daemonId, s.status]),
    ).toEqual([
      ['tienda-a', 'online'],
      ['tienda-b', 'offline'],
      ['tienda-c', 'offline'],
    ]);
  });

  it('7. un reporte desordenado no reemplaza la última medición, pero cuenta como comunicación', async () => {
    await post(report({ cpu: 10 }), 201);
    const latestTimestamp = isoPlus(NOW, -1);
    clock.advance(80_000);

    // Muestra anterior a la ya guardada, recibida 80 s después.
    await post(report({ cpu: 99 }, -120), 201);

    clock.advance(20_000); // 100 s desde el primer reporte, 20 s desde el desordenado
    const [server] = (await getServers()).servers;
    expect(server.status).toBe('online');
    expect(server.lastContactAt).toBe(isoPlus(NOW, 80));
    expect(server.latestReport.resources).toMatchObject({
      cpuUsagePercent: 10,
      timestamp: latestTimestamp,
    });
  });

  it('8. un duplicado actualiza la última comunicación y mantiene la medición original', async () => {
    const original = report();
    await post(original, 201);
    clock.advance(80_000);

    await post({ ...original, sentAt: clock.now().toISOString() }, 200);

    clock.advance(20_000);
    const [server] = (await getServers()).servers;
    expect(server.status).toBe('online');
    expect(server.lastContactAt).toBe(isoPlus(NOW, 80));
    expect(server.latestReport.receivedAt).toBe(NOW);
    expect(server.latestReport.sentAt).toBe(NOW);
  });

  it('8b. un conflicto (409) no cuenta como comunicación', async () => {
    const original = report();
    await post(original, 201);
    clock.advance(80_000);

    await post(
      {
        ...original,
        resources: { ...original.resources, cpuUsagePercent: 77 },
      },
      409,
    );

    clock.advance(20_000);
    expect(await statusOf('followup-local-01')).toBe('offline');
  });

  it('9. consultar no tiene efectos secundarios', async () => {
    await post(report(), 201);
    const first = await getServers();
    const second = await getServers();
    expect(second).toEqual(first);

    clock.advance(91_000);
    const later = await getServers();
    expect(later.servers[0].status).toBe('offline');
    expect(later.servers[0].lastContactAt).toBe(first.servers[0].lastContactAt);
  });

  it('un reporte rechazado por validación no registra el servidor', async () => {
    await post({ ...report(), intervalMs: 5 }, 400);
    expect((await getServers()).servers).toEqual([]);
  });

  it('POST no está permitido en /api/v1/servers', async () => {
    await request(app.getHttpServer()).post('/api/v1/servers').expect(404);
  });
});
