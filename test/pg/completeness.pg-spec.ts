import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CLOCK } from '../../src/common/clock';
import {
  type CompletenessView,
  ServerHistoryService,
} from '../../src/servers/history/server-history.service';
import {
  ALERT_STORE,
  type AlertKind,
  type AlertStore,
  type ListAlertsQuery,
} from '../../src/storage/alert-store';
import { InMemoryAlertStore } from '../../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../../src/storage/in-memory-telemetry-store';
import { PostgresAlertStore } from '../../src/storage/postgres-alert-store';
import { PostgresTelemetryStore } from '../../src/storage/postgres-telemetry-store';
import {
  type StoredReport,
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../../src/storage/telemetry-store';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  withTestClient,
} from '../support/pg-test-env';
import { storedReport } from '../support/report-fixtures';
import { testConfig } from '../support/test-config';

// EA3-A4 sobre PostgreSQL: completitud del monitoreo y solapamiento de alertas. El mismo conjunto
// sintético y reproducible se guarda en memoria y en PostgreSQL y se comparan los resultados del
// servicio real (ServerHistoryService) y de listAlerts. Solo esquemas temporales t_* en
// followup_test; nada permanente.

const BASE = '2026-11-20T00:00:00.000Z';
const plus = (iso: string, ms: number) =>
  new Date(Date.parse(iso) + ms).toISOString();
const at = (seconds: number) => plus(BASE, seconds * 1000);
const MEMORY_ONLY = 'history-since-process-start';

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample(
  daemonId: string,
  timestamp: string,
  intervalMs = 30_000,
): StoredReport {
  return storedReport({
    daemonId,
    intervalMs,
    sentAt: timestamp,
    receivedAt: plus(timestamp, 500),
    clockSkewMs: 500,
    resources: { timestamp },
  });
}

/** El resultado sin la limitación propia de la memoria (que no cambia ningún cálculo). */
function comparable(view: CompletenessView) {
  const { limitations, ...rest } = view;
  return { ...rest, limitations: limitations.filter((l) => l !== MEMORY_ONLY) };
}

let schema: string;
let clock: FakeClock;
let pgStore: PostgresTelemetryStore;
let memStore: InMemoryTelemetryStore;
let pgService: ServerHistoryService;
let memService: ServerHistoryService;

async function saveBoth(reports: StoredReport[]): Promise<void> {
  for (const report of reports) {
    await pgStore.saveReport(report);
    await memStore.saveReport(report);
  }
}

