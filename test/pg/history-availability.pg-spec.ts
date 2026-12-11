import { availabilityOf } from '../../src/servers/history/history-rules';
import { PostgresTelemetryStore } from '../../src/storage/postgres-telemetry-store';
import { StoredReport } from '../../src/storage/telemetry-store';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  withTestClient,
} from '../support/pg-test-env';
import { storedReport } from '../support/report-fixtures';

// Validación complementaria de EA3-A2 (observación de IA_CEO sobre rangeRetention): con la purga
// real de PostgreSQL (retención por días y conservación de las últimas N muestras), ninguna muestra
// con timestamp ≥ oldestAvailableAt (getHistoryBounds) fue borrada. La API garantiza además que un
// reporte nuevo nunca es anterior a now − 24 h (ReportsService), y la retención mínima es 1 día;
// las pruebas respetan esa regla al insertar, como lo haría la API.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const KEEP_LATEST = 5; // la racha más larga de las alertas (valores predeterminados)
const DEVICE = 'pc-01';

const plus = (iso: string, ms: number) =>
  new Date(Date.parse(iso) + ms).toISOString();

function at(iso: string, daemonId = DEVICE): StoredReport {
  return storedReport({
    daemonId,
    sentAt: iso,
    receivedAt: iso,
    clockSkewMs: 0,
    resources: { timestamp: iso },
  });
}

let schema: string;
let clock: FakeClock;
let store: PostgresTelemetryStore;

async function stored(daemonId = DEVICE): Promise<string[]> {
  return withTestClient(async (client) => {
    const { rows } = await client.query<{ measured_at: Date }>(
      `SELECT measured_at FROM ${schema}.reports WHERE daemon_id = $1 ORDER BY measured_at`,
      [daemonId],
    );
    return rows.map((row) => row.measured_at.toISOString());
  });
}

/** Comprueba la invariante: todo lo insertado con timestamp ≥ oldestAvailableAt sigue guardado. */
async function expectNothingDeletedFromOldest(
  inserted: readonly string[],
  daemonId = DEVICE,
): Promise<string> {
  const bounds = await store.getHistoryBounds(daemonId);
  const oldest = bounds?.oldestMeasuredAt as string;
  const remaining = await stored(daemonId);
  const expected = [...new Set(inserted)].filter((ts) => ts >= oldest).sort();
  expect(remaining).toEqual(expected);
  return oldest;
}

beforeAll(async () => {
  schema = await createMigratedSchema('dispon');
});

afterAll(async () => {
  await dropTestSchema(schema);
});

beforeEach(async () => {
  clock = new FakeClock('2026-10-01T00:00:00.000Z');
  store = new PostgresTelemetryStore({
    pool: createTestPool(schema),
    maxServers: 50,
    schemaTable: `${schema}.schemaversion`,
    startupAttempts: 1,
    retention: { days: 30, clock, intervalMs: 0, keepLatest: KEEP_LATEST },
  });
  await store.onModuleInit();
});

afterEach(async () => {
  await store.onModuleDestroy();
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
});

