import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { RANGE_MESSAGE } from '../src/alerts/alerts.controller';
import { ConnectivitySweep } from '../src/alerts/connectivity-sweep';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { READ_UNAUTHORIZED_MESSAGE } from '../src/auth/read-api-key.guard';
import { UNAUTHORIZED_MESSAGE } from '../src/auth/daemon-api-key.guard';
import { CLOCK } from '../src/common/clock';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../src/common/storage-unavailable.filter';
import { ALERT_STORE } from '../src/storage/alert-store';
import { FakeClock } from './support/fake-clock';
import { FlakyAlertStore } from './support/flaky-alert-store';
import { isoPlus, NOW, reportBody } from './support/report-fixtures';
import {
  AUTH_HEADER,
  DASHBOARD_AUTH_HEADER,
  TEST_API_KEY,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

// Identificadores que deriva followup-daemon (deviceRegistry.ts) con su prefijo por defecto.
const PREFIX = 'followup-local-01';
const DEVICES = [
  `${PREFIX}-pc-01`,
  `${PREFIX}-pc-02`,
  ...Array.from({ length: 8 }, (_, i) => `${PREFIX}-cam-0${i + 1}`),
];
const HOT = `${PREFIX}-cam-03`;
const OFF = `${PREFIX}-cam-07`;
const INTERVAL = 30_000;
const URL = '/api/v1/alerts';

type Values = { cpu?: number; memory?: number; disk?: number };

describe('GET /api/v1/alerts y lectura protegida (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let alerts: FlakyAlertStore;

  async function start(env: Record<string, string> = {}): Promise<void> {
    clock = new FakeClock(NOW);
    alerts = new FlakyAlertStore();
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(
          testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000', ...env }),
        ),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .overrideProvider(ALERT_STORE)
      .useValue(alerts)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    await app.get(ConnectivitySweep).runOnce(); // barrido de arranque terminado
  }

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  const get = (query = '', auth?: string) => {
    const req = request(app.getHttpServer()).get(`${URL}${query}`);
    return auth === undefined ? req : req.set('Authorization', auth);
  };

  function body(daemonId: string, values: Values, timestamp: string) {
    return reportBody({
      daemonId,
      sentAt: timestamp,
      intervalMs: INTERVAL,
      resources: {
        cpuUsagePercent: values.cpu ?? 20,
        memoryUsagePercent: values.memory ?? 30,
        diskUsagePercent: values.disk ?? 40,
        timestamp,
      },
    });
  }

  async function tick(
    devices: readonly string[],
    values: (id: string) => Values = () => ({}),
  ) {
    clock.advance(INTERVAL);
    const ts = isoPlus(clock.now().toISOString(), -1);
    for (const id of devices) {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(body(id, values(id), ts))
        .expect(201);
    }
  }

  /**
   * Escenario de los 10 dispositivos del Daemon (un tick cada 30 s desde NOW):
   * - pc-02 con RAM alta desde el tick 1: memory_high detectada en el tick 5 (+150 s), resuelta
   *   tras 3 muestras normales;
   * - cam-03 con CPU alta desde el tick 2: cpu_high detectada en el tick 6 (+180 s), activa;
   * - cam-07 deja de reportar tras el tick 1: offline detectada en +120 s, resuelta al volver.
   */
  async function scenario(): Promise<void> {
    const others = DEVICES.filter((id) => id !== OFF);
    await tick(DEVICES, (id) => (id === DEVICES[1] ? { memory: 92 } : {}));
    for (let i = 0; i < 5; i += 1) {
      await tick(others, (id) =>
        id === HOT ? { cpu: 95 } : id === DEVICES[1] ? { memory: 92 } : {},
      );
    }
    await app.get(ConnectivitySweep).runOnce(); // cam-07 offline
    for (let i = 0; i < 3; i += 1) {
      await tick(DEVICES, (id) => (id === HOT ? { cpu: 95 } : {}));
    }
  }

  const summary = (
    list: { daemonId: string; kind: string; status: string }[],
  ) =>
    list.map(
      (a) => `${a.daemonId.replace(`${PREFIX}-`, '')}:${a.kind}:${a.status}`,
    );

  describe('sin DASHBOARD_API_KEY (lectura pública)', () => {
    beforeEach(() => start());

    it('sin alertas: 200 con alerts vacío y generatedAt del reloj de la API', async () => {
      const { body: list } = await get().expect(200);
      // EA3-A3 (DP-3, adaptación autorizada): nextCursor aditivo y siempre presente; null sin más páginas.
      expect(list).toEqual({ generatedAt: NOW, alerts: [], nextCursor: null });
    });

    it('10 dispositivos: activas, resueltas e historial por dispositivo con el contrato exacto', async () => {
      await scenario();

      const { body: all } = await get().expect(200);
      // De la detección más reciente a la más antigua.
      expect(summary(all.alerts)).toEqual([
        'cam-03:cpu_high:active',
        'pc-02:memory_high:resolved',
        'cam-07:offline:resolved',
      ]);
      const [cpu, , offline] = all.alerts;
      expect(cpu.detectedAt).toBe(isoPlus(NOW, 180));
      expect(offline.detectedAt).toBe(isoPlus(NOW, 120));
      expect(offline.resolvedAt).toBe(isoPlus(NOW, 210));
      expect(Object.keys(cpu)).toEqual([
        'id',
        'daemonId',
        'kind',
        'severity',
        'status',
        'detectedAt',
        'resolvedAt',
        'observedValue',
        'threshold',
      ]);
      expect(cpu).toMatchObject({
        daemonId: HOT,
        severity: 'warning',
        resolvedAt: null,
        observedValue: 95,
        threshold: 85,
      });
      expect(cpu.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(offline).toMatchObject({
        severity: 'critical',
        observedValue: null,
        threshold: null,
      });
      expect(offline.resolvedAt).not.toBeNull();

      expect(
        summary((await get('?status=active').expect(200)).body.alerts),
      ).toEqual(['cam-03:cpu_high:active']);
      expect(
        summary((await get('?status=resolved').expect(200)).body.alerts),
      ).toEqual(['pc-02:memory_high:resolved', 'cam-07:offline:resolved']);
      expect(
        summary((await get(`?daemonId=${OFF}`).expect(200)).body.alerts),
      ).toEqual(['cam-07:offline:resolved']);
      expect(
        (await get(`?daemonId=${PREFIX}-cam-01`).expect(200)).body.alerts,
      ).toEqual([]);
      expect(
        summary((await get('?severity=critical').expect(200)).body.alerts),
      ).toEqual(['cam-07:offline:resolved']);
      expect(
        summary(
          (await get('?kind=memory_high&status=resolved').expect(200)).body
            .alerts,
        ),
      ).toEqual(['pc-02:memory_high:resolved']);
      expect((await get('?limit=1').expect(200)).body.alerts).toHaveLength(1);

      // Rango inclusivo sobre detectedAt: exactamente el instante de la alerta de CPU.
      const at = encodeURIComponent(cpu.detectedAt);
      expect(
        summary((await get(`?from=${at}&to=${at}`).expect(200)).body.alerts),
      ).toEqual(['cam-03:cpu_high:active']);
    });

    it('consultar no tiene efectos secundarios', async () => {
      await scenario();
      const first = (await get().expect(200)).body.alerts;
      await get('?status=active&limit=1').expect(200);
      clock.advance(3600_000); // ni siquiera con el tiempo: consultar no barre ni evalúa
      expect((await get().expect(200)).body.alerts).toEqual(first);
    });

    it.each([
      ['?status=abierta', 'status debe ser uno de: active, resolved'],
      ['?limit=0', 'limit debe ser un entero entre 1 y 500'],
      ['?limit=501', 'limit debe ser un entero entre 1 y 500'],
      ['?estado=active', 'estado no es una propiedad permitida'],
      [
        '?status=active&status=resolved',
        'status debe ser uno de: active, resolved',
      ],
      ['?daemonId=c%C3%A1mara', 'daemonId debe tener entre 1 y 64 caracteres'],
    ])('400 para %s', async (query, message) => {
      const { body: error } = await get(query).expect(400);
      expect(error.statusCode).toBe(400);
      expect(error.error).toBe('Bad Request');
      expect(error.message[0]).toContain(message);
    });

    it('400 si from es posterior a to', async () => {
      const { body: error } = await get(
        '?from=2026-11-20T10:00:00Z&to=2026-11-20T09:59:59.999Z',
      ).expect(400);
      expect(error).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: [RANGE_MESSAGE],
      });
    });

    it('acepta limit 1 y 500, y from = to', async () => {
      await get('?limit=1').expect(200);
      await get('?limit=500').expect(200);
      await get(
        '?from=2026-11-20T10:00:00Z&to=2026-11-20T10:00:00.000Z',
      ).expect(200);
    });

    it('503 controlado si el almacenamiento no está disponible, y se recupera', async () => {
      await scenario();
      alerts.failing = true;
      const { body: error } = await get().expect(503);
      expect(error).toEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: [STORAGE_UNAVAILABLE_MESSAGE],
      });
      alerts.failing = false;
      expect((await get().expect(200)).body.alerts).toHaveLength(3);
    });

    it('GET /api/v1/servers sigue público y con el mismo contrato', async () => {
      await tick(DEVICES);
      const { body: list } = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(Object.keys(list)).toEqual([
        'generatedAt',
        'offlineAfterMissedIntervals',
        'servers',
      ]);
      expect(list.servers).toHaveLength(10);
    });
  });

  describe('con DASHBOARD_API_KEY (lectura protegida)', () => {
    let warn: jest.SpyInstance;

    beforeEach(async () => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY });
    });

    const READ_401 = {
      statusCode: 401,
      error: 'Unauthorized',
      message: [READ_UNAUTHORIZED_MESSAGE],
    };

    it.each(['/api/v1/alerts', '/api/v1/servers'])(
      '%s: 401 sin clave, con clave incorrecta y con la clave del Daemon; 200 con la de lectura',
      async (path) => {
        const read = (auth?: string) => {
          const req = request(app.getHttpServer()).get(path);
          return auth === undefined ? req : req.set('Authorization', auth);
        };
        const missing = await read().expect(401);
        expect(missing.body).toEqual(READ_401);
        expect(missing.headers['www-authenticate']).toBe(
          'Bearer realm="followup-api"',
        );
        expect(
          (
            await read('Bearer clave-incorrecta-0123456789-abcdefXYZ').expect(
              401,
            )
          ).body,
        ).toEqual(READ_401);
        // La clave del Daemon no concede lectura.
        expect((await read(AUTH_HEADER).expect(401)).body).toEqual(READ_401);
        await read(DASHBOARD_AUTH_HEADER).expect(200);
      },
    );

    it('la clave de lectura no concede escritura: POST /reports con ella da 401', async () => {
      const { body: error } = await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', DASHBOARD_AUTH_HEADER)
        .send(reportBody())
        .expect(401);
      expect(error.message).toEqual([UNAUTHORIZED_MESSAGE]);
      // El Daemon sigue escribiendo solo con su clave.
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody())
        .expect(201);
    });

    it('la autenticación se evalúa antes que los filtros: sin clave, un filtro inválido da 401', async () => {
      await get('?status=abierta').expect(401);
      await get('?status=abierta', DASHBOARD_AUTH_HEADER).expect(400);
    });

    it('con la clave correcta, el flujo de los 10 dispositivos se consulta igual', async () => {
      await scenario();
      const { body: list } = await get(
        '?status=active',
        DASHBOARD_AUTH_HEADER,
      ).expect(200);
      expect(summary(list.alerts)).toEqual(['cam-03:cpu_high:active']);
    });

    it('ninguna clave aparece en respuestas ni en logs', async () => {
      const responses = [
        await get(),
        await get('', AUTH_HEADER),
        await get('', 'Bearer clave-recibida-que-no-debe-aparecer-0123456789'),
        await get('', DASHBOARD_AUTH_HEADER),
        await request(app.getHttpServer()).get('/api/docs-json'),
      ];
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      const texts = [
        logged,
        ...responses.map((r) => JSON.stringify([r.headers, r.body])),
      ];
      for (const text of texts) {
        expect(text).not.toContain(TEST_DASHBOARD_KEY);
        expect(text).not.toContain(TEST_API_KEY);
        expect(text).not.toContain('clave-recibida-que-no-debe-aparecer');
      }
      expect(warn).toHaveBeenCalled();
    });
  });
});