async function counts(): Promise<Record<string, number>> {
  return withTestClient(async (client) => {
    const out: Record<string, number> = {};
    for (const table of ['servers', 'reports', 'alerts']) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${schema}.${table}`,
      );
      out[table] = rows[0].n;
    }
    return out;
  });
}

beforeAll(async () => {
  schema = await createMigratedSchema('complet');
});

afterAll(async () => {
  await dropTestSchema(schema);
});

beforeEach(async () => {
  clock = new FakeClock(plus(BASE, 30 * 86_400_000));
  pgStore = new PostgresTelemetryStore({
    pool: createTestPool(schema),
    maxServers: 50,
    schemaTable: `${schema}.schemaversion`,
    startupAttempts: 1,
    retention: { days: 30, clock, intervalMs: 0, keepLatest: 5 },
  });
  await pgStore.onModuleInit();
  memStore = new InMemoryTelemetryStore({
    historyLimit: 100_000,
    maxServers: 50,
  });
  pgService = new ServerHistoryService(pgStore, clock);
  memService = new ServerHistoryService(memStore, clock);
});

afterEach(async () => {
  // La prueba por HTTP ya lo cerró con app.close().
  await pgStore.onModuleDestroy().catch(() => {});
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
});

describe('completitud del monitoreo: PostgreSQL y equivalencia con memoria (EA3-A4)', () => {
  it('ESC-01, ESC-02 y ESC-03 en PostgreSQL, con los mismos resultados que en memoria', async () => {
    const every30 = (from: number, to: number) =>
      Array.from({ length: (to - from) / 30 }, (_, i) => from + i * 30);
    await saveBoth(
      [-30, ...every30(0, 300)].map((s) => sample('esc-01', at(s))),
    );
    await saveBoth(
      [-30, ...every30(0, 300).filter((s) => s !== 90 && s !== 180)].map((s) =>
        sample('esc-02', at(s)),
      ),
    );
    await saveBoth([sample('esc-03', at(-30))]);
    const range = { from: at(0), to: at(300) };
    const expected = {
      'esc-01': {
        expectedSamples: 10,
        missingSamples: 0,
        completenessPct: 100,
      },
      'esc-02': { expectedSamples: 10, missingSamples: 2, completenessPct: 80 },
      'esc-03': { expectedSamples: 10, missingSamples: 10, completenessPct: 0 },
    };
    for (const [device, values] of Object.entries(expected)) {
      const pg = await pgService.completeness(device, range);
      expect(pg).toMatchObject({ evaluation: 'full', ...values });
      expect(pg.limitations).toEqual([]);
      expect(comparable(await memService.completeness(device, range))).toEqual(
        pg,
      );
    }
  });

  it('conjunto sintético reproducible (huecos, reintentos, cambios de intervalo, milisegundos): resultados idénticos en todos los rangos', async () => {
    const random = rng(20261130);
    const devices = ['cam-01', 'cam-02', 'pc-01', 'pc-02'];
    const reports: StoredReport[] = [];
    for (const device of devices) {
      let t = Date.parse(BASE) + Math.floor(random() * 30_000);
      let interval = 30_000;
      for (let i = 0; i < 400; i += 1) {
        const roll = random();
        if (roll < 0.03) {
          t += interval * (2 + Math.floor(random() * 20)); // período sin reportes
        } else if (roll < 0.06) {
          interval = interval === 30_000 ? 60_000 : 30_000; // cambio de intervalo
        }
        reports.push(sample(device, new Date(t).toISOString(), interval));
        if (random() < 0.04) {
          // Reintento temprano (muestra adicional) a pocos segundos.
          const extra = t + 1_000 + Math.floor(random() * 5_000);
          reports.push(sample(device, new Date(extra).toISOString(), interval));
          t = extra;
        }
        t += interval + Math.floor(random() * 400) - 200; // fluctuación
      }
    }
    await saveBoth(reports);

    const ranges: { from: string; to: string }[] = [
      { from: plus(BASE, -3_600_000), to: plus(BASE, 4 * 3_600_000) },
      { from: plus(BASE, 3_600_000), to: plus(BASE, 2 * 3_600_000) },
      { from: plus(BASE, 1_234), to: plus(BASE, 5_678_901) },
      { from: plus(BASE, 10 * 3_600_000), to: plus(BASE, 11 * 3_600_000) },
      { from: plus(BASE, -86_400_000), to: plus(BASE, -3_600_000) },
    ];
    // Bordes exactos en muestras reales: from incluido y to excluido.
    const pc01 = reports.filter((r) => r.daemonId === 'pc-01');
    ranges.push({
      from: pc01[50].resources.timestamp,
      to: pc01[120].resources.timestamp,
    });
    let compared = 0;
    for (const nowOffset of [12 * 3_600_000, 2 * 3_600_000]) {
      clock.set(plus(BASE, nowOffset));
      for (const device of devices) {
        // Con now = 2 h, varios rangos llegan al futuro o empiezan después de now.
        for (const range of ranges) {
          const pg = await pgService.completeness(device, range);
          const mem = await memService.completeness(device, range);
          expect(comparable(mem)).toEqual(pg);
          expect(mem.limitations).toContain(MEMORY_ONLY);
          compared += 1;
        }
      }
    }
    expect(compared).toBe(2 * devices.length * ranges.length);
    // El conjunto ejercita lo que pretende.
    const all = await Promise.all(
      devices.map((d) =>
        pgService.completeness(d, {
          from: plus(BASE, -3_600_000),
          to: plus(BASE, 4 * 3_600_000),
        }),
      ),
    );
    expect(all.some((r) => r.estimated)).toBe(true);
    expect(all.some((r) => (r.additionalSamples ?? 0) > 0)).toBe(true);
    expect(all.some((r) => r.gapCount > 0)).toBe(true);
  });

  it('el borde del rango es exacto al milisegundo ([from, to))', async () => {
    await saveBoth(
      ['00:00:00.000', '00:00:30.001', '00:01:00.002'].map((time) =>
        sample('ms-01', `2026-11-20T${time}Z`),
      ),
    );
    const view = await pgService.completeness('ms-01', {
      from: '2026-11-20T00:00:30.001Z',
      to: '2026-11-20T00:01:00.002Z',
    });
    expect(view.availableSamples).toBe(1);
    expect(
      comparable(
        await memService.completeness('ms-01', {
          from: '2026-11-20T00:00:30.001Z',
          to: '2026-11-20T00:01:00.002Z',
        }),
      ),
    ).toEqual(view);
  });

  it('cambio de intervalo según interval_ms guardado por reporte (30 s → 60 s), sin inventar el instante del cambio', async () => {
    await saveBoth([
      ...[-30, 0, 30, 60].map((s) => sample('int-01', at(s))),
      ...[120, 180, 240].map((s) => sample('int-01', at(s), 60_000)),
    ]);
    const view = await pgService.completeness('int-01', {
      from: at(0),
      to: at(300),
    });
    expect(view).toMatchObject({
      declaredIntervalsMs: [30_000, 60_000],
      estimated: true,
      missingSamples: 0,
      limitations: ['interval-changed'],
    });
  });

  it('retención real (purga): lo purgado no cuenta como faltante; ESC-05 parcial y ESC-04 indeterminado', async () => {
    // Del 20 al 22 de noviembre, una muestra cada 6 h; luego nada. La purga a 30 días conserva
    // las 5 más recientes (keepLatest).
    const inserted: string[] = [];
    for (let h = 0; h < 72; h += 6) {
      const ts = plus(BASE, h * 3_600_000);
      clock.set(plus(ts, 1000));
      await pgStore.saveReport(sample('ret-01', ts, 6 * 3_600_000));
      inserted.push(ts);
    }
    clock.set('2026-12-29T00:00:00.000Z');
    expect((await pgStore.purgeExpired()).deletedReports).toBe(12 - 5);
    const oldest = inserted[7];

    const partial = await pgService.completeness('ret-01', {
      from: plus(BASE, 0),
      to: plus(BASE, 72 * 3_600_000),
    });
    expect(partial).toMatchObject({
      evaluated: { from: oldest, to: plus(BASE, 72 * 3_600_000) },
      evaluation: 'partial',
      availableSamples: 5,
      expectedSamples: 5,
      missingSamples: 0,
      completenessPct: 100,
      limitations: ['history-starts-within-range'],
      availability: { rangeRetention: 'partially-retained' },
    });

    const purged = await pgService.completeness('ret-01', {
      from: plus(BASE, 0),
      to: oldest,
    });
    expect(purged).toMatchObject({
      evaluated: null,
      evaluation: 'indeterminate',
      completenessPct: null,
      missingSamples: null,
      limitations: ['no-history-for-range'],
      availability: { rangeRetention: 'not-retained' },
    });
  });

  it('ESC-03 con evidencia: después de lo conservado, el silencio sí es faltante (rango retained)', async () => {
    for (let h = 0; h < 24; h += 6) {
      await pgStore.saveReport(
        sample('sil-01', plus(BASE, h * 3_600_000), 6 * 3_600_000),
      );
    }
    clock.set(plus(BASE, 10 * 86_400_000));
    const view = await pgService.completeness('sil-01', {
      from: plus(BASE, 24 * 3_600_000),
      to: plus(BASE, 48 * 3_600_000),
    });
    // Ancla a las 18:00 del 20; faltan 00:00, 06:00, 12:00 y 18:00 del 21.
    expect(view).toMatchObject({
      evaluation: 'full',
      expectedSamples: 4,
      missingSamples: 4,
      completenessPct: 0,
      availability: { rangeRetention: 'retained' },
    });
  });

  it('solo lee: no crea dispositivos, reportes ni alertas; un dispositivo inexistente es 404', async () => {
    await saveBoth([0, 30, 90].map((s) => sample('ro-01', at(s))));
    const before = await counts();
    await pgService.completeness('ro-01', { from: at(0), to: at(300) });
    await expect(
      pgService.completeness('no-existe', { from: at(0), to: at(300) }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await counts()).toEqual(before);
  });

  it('rendimiento: 7 días a 30 s (20 160 muestras) recorren la clave primaria existente, sin índices nuevos', async () => {
    const DAYS = 7;
    await withTestClient(async (client) => {
      await client.query(
        `INSERT INTO ${schema}.servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
         VALUES ('perf-01', $1, $1, 30000), ('perf-02', $1, $1, 30000)`,
        [BASE],
      );
      // Dos dispositivos; perf-01 con un hueco de 1 h el tercer día.
      await client.query(
        `INSERT INTO ${schema}.reports (daemon_id, measured_at, sent_at, received_at, interval_ms,
           clock_skew_ms, schema_version, cpu_usage_percent, memory_usage_percent, disk_usage_percent)
         SELECT d, t, t, t + interval '500 milliseconds', 30000, 500, 1, 20, 40, 60
         FROM unnest(ARRAY['perf-01', 'perf-02']) AS d,
              generate_series($1::timestamptz, $1::timestamptz + make_interval(days => ${DAYS}) - interval '30 seconds',
                              interval '30 seconds') AS t
         WHERE NOT (d = 'perf-01' AND t >= $1::timestamptz + interval '2 days'
                    AND t < $1::timestamptz + interval '2 days 1 hour')`,
        [BASE],
      );
      await client.query(`ANALYZE ${schema}.reports`);
      const plan = (
        await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
           SELECT * FROM (
             SELECT measured_at, interval_ms FROM ${schema}.reports
             WHERE daemon_id = 'perf-01' AND measured_at >= '${BASE}'
               AND measured_at < '${plus(BASE, DAYS * 86_400_000)}'
             ORDER BY measured_at DESC LIMIT 100001
           ) recent ORDER BY measured_at`,
        )
      ).rows.map((r) => r['QUERY PLAN']);
      console.log(`Plan de listSamplePoints (7 días):\n${plan.join('\n')}`);
      expect(plan.join('\n')).toMatch(
        /Index (Only )?Scan Backward using reports_pkey/,
      );
    });
    clock.set(plus(BASE, DAYS * 86_400_000));
    const started = performance.now();
    const view = await pgService.completeness('perf-01', {
      from: BASE,
      to: plus(BASE, DAYS * 86_400_000),
    });
    const elapsed = performance.now() - started;
    console.log(
      `Completitud de 7 días en PostgreSQL: ${elapsed.toFixed(1)} ms (${view.availableSamples} muestras)`,
    );
    expect(view).toMatchObject({
      // La primera muestra está exactamente en from: se evalúa todo el rango.
      evaluation: 'full',
      availableSamples: DAYS * 2880 - 120,
      missingSamples: 120,
      gapCount: 1,
    });
    expect(elapsed).toBeLessThan(5000);
  });

  it('por HTTP con PostgreSQL: 200 con el contrato y 400 por rango inválido', async () => {
    await saveBoth(
      [-30, 0, 30, 60, 150, 180].map((s) => sample('http-01', at(s))),
    );
    const alertPool = createTestPool(schema);
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000' })),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .overrideProvider(TELEMETRY_STORE)
      .useValue(pgStore as TelemetryStore)
      .overrideProvider(ALERT_STORE)
      .useValue(new PostgresAlertStore(alertPool))
      .compile();
    const app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);
    await app.init();
    try {
      const { body } = await request(app.getHttpServer())
        .get(`/api/v1/servers/http-01/completeness?from=${at(0)}&to=${at(300)}`)
        .expect(200);
      // Faltan 90 y 120 (tramo 60 → 150) y 210, 240 y 270 (tramo final).
      expect(body).toMatchObject({
        daemonId: 'http-01',
        availableSamples: 5,
        expectedSamples: 10,
        missingSamples: 5,
        completenessPct: 50,
        gapCount: 2,
        limitations: [],
      });
      await request(app.getHttpServer())
        .get(`/api/v1/servers/http-01/completeness?from=${at(10)}&to=${at(0)}`)
        .expect(400);
    } finally {
      await app.close();
      await alertPool.end().catch(() => {});
    }
  });
});

