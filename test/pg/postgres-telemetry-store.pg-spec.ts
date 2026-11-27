import { Pool } from 'pg';
import { PostgresTelemetryStore } from '../../src/storage/postgres-telemetry-store';
import { StorageUnavailableError } from '../../src/storage/telemetry-store';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  newSchemaName,
  testConnection,
  withTestClient,
} from '../support/pg-test-env';
import { NOW, isoPlus } from '../support/report-fixtures';
import { TcpProxy } from '../support/tcp-proxy';
import {
  describeTelemetryStoreContract,
  sample,
  T0,
  timestampsOf,
} from '../support/telemetry-store-contract';

let schema: string;

async function truncate(): Promise<void> {
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
}

async function openStore(
  pool: Pool,
  options: { maxServers?: number; startupAttempts?: number } = {},
): Promise<PostgresTelemetryStore> {
  const store = new PostgresTelemetryStore({
    pool,
    maxServers: options.maxServers ?? 3,
    schemaTable: `${schema}.schemaversion`,
    startupAttempts: options.startupAttempts ?? 1,
    startupDelayMs: 10,
  });
  await store.onModuleInit();
  return store;
}

beforeAll(async () => {
  schema = await createMigratedSchema('store');
});

afterAll(async () => {
  await dropTestSchema(schema);
});

// La misma suite que pasa la memoria, ahora contra PostgreSQL real.
describeTelemetryStoreContract(
  'PostgresTelemetryStore',
  async ({ maxServers }) => {
    const store = await openStore(createTestPool(schema), { maxServers });
    return {
      store,
      cleanup: async () => {
        await store.onModuleDestroy();
        await truncate();
      },
    };
  },
);

