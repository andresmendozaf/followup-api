import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../src/common/storage-unavailable.filter';
import {
  CURSOR_MISMATCH_MESSAGE,
  INVALID_CURSOR_MESSAGE,
  RANGE_ORDER_MESSAGE,
} from '../src/servers/history/history-rules';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import {
  StorageUnavailableError,
  TELEMETRY_STORE,
} from '../src/storage/telemetry-store';
import { FakeClock } from './support/fake-clock';
import { reportBody, storedReport } from './support/report-fixtures';
import {
  AUTH_HEADER,
  DASHBOARD_AUTH_HEADER,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

// EA3-A2: GET /api/v1/servers/:daemonId/reports y GET /api/v1/servers/:daemonId/statistics, con
// almacenamiento en memoria y reloj controlado. Los valores esperados se calculan a mano en cada
// prueba, no con el código que se prueba. La equivalencia con PostgreSQL la cubre la suite de
// contrato de TelemetryStore (test/support/telemetry-store-contract.ts) en test:pg.

const NOW = '2026-11-26T13:00:00.000Z';
const DEVICE = 'pc-01';
const ms = (iso: string, delta: number) =>
  new Date(Date.parse(iso) + delta).toISOString();

describe('Histórico y estadísticas por dispositivo (EA3-A2) (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let store: InMemoryTelemetryStore;

  async function start(
    env: Record<string, string> = {},
    historyLimit = 5000,
  ): Promise<void> {
    clock = new FakeClock(NOW);
    store = new InMemoryTelemetryStore({ historyLimit, maxServers: 100 });
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(
          testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000', ...env }),
        ),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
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

  /** Guarda una muestra directamente en el almacenamiento (los GET solo leen). */
  async function save(
    timestamp: string,
    values: { cpu?: number; memory?: number; disk?: number } = {},
    daemonId = DEVICE,
  ): Promise<void> {
    await store.saveReport(
      storedReport({
        daemonId,
        sentAt: timestamp,
        receivedAt: ms(timestamp, 1000),
        resources: {
          cpuUsagePercent: values.cpu ?? 10,
          memoryUsagePercent: values.memory ?? 20,
          diskUsagePercent: values.disk ?? 30,
          timestamp,
        },
      }),
    );
  }

  /** n muestras cada 30 s desde `first`. Devuelve sus timestamps. */
  async function series(
    n: number,
    first = '2026-11-26T12:00:00.000Z',
    daemonId = DEVICE,
  ): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const ts = ms(first, i * 30_000);
      // EA3-A5: % 100 mantiene el porcentaje en 0…100 (restricción de reports); igual para i < 100.
      await save(ts, { cpu: i % 100 }, daemonId);
      out.push(ts);
    }
    return out;
  }

  const get = (path: string, auth?: string) => {
    const req = request(app.getHttpServer()).get(`/api/v1/servers/${path}`);
    return auth === undefined ? req : req.set('Authorization', auth);
  };
  const timestamps = (body: {
    reports: { resources: { timestamp: string } }[];
  }) => body.reports.map((r) => r.resources.timestamp);

  describe('GET /servers/:daemonId/reports', () => {
    beforeEach(() => start());

    it('1, 5, 11. dispositivo con reportes: rango válido, orden descendente y la forma de latestReport', async () => {
      const all = await series(10);
      const { body } = await get(
        `${DEVICE}/reports?from=2026-11-26T12:00:00Z&to=2026-11-26T12:05:00Z`,
      ).expect(200);

      expect(body.daemonId).toBe(DEVICE);
      expect(body.from).toBe('2026-11-26T12:00:00.000Z');
      expect(body.to).toBe('2026-11-26T12:05:00.000Z');
      expect(timestamps(body)).toEqual([...all].reverse());
      expect(body.nextCursor).toBeNull();
      expect(body.reports[0]).toEqual({
        sentAt: all[9],
        receivedAt: ms(all[9], 1000),
        clockSkewMs: 4988,
        resources: {
          cpuUsagePercent: 9,
          memoryUsagePercent: 20,
          diskUsagePercent: 30,
          timestamp: all[9],
        },
      });
      // Misma forma (mismas claves) que latestReport de GET /api/v1/servers.
      const servers = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(Object.keys(body.reports[0]).sort()).toEqual(
        Object.keys(servers.body.servers[0].latestReport).sort(),
      );
    });

    it('2. dispositivo inexistente: 404 y la consulta no lo crea', async () => {
      const { body } = await get('no-existe/reports').expect(404);
      expect(body).toEqual({
        statusCode: 404,
        error: 'Not Found',
        message: [
          'No existe el dispositivo no-existe: no ha enviado ningún reporte aceptado',
        ],
      });
      const servers = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(servers.body.servers).toEqual([]);
    });

    it.each(['con%20espacio', 'a'.repeat(65), 'mal$id'])(
      '3. identificador inválido (%s): 400',
      async (id) => {
        const { body } = await get(`${id}/reports`).expect(400);
        expect(body.message[0]).toMatch(/^daemonId debe tener entre 1 y 64/);
      },
    );

    it('4. dispositivo existente sin reportes en el período: 200 con colección vacía', async () => {
      await series(3);
      const { body } = await get(
        `${DEVICE}/reports?from=2026-11-26T08:00:00Z&to=2026-11-26T09:00:00Z`,
      ).expect(200);
      expect(body.reports).toEqual([]);
      expect(body.nextCursor).toBeNull();
    });

    it.each([
      ['6. invertido', 'from=2026-11-26T12:05:00Z&to=2026-11-26T12:00:00Z'],
      ['7. vacío', 'from=2026-11-26T12:00:00Z&to=2026-11-26T12:00:00Z'],
    ])('rango %s: 400', async (_label, qs) => {
      await series(1);
      const { body } = await get(`${DEVICE}/reports?${qs}`).expect(400);
      expect(body.message).toEqual([RANGE_ORDER_MESSAGE]);
    });

    it.each([
      'from=2026-11-26',
      'from=2026-11-26T12:00:00%2B00:00',
      'to=2026-02-30T12:00:00Z',
      'from=ayer',
    ])('8. fecha inválida (%s): 400', async (qs) => {
      await series(1);
      const { body } = await get(`${DEVICE}/reports?${qs}`).expect(400);
      expect(body.message[0]).toMatch(/debe ser una fecha real/);
    });

    it('9, 10. from se incluye y to se excluye exactamente', async () => {
      const all = await series(5); // 12:00:00 … 12:02:00
      const { body } = await get(
        `${DEVICE}/reports?from=${all[1]}&to=${all[3]}`,
      ).expect(200);
      expect(timestamps(body)).toEqual([all[2], all[1]]);
    });

    it('valores predeterminados: sin from ni to, las últimas 24 h según el reloj de la API', async () => {
      await save(ms(NOW, -24 * 3600_000 - 1)); // justo antes de la ventana
      await save(ms(NOW, -24 * 3600_000)); // inicio inclusivo
      await save(ms(NOW, -1));
      const { body } = await get(`${DEVICE}/reports`).expect(200);
      expect(body.from).toBe('2026-11-25T13:00:00.000Z');
      expect(body.to).toBe(NOW);
      expect(timestamps(body)).toEqual([
        ms(NOW, -1),
        '2026-11-25T13:00:00.000Z',
      ]);
    });

    it('12, 13. límite predeterminado 100 y máximo 2880', async () => {
      // 150 muestras cada 30 s desde 11:45:00: la última (12:59:30) queda antes de NOW (13:00),
      // así todas están dentro de la ventana predeterminada de 24 h.
      await series(150, '2026-11-26T11:45:00.000Z');
      const first = await get(`${DEVICE}/reports`).expect(200);
      expect(first.body.reports).toHaveLength(100);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const max = await get(`${DEVICE}/reports?limit=2880`).expect(200);
      expect(max.body.reports).toHaveLength(150);
      expect(max.body.nextCursor).toBeNull();
    });

    it.each(['0', '2881', 'abc', '1.5', '-1', '1e2'])(
      '14. límite inválido (%s): 400',
      async (limit) => {
        await series(1);
        const { body } = await get(`${DEVICE}/reports?limit=${limit}`).expect(
          400,
        );
        expect(body.message).toEqual([
          'limit debe ser un entero entre 1 y 2880',
        ]);
      },
    );

    it('15, 16. varias páginas sin duplicados ni pérdidas; la última tiene nextCursor null', async () => {
      const all = await series(10);
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const qs: string =
          cursor === null ? 'limit=4' : `limit=4&before=${cursor}`;
        const { body } = await get(`${DEVICE}/reports?${qs}`).expect(200);
        seen.push(...timestamps(body));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor !== null);

      expect(pages).toBe(3);
      expect(seen).toEqual([...all].reverse());
      expect(new Set(seen).size).toBe(10);
    });

    it('una página exactamente llena sin más datos: nextCursor null (se piden limit + 1)', async () => {
      await series(4);
      const { body } = await get(`${DEVICE}/reports?limit=4`).expect(200);
      expect(body.reports).toHaveLength(4);
      expect(body.nextCursor).toBeNull();
    });

    it('el cursor conserva el rango de la primera consulta aunque el reloj avance', async () => {
      await series(6);
      const page1 = await get(`${DEVICE}/reports?limit=3`).expect(200);
      clock.advance(3600_000);
      const page2 = await get(
        `${DEVICE}/reports?limit=3&before=${page1.body.nextCursor}`,
      ).expect(200);
      expect([page2.body.from, page2.body.to]).toEqual([
        page1.body.from,
        page1.body.to,
      ]);
      expect(page2.body.reports).toHaveLength(3);
    });

    it.each(['no-es-un-cursor', 'eyJ2IjoyfQ', 'A'.repeat(513)])(
      '17. cursor inválido (%s): 400',
      async (cursor) => {
        await series(1);
        const { body } = await get(`${DEVICE}/reports?before=${cursor}`).expect(
          400,
        );
        expect(body.message.join(' ')).toMatch(
          /before (no es un cursor válido|no puede superar)/,
        );
      },
    );

    it('cursor inválido: el mensaje concreto', async () => {
      await series(1);
      const { body } = await get(`${DEVICE}/reports?before=xyz`).expect(400);
      expect(body.message).toEqual([INVALID_CURSOR_MESSAGE]);
    });

    it('18, 19. cursor usado con otro dispositivo o con otro rango: 400', async () => {
      await series(6);
      await series(6, undefined, 'pc-02');
      const page1 = await get(
        `${DEVICE}/reports?limit=2&from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z`,
      ).expect(200);
      const cursor = page1.body.nextCursor as string;

      for (const path of [
        `pc-02/reports?before=${cursor}`,
        `${DEVICE}/reports?before=${cursor}&from=2026-11-26T12:00:01Z`,
        `${DEVICE}/reports?before=${cursor}&to=2026-11-26T12:30:00Z`,
      ]) {
        const { body } = await get(path).expect(400);
        expect(body.message).toEqual([CURSOR_MISMATCH_MESSAGE]);
      }
      // Con los mismos from y to explícitos, el cursor sirve.
      await get(
        `${DEVICE}/reports?before=${cursor}&from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z`,
      ).expect(200);
    });

    it('20. reportes desordenados recibidos por POST: el histórico los devuelve en orden de la muestra', async () => {
      clock.set('2026-11-26T12:10:00.000Z');
      const post = (timestamp: string) =>
        request(app.getHttpServer())
          .post('/api/v1/reports')
          .set('Authorization', AUTH_HEADER)
          .send(
            reportBody({
              daemonId: DEVICE,
              sentAt: timestamp,
              resources: { timestamp },
            }),
          );
      await post('2026-11-26T12:09:00.000Z').expect(201);
      await post('2026-11-26T12:07:00.000Z').expect(201); // desordenado
      await post('2026-11-26T12:08:00.000Z').expect(201); // desordenado
      const { body } = await get(`${DEVICE}/reports`).expect(200);
      expect(timestamps(body)).toEqual([
        '2026-11-26T12:09:00.000Z',
        '2026-11-26T12:08:00.000Z',
        '2026-11-26T12:07:00.000Z',
      ]);
    });

    it('21. reportes nuevos entre páginas: uno más reciente no aparece; uno desordenado anterior al cursor sí', async () => {
      const all = await series(6); // 12:00:00 … 12:02:30
      const page1 = await get(
        `${DEVICE}/reports?limit=3&to=2026-11-26T12:10:00Z`,
      ).expect(200);
      expect(timestamps(page1.body)).toEqual([all[5], all[4], all[3]]);

      await save('2026-11-26T12:05:00.000Z'); // más reciente que la página 1
      await save('2026-11-26T12:00:45.000Z'); // desordenado, anterior al cursor

      const page2 = await get(
        `${DEVICE}/reports?limit=10&before=${page1.body.nextCursor}`,
      ).expect(200);
      expect(timestamps(page2.body)).toEqual([
        all[2], // 12:01:00
        '2026-11-26T12:00:45.000Z', // desordenado, en su lugar cronológico
        all[1], // 12:00:30
        all[0],
      ]);
    });
  });

  describe('22. retención durante la paginación (memoria con historial limitado)', () => {
    beforeEach(() => start({}, 6));

    it('lo descartado entre páginas no se duplica ni rompe el cursor; availability lo refleja', async () => {
      const all = await series(6);
      const page1 = await get(
        `${DEVICE}/reports?limit=3&from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z`,
      ).expect(200);
      expect(page1.body.availability.rangeRetention).toBe('retained');

      // Dos muestras nuevas descartan las dos más antiguas (límite de 6).
      await save('2026-11-26T12:03:00.000Z');
      await save('2026-11-26T12:03:30.000Z');

      const page2 = await get(
        `${DEVICE}/reports?limit=3&before=${page1.body.nextCursor}`,
      ).expect(200);
      expect(timestamps(page2.body)).toEqual([all[2]]);
      expect(page2.body.nextCursor).toBeNull();
      expect(page2.body.availability).toMatchObject({
        oldestAvailableAt: all[2],
        rangeRetention: 'partially-retained',
      });
    });
  });

  describe('disponibilidad del historial', () => {
    it('dispositivo recién registrado: firstSeenAt y una sola muestra disponible', async () => {
      await start();
      await save('2026-11-26T12:30:00.000Z');
      const { body } = await get(
        `${DEVICE}/reports?from=2026-11-26T12:00:00Z&to=2026-11-26T13:00:00Z`,
      ).expect(200);
      expect(body.availability).toEqual({
        firstSeenAt: '2026-11-26T12:30:01.000Z',
        oldestAvailableAt: '2026-11-26T12:30:00.000Z',
        newestAvailableAt: '2026-11-26T12:30:00.000Z',
        // El rango empieza antes de la primera muestra: no se puede afirmar que esté completo.
        rangeRetention: 'partially-retained',
      });
    });

    it('historial limitado por la memoria: partially-retained, y not-retained si todo el rango es anterior', async () => {
      await start({}, 5);
      const all = await series(10);
      const partial = await get(
        `${DEVICE}/reports?from=${all[0]}&to=2026-11-26T13:00:00Z`,
      ).expect(200);
      expect(partial.body.availability).toMatchObject({
        oldestAvailableAt: all[5],
        rangeRetention: 'partially-retained',
      });
      expect(partial.body.reports).toHaveLength(5);

      const before = await get(
        `${DEVICE}/reports?from=${all[0]}&to=${all[5]}`,
      ).expect(200);
      expect(before.body.reports).toEqual([]);
      expect(before.body.availability.rangeRetention).toBe('not-retained');
    });

    it('período sin muestras dentro del historial conservado: retained y colección vacía (hueco real)', async () => {
      await start();
      await save('2026-11-26T12:00:00.000Z');
      await save('2026-11-26T12:30:00.000Z');
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-26T12:10:00Z&to=2026-11-26T12:20:00Z&bucket=5m`,
      ).expect(200);
      expect(body.availability.rangeRetention).toBe('retained');
      expect(body.buckets.map((b: { count: number }) => b.count)).toEqual([
        0, 0,
      ]);
    });
  });

  describe('GET /servers/:daemonId/statistics', () => {
    beforeEach(() => start());

    const EMPTY = {
      count: 0,
      cpu: { avg: null, min: null, max: null },
      memory: { avg: null, min: null, max: null },
      disk: { avg: null, min: null, max: null },
    };

    async function dataset(): Promise<void> {
      await save('2026-11-26T11:59:59.999Z', { cpu: 99, memory: 99, disk: 99 }); // antes de from
      await save('2026-11-26T12:00:00.000Z', { cpu: 0, memory: 10, disk: 100 });
      await save('2026-11-26T12:01:00.000Z', {
        cpu: 100,
        memory: 20,
        disk: 50,
      });
      await save('2026-11-26T12:04:59.999Z', {
        cpu: 33.333,
        memory: 31,
        disk: 0.005,
      });
      await save('2026-11-26T12:10:00.000Z', {
        cpu: 12.345,
        memory: 0,
        disk: 99.999,
      });
      await save('2026-11-26T12:15:00.000Z', { cpu: 99, memory: 99, disk: 99 }); // igual a to
    }

    it('1–9, 13, 17. promedios, mínimos, máximos, cantidad, 0 y 100, intervalos vacíos y redondeo', async () => {
      await dataset();
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-26T12:00:00Z&to=2026-11-26T12:15:00Z&bucket=5m`,
      ).expect(200);

      expect(body).toMatchObject({
        daemonId: DEVICE,
        from: '2026-11-26T12:00:00.000Z',
        to: '2026-11-26T12:15:00.000Z',
        bucket: '5m',
      });
      expect(body.buckets).toEqual([
        {
          from: '2026-11-26T12:00:00.000Z',
          to: '2026-11-26T12:05:00.000Z',
          partial: false,
          count: 3,
          // (0 + 100 + 33.333) / 3 = 44.4443… → 44.44
          cpu: { avg: 44.44, min: 0, max: 100 },
          // (10 + 20 + 31) / 3 = 20.333… → 20.33
          memory: { avg: 20.33, min: 10, max: 31 },
          // (100 + 50 + 0.005) / 3 = 50.0016… → 50; mínimo 0.005 → 0.01
          disk: { avg: 50, min: 0.01, max: 100 },
        },
        {
          from: '2026-11-26T12:05:00.000Z',
          to: '2026-11-26T12:10:00.000Z',
          partial: false,
          ...EMPTY,
        },
        {
          from: '2026-11-26T12:10:00.000Z',
          to: '2026-11-26T12:15:00.000Z',
          partial: false,
          count: 1,
          // Una sola muestra: 12.345 → 12.35 (mitad hacia arriba); 0 es una medición, no null.
          cpu: { avg: 12.35, min: 12.35, max: 12.35 },
          memory: { avg: 0, min: 0, max: 0 },
          disk: { avg: 100, min: 100, max: 100 },
        },
      ]);
    });

    it('12. intervalos parciales (12:02–12:13 con 5m): 3 intervalos y solo las muestras del rango', async () => {
      await dataset();
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-26T12:02:00Z&to=2026-11-26T12:13:00Z&bucket=5m`,
      ).expect(200);
      expect(
        body.buckets.map(
          (b: {
            from: string;
            to: string;
            partial: boolean;
            count: number;
          }) => [b.from, b.to, b.partial, b.count],
        ),
      ).toEqual([
        ['2026-11-26T12:02:00.000Z', '2026-11-26T12:05:00.000Z', true, 1],
        ['2026-11-26T12:05:00.000Z', '2026-11-26T12:10:00.000Z', false, 0],
        ['2026-11-26T12:10:00.000Z', '2026-11-26T12:13:00.000Z', true, 1],
      ]);
      expect(body.buckets[0].cpu).toEqual({
        avg: 33.33,
        min: 33.33,
        max: 33.33,
      });
    });

    it('14, 15. alineación UTC y cambio de día con 1h', async () => {
      await save('2026-11-26T23:59:59.999Z', { cpu: 10 });
      await save('2026-11-27T00:00:00.000Z', { cpu: 20 });
      clock.set('2026-11-27T02:00:00.000Z');
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-26T23:30:00Z&to=2026-11-27T01:00:00Z&bucket=1h`,
      ).expect(200);
      expect(
        body.buckets.map(
          (b: { from: string; count: number; cpu: { avg: number } }) => [
            b.from,
            b.count,
            b.cpu.avg,
          ],
        ),
      ).toEqual([
        ['2026-11-26T23:30:00.000Z', 1, 10],
        ['2026-11-27T00:00:00.000Z', 1, 20],
      ]);
    });

    it('16. intervalos de un día alineados a la medianoche UTC', async () => {
      await save('2026-11-25T23:00:00.000Z', { cpu: 40 });
      await save('2026-11-26T01:00:00.000Z', { cpu: 60 });
      await save('2026-11-26T12:00:00.000Z', { cpu: 80 });
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-25T00:00:00Z&to=2026-11-27T00:00:00Z&bucket=1d`,
      ).expect(200);
      expect(
        body.buckets.map(
          (b: { from: string; count: number; cpu: { avg: number } }) => [
            b.from,
            b.count,
            b.cpu.avg,
          ],
        ),
      ).toEqual([
        ['2026-11-25T00:00:00.000Z', 1, 40],
        ['2026-11-26T00:00:00.000Z', 2, 70],
      ]);
    });

    it('10. período completamente vacío: todos los intervalos con count 0 y null', async () => {
      await save('2026-11-26T08:00:00.000Z');
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-26T12:00:00Z&to=2026-11-26T12:15:00Z&bucket=5m`,
      ).expect(200);
      expect(body.buckets).toHaveLength(3);
      for (const bucket of body.buckets) expect(bucket).toMatchObject(EMPTY);
    });

    it('valores predeterminados: últimas 24 h con intervalos de 15m (96)', async () => {
      await save(ms(NOW, -60_000));
      const { body } = await get(`${DEVICE}/statistics`).expect(200);
      expect(body.bucket).toBe('15m');
      expect([body.from, body.to]).toEqual(['2026-11-25T13:00:00.000Z', NOW]);
      expect(body.buckets).toHaveLength(96);
      expect(body.buckets[95].count).toBe(1);
    });

    it('11. dispositivo inexistente: 404', async () => {
      await get('no-existe/statistics').expect(404);
    });

    it.each(['2m', '1w', '5M', '', 'x'])(
      '18. intervalo inválido (%s): 400',
      async (bucket) => {
        await save(ms(NOW, -60_000));
        const { body } = await get(
          `${DEVICE}/statistics?bucket=${bucket}`,
        ).expect(400);
        expect(body.message).toEqual([
          'bucket debe ser uno de: 1m, 5m, 15m, 1h, 6h, 1d',
        ]);
      },
    );

    it('19, 20. exactamente 1000 intervalos se aceptan; 1001 se rechazan sin consultar el almacenamiento', async () => {
      await save(ms(NOW, -60_000));
      const ok = await get(
        `${DEVICE}/statistics?from=2026-11-26T00:00:00Z&to=2026-11-26T16:40:00Z&bucket=1m`,
      ).expect(200);
      expect(ok.body.buckets).toHaveLength(1000);

      const spy = jest.spyOn(store, 'aggregateReports');
      const { body } = await get(
        `${DEVICE}/statistics?from=2026-11-25T23:59:30Z&to=2026-11-26T16:40:00Z&bucket=1m`,
      ).expect(400);
      expect(body.message).toEqual([
        'la consulta abarca 1001 intervalos y el máximo es 1000: reduzca el período (from, to) o use un intervalo (bucket) mayor',
      ]);
      expect(spy).not.toHaveBeenCalled();
    });

    it('21. rango excesivo (años con 1d): 400', async () => {
      await save(ms(NOW, -60_000));
      const { body } = await get(
        `${DEVICE}/statistics?from=2020-01-01T00:00:00Z&to=2026-11-26T00:00:00Z&bucket=1d`,
      ).expect(400);
      expect(body.message[0]).toMatch(/intervalos y el máximo es 1000/);
    });

    it('rango invertido y parámetro desconocido: 400', async () => {
      await save(ms(NOW, -60_000));
      await get(
        `${DEVICE}/statistics?from=2026-11-26T12:00:00Z&to=2026-11-26T11:00:00Z`,
      ).expect(400);
      const { body } = await get(`${DEVICE}/statistics?limit=5`).expect(400);
      expect(body.message).toEqual(['limit no es una propiedad permitida']);
    });
  });

  describe('23. autenticación de lectura (DASHBOARD_API_KEY configurada)', () => {
    beforeEach(() => start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY }));

    it.each(['reports', 'statistics'])(
      '%s: 401 sin clave o con la del Daemon; 200 con la clave de lectura; 401 antes de validar',
      async (endpoint) => {
        await save(ms(NOW, -60_000));
        await get(`${DEVICE}/${endpoint}`).expect(401);
        await get(`${DEVICE}/${endpoint}`, AUTH_HEADER).expect(401);
        await get(`${DEVICE}/${endpoint}?from=mal`).expect(401);
        await get(`no-existe/${endpoint}`).expect(401);
        await get(`${DEVICE}/${endpoint}`, DASHBOARD_AUTH_HEADER).expect(200);
      },
    );
  });

  describe('24. error de almacenamiento', () => {
    beforeEach(() => start());

    it.each(['reports', 'statistics'])(
      '%s: 503 con el contrato existente y sin detalles internos',
      async (endpoint) => {
        jest
          .spyOn(store, 'getHistoryBounds')
          .mockRejectedValue(
            new StorageUnavailableError('detalle interno de la base'),
          );
        const { body } = await get(`${DEVICE}/${endpoint}`).expect(503);
        expect(body).toEqual({
          statusCode: 503,
          error: 'Service Unavailable',
          message: [STORAGE_UNAVAILABLE_MESSAGE],
        });
      },
    );

    it('las consultas no escriben: el almacenamiento queda igual', async () => {
      await series(3);
      const spy = jest.spyOn(store, 'saveReport');
      await get(`${DEVICE}/reports`).expect(200);
      await get(`${DEVICE}/statistics`).expect(200);
      await get('otro/reports').expect(404);
      expect(spy).not.toHaveBeenCalled();
      expect(await store.listServers()).toHaveLength(1);
    });
  });
});