describe('solapamiento de alertas: equivalencia memoria / PostgreSQL (EA3-A4)', () => {
  const DEVICES = ['srv-a', 'srv-b', 'srv-c', 'srv-d'];
  const KINDS: AlertKind[] = [
    'cpu_high',
    'memory_high',
    'disk_high',
    'offline',
  ];
  let alertPool: Pool;
  let pg: PostgresAlertStore;
  let mem: InMemoryAlertStore;

  function uuidFrom(random: () => number): string {
    const hex = Array.from({ length: 32 }, () =>
      Math.floor(random() * 16).toString(16),
    ).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  /** 240 alertas con resoluciones variadas, incluidas algunas de duración cero. */
  async function seed(stores: AlertStore[]): Promise<void> {
    const random = rng(4242);
    for (let step = 0; step < 60; step += 1) {
      const detectedAt = plus(BASE, step * 7_000 + (step % 3));
      for (let k = 0; k < 4; k += 1) {
        const daemonId = DEVICES[(step + k) % 4];
        const kind = KINDS[k];
        const id = uuidFrom(random);
        const zero = random() < 0.1;
        const resolveLater = random() < 0.5;
        for (const store of stores) {
          await store.resolveAlert(daemonId, kind, detectedAt);
          await store.openAlert({
            id,
            daemonId,
            kind,
            severity: kind === 'offline' ? 'critical' : 'warning',
            detectedAt,
            observedValue: kind === 'offline' ? null : 90,
            threshold: kind === 'offline' ? null : 85,
          });
          if (zero) await store.resolveAlert(daemonId, kind, detectedAt);
          else if (resolveLater && step % 5 === 0) {
            await store.resolveAlert(daemonId, kind, plus(detectedAt, 3_500));
          }
        }
      }
    }
  }

  beforeAll(() => {
    alertPool = createTestPool(schema);
  });

  afterAll(async () => {
    await alertPool.end().catch(() => {});
  });

  beforeEach(async () => {
    await withTestClient(async (client) => {
      for (const id of DEVICES) {
        await client.query(
          `INSERT INTO ${schema}.servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
           VALUES ($1, $2, $2, 30000)`,
          [id, BASE],
        );
      }
    });
    pg = new PostgresAlertStore(alertPool);
    mem = new InMemoryAlertStore();
  });

  it('el conjunto tiene alertas de duración cero, activas y resueltas', async () => {
    await seed([pg, mem]);
    const all = await pg.listAlerts();
    expect(all).toHaveLength(240);
    expect(all.some((a) => a.resolvedAt === a.detectedAt)).toBe(true);
    expect(all.some((a) => a.resolvedAt === null)).toBe(true);
  });

  it('mismos resultados y mismas páginas para períodos con bordes en detecciones, resoluciones y alertas de duración cero', async () => {
    await seed([pg, mem]);
    const all = await mem.listAlerts();
    const zero = all.find((a) => a.resolvedAt === a.detectedAt);
    const resolved = all.find(
      (a) => a.resolvedAt !== null && a.resolvedAt !== a.detectedAt,
    );
    if (zero === undefined || resolved === undefined) throw new Error('datos');
    const queries: ListAlertsQuery[] = [
      { activeFrom: plus(BASE, 70_000), activeTo: plus(BASE, 140_000) },
      { activeFrom: zero.detectedAt, activeTo: plus(zero.detectedAt, 1) },
      { activeFrom: plus(zero.detectedAt, -1), activeTo: zero.detectedAt },
      { activeFrom: resolved.resolvedAt as string },
      { activeTo: resolved.detectedAt },
      {
        activeFrom: plus(BASE, 100_000),
        activeTo: plus(BASE, 300_000),
        status: 'resolved',
        daemonId: 'srv-b',
      },
      {
        activeFrom: plus(BASE, 100_000),
        from: plus(BASE, 50_000),
        to: plus(BASE, 200_001),
        kind: 'offline',
      },
    ];
    for (const query of queries) {
      expect(await pg.listAlerts(query)).toEqual(await mem.listAlerts(query));
      for (const limit of [1, 4, 25]) {
        let after: ListAlertsQuery['after'];
        for (let page = 0; page < 300; page += 1) {
          const a = await pg.listAlerts({ ...query, limit, after });
          const b = await mem.listAlerts({ ...query, limit, after });
          expect(a).toEqual(b);
          if (a.length < limit) break;
          const last = a[a.length - 1];
          after = { detectedAt: last.detectedAt, id: last.id };
        }
      }
    }
  });
});