describe('PostgresTelemetryStore (propio de la implementación)', () => {
  let store: PostgresTelemetryStore;

  beforeEach(async () => {
    store = await openStore(createTestPool(schema), { maxServers: 10 });
  });

  afterEach(async () => {
    await store.onModuleDestroy();
    await truncate();
  });

  describe('fidelidad de los datos', () => {
    it('devuelve exactamente los mismos números y milisegundos que recibió', async () => {
      const values = [0.1 + 0.2, 99.99999999999999, 1e-7, 33.333333333333336];
      const report = sample(0.001, {
        receivedAt: '2026-10-31T20:42:30.999Z',
        sentAt: '2026-10-31T20:42:25.001Z',
        clockSkewMs: -300000,
        resources: {
          cpuUsagePercent: values[0],
          memoryUsagePercent: values[1],
          diskUsagePercent: values[2],
        },
      });
      await store.saveReport(report);
      await store.saveReport(
        sample(30, { resources: { cpuUsagePercent: values[3] } }),
      );

      const [stored] = await store.listReports('followup-local-01', {
        limit: 2,
      });
      expect(stored).toEqual(report);
      expect(stored.resources.timestamp).toBe('2026-10-31T20:00:00.001Z');
      // Un reenvío con los mismos números es duplicado, no conflicto: la comparación es exacta.
      expect((await store.saveReport(report)).outcome).toBe('duplicate');
    });

    it('ordena los servidores como la memoria (unidades de código), no según el idioma', async () => {
      const ids = ['tienda-b', 'Tienda-A', 'tienda_c', 'tienda-B', 'tienda.1'];
      for (const daemonId of ids) {
        await store.saveReport(sample(0, { daemonId }));
      }
      const order = (await store.listServers()).map((s) => s.daemonId);
      expect(order).toEqual([...ids].sort());
      expect(order).toEqual([
        'Tienda-A',
        'tienda-B',
        'tienda-b',
        'tienda.1',
        'tienda_c',
      ]);
    });
  });

  describe('concurrencia e idempotencia (D5, D6)', () => {
    it('20 envíos simultáneos del mismo reporte: uno creado y 19 duplicados', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          store.saveReport(sample(0, { receivedAt: isoPlus(NOW, i) })),
        ),
      );
      const outcomes = results.map((r) => r.outcome);
      expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
      expect(outcomes.filter((o) => o === 'duplicate')).toHaveLength(19);
      const [server] = await store.listServers();
      expect(server.lastContactAt).toBe(isoPlus(NOW, 19));
    });

    it('muestras distintas del mismo servidor, simultáneas y desordenadas: todas se guardan', async () => {
      const seconds = [90, 0, 270, 30, 180, 60, 240, 120, 210, 150];
      const results = await Promise.all(
        seconds.map((s, i) =>
          store.saveReport(sample(s, { receivedAt: isoPlus(NOW, i) })),
        ),
      );
      expect(results.every((r) => r.outcome === 'created')).toBe(true);
      expect(
        timestampsOf(await store.listReports('followup-local-01')),
      ).toEqual([...seconds].sort((a, b) => a - b));
      const [server] = await store.listServers();
      expect(server.latestReport.resources.timestamp).toBe(isoPlus(T0, 270));
      expect(server.lastContactAt).toBe(isoPlus(NOW, 9));
    });

    it('lastContactAt e intervalMs quedan en la comunicación de mayor receivedAt, sin importar el orden', async () => {
      await store.saveReport(sample(0, { receivedAt: NOW }));
      const offsets = [7, 3, 9, 1, 5, 8, 2, 6, 4];
      await Promise.all(
        offsets.map((offset) =>
          store.saveReport(
            sample(offset * 10, {
              receivedAt: isoPlus(NOW, offset),
              intervalMs: 1000 * (offset + 1),
            }),
          ),
        ),
      );
      const [server] = await store.listServers();
      expect(server.lastContactAt).toBe(isoPlus(NOW, 9));
      expect(server.intervalMs).toBe(10_000);
    });

    it('servidores nuevos simultáneos no superan MAX_SERVERS (bloqueo consultivo)', async () => {
      const limited = await openStore(createTestPool(schema), {
        maxServers: 4,
      });
      try {
        const results = await Promise.all(
          Array.from({ length: 12 }, (_, i) =>
            limited.saveReport(sample(0, { daemonId: `nuevo-${i}` })),
          ),
        );
        const outcomes = results.map((r) => r.outcome);
        expect(outcomes.filter((o) => o === 'created')).toHaveLength(4);
        expect(outcomes.filter((o) => o === 'server-limit')).toHaveLength(8);
        expect(await limited.listServers()).toHaveLength(4);
      } finally {
        await limited.onModuleDestroy();
      }
    });

    it('un conflicto simultáneo con un duplicado no modifica la muestra original', async () => {
      const original = sample(0);
      await store.saveReport(original);
      const results = await Promise.all([
        store.saveReport(sample(0, { resources: { cpuUsagePercent: 50 } })),
        store.saveReport(sample(0, { receivedAt: isoPlus(NOW, 5) })),
        store.saveReport(sample(0, { resources: { diskUsagePercent: 70 } })),
      ]);
      expect(results.map((r) => r.outcome).sort()).toEqual([
        'conflict',
        'conflict',
        'duplicate',
      ]);
      expect(await store.listReports('followup-local-01')).toEqual([original]);
    });
  });

  describe('verificación del esquema al iniciar', () => {
    it('se niega a iniciar si faltan las migraciones e indica cómo resolverlo', async () => {
      const empty = newSchemaName('vacio');
      await withTestClient((client) => client.query(`CREATE SCHEMA ${empty}`));
      const pool = createTestPool(empty);
      const unmigrated = new PostgresTelemetryStore({
        pool,
        maxServers: 1,
        schemaTable: `${empty}.schemaversion`,
      });
      try {
        await expect(unmigrated.onModuleInit()).rejects.toThrow(
          `No existe la tabla de control ${empty}.schemaversion: aplique las migraciones con npm run db:migrate`,
        );
      } finally {
        await pool.end();
        await dropTestSchema(empty);
      }
    });
  });

  describe('indisponibilidad y recuperación (A2.5, Z5)', () => {
    const password = (): string => testConnection().password.reveal();

    it('sin servidor: falla rápido con StorageUnavailableError y sin la contraseña', async () => {
      const pool = createTestPool(schema, { host: '127.0.0.1', port: 1 });
      const offline = new PostgresTelemetryStore({
        pool,
        maxServers: 1,
        schemaTable: `${schema}.schemaversion`,
        startupAttempts: 2,
        startupDelayMs: 10,
      });
      try {
        const started = Date.now();
        const error: unknown = await offline
          .saveReport(sample(0))
          .catch((e: unknown) => e);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(error).toBeInstanceOf(StorageUnavailableError);
        expect((error as Error).message).toBe(
          'PostgreSQL no está disponible (ECONNREFUSED) durante el guardado de un reporte',
        );
        expect(
          `${(error as Error).message} ${(error as Error).stack}`,
        ).not.toContain(password());
        await expect(offline.listServers()).rejects.toBeInstanceOf(
          StorageUnavailableError,
        );
        await expect(offline.onModuleInit()).rejects.toBeInstanceOf(
          StorageUnavailableError,
        );
      } finally {
        await pool.end();
      }
    });

    it('si la base cae, responde StorageUnavailableError; al volver, se recupera sin reiniciar y sin perder datos', async () => {
      const { host, port } = testConnection();
      const proxy = new TcpProxy({ host, port });
      await proxy.start();
      const viaProxy = await openStore(
        createTestPool(schema, { host: '127.0.0.1', port: proxy.port }),
      );
      try {
        expect((await viaProxy.saveReport(sample(0))).outcome).toBe('created');

        await proxy.stop();
        await expect(viaProxy.saveReport(sample(30))).rejects.toBeInstanceOf(
          StorageUnavailableError,
        );
        await expect(viaProxy.listServers()).rejects.toBeInstanceOf(
          StorageUnavailableError,
        );
        await expect(
          viaProxy.listReports('followup-local-01'),
        ).rejects.toBeInstanceOf(StorageUnavailableError);

        await proxy.start();
        expect(await viaProxy.saveReport(sample(30))).toEqual({
          outcome: 'created',
          latest: true,
        });
        expect(
          timestampsOf(await viaProxy.listReports('followup-local-01')),
        ).toEqual([0, 30]);
      } finally {
        await viaProxy.onModuleDestroy();
        await proxy.stop();
      }
    });

    it('una caída en medio de una transacción no deja datos a medias', async () => {
      const { host, port } = testConnection();
      const proxy = new TcpProxy({ host, port });
      await proxy.start();
      const viaProxy = await openStore(
        createTestPool(schema, { host: '127.0.0.1', port: proxy.port }),
      );
      try {
        // Se corta la red mientras se guarda el primer reporte de un servidor nuevo.
        const saving = viaProxy.saveReport(sample(0, { daemonId: 'a-medias' }));
        setImmediate(() => void proxy.stop());
        const outcome = await saving.then(
          (result) => result.outcome,
          (error: unknown) =>
            error instanceof StorageUnavailableError ? 'unavailable' : error,
        );
        expect(['created', 'unavailable']).toContain(outcome);

        // Lo que se ve directamente en la base: o todo (servidor y reporte) o nada.
        const rows = await withTestClient(async (client) => {
          const s = await client.query(
            `SELECT 1 FROM ${schema}.servers WHERE daemon_id = 'a-medias'`,
          );
          const r = await client.query(
            `SELECT 1 FROM ${schema}.reports WHERE daemon_id = 'a-medias'`,
          );
          return [s.rowCount, r.rowCount];
        });
        expect([
          [0, 0],
          [1, 1],
        ]).toContainEqual(rows);
      } finally {
        await viaProxy.onModuleDestroy();
        await proxy.stop();
      }
    });
  });
});
