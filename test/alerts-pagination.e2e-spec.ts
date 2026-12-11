import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  ALERT_CURSOR_MISMATCH_MESSAGE,
  INVALID_ALERT_CURSOR_MESSAGE,
} from '../src/alerts/alert-cursor';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { ALERT_STORE, AlertKind } from '../src/storage/alert-store';
import { InMemoryAlertStore } from '../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import { TELEMETRY_STORE } from '../src/storage/telemetry-store';
import { ALERT_T0, alertInput } from './support/alert-store-contract';
import { FakeClock } from './support/fake-clock';
import { isoPlus, reportBody } from './support/report-fixtures';
import {
  AUTH_HEADER,
  DASHBOARD_AUTH_HEADER,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

// EA3-A3: paginación por cursor de GET /api/v1/alerts (before y nextCursor), por HTTP, con
// almacenamiento en memoria y reloj controlado. El orden esperado está escrito a mano.

const NOW = '2026-10-31T21:00:00.000Z';
const ID: Record<string, string> = {
  f1: 'f1000000-0000-4000-8000-000000000000',
  a5: 'a5000000-0000-4000-8000-000000000000',
  '9c': '9c000000-0000-4000-8000-000000000000',
  '0e': '0e000000-0000-4000-8000-000000000000',
  b7f: 'b7000000-0000-4000-8000-00000000000f',
  b7a: 'b7000000-0000-4000-8000-00000000000a',
  c3: 'c3000000-0000-4000-8000-000000000000',
  e2: 'e2000000-0000-4000-8000-000000000000',
  d4: 'd4000000-0000-4000-8000-000000000000',
  '1f': '1f000000-0000-4000-8000-000000000000',
};
const LABEL = Object.fromEntries(Object.entries(ID).map(([l, id]) => [id, l]));
const ALL = ['f1', 'a5', '9c', '0e', 'b7f', 'b7a', 'c3', 'e2', 'd4', '1f'];
const ACTIVE = ['a5', '0e', 'b7a', 'c3', '1f'];
const RESOLVED = ['f1', '9c', 'b7f', 'e2', 'd4'];

interface AlertBody {
  id: string;
  daemonId: string;
  kind: string;
  status: string;
  detectedAt: string;
}
interface ListBody {
  generatedAt: string;
  alerts: AlertBody[];
  nextCursor: string | null;
}

describe('GET /api/v1/alerts: paginación por cursor (EA3-A3) (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let alerts: InMemoryAlertStore;

  async function start(env: Record<string, string> = {}): Promise<void> {
    clock = new FakeClock(NOW);
    alerts = new InMemoryAlertStore();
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
      .useValue(
        new InMemoryTelemetryStore({ historyLimit: 100, maxServers: 100 }),
      )
      .overrideProvider(ALERT_STORE)
      .useValue(alerts)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);
    await app.init();
  }

  /** Las 10 alertas del contrato: activas y resueltas, empates de detectedAt e ids con letras. */
  async function seed(): Promise<void> {
    const open = async (
      label: string,
      daemonId: string,
      kind: AlertKind,
      seconds: number,
      resolveAt?: number,
    ) => {
      await alerts.openAlert(
        alertInput({ id: ID[label], daemonId, kind, seconds }),
      );
      if (resolveAt !== undefined) {
        await alerts.resolveAlert(daemonId, kind, isoPlus(ALERT_T0, resolveAt));
      }
    };
    await open('f1', 'srv-a', 'cpu_high', 50, 55);
    await open('a5', 'srv-a', 'memory_high', 50);
    await open('9c', 'srv-b', 'cpu_high', 50, 52);
    await open('0e', 'srv-c', 'disk_high', 50);
    await open('b7f', 'srv-b', 'memory_high', 40, 45);
    await open('b7a', 'srv-c', 'memory_high', 40);
    await open('c3', 'srv-a', 'offline', 30);
    await open('e2', 'srv-b', 'disk_high', 20, 25);
    await open('d4', 'srv-c', 'cpu_high', 20, 22);
    await open('1f', 'srv-b', 'offline', 10);
  }

  afterEach(async () => {
    await app?.close();
  });

  const get = (qs = '', auth?: string) => {
    const req = request(app.getHttpServer()).get(`/api/v1/alerts${qs}`);
    return auth === undefined ? req : req.set('Authorization', auth);
  };
  const labels = (body: ListBody) => body.alerts.map((a) => LABEL[a.id]);

  /** Recorre todas las páginas siguiendo nextCursor y devuelve las etiquetas y los tamaños. */
  async function walk(query: string, limit: number) {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 30; page += 1) {
      const qs: string = `?${query}${query ? '&' : ''}limit=${limit}${cursor ? `&before=${cursor}` : ''}`;
      const { body } = (await get(qs).expect(200)) as { body: ListBody };
      seen.push(...labels(body));
      sizes.push(body.alerts.length);
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    return { seen, sizes };
  }

  describe('contrato', () => {
    beforeEach(async () => {
      await start();
      await seed();
    });

    it('sin before: la misma lista de siempre y nextCursor siempre presente (null si cabe todo)', async () => {
      const { body } = await get().expect(200);
      expect(Object.keys(body).sort()).toEqual([
        'alerts',
        'generatedAt',
        'nextCursor',
      ]);
      expect(labels(body)).toEqual(ALL);
      expect(body.nextCursor).toBeNull();
      expect(body.generatedAt).toBe(NOW);
    });

    it('primera, intermedias y última página (limit 3): 3, 3, 3 y 1, sin duplicados ni omisiones', async () => {
      const { seen, sizes } = await walk('', 3);
      expect(seen).toEqual(ALL);
      expect(sizes).toEqual([3, 3, 3, 1]);
    });

    it.each([1, 2, 4, 5, 9, 10, 500])(
      'recorrido completo con limit %i: misma secuencia',
      async (limit) => {
        expect((await walk('', limit)).seen).toEqual(ALL);
      },
    );

    it('limit exacto al total: una sola página y nextCursor null (limit + 1)', async () => {
      const { body } = await get('?limit=10').expect(200);
      expect(body.alerts).toHaveLength(10);
      expect(body.nextCursor).toBeNull();
      const nine = await get('?limit=9').expect(200);
      expect(nine.body.nextCursor).toEqual(expect.any(String));
    });

    it('cursor exclusivo: la página siguiente no repite la última alerta de la anterior', async () => {
      const first = await get('?limit=2').expect(200);
      const second = await get(
        `?limit=2&before=${first.body.nextCursor}`,
      ).expect(200);
      expect(labels(first.body)).toEqual(['f1', 'a5']);
      expect(labels(second.body)).toEqual(['9c', '0e']);
    });

    it('limit puede cambiar entre páginas con el mismo cursor', async () => {
      const first = await get('?limit=3').expect(200);
      const next = await get(
        `?limit=500&before=${first.body.nextCursor}`,
      ).expect(200);
      expect(labels(next.body)).toEqual(ALL.slice(3));
      expect(next.body.nextCursor).toBeNull();
    });

    it('activas y resueltas se paginan por separado', async () => {
      expect((await walk('status=active', 2)).seen).toEqual(ACTIVE);
      expect((await walk('status=resolved', 2)).seen).toEqual(RESOLVED);
    });

    it('filtros combinados y bordes inclusivos (from = to) con cursor', async () => {
      const from = isoPlus(ALERT_T0, 20);
      const to = isoPlus(ALERT_T0, 40);
      expect((await walk(`from=${from}&to=${to}`, 2)).seen).toEqual([
        'b7f',
        'b7a',
        'c3',
        'e2',
        'd4',
      ]);
      const same = isoPlus(ALERT_T0, 50);
      expect((await walk(`from=${same}&to=${same}`, 1)).seen).toEqual([
        'f1',
        'a5',
        '9c',
        '0e',
      ]);
      expect((await walk('daemonId=srv-b&severity=warning', 1)).seen).toEqual([
        '9c',
        'b7f',
        'e2',
      ]);
    });

    it('consulta sin resultados y dispositivo inexistente: 200, [] y nextCursor null', async () => {
      for (const qs of [
        '?daemonId=no-existe',
        '?kind=disk_high&status=active&daemonId=srv-a',
      ]) {
        const { body } = await get(qs).expect(200);
        expect(body).toEqual({
          generatedAt: NOW,
          alerts: [],
          nextCursor: null,
        });
      }
    });

    it.each([
      ['vacío', ''],
      ['basura', 'no-es-un-cursor'],
      [
        'otra versión',
        Buffer.from(JSON.stringify({ v: 2 })).toString('base64url'),
      ],
    ])('cursor inválido (%s): 400', async (_label, cursor) => {
      const { body } = await get(`?before=${cursor}`).expect(400);
      expect(body.message).toEqual([INVALID_ALERT_CURSOR_MESSAGE]);
    });

    it('cursor de más de 512 caracteres: 400 por el DTO', async () => {
      const { body } = await get(`?before=${'A'.repeat(513)}`).expect(400);
      expect(body.message).toEqual(['before no puede superar 512 caracteres']);
    });

    it('cursor incompatible con los filtros: 400, y el mismo cursor con los filtros originales funciona', async () => {
      const first = await get('?status=active&limit=2').expect(200);
      const cursor = first.body.nextCursor as string;
      for (const qs of [
        `?before=${cursor}`,
        `?status=resolved&before=${cursor}`,
        `?status=active&daemonId=srv-a&before=${cursor}`,
        `?status=active&from=${ALERT_T0}&before=${cursor}`,
      ]) {
        const { body } = await get(qs).expect(400);
        expect(body.message).toEqual([ALERT_CURSOR_MISMATCH_MESSAGE]);
      }
      await get(`?status=active&before=${cursor}`).expect(200);
    });

    it('cambios entre páginas: una alerta resuelta deja de aparecer con status=active y una nueva más reciente no entra en el recorrido', async () => {
      const first = await get('?status=active&limit=2').expect(200);
      expect(labels(first.body)).toEqual(['a5', '0e']);
      await alerts.resolveAlert('srv-a', 'offline', isoPlus(ALERT_T0, 70)); // c3
      await alerts.openAlert(
        alertInput({
          id: 'fe000000-0000-4000-8000-000000000000',
          daemonId: 'srv-c',
          kind: 'cpu_high',
          seconds: 90,
        }),
      );
      const rest = await get(
        `?status=active&limit=10&before=${first.body.nextCursor}`,
      ).expect(200);
      expect(labels(rest.body)).toEqual(['b7a', '1f']);
    });

    it('consultas del Dashboard: activas (limit 500) y resueltas (limit 20) con la forma esperada', async () => {
      for (const qs of [
        '?status=active&limit=500',
        '?status=resolved&limit=20',
      ]) {
        const { body } = (await get(qs).expect(200)) as { body: ListBody };
        expect(Array.isArray(body.alerts)).toBe(true);
        expect(body.nextCursor).toBeNull();
        // Reglas que valida el Dashboard (validarRespuestaAlertas): ids únicos y como máximo
        // una alerta activa por equipo y tipo.
        expect(new Set(body.alerts.map((a) => a.id)).size).toBe(
          body.alerts.length,
        );
        const activeKeys = body.alerts
          .filter((a) => a.status === 'active')
          .map((a) => `${a.daemonId}:${a.kind}`);
        expect(new Set(activeKeys).size).toBe(activeKeys.length);
      }
    });
  });

  it('alertas reales con el mismo detectedAt (una muestra abre CPU, RAM y disco) se paginan sin perder ninguna', async () => {
    await start();
    const post = (ts: string) =>
      request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(
          reportBody({
            daemonId: 'pc-01',
            sentAt: ts,
            resources: {
              cpuUsagePercent: 95,
              memoryUsagePercent: 95,
              diskUsagePercent: 95,
              timestamp: ts,
            },
          }),
        );
    for (let i = 0; i < 5; i += 1) {
      clock.advance(1000);
      await post(isoPlus(clock.now().toISOString(), -0.5)).expect(201);
    }
    const all = (await get().expect(200)).body as ListBody;
    expect(all.alerts).toHaveLength(3);
    expect(new Set(all.alerts.map((a) => a.detectedAt)).size).toBe(1);

    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const { body } = (await get(
        `?limit=1${cursor ? `&before=${cursor}` : ''}`,
      ).expect(200)) as { body: ListBody };
      ids.push(...body.alerts.map((a) => a.id));
      cursor = body.nextCursor;
    } while (cursor !== null);
    expect(ids).toEqual(all.alerts.map((a) => a.id));
  });

  it('con DASHBOARD_API_KEY, la autenticación se evalúa antes que el cursor', async () => {
    await start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY });
    await seed();
    await get('?before=no-es-un-cursor').expect(401);
    await get('?before=no-es-un-cursor', DASHBOARD_AUTH_HEADER).expect(400);
    const first = await get('?limit=4', DASHBOARD_AUTH_HEADER).expect(200);
    await get(`?limit=4&before=${first.body.nextCursor}`).expect(401);
    const second = await get(
      `?limit=4&before=${first.body.nextCursor}`,
      DASHBOARD_AUTH_HEADER,
    ).expect(200);
    expect(labels(second.body)).toEqual(ALL.slice(4, 8));
  });
});
