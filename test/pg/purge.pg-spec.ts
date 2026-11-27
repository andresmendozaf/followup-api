import { setTimeout as sleep } from 'node:timers/promises';
import { computeServerStatus } from '../../src/servers/server-status';
import {
  PostgresTelemetryStore,
  PURGE_BATCH_SIZE,
  PURGE_INTERVAL_MS,
} from '../../src/storage/postgres-telemetry-store';
import {
  StorageUnavailableError,
  StoredReport,
} from '../../src/storage/telemetry-store';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  testConnection,
  withTestClient,
} from '../support/pg-test-env';
import { storedReport } from '../support/report-fixtures';
import { TcpProxy } from '../support/tcp-proxy';

const NOW = '2026-11-02T12:00:00.000Z';
const DAY_MS = 24 * 60 * 60_000;
// Retención de 30 días: el corte es now − 30 días.
const CUTOFF = new Date(Date.parse(NOW) - 30 * DAY_MS).toISOString();

const plus = (iso: string, ms: number) =>
  new Date(Date.parse(iso) + ms).toISOString();

// Muestra en un instante cualquiera (el almacenamiento no aplica las reglas de 24 h: lo hace
// ReportsService antes; aquí se cargan muestras antiguas para probar la purga).
function at(daemonId: string, iso: string, cpu = 25.4): StoredReport {
  return storedReport({
    daemonId,
    sentAt: iso,
    receivedAt: iso,
    clockSkewMs: 0,
    resources: { timestamp: iso, cpuUsagePercent: cpu },
  });
}

let schema: string;
let clock: FakeClock;
let stores: PostgresTelemetryStore[] = [];

async function openStore(
  options: {
    batchSize?: number;
    intervalMs?: number;
    keepLatest?: number;
    target?: { host: string; port: number };
  } = {},
): Promise<PostgresTelemetryStore> {
  const store = new PostgresTelemetryStore({
    pool: createTestPool(schema, options.target),
    maxServers: 50,
    schemaTable: `${schema}.schemaversion`,
    startupAttempts: 1,
    retention: {
      days: 30,
      clock,
      intervalMs: options.intervalMs ?? 0,
      batchSize: options.batchSize,
      keepLatest: options.keepLatest,
    },
  });
  await store.onModuleInit();
  stores.push(store);
  return store;
}

async function timestamps(daemonId: string): Promise<string[]> {
  return withTestClient(async (client) => {
    const { rows } = await client.query<{ measured_at: Date }>(
      `SELECT measured_at FROM ${schema}.reports WHERE daemon_id = $1 ORDER BY measured_at`,
      [daemonId],
    );
    return rows.map((row) => row.measured_at.toISOString());
  });
}

beforeAll(async () => {
  schema = await createMigratedSchema('purga');
});

afterAll(async () => {
  await dropTestSchema(schema);
});

beforeEach(() => {
  clock = new FakeClock(NOW);
});

afterEach(async () => {
  for (const store of stores) await store.onModuleDestroy().catch(() => {});
  stores = [];
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
});

