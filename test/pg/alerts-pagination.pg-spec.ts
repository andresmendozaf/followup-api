import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CLOCK } from '../../src/common/clock';
import {
  ALERT_STORE,
  AlertKind,
  AlertStore,
  ListAlertsQuery,
  StoredAlert,
} from '../../src/storage/alert-store';
import { InMemoryAlertStore } from '../../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../../src/storage/in-memory-telemetry-store';
import { PostgresAlertStore } from '../../src/storage/postgres-alert-store';
import { TELEMETRY_STORE } from '../../src/storage/telemetry-store';
import { ALERT_T0 } from '../support/alert-store-contract';
import { FakeClock } from '../support/fake-clock';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  withTestClient,
} from '../support/pg-test-env';
import { isoPlus } from '../support/report-fixtures';
import { testConfig } from '../support/test-config';

// EA3-A3 sobre PostgreSQL: el mismo conjunto sintético y reproducible de alertas se carga en
// memoria y en PostgreSQL, y se comparan recorridos completos por cursor (después) con varios
// filtros y límites. Incluye muchos empates de detectedAt, UUID con letras a–f, una posición cuya
// alerta desaparece, cambios entre páginas, precisión de milisegundos y la API por HTTP.

const DEVICES = ['srv-a', 'srv-b', 'srv-c', 'srv-d'];
const KINDS: AlertKind[] = ['cpu_high', 'memory_high', 'disk_high', 'offline'];

let schema: string;
let pool: Pool;
let pg: PostgresAlertStore;
let mem: InMemoryAlertStore;

