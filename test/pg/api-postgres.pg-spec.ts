import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CLOCK } from '../../src/common/clock';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../../src/common/storage-unavailable.filter';
import { PostgresTelemetryStore } from '../../src/storage/postgres-telemetry-store';
import { TELEMETRY_STORE } from '../../src/storage/telemetry-store';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  testConnection,
} from '../support/pg-test-env';
import { NOW, reportBody } from '../support/report-fixtures';
import { TcpProxy } from '../support/tcp-proxy';
import { AUTH_HEADER, testConfig } from '../support/test-config';

// Entorno de la API con STORAGE=postgres y las credenciales de prueba (base followup_test).
function postgresEnv(): Record<string, string> {
  const connection = testConnection();
  return {
    STORAGE: 'postgres',
    PGHOST: connection.host,
    PGPORT: String(connection.port),
    PGDATABASE: connection.database,
    PGUSER: connection.user,
    PGPASSWORD: connection.password.reveal(),
    PGSSLMODE: connection.sslMode,
  };
}

describe('API con STORAGE=postgres (e2e sobre PostgreSQL)', () => {
  it('la fábrica real crea el almacenamiento, verifica el esquema al iniciar y cierra el pool al detenerse', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(testConfig(postgresEnv()))],
    }).compile();
    const app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);

    // init() ejecuta onModuleInit en la instancia creada por la fábrica (esquema public migrado).
    await app.init();
    const store = app.get<PostgresTelemetryStore>(TELEMETRY_STORE);
    expect(store).toBeInstanceOf(PostgresTelemetryStore);
    await request(app.getHttpServer()).get('/api/v1/servers').expect(200);

    await app.close();
    // onModuleDestroy cerró el pool: ya no admite consultas.
    await expect(store.listServers()).rejects.toThrow(
      'PostgreSQL no está disponible',
    );
  });

  describe('contratos HTTP, caída y recuperación', () => {
    let schema: string;
    let proxy: TcpProxy;
    let store: PostgresTelemetryStore;
    let app: INestApplication<App>;

    beforeAll(async () => {
      schema = await createMigratedSchema('api');
      const { host, port } = testConnection();
      proxy = new TcpProxy({ host, port });
      await proxy.start();
      store = new PostgresTelemetryStore({
        pool: createTestPool(schema, { host: '127.0.0.1', port: proxy.port }),
        maxServers: 10,
        schemaTable: `${schema}.schemaversion`,
      });
      await store.onModuleInit();

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.register(testConfig())],
      })
        .overrideProvider(CLOCK)
        .useValue(new FakeClock(NOW))
        .overrideProvider(TELEMETRY_STORE)
        .useValue(store)
        .compile();
      app = moduleRef.createNestApplication({ logger: false });
      configureApp(app);
      await app.init();
    });

    afterAll(async () => {
      await app.close();
      await store.onModuleDestroy().catch(() => {});
      await proxy.stop();
      await dropTestSchema(schema);
    });

    const post = (body: object) =>
      request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(body);

    it('mantiene los contratos: 201, 200 (duplicado), 409 (conflicto) y GET con la última medición', async () => {
      const created = await post(reportBody()).expect(201);
      expect(created.body).toEqual({
        daemonId: 'followup-local-01',
        measuredAt: '2026-10-31T20:42:24.735Z',
        receivedAt: NOW,
        outcome: 'created',
        latest: true,
      });
      await post(reportBody()).expect(200);
      await post(reportBody({ resources: { cpuUsagePercent: 99 } })).expect(
        409,
      );

      const { body } = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(body.servers).toHaveLength(1);
      expect(body.servers[0]).toMatchObject({
        daemonId: 'followup-local-01',
        status: 'online',
        latestReport: { resources: { cpuUsagePercent: 25.4 } },
      });
    });

    it('rechaza con 422, sin guardar nada, las muestras fuera de los límites temporales (también las ya purgables)', async () => {
      const before = await store.listReports('fuera-de-limites');
      const now = Date.parse(NOW);
      const iso = (ms: number) => new Date(now + ms).toISOString();
      // Más de 24 h de antigüedad: incluye cualquier muestra que la retención ya pudo purgar.
      await post(
        reportBody({
          daemonId: 'fuera-de-limites',
          sentAt: iso(-1000),
          resources: { timestamp: iso(-24 * 3_600_000 - 1) },
        }),
      ).expect(422);
      // Más de 5 min en el futuro.
      await post(
        reportBody({
          daemonId: 'fuera-de-limites',
          sentAt: iso(5 * 60_000 + 1),
          resources: { timestamp: iso(5 * 60_000 + 1) },
        }),
      ).expect(422);
      // Justo en el límite de 24 h todavía se acepta.
      await post(
        reportBody({
          daemonId: 'en-el-limite',
          sentAt: iso(-1000),
          resources: { timestamp: iso(-24 * 3_600_000) },
        }),
      ).expect(201);

      expect(before).toEqual([]);
      expect(await store.listReports('fuera-de-limites')).toEqual([]);
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(
        body.servers.map((s: { daemonId: string }) => s.daemonId),
      ).not.toContain('fuera-de-limites');
    });

    it('con PostgreSQL caído responde 503 controlado en POST y GET, y se recupera al volver', async () => {
      await proxy.stop();

      const expected = {
        statusCode: 503,
        error: 'Service Unavailable',
        message: [STORAGE_UNAVAILABLE_MESSAGE],
      };
      const failedPost = await post(
        reportBody({ daemonId: 'durante-la-caida' }),
      ).expect(503);
      expect(failedPost.body).toEqual(expected);
      const failedGet = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(503);
      expect(failedGet.body).toEqual(expected);
      // Sin detalles internos ni credenciales en la respuesta.
      const text = `${failedPost.text} ${failedGet.text}`;
      expect(text).not.toMatch(/ECONN|PostgreSQL|pg_|SELECT|INSERT/);
      expect(text).not.toContain(testConnection().password.reveal());

      await proxy.start();
      await post(reportBody({ daemonId: 'despues-de-la-caida' })).expect(201);
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(body.servers.map((s: { daemonId: string }) => s.daemonId)).toEqual(
        ['despues-de-la-caida', 'en-el-limite', 'followup-local-01'],
      );
    });

    it('GET /api/v1/health (EA3-A5): 200 con PostgreSQL, 503 sin detalles si cae y 200 al volver', async () => {
      const health = () => request(app.getHttpServer()).get('/api/v1/health');
      expect((await health().expect(200)).body).toEqual({ status: 'ok' });

      await proxy.stop();
      const down = await health().expect(503);
      expect(down.body).toEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: [STORAGE_UNAVAILABLE_MESSAGE],
      });
      expect(down.text).not.toMatch(/ECONN|PostgreSQL|pg_|SELECT/);
      expect(down.text).not.toContain(testConnection().password.reveal());

      await proxy.start();
      expect((await health().expect(200)).body).toEqual({ status: 'ok' });
    });
  });
});
