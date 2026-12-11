import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../src/common/storage-unavailable.filter';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import {
  StorageUnavailableError,
  TELEMETRY_STORE,
} from '../src/storage/telemetry-store';
import {
  AUTH_HEADER,
  DASHBOARD_AUTH_HEADER,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

// EA3-A5 (DEC-10): GET /api/v1/health, público y con respuesta mínima. La caída real de
// PostgreSQL está en test/pg/api-postgres.pg-spec.ts.

describe('GET /api/v1/health (EA3-A5) (e2e)', () => {
  let app: INestApplication<App>;
  let store: InMemoryTelemetryStore;

  async function start(env: Record<string, string> = {}): Promise<void> {
    store = new InMemoryTelemetryStore({ historyLimit: 10, maxServers: 10 });
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(
          testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000', ...env }),
        ),
      ],
    })
      .overrideProvider(TELEMETRY_STORE)
      .useValue(store)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);
    await app.init();
  }

  afterEach(async () => {
    await app?.close();
  });

  const health = () => request(app.getHttpServer()).get('/api/v1/health');

  it('200 con { status: "ok" } y nada más (sin versiones, configuración ni datos)', async () => {
    await start();
    const response = await health().expect(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

  it('es público también con DASHBOARD_API_KEY configurada (con o sin clave, incluso una incorrecta)', async () => {
    await start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY });
    await health().expect(200);
    await health().set('Authorization', DASHBOARD_AUTH_HEADER).expect(200);
    await health().set('Authorization', AUTH_HEADER).expect(200);
    await health().set('Authorization', 'Bearer incorrecta').expect(200);
    // El resto de la lectura sigue protegida.
    await request(app.getHttpServer()).get('/api/v1/servers').expect(401);
  });

  it('503 con el contrato existente y sin detalles internos si el almacenamiento no responde', async () => {
    await start();
    jest
      .spyOn(store, 'ping')
      .mockRejectedValue(
        new StorageUnavailableError(
          'PostgreSQL no está disponible (ECONNREFUSED) durante la verificación de salud',
        ),
      );
    const response = await health().expect(503);
    expect(response.body).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: [STORAGE_UNAVAILABLE_MESSAGE],
    });
    expect(response.text).not.toMatch(/ECONNREFUSED|PostgreSQL/);
  });

  it('500 genérico ante un fallo inesperado, sin exponerlo', async () => {
    await start();
    jest.spyOn(store, 'ping').mockRejectedValue(new Error('detalle interno'));
    const response = await health().expect(500);
    expect(response.text).not.toContain('detalle interno');
  });

  it('no escribe ni crea nada', async () => {
    await start();
    const save = jest.spyOn(store, 'saveReport');
    await health().expect(200);
    expect(save).not.toHaveBeenCalled();
    expect(await store.listServers()).toEqual([]);
  });

  it('solo GET: otros métodos no existen (404)', async () => {
    await start();
    await request(app.getHttpServer()).post('/api/v1/health').expect(404);
  });
});
