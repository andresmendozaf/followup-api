import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { Pool } from 'pg';
import { AppModule } from './../src/app.module';
import { ALERT_STORE } from './../src/storage/alert-store';
import { InMemoryAlertStore } from './../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from './../src/storage/in-memory-telemetry-store';
import { PostgresAlertStore } from './../src/storage/postgres-alert-store';
import { PostgresTelemetryStore } from './../src/storage/postgres-telemetry-store';
import { PG_POOL } from './../src/storage/storage.module';
import {
  StorageUnavailableError,
  TELEMETRY_STORE,
} from './../src/storage/telemetry-store';
import { createTestApp } from './support/create-test-app';
import { testConfig } from './support/test-config';

// Valores ficticios, exclusivos de las pruebas. No son credenciales reales.
// El puerto 1 de 127.0.0.1 no tiene servidor: cada intento de conexión falla de inmediato.
const POSTGRES_ENV = {
  STORAGE: 'postgres',
  PGHOST: '127.0.0.1',
  PGPORT: '1',
  PGDATABASE: 'followup_test',
  PGUSER: 'followup_app',
  PGPASSWORD: 'contraseña-ficticia-de-prueba-42',
};

describe('Selección del almacenamiento (e2e)', () => {
  describe('STORAGE=memory (explícito, como en las pruebas y la demo)', () => {
    let app: INestApplication<App>;

    beforeEach(async () => {
      app = await createTestApp();
    });

    afterEach(async () => {
      await app.close();
    });

    it('usa InMemoryTelemetryStore sin necesitar PostgreSQL', async () => {
      expect(app.get(TELEMETRY_STORE)).toBeInstanceOf(InMemoryTelemetryStore);
      expect(app.get(ALERT_STORE)).toBeInstanceOf(InMemoryAlertStore);
      expect(app.get(PG_POOL)).toBeNull();
      await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200)
        .expect(({ body }) => expect(body.servers).toEqual([]));
    });
  });

  describe('STORAGE=postgres', () => {
    it('crea PostgresTelemetryStore sin abrir conexiones al construir la aplicación', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.register(testConfig(POSTGRES_ENV))],
      }).compile();

      expect(moduleRef.get(TELEMETRY_STORE)).toBeInstanceOf(
        PostgresTelemetryStore,
      );
      // Sin init() no hubo conexiones; close() cierra el pool vacío.
      await moduleRef.close();
    });

    it('la telemetría y las alertas comparten un único pool (B3)', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.register(testConfig(POSTGRES_ENV))],
      }).compile();

      const pool = moduleRef.get<Pool>(PG_POOL);
      const telemetry = moduleRef.get<PostgresTelemetryStore>(TELEMETRY_STORE);
      const alerts = moduleRef.get<PostgresAlertStore>(ALERT_STORE);
      expect(pool).toBeInstanceOf(Pool);
      expect(alerts).toBeInstanceOf(PostgresAlertStore);
      expect(telemetry.pool).toBe(pool);
      expect(alerts.pool).toBe(pool);
      // Ninguna conexión abierta al construir; el almacenamiento de telemetría cierra el pool.
      expect(pool.totalCount).toBe(0);
      await moduleRef.close();
      expect(pool.ending).toBe(true);
    });

    it('si PostgreSQL no responde, el arranque reintenta y falla con StorageUnavailableError, sin la contraseña', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.register(testConfig(POSTGRES_ENV))],
      }).compile();
      const app = moduleRef.createNestApplication({ logger: false });

      const started = Date.now();
      const error: unknown = await app
        .init()
        .catch((reason: unknown) => reason);
      const elapsed = Date.now() - started;
      await app.close();

      expect(error).toBeInstanceOf(StorageUnavailableError);
      const text = `${String(error)} ${(error as Error).stack ?? ''}`;
      expect(text).toContain('verificación inicial');
      expect(text).not.toContain(POSTGRES_ENV.PGPASSWORD);
      // 5 intentos con esperas de 1, 2, 4 y 8 s entre ellos (D9).
      expect(elapsed).toBeGreaterThanOrEqual(15_000);
    }, 30_000);
  });
});