// Generador reproducible (mulberry32) y UUID v4 en minúsculas derivados de él.
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function uuidFrom(random: () => number): string {
  const hex = Array.from({ length: 32 }, () =>
    Math.floor(random() * 16).toString(16),
  ).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 240 alertas: 60 instantes de detección con 4 alertas cada uno (empates), en 4 dispositivos y
 * 4 tipos; una de cada tipo y dispositivo queda activa al final, el resto resueltas.
 */
async function seed(stores: AlertStore[]): Promise<StoredAlert[]> {
  const random = rng(20261129);
  let created: StoredAlert[] = [];
  for (let step = 0; step < 60; step += 1) {
    const seconds = step * 7 + (step % 3) * 0.001; // algunos con milisegundos
    for (let k = 0; k < 4; k += 1) {
      const daemonId = DEVICES[(step + k) % 4];
      const kind = KINDS[k];
      const input = {
        id: uuidFrom(random),
        daemonId,
        kind,
        severity:
          kind === 'offline' ? ('critical' as const) : ('warning' as const),
        detectedAt: isoPlus(ALERT_T0, seconds),
        observedValue: kind === 'offline' ? null : 90,
        threshold: kind === 'offline' ? null : 85,
      };
      for (const store of stores) {
        // Resuelve la activa anterior del mismo dispositivo y tipo antes de abrir otra.
        await store.resolveAlert(daemonId, kind, input.detectedAt);
        await store.openAlert(input);
      }
    }
  }
  created = await stores[0].listAlerts();
  return created;
}

async function walk(
  store: AlertStore,
  query: ListAlertsQuery,
  limit: number,
): Promise<string[]> {
  const ids: string[] = [];
  let after: ListAlertsQuery['after'];
  for (let page = 0; page < 1000; page += 1) {
    // Como el servicio: limit + 1 para saber si hay más; la posición es la última devuelta.
    const found = await store.listAlerts({ ...query, after, limit: limit + 1 });
    const pageItems = found.slice(0, limit);
    ids.push(...pageItems.map((a) => a.id));
    if (found.length <= limit) break;
    const last = pageItems[pageItems.length - 1];
    after = { detectedAt: last.detectedAt, id: last.id };
  }
  return ids;
}

beforeAll(async () => {
  schema = await createMigratedSchema('alertpag');
  pool = createTestPool(schema);
  await withTestClient(async (client) => {
    for (const id of DEVICES) {
      await client.query(
        `INSERT INTO ${schema}.servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
         VALUES ($1, $2, $2, 30000)`,
        [id, ALERT_T0],
      );
    }
  });
});

afterAll(async () => {
  await pool.end().catch(() => {});
  await dropTestSchema(schema);
});

beforeEach(async () => {
  await withTestClient((client) => client.query(`TRUNCATE ${schema}.alerts`));
  pg = new PostgresAlertStore(pool);
  mem = new InMemoryAlertStore();
});

describe('paginación de alertas: equivalencia memoria / PostgreSQL (EA3-A3)', () => {
  it('el conjunto sintético tiene empates y UUID con letras a–f en las posiciones decisivas', async () => {
    const all = await seed([pg, mem]);
    expect(all).toHaveLength(240);
    expect(new Set(all.map((a) => a.detectedAt)).size).toBe(60);
    // Dentro de cada empate, los ids difieren ya en el primer carácter con letras y dígitos.
    expect(all.some((a) => /^[a-f]/.test(a.id))).toBe(true);
    expect(all.some((a) => /^[0-9]/.test(a.id))).toBe(true);
  });

  it.each([
    ['sin filtros', {}],
    ['status=active', { status: 'active' as const }],
    ['status=resolved', { status: 'resolved' as const }],
    ['daemonId=srv-b', { daemonId: 'srv-b' }],
    [
      'kind=offline + severity=critical',
      { kind: 'offline' as const, severity: 'critical' as const },
    ],
    [
      'daemonId + status=resolved + from/to inclusivos',
      {
        daemonId: 'srv-c',
        status: 'resolved' as const,
        from: isoPlus(ALERT_T0, 70.001),
        to: isoPlus(ALERT_T0, 300.002),
      },
    ],
    [
      'from = to sobre un instante con empate',
      { from: isoPlus(ALERT_T0, 140.002), to: isoPlus(ALERT_T0, 140.002) },
    ],
  ])(
    '%s: mismo orden, mismas páginas y misma secuencia completa',
    async (_label, query) => {
      await seed([pg, mem]);
      const reference = (await mem.listAlerts(query)).map((a) => a.id);
      // Comparación de listados completos (sin paginar), objeto por objeto.
      expect(await pg.listAlerts(query)).toEqual(await mem.listAlerts(query));
      for (const limit of [1, 3, 7, 50, 500]) {
        const a = await walk(pg, query, limit);
        const b = await walk(mem, query, limit);
        expect(a).toEqual(b);
        expect(a).toEqual(reference);
        expect(new Set(a).size).toBe(a.length);
      }
    },
  );

  it('cada página es igual en ambos almacenamientos (mismos elementos y límites)', async () => {
    await seed([pg, mem]);
    let after: ListAlertsQuery['after'];
    for (let page = 0; page < 30; page += 1) {
      const a = await pg.listAlerts({ limit: 9, after });
      const b = await mem.listAlerts({ limit: 9, after });
      expect(a).toEqual(b);
      if (a.length < 9) break;
      const last = a[a.length - 1];
      after = { detectedAt: last.detectedAt, id: last.id };
    }
  });

  it('la alerta usada como posición desaparece: la página siguiente continúa sin omisiones', async () => {
    const all = await seed([pg]);
    const page1 = await pg.listAlerts({ limit: 10 });
    const position = page1[9];
    await withTestClient((client) =>
      client.query(`DELETE FROM ${schema}.alerts WHERE id = $1`, [position.id]),
    );
    const page2 = await pg.listAlerts({
      limit: 10,
      after: { detectedAt: position.detectedAt, id: position.id },
    });
    expect(page2.map((a) => a.id)).toEqual(all.slice(10, 20).map((a) => a.id));
  });

  it('cambios entre páginas: resolver una alerta pendiente la quita de status=active; nunca hay duplicados', async () => {
    await seed([pg]);
    const page1 = await pg.listAlerts({ status: 'active', limit: 2 });
    const pending = (await pg.listAlerts({ status: 'active' }))[3];
    await pg.resolveAlert(
      pending.daemonId,
      pending.kind,
      isoPlus(ALERT_T0, 999),
    );
    const last = page1[1];
    const rest = await pg.listAlerts({
      status: 'active',
      after: { detectedAt: last.detectedAt, id: last.id },
    });
    const ids = [...page1, ...rest].map((a) => a.id);
    expect(ids).not.toContain(pending.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('precisión: todo lo que escribe el almacenamiento tiene milisegundos exactos (sin microsegundos)', async () => {
    await seed([pg]);
    const { rows } = await withTestClient((client) =>
      client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${schema}.alerts
         WHERE (extract(microseconds FROM detected_at)::bigint % 1000) <> 0
            OR (resolved_at IS NOT NULL AND (extract(microseconds FROM resolved_at)::bigint % 1000) <> 0)`,
      ),
    );
    expect(rows[0].n).toBe(0);
    // Ida y vuelta: el ISO devuelto por pg (Date, ms) vuelve a seleccionar exactamente la misma fila.
    const [first] = await pg.listAlerts({ limit: 1 });
    const { rows: same } = await withTestClient((client) =>
      client.query<{ id: string }>(
        `SELECT id FROM ${schema}.alerts WHERE detected_at = $1 AND id = $2`,
        [first.detectedAt, first.id],
      ),
    );
    expect(same.map((r) => r.id)).toEqual([first.id]);
  });

  it('parametrización: un cursor con id malicioso se rechaza antes del SQL y no altera la tabla', async () => {
    await seed([pg]);
    await expect(
      pg.listAlerts({
        after: { detectedAt: ALERT_T0, id: "x'); DROP TABLE alerts; --" },
      }),
    ).rejects.toThrow(RangeError);
    expect(await pg.listAlerts()).toHaveLength(240);
  });
});

describe('GET /api/v1/alerts con cursor sobre PostgreSQL (e2e, EA3-A3)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000' })),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(new FakeClock('2026-10-31T21:00:00.000Z'))
      .overrideProvider(TELEMETRY_STORE)
      .useValue(
        new InMemoryTelemetryStore({ historyLimit: 10, maxServers: 10 }),
      )
      .overrideProvider(ALERT_STORE)
      .useValue(pg)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('recorrido completo por HTTP con limit 7: misma secuencia que la memoria, sin duplicados ni omisiones', async () => {
    const all = await seed([pg, mem]);
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs: string = `?limit=7${cursor ? `&before=${cursor}` : ''}`;
      const { body } = await request(app.getHttpServer())
        .get(`/api/v1/alerts${qs}`)
        .expect(200);
      ids.push(...body.alerts.map((a: { id: string }) => a.id));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBe(Math.ceil(240 / 7));
    expect(ids).toEqual(all.map((a) => a.id));
    expect(ids).toEqual((await mem.listAlerts()).map((a) => a.id));
  });

  it('consultas del Dashboard y dispositivo inexistente: forma y nextCursor', async () => {
    await seed([pg]);
    const active = await request(app.getHttpServer())
      .get('/api/v1/alerts?status=active&limit=500')
      .expect(200);
    expect(active.body.alerts).toHaveLength(16);
    expect(active.body.nextCursor).toBeNull();
    const resolved = await request(app.getHttpServer())
      .get('/api/v1/alerts?status=resolved&limit=20')
      .expect(200);
    expect(resolved.body.alerts).toHaveLength(20);
    expect(resolved.body.nextCursor).toEqual(expect.any(String));
    const none = await request(app.getHttpServer())
      .get('/api/v1/alerts?daemonId=no-existe')
      .expect(200);
    expect(none.body).toEqual({
      generatedAt: '2026-10-31T21:00:00.000Z',
      alerts: [],
      nextCursor: null,
    });
  });
});