describe('disponibilidad del historial con la purga de PostgreSQL (EA3-A2, rangeRetention)', () => {
  it('escenario de IA_CEO: reporta del 1 al 3 de octubre, deja de reportar y se consulta el 27 de noviembre', async () => {
    const inserted: string[] = [];
    for (let h = 0; h < 72; h += 6) {
      const ts = plus('2026-10-01T00:00:00.000Z', h * HOUR_MS);
      clock.set(plus(ts, 1000));
      await store.saveReport(at(ts));
      inserted.push(ts);
    }

    clock.set('2026-11-27T12:00:00.000Z');
    expect((await store.purgeExpired()).deletedReports).toBe(12 - KEEP_LATEST);

    // Se conservan solo las 5 últimas (del 3 de octubre) y nada posterior a la más antigua se borró.
    const oldest = await expectNothingDeletedFromOldest(inserted);
    expect(oldest).toBe('2026-10-02T18:00:00.000Z');
    const bounds = await store.getHistoryBounds(DEVICE);
    if (bounds === null) throw new Error('sin límites');

    // Desde el 1 de octubre: el inicio del rango fue purgado → partially-retained (correcto).
    expect(
      availabilityOf(bounds, {
        from: '2026-10-01T00:00:00.000Z',
        to: '2026-11-27T12:00:00.000Z',
      }).rangeRetention,
    ).toBe('partially-retained');
    // Desde oldestAvailableAt: retained es cierto. El hueco del 4 de octubre al 27 de noviembre
    // es ausencia de reportes, no eliminación: no había nada que borrar.
    expect(
      availabilityOf(bounds, { from: oldest, to: '2026-11-27T12:00:00.000Z' })
        .rangeRetention,
    ).toBe('retained');
    // Todo el rango anterior a lo conservado: not-retained.
    expect(
      availabilityOf(bounds, {
        from: '2026-10-01T00:00:00.000Z',
        to: oldest,
      }).rangeRetention,
    ).toBe('not-retained');
  });

  it('el dispositivo vuelve a reportar: las muestras antiguas conservadas se purgan después y nunca queda un hueco borrado entre conservadas', async () => {
    const inserted: string[] = [];
    for (let h = 0; h < 72; h += 6) {
      const ts = plus('2026-10-01T00:00:00.000Z', h * HOUR_MS);
      await store.saveReport(at(ts));
      inserted.push(ts);
    }
    clock.set('2026-11-27T12:00:00.000Z');
    await store.purgeExpired();
    await expectNothingDeletedFromOldest(inserted);

    // Vuelve a reportar (3 muestras recientes): la 5.ª más reciente pasa a ser la del 3 de octubre
    // a las 12:00, así que se purgan las anteriores y conviven 2 de octubre y las 3 nuevas.
    for (let m = 0; m < 3; m += 1) {
      const ts = plus('2026-11-27T12:00:00.000Z', m * 30_000);
      clock.set(plus(ts, 1000));
      await store.saveReport(at(ts));
      inserted.push(ts);
    }
    await store.purgeExpired();
    const oldest = await expectNothingDeletedFromOldest(inserted);
    expect(oldest).toBe('2026-10-03T12:00:00.000Z');
    expect(await stored()).toHaveLength(KEEP_LATEST);

    // Dos muestras más: las de octubre dejan de estar entre las 5 últimas y se purgan.
    for (let m = 3; m < 5; m += 1) {
      const ts = plus('2026-11-27T12:00:00.000Z', m * 30_000);
      clock.set(plus(ts, 1000));
      await store.saveReport(at(ts));
      inserted.push(ts);
    }
    await store.purgeExpired();
    expect(await expectNothingDeletedFromOldest(inserted)).toBe(
      '2026-11-27T12:00:00.000Z',
    );
  });

  it('propiedad: con inserciones dentro de las 24 h previas (también desordenadas), pausas y purgas, nada ≥ oldestAvailableAt se borra nunca', async () => {
    // Generador reproducible (mulberry32), sin dependencias.
    let seed = 20261127;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const inserted = new Map<string, string[]>();
    const devices = ['a', 'b', 'c'];
    let checks = 0;

    for (let step = 0; step < 120; step += 1) {
      // Avanza entre 1 h y 4 días: alterna actividad normal y pausas largas.
      clock.advance(HOUR_MS + Math.floor(random() * 4 * DAY_MS));
      const now = clock.now().getTime();
      for (const device of devices) {
        if (random() < 0.4) continue; // pausa de este dispositivo
        const count = 1 + Math.floor(random() * 4);
        for (let i = 0; i < count; i += 1) {
          // Cualquier instante de las últimas 24 h, como admite la API.
          const ts = new Date(
            now - Math.floor(random() * DAY_MS),
          ).toISOString();
          await store.saveReport(at(ts, device));
          inserted.set(device, [...(inserted.get(device) ?? []), ts]);
        }
      }
      if (random() < 0.3) {
        await store.purgeExpired();
        for (const device of devices) {
          if (!inserted.has(device)) continue;
          await expectNothingDeletedFromOldest(
            inserted.get(device) ?? [],
            device,
          );
          checks += 1;
        }
      }
    }
    // La secuencia cubre purgas que sí borraron muestras.
    const total = [...inserted.values()].reduce(
      (n, list) => n + list.length,
      0,
    );
    const remaining = (
      await Promise.all(devices.map((device) => stored(device)))
    ).reduce((n, list) => n + list.length, 0);
    expect(checks).toBeGreaterThan(20);
    expect(remaining).toBeLessThan(total);
  }, 120_000);
});
