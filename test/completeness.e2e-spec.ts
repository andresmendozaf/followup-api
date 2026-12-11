import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../src/common/storage-unavailable.filter';
import {
  COMPLETENESS_RANGE_MESSAGE,
  MAX_COMPLETENESS_SAMPLES,
} from '../src/servers/history/completeness-rules';
import { RANGE_ORDER_MESSAGE } from '../src/servers/history/history-rules';
import { ALERT_STORE, type AlertStore } from '../src/storage/alert-store';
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

// EA3-A4: GET /api/v1/servers/:daemonId/completeness, con almacenamiento en memoria y reloj
// controlado. Los valores esperados se calculan a mano en cada prueba. La equivalencia con
// PostgreSQL la cubren la suite de contrato (listSamplePoints) y test/pg/completeness.pg-spec.ts.

const NOW = '2026-11-29T11:00:00.000Z';
const DEVICE = 'followup-local-01-cam-01';
const FROM = '2026-11-29T10:00:00.000Z';
const TO = '2026-11-29T10:05:00.000Z';
const at = (seconds: number, base = FROM) =>
  new Date(Date.parse(base) + seconds * 1000).toISOString();
const MEMORY = ['history-since-process-start'];

describe('Completitud del monitoreo (EA3-A4) (e2e)', () => {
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

  /** Guarda muestras (segundos desde FROM) directamente en el almacenamiento. */
  async function save(
    seconds: number[],
    intervalMs = 30_000,
    daemonId = DEVICE,
  ): Promise<void> {
    for (const s of seconds) {
      const timestamp = at(s);
      await store.saveReport(
        storedReport({
          daemonId,
          intervalMs,
          sentAt: timestamp,
          receivedAt: at(s + 1),
          resources: { timestamp },
        }),
      );
    }
  }

  const every30 = (from: number, to: number) =>
    Array.from(
      { length: Math.ceil((to - from) / 30) },
      (_, i) => from + i * 30,
    );

  const get = (query: string, auth?: string, device = DEVICE) => {
    const req = request(app.getHttpServer()).get(
      `/api/v1/servers/${device}/completeness${query}`,
    );
    return auth === undefined ? req : req.set('Authorization', auth);
  };
  const range = `?from=${FROM}&to=${TO}`;

  describe('cálculo por HTTP', () => {
    beforeEach(() => start());

    it('ESC-01: 10 de 10 → 100 %, con el contrato completo de la respuesta', async () => {
      await save([-30, ...every30(0, 300)]);
      const { body } = await get(range).expect(200);
      expect(body).toEqual({
        daemonId: DEVICE,
        from: FROM,
        to: TO,
        evaluated: { from: FROM, to: TO },
        evaluation: 'full',
        availableSamples: 10,
        expectedSamples: 10,
        coveredSamples: 10,
        additionalSamples: 0,
        missingSamples: 0,
        completenessPct: 100,
        declaredIntervalsMs: [30000],
        estimated: false,
        limitations: MEMORY,
        gaps: [],
        gapCount: 0,
        gapsTruncated: false,
        availability: {
          firstSeenAt: at(-29),
          oldestAvailableAt: at(-30),
          newestAvailableAt: at(270),
          rangeRetention: 'retained',
        },
      });
    });

    it('ESC-02: 8 de 10 → 80 %, con los dos períodos sin reportes', async () => {
      await save([
        -30,
        ...every30(0, 300).filter((s) => s !== 90 && s !== 180),
      ]);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        expectedSamples: 10,
        coveredSamples: 8,
        missingSamples: 2,
        completenessPct: 80,
        gapCount: 2,
      });
      expect(body.gaps.map((g: { from: string }) => g.from)).toEqual([
        at(150),
        at(60),
      ]);
    });

    it('ESC-03: rango evaluable sin reportes → 0 % con un período abierto', async () => {
      await save([-30]);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        evaluation: 'full',
        availableSamples: 0,
        expectedSamples: 10,
        missingSamples: 10,
        completenessPct: 0,
      });
      expect(body.gaps).toEqual([
        {
          from: FROM,
          to: TO,
          durationMs: 300000,
          missingSamples: 10,
          intervalMs: 30000,
          endedByReport: false,
          intervalChanged: false,
        },
      ]);
    });

    it('ESC-09: rango anterior a la primera muestra (not-retained) → indeterminado, nada como faltante', async () => {
      await save([600, 630]);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        evaluated: null,
        evaluation: 'indeterminate',
        availableSamples: 0,
        expectedSamples: null,
        missingSamples: null,
        completenessPct: null,
        limitations: ['no-history-for-range', ...MEMORY],
        availability: { rangeRetention: 'not-retained' },
      });
    });

    it('ESC-10: ventana más corta que medio intervalo → indeterminado sin división por cero', async () => {
      await save([-5]);
      const { body } = await get(`?from=${FROM}&to=${at(10)}`).expect(200);
      expect(body).toMatchObject({
        evaluation: 'indeterminate',
        expectedSamples: 0,
        completenessPct: null,
        limitations: ['no-expected-samples', ...MEMORY],
      });
    });

    it('to en el futuro: evalúa hasta el reloj de la API (parcial)', async () => {
      clock.set(at(150));
      await save([-30, ...every30(0, 150)]);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        evaluated: { from: FROM, to: at(150) },
        evaluation: 'partial',
        expectedSamples: 5,
        completenessPct: 100,
        limitations: ['range-extends-into-future', ...MEMORY],
      });
    });

    it('sin from ni to: las últimas 24 h según el reloj de la API', async () => {
      await save([-30]);
      const { body } = await get('').expect(200);
      expect(body.from).toBe('2026-11-28T11:00:00.000Z');
      expect(body.to).toBe(NOW);
    });

    it('normaliza las fechas a UTC con 3 decimales', async () => {
      await save([-30, 0]);
      const { body } = await get(
        '?from=2026-11-29T10:00:00Z&to=2026-11-29T10:00:30.5Z',
      ).expect(200);
      expect(body.from).toBe(FROM);
      expect(body.to).toBe('2026-11-29T10:00:30.500Z');
    });
  });

  describe('retención e historial en memoria (ESC-04, ESC-05, ESC-11)', () => {
    it('ESC-05: el límite de la memoria descartó el inicio → evaluación acotada (partially-retained)', async () => {
      await start({}, 5);
      await save(every30(0, 300)); // conserva solo 150…270
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        evaluated: { from: at(150), to: TO },
        evaluation: 'partial',
        availableSamples: 5,
        expectedSamples: 5,
        missingSamples: 0,
        completenessPct: 100,
        limitations: ['history-starts-within-range', ...MEMORY],
        availability: {
          oldestAvailableAt: at(150),
          rangeRetention: 'partially-retained',
        },
      });
    });

    it('ESC-04: todo el rango descartado → indeterminado, no 0 %', async () => {
      await start({}, 5);
      await save([...every30(0, 300), 600, 630, 660, 690, 720]);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        evaluation: 'indeterminate',
        completenessPct: null,
        missingSamples: null,
        availability: { rangeRetention: 'not-retained' },
      });
    });

    it('ESC-11: con memoria siempre informa que el historial empieza con el proceso', async () => {
      await start();
      await save([-30, 0]);
      const { body } = await get(range).expect(200);
      expect(body.limitations).toContain('history-since-process-start');
    });
  });

  describe('flujo real por POST /api/v1/reports', () => {
    beforeEach(() => start());

    const post = (seconds: number, intervalMs = 30000) => {
      const timestamp = at(seconds);
      clock.set(at(seconds + 1));
      return request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(
          reportBody({
            daemonId: DEVICE,
            sentAt: timestamp,
            intervalMs,
            resources: { timestamp },
          }),
        )
        .expect(201);
    };

    it('desconexión y reconexión: el período sin reportes se detecta sin crear alertas por consultar', async () => {
      for (const s of [-30, 0, 30, 60]) await post(s);
      for (const s of [240, 270]) await post(s); // 90…210 sin reportes
      clock.set(NOW);
      const alerts = app.get<AlertStore>(ALERT_STORE);
      const before = await alerts.listAlerts();
      const open = jest.spyOn(alerts, 'openAlert');
      const resolve = jest.spyOn(alerts, 'resolveAlert');

      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        availableSamples: 5,
        missingSamples: 5,
        expectedSamples: 10,
        completenessPct: 50,
      });
      // Faltan 90, 120, 150, 180 y 210.
      expect(body.gaps).toEqual([
        expect.objectContaining({
          from: at(60),
          to: at(240),
          missingSamples: 5,
          endedByReport: true,
        }),
      ]);
      expect(open).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(await alerts.listAlerts()).toEqual(before);
    });

    it('cambio de intervalo informado por el Daemon (30 s → 60 s): estimación explícita', async () => {
      for (const s of [-30, 0, 30, 60]) await post(s);
      for (const s of [120, 180, 240]) await post(s, 60000);
      clock.set(NOW);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        declaredIntervalsMs: [30000, 60000],
        estimated: true,
        missingSamples: 0,
        completenessPct: 100,
        limitations: ['interval-changed', ...MEMORY],
      });
    });

    it('reportes adicionales (reintentos tempranos): no superan el 100 %', async () => {
      // En orden cronológico: el reloj de la API no retrocede.
      const seconds = [-30, ...every30(0, 300), 5, 95].sort((a, b) => a - b);
      for (const s of seconds) await post(s);
      clock.set(NOW);
      const { body } = await get(range).expect(200);
      expect(body).toMatchObject({
        availableSamples: 12,
        coveredSamples: 10,
        additionalSamples: 2,
        completenessPct: 100,
      });
    });
  });

  describe('validación (ESC-12) y errores', () => {
    beforeEach(() => start());

    it.each([
      ['from = to', `?from=${FROM}&to=${FROM}`, RANGE_ORDER_MESSAGE],
      ['from > to', `?from=${TO}&to=${FROM}`, RANGE_ORDER_MESSAGE],
      ['from futuro sin to', '?from=2026-11-30T00:00:00Z', RANGE_ORDER_MESSAGE],
      [
        'más de 31 días',
        '?from=2026-10-29T10:59:59.999Z&to=2026-11-29T11:00:00Z',
        COMPLETENESS_RANGE_MESSAGE,
      ],
    ])('%s → 400 con mensaje claro', async (_name, query, message) => {
      await save([-30]);
      const { body } = await get(query).expect(400);
      expect(body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: [message],
      });
    });

    it('exactamente 31 días se admite', async () => {
      await save([-30]);
      await get('?from=2026-10-29T11:00:00Z&to=2026-11-29T11:00:00Z').expect(
        200,
      );
    });

    it.each([
      ['fecha sin zona', '?from=2026-11-29T10:00:00'],
      ['fecha inválida', '?to=2026-02-30T10:00:00Z'],
      ['parámetro desconocido', '?limit=5'],
      ['parámetro de otro endpoint', '?bucket=1m'],
      ['cursor (no aplica)', '?before=abc'],
      ['parámetro repetido', `?from=${FROM}&from=${FROM}`],
    ])('%s → 400', async (_name, query) => {
      await save([-30]);
      await get(query).expect(400);
    });

    it('daemonId inválido → 400; inexistente → 404 sin crearlo', async () => {
      await get('', undefined, 'mal%20id').expect(400);
      const { body } = await get(range, undefined, 'no-existe').expect(404);
      expect(body.message).toEqual([
        'No existe el dispositivo no-existe: no ha enviado ningún reporte aceptado',
      ]);
      expect(await store.listServers()).toEqual([]);
    });

    it(`más de ${MAX_COMPLETENESS_SAMPLES} muestras en el período → 400 antes de calcular`, async () => {
      await save([-30]);
      jest.spyOn(store, 'listSamplePoints').mockImplementation((_id, query) =>
        Promise.resolve(
          Array.from({ length: query.limit }, (_, i) => ({
            timestamp: at(i % 300),
            intervalMs: 1000,
          })),
        ),
      );
      const { body } = await get(range).expect(400);
      expect(body.message[0]).toMatch(/más de 100000 muestras/);
    });

    it('503 con el contrato existente y sin detalles internos', async () => {
      await save([-30]);
      jest
        .spyOn(store, 'listSamplePoints')
        .mockRejectedValue(new StorageUnavailableError('detalle interno'));
      const { body } = await get(range).expect(503);
      expect(body).toEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: [STORAGE_UNAVAILABLE_MESSAGE],
      });
    });

    it('la consulta no escribe y los otros endpoints siguen igual', async () => {
      await save([-30, ...every30(0, 300)]);
      const reports = await request(app.getHttpServer())
        .get(`/api/v1/servers/${DEVICE}/reports${range}`)
        .expect(200);
      const stats = await request(app.getHttpServer())
        .get(`/api/v1/servers/${DEVICE}/statistics${range}&bucket=1m`)
        .expect(200);
      const servers = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      const spy = jest.spyOn(store, 'saveReport');
      await get(range).expect(200);
      await get(range, undefined, 'otro').expect(404);
      expect(spy).not.toHaveBeenCalled();
      for (const [path, previous] of [
        [`/api/v1/servers/${DEVICE}/reports${range}`, reports.body],
        [`/api/v1/servers/${DEVICE}/statistics${range}&bucket=1m`, stats.body],
      ] as const) {
        const { body } = await request(app.getHttpServer())
          .get(path)
          .expect(200);
        expect(body).toEqual(previous);
      }
      const after = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(after.body.servers).toEqual(servers.body.servers);
    });
  });

  describe('autenticación de lectura (DASHBOARD_API_KEY configurada)', () => {
    beforeEach(() => start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY }));

    it('401 sin clave, con la del Daemon o antes de validar; 200 con la clave de lectura', async () => {
      await save([-30]);
      await get(range).expect(401);
      await get(range, AUTH_HEADER).expect(401);
      await get('?from=mal').expect(401);
      await get(range, undefined, 'no-existe').expect(401);
      await get(range, DASHBOARD_AUTH_HEADER).expect(200);
    });
  });
});
