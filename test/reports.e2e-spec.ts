import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { CLOCK } from './../src/common/clock';
import { AppConfig } from './../src/config/app-config';
import {
  TELEMETRY_STORE,
  TelemetryStore,
} from './../src/storage/telemetry-store';
import { FakeClock } from './support/fake-clock';
import { NOW, isoPlus, reportBody } from './support/report-fixtures';
import { AUTH_HEADER, testConfig } from './support/test-config';

const URL = '/api/v1/reports';

describe('POST /api/v1/reports (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let store: TelemetryStore;

  async function start(config: Partial<AppConfig> = {}): Promise<void> {
    clock = new FakeClock(NOW);
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule.register(testConfig({}, config))],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();

    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    store = app.get<TelemetryStore>(TELEMETRY_STORE);
  }

  // Los casos de este archivo usan siempre la clave válida; los de autenticación están en auth.e2e-spec.ts.
  function post(body: unknown): request.Test {
    return request(app.getHttpServer())
      .post(URL)
      .set('Authorization', AUTH_HEADER)
      .send(body as object);
  }

  afterEach(async () => {
    await app.close();
  });

  describe('con la configuración predeterminada', () => {
    beforeEach(() => start());

    it('201: guarda un reporte nuevo y registra el servidor', async () => {
      const response = await post(reportBody()).expect(201);

      expect(response.body).toEqual({
        daemonId: 'followup-local-01',
        measuredAt: '2026-10-31T20:42:24.735Z',
        receivedAt: NOW,
        outcome: 'created',
        latest: true,
      });
      const [server] = await store.listServers();
      expect(server).toMatchObject({
        daemonId: 'followup-local-01',
        firstSeenAt: NOW,
        lastContactAt: NOW,
        intervalMs: 30000,
      });
      expect(await store.listReports('followup-local-01')).toHaveLength(1);
    });

    it('200: un duplicado idéntico devuelve el comprobante original y actualiza la última comunicación', async () => {
      await post(reportBody()).expect(201);
      clock.advance(10_000);

      const response = await post(
        reportBody({ sentAt: '2026-10-31T20:42:34.000Z' }),
      ).expect(200);

      expect(response.body).toEqual({
        daemonId: 'followup-local-01',
        measuredAt: '2026-10-31T20:42:24.735Z',
        receivedAt: NOW,
        outcome: 'duplicate',
        latest: true,
      });
      const [server] = await store.listServers();
      expect(await store.listReports('followup-local-01')).toHaveLength(1);
      expect(server.lastContactAt).toBe(isoPlus(NOW, 10));
    });

    it('201 con latest: false para un reporte desordenado', async () => {
      await post(reportBody()).expect(201);
      const older = reportBody({
        resources: { timestamp: '2026-10-31T20:41:54.735Z' },
      });

      const response = await post(older).expect(201);

      expect(response.body).toMatchObject({
        outcome: 'created',
        latest: false,
      });
      const [server] = await store.listServers();
      expect(server.latestReport.resources.timestamp).toBe(
        '2026-10-31T20:42:24.735Z',
      );
    });

    it('400: cuerpo inválido según el contrato, sin llegar al almacenamiento', async () => {
      const response = await post(
        reportBody({ intervalMs: 10, resources: { diskUsagePercent: 101 } }),
      ).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: expect.arrayContaining([
          'intervalMs debe ser un entero entre 1000 y 86400000',
          'resources.diskUsagePercent debe estar entre 0 y 100',
        ]),
      });
      expect(await store.listServers()).toEqual([]);
    });

    it('400: propiedad desconocida, con el mensaje en español', async () => {
      const response = await post({ ...reportBody(), tienda: 'T-07' }).expect(
        400,
      );
      expect(response.body.message).toEqual([
        'tienda no es una propiedad permitida',
      ]);
    });

    it('400: cuerpo que no es JSON', async () => {
      await request(app.getHttpServer())
        .post(URL)
        .set('Authorization', AUTH_HEADER)
        .set('Content-Type', 'application/json')
        .send('{"schemaVersion": 1,')
        .expect(400);
    });

    it('409: misma muestra con métricas distintas', async () => {
      await post(reportBody()).expect(201);

      const response = await post(
        reportBody({ resources: { cpuUsagePercent: 99.9 } }),
      ).expect(409);

      expect(response.body).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message: [
          'Ya existe un reporte de followup-local-01 con resources.timestamp 2026-10-31T20:42:24.735Z y métricas distintas',
        ],
      });
    });

    it('422: fechas fuera de las reglas temporales', async () => {
      const future = isoPlus(NOW, 6 * 60);
      const response = await post(
        reportBody({ sentAt: future, resources: { timestamp: future } }),
      ).expect(422);

      expect(response.body).toEqual({
        statusCode: 422,
        error: 'Unprocessable Entity',
        message: [
          'sentAt está más de 5 minutos en el futuro respecto del reloj de la API',
          'resources.timestamp está más de 5 minutos en el futuro respecto del reloj de la API',
        ],
      });
      expect(await store.listServers()).toEqual([]);
    });

    it('422: muestra de más de 24 horas', async () => {
      const old = isoPlus(NOW, -25 * 60 * 60);
      await post(reportBody({ sentAt: old, resources: { timestamp: old } }))
        .expect(422)
        .expect(({ body }) => {
          expect(body.message).toEqual([
            'resources.timestamp tiene más de 24 horas de antigüedad respecto del reloj de la API',
          ]);
        });
    });

    it('404: GET no está implementado en esta ruta', () => {
      return request(app.getHttpServer()).get(URL).expect(404);
    });
  });

  describe('con límites reducidos', () => {
    it('422: muestra anterior a todo el historial lleno', async () => {
      await start({ reportHistoryLimit: 1 });
      await post(reportBody()).expect(201);

      const response = await post(
        reportBody({ resources: { timestamp: '2026-10-31T20:41:54.735Z' } }),
      ).expect(422);

      expect(response.body.message).toEqual([
        'resources.timestamp es anterior a todo el historial retenido para este servidor',
      ]);
    });

    it('503: máximo de servidores alcanzado', async () => {
      await start({ maxServers: 1 });
      await post(reportBody({ daemonId: 'tienda-01' })).expect(201);

      const response = await post(reportBody({ daemonId: 'tienda-02' })).expect(
        503,
      );

      expect(response.body).toEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: [
          'Se alcanzó el máximo de servidores admitidos; no se pueden registrar servidores nuevos',
        ],
      });
      await post(
        reportBody({
          daemonId: 'tienda-01',
          resources: { timestamp: '2026-10-31T20:42:25.000Z' },
        }),
      ).expect(201);
    });

    it('413: cuerpo mayor a 100 KB', async () => {
      await start();
      await post({ ...reportBody(), relleno: 'x'.repeat(110 * 1024) }).expect(
        413,
      );
    });
  });

  it('500: un fallo inesperado del almacenamiento no expone detalles', async () => {
    await start();
    jest
      .spyOn(store, 'saveReport')
      .mockRejectedValue(new Error('detalle interno secreto'));

    const response = await post(reportBody()).expect(500);

    expect(response.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
  });
});