describe('purga del historial (A2.6, D7 y D8)', () => {
  it('valores por defecto: cada hora y en lotes de 5000', () => {
    expect(PURGE_INTERVAL_MS).toBe(3_600_000);
    expect(PURGE_BATCH_SIZE).toBe(5000);
  });

  it('límite exacto: borra solo lo estrictamente anterior al corte', async () => {
    const store = await openStore();
    const kept = [CUTOFF, plus(CUTOFF, 1), plus(NOW, -3_600_000)];
    for (const iso of [plus(CUTOFF, -1), ...kept]) {
      await store.saveReport(at('a', iso));
    }

    const result = await store.purgeExpired();

    expect(result).toEqual({
      skipped: false,
      cutoff: CUTOFF,
      deletedReports: 1,
      servers: 1,
    });
    expect(await timestamps('a')).toEqual(kept);
  });

  it('conserva siempre la última muestra de cada servidor, aunque esté vencida', async () => {
    const store = await openStore();
    const old = [-10, -5, -1].map((days) => plus(CUTOFF, days * DAY_MS));
    for (const iso of old) await store.saveReport(at('inactivo', iso));
    await store.saveReport(at('una-sola', plus(CUTOFF, -20 * DAY_MS)));

    expect((await store.purgeExpired()).deletedReports).toBe(2);

    expect(await timestamps('inactivo')).toEqual([old[2]]);
    expect(await timestamps('una-sola')).toEqual([plus(CUTOFF, -20 * DAY_MS)]);
    const servers = await store.listServers();
    expect(servers.map((s) => s.daemonId)).toEqual(['inactivo', 'una-sola']);
    expect(servers[0].latestReport.resources.timestamp).toBe(old[2]);
  });

  it('B3: con keepLatest conserva las N muestras más recientes de cada servidor, aunque estén vencidas', async () => {
    const store = await openStore({ keepLatest: 5, batchSize: 2 });
    // 8 muestras vencidas (10 a 3 días antes del corte) y un servidor con solo 3 muestras.
    const old = [-10, -9, -8, -7, -6, -5, -4, -3].map((days) =>
      plus(CUTOFF, days * DAY_MS),
    );
    for (const iso of old) await store.saveReport(at('rachas', iso));
    const few = [-9, -8, -7].map((days) => plus(CUTOFF, days * DAY_MS));
    for (const iso of few) await store.saveReport(at('pocas', iso));

    expect((await store.purgeExpired()).deletedReports).toBe(3);

    expect(await timestamps('rachas')).toEqual(old.slice(3));
    // Menos de keepLatest muestras: no se borra ninguna.
    expect(await timestamps('pocas')).toEqual(few);
    // Idempotente.
    expect((await store.purgeExpired()).deletedReports).toBe(0);
  });

  it('B3: con keepLatest las muestras posteriores al corte siguen sin purgarse', async () => {
    const store = await openStore({ keepLatest: 2 });
    const times = [-3, -2, -1, 1, 2].map((days) => plus(CUTOFF, days * DAY_MS));
    for (const iso of times) await store.saveReport(at('mixto', iso));
    expect((await store.purgeExpired()).deletedReports).toBe(3);
    expect(await timestamps('mixto')).toEqual(times.slice(3));
  });

  it('B3: la purga no borra alertas', async () => {
    const store = await openStore({ keepLatest: 1 });
    const iso = plus(CUTOFF, -10 * DAY_MS);
    await store.saveReport(at('con-alerta', iso));
    await store.saveReport(at('con-alerta', plus(CUTOFF, -5 * DAY_MS)));
    await withTestClient((client) =>
      client.query(
        `INSERT INTO ${schema}.alerts (id, daemon_id, kind, severity, status, detected_at, resolved_at)
         VALUES (gen_random_uuid(), 'con-alerta', 'offline', 'critical', 'resolved', $1, $1)`,
        [iso],
      ),
    );
    expect((await store.purgeExpired()).deletedReports).toBe(1);
    const { rows } = await withTestClient((client) =>
      client.query(`SELECT count(*)::int AS n FROM ${schema}.alerts`),
    );
    expect(rows[0].n).toBe(1);
  });

  it('rechaza un keepLatest inválido', async () => {
    const pool = createTestPool(schema);
    try {
      expect(
        () =>
          new PostgresTelemetryStore({
            pool,
            maxServers: 1,
            retention: { days: 30, clock, keepLatest: 0 },
          }),
      ).toThrow('retention.keepLatest debe ser un entero positivo');
    } finally {
      await pool.end();
    }
  });

  it('no altera la tabla servers ni, por lo tanto, el estado online/offline', async () => {
    const store = await openStore();
    // Un servidor activo (online) y uno inactivo desde hace 40 días (offline).
    for (const iso of [
      plus(CUTOFF, -DAY_MS),
      plus(NOW, -60_000),
      plus(NOW, -30_000),
    ]) {
      await store.saveReport(at('activo', iso));
    }
    for (const days of [-50, -45, -40]) {
      await store.saveReport(at('caido', plus(NOW, days * DAY_MS)));
    }
    const before = await store.listServers();
    const statusBefore = before.map((s) => computeServerStatus(s, clock.now()));
    expect(statusBefore.map((s) => s.status)).toEqual(['online', 'offline']);

    expect((await store.purgeExpired()).deletedReports).toBe(3);

    const after = await store.listServers();
    expect(after).toEqual(before);
    expect(after.map((s) => computeServerStatus(s, clock.now()))).toEqual(
      statusBefore,
    );
  });

  it('es idempotente y sigue funcionando después de reiniciar (otra instancia)', async () => {
    const store = await openStore();
    for (const days of [-3, -2, -1]) {
      await store.saveReport(at('a', plus(CUTOFF, days * DAY_MS)));
    }
    await store.saveReport(at('a', NOW));

    expect((await store.purgeExpired()).deletedReports).toBe(3);
    expect((await store.purgeExpired()).deletedReports).toBe(0);
    await store.onModuleDestroy();
    stores = [];

    const restarted = await openStore();
    expect((await restarted.purgeExpired()).deletedReports).toBe(0);
    expect(await timestamps('a')).toEqual([NOW]);
  });

  it('el corte avanza con el reloj de la API (CLOCK)', async () => {
    const store = await openStore();
    await store.saveReport(at('a', plus(CUTOFF, 12 * 3_600_000)));
    await store.saveReport(at('a', NOW));
    expect((await store.purgeExpired()).deletedReports).toBe(0);

    clock.advance(DAY_MS);
    const result = await store.purgeExpired();
    expect(result.cutoff).toBe(plus(CUTOFF, DAY_MS));
    expect(result.deletedReports).toBe(1);
  });

  it('borra en lotes hasta terminar (muchas filas por servidor)', async () => {
    const store = await openStore({ batchSize: 5 });
    for (let i = 0; i < 12; i += 1) {
      await store.saveReport(at('lotes', plus(CUTOFF, -(i + 1) * 60_000)));
    }
    await store.saveReport(at('lotes', NOW));

    expect((await store.purgeExpired()).deletedReports).toBe(12);
    expect(await timestamps('lotes')).toEqual([NOW]);
  });

  describe('concurrencia', () => {
    it('durante la purga se siguen aceptando reportes nuevos y duplicados', async () => {
      const store = await openStore({ batchSize: 2 });
      for (let i = 0; i < 20; i += 1) {
        await store.saveReport(at('a', plus(CUTOFF, -(i + 1) * 60_000)));
      }
      const latest = at('a', plus(NOW, -10_000));
      await store.saveReport(latest);

      const [purge, ...saves] = await Promise.all([
        store.purgeExpired(),
        ...[1, 2, 3, 4, 5].map((s) =>
          store.saveReport(at('a', plus(NOW, -s * 1000))),
        ),
        store.saveReport(latest),
      ]);

      expect(purge.deletedReports).toBe(20);
      expect(saves.slice(0, 5).every((r) => r.outcome === 'created')).toBe(
        true,
      );
      expect(saves[5].outcome).toBe('duplicate');
      const [server] = await store.listServers();
      expect(server.latestReport.resources.timestamp).toBe(plus(NOW, -1000));
      // Quedan la muestra de hace 10 s y las 5 nuevas; las 20 vencidas se borraron.
      expect(await timestamps('a')).toHaveLength(6);
    });

    it('en una misma instancia, llamadas simultáneas comparten la misma purga', async () => {
      const store = await openStore();
      await store.saveReport(at('a', plus(CUTOFF, -1)));
      await store.saveReport(at('a', NOW));

      const first = store.purgeExpired();
      const second = store.purgeExpired();
      expect(second).toBe(first);
      expect((await first).deletedReports).toBe(1);
    });

    it('dos instancias a la vez: el bloqueo consultivo evita trabajo duplicado y nada falla', async () => {
      const one = await openStore({ batchSize: 1 });
      const two = await openStore({ batchSize: 1 });
      for (let i = 0; i < 30; i += 1) {
        await one.saveReport(at('a', plus(CUTOFF, -(i + 1) * 1000)));
      }
      await one.saveReport(at('a', NOW));

      const results = await Promise.all([
        one.purgeExpired(),
        two.purgeExpired(),
      ]);

      expect(results.filter((r) => r.skipped).length).toBeLessThanOrEqual(1);
      expect(results.reduce((sum, r) => sum + r.deletedReports, 0)).toBe(30);
      expect(await timestamps('a')).toEqual([NOW]);
    });
  });

  describe('fallos', () => {
    it('sin retención configurada no purga; una retención inválida se rechaza al crear', async () => {
      const pool = createTestPool(schema);
      try {
        const plain = new PostgresTelemetryStore({ pool, maxServers: 1 });
        await expect(plain.purgeExpired()).rejects.toThrow(
          'La purga requiere configurar la retención',
        );
        expect(
          () =>
            new PostgresTelemetryStore({
              pool,
              maxServers: 1,
              retention: { days: 0, clock },
            }),
        ).toThrow(RangeError);
      } finally {
        await pool.end();
      }
    });

    it('con PostgreSQL caído la purga falla con StorageUnavailableError; la automática no afecta a la API y se recupera', async () => {
      const { host, port } = testConnection();
      const proxy = new TcpProxy({ host, port });
      await proxy.start();
      try {
        // Ambas instancias inician con la base disponible (la verificación inicial lo exige).
        const target = { host: '127.0.0.1', port: proxy.port };
        const viaProxy = await openStore({ target });
        // Purga automática cada 50 ms; todavía no hay nada vencido.
        const scheduled = await openStore({ intervalMs: 50, target });

        await proxy.stop();
        const direct = await openStore();
        await direct.saveReport(at('a', plus(CUTOFF, -1)));
        await direct.saveReport(at('a', NOW));

        await expect(viaProxy.purgeExpired()).rejects.toBeInstanceOf(
          StorageUnavailableError,
        );
        // Con la base caída, la purga automática falla en cada ejecución, se registra y no
        // lanza ni detiene el proceso.
        await sleep(200);
        expect(await timestamps('a')).toHaveLength(2);

        // Al volver la base, la siguiente ejecución purga sin reiniciar nada.
        await proxy.start();
        for (let i = 0; i < 40 && (await timestamps('a')).length > 1; i += 1) {
          await sleep(50);
        }
        expect(await timestamps('a')).toEqual([NOW]);
        await scheduled.onModuleDestroy();
      } finally {
        await proxy.stop();
      }
    });
  });
});
