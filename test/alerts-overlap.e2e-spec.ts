import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  ALERT_CURSOR_MISMATCH_MESSAGE,
  encodeAlertCursor,
  normalizeAlertFilters,
} from '../src/alerts/alert-cursor';
import { ACTIVE_RANGE_MESSAGE } from '../src/alerts/alerts.controller';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { ALERT_STORE, AlertKind } from '../src/storage/alert-store';
import { InMemoryAlertStore } from '../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import { TELEMETRY_STORE } from '../src/storage/telemetry-store';
import { ALERT_T0, alertInput } from './support/alert-store-contract';
import { FakeClock } from './support/fake-clock';
import { isoPlus } from './support/report-fixtures';
import {
  DASHBOARD_AUTH_HEADER,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

// EA3-A4: solapamiento temporal en GET /api/v1/alerts (activeFrom, activeTo), por HTTP, con
// almacenamiento en memoria. La equivalencia con PostgreSQL la cubre la suite de contrato de
// AlertStore (test:pg) y test/pg/completeness.pg-spec.ts.

const NOW = '2026-10-31T21:00:00.000Z';
const at = (seconds: number) => isoPlus(ALERT_T0, seconds);
const PERIOD = `activeFrom=${at(100)}&activeTo=${at(200)}`;

interface ListBody {
  generatedAt: string;
  alerts: { id: string; detectedAt: string; status: string }[];
  nextCursor: string | null;
}

describe('GET /api/v1/alerts: solapamiento temporal (EA3-A4) (e2e)', () => {
  let app: INestApplication<App>;
  let alerts: InMemoryAlertStore;
  const names = new Map<string, string>();

  async function start(env: Record<string, string> = {}): Promise<void> {
    alerts = new InMemoryAlertStore();
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(
          testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000', ...env }),
        ),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(new FakeClock(NOW))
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
    names.clear();
    const open = async (
      label: string,
      daemonId: string,
      kind: AlertKind,
      detected: number,
      resolved: number | null,
    ) => {
      const input = alertInput({ daemonId, kind, seconds: detected });
      names.set(input.id, label);
      await alerts.openAlert(input);
      if (resolved !== null) {
        await alerts.resolveAlert(daemonId, kind, at(resolved));
      }
    };
    // Mismos escenarios que la suite de contrato (sección 13.2 de la orden).
    await open('antesYDentro', 'srv-a', 'offline', 50, 150);
    await open('dentro', 'srv-a', 'memory_high', 120, null);
    await open('todoActiva', 'srv-a', 'disk_high', 50, null);
    await open('resueltaAntes', 'srv-a', 'cpu_high', 10, 90);
    await open('despues', 'srv-b', 'cpu_high', 250, 260);
    await open('resueltaEnInicio', 'srv-b', 'memory_high', 20, 100);
    await open('detectadaEnFinal', 'srv-b', 'disk_high', 200, null);
    await open('ceroDentro', 'srv-b', 'offline', 150, 150);
  }

  afterEach(async () => {
    await app?.close();
  });

  const list = (query: string, auth?: string) => {
    const req = request(app.getHttpServer()).get(`/api/v1/alerts?${query}`);
    return auth === undefined ? req : req.set('Authorization', auth);
  };
  const labels = (body: ListBody) =>
    body.alerts.map((a) => names.get(a.id) as string);

  describe('semántica', () => {
    beforeEach(() => start());

    it('devuelve las alertas activas en algún momento de [activeFrom, activeTo), en el orden de siempre', async () => {
      const { body } = await list(PERIOD).expect(200);
      // detectedAt descendente: 150, 120, 50, 50 (empate por id, no comprobado aquí).
      expect(labels(body).slice(0, 2)).toEqual(['ceroDentro', 'dentro']);
      expect([...labels(body)].sort()).toEqual(
        ['antesYDentro', 'ceroDentro', 'dentro', 'todoActiva'].sort(),
      );
      expect(body.nextCursor).toBeNull();
    });

    it('una alerta detectada antes del período y activa durante él: from/to no la encuentra, el solapamiento sí', async () => {
      const byDetection = await list(`from=${at(100)}&to=${at(200)}`).expect(
        200,
      );
      expect(labels(byDetection.body)).not.toContain('antesYDentro');
      const byActivity = await list(PERIOD).expect(200);
      expect(labels(byActivity.body)).toContain('antesYDentro');
    });

    it('solo activeFrom o solo activeTo', async () => {
      const fromOnly = await list(`activeFrom=${at(100)}`).expect(200);
      expect([...labels(fromOnly.body)].sort()).toEqual(
        [
          'antesYDentro',
          'ceroDentro',
          'dentro',
          'despues',
          'detectadaEnFinal',
          'todoActiva',
        ].sort(),
      );
      const toOnly = await list(`activeTo=${at(200)}`).expect(200);
      expect(labels(toOnly.body)).not.toContain('detectadaEnFinal');
      expect(labels(toOnly.body)).toContain('resueltaAntes');
    });

    it('se combina con status, daemonId, kind, severity y from/to', async () => {
      const active = await list(`${PERIOD}&status=active`).expect(200);
      expect([...labels(active.body)].sort()).toEqual(['dentro', 'todoActiva']);
      const device = await list(`${PERIOD}&daemonId=srv-b`).expect(200);
      expect(labels(device.body)).toEqual(['ceroDentro']);
      const critical = await list(
        `${PERIOD}&kind=offline&severity=critical`,
      ).expect(200);
      expect(labels(critical.body)).toEqual(['ceroDentro', 'antesYDentro']);
      const detected = await list(
        `${PERIOD}&from=${at(100)}&to=${at(200)}`,
      ).expect(200);
      expect(labels(detected.body)).toEqual(['ceroDentro', 'dentro']);
    });

    it('sin los parámetros nuevos, la respuesta es la de siempre (todas las alertas)', async () => {
      const { body } = await list('limit=500').expect(200);
      expect(body.alerts).toHaveLength(8);
      expect(Object.keys(body).sort()).toEqual([
        'alerts',
        'generatedAt',
        'nextCursor',
      ]);
    });

    it('consultar no modifica las alertas', async () => {
      const before = await alerts.listAlerts();
      await list(PERIOD).expect(200);
      await list(`${PERIOD}&status=active`).expect(200);
      expect(await alerts.listAlerts()).toEqual(before);
    });
  });

  describe('validación', () => {
    beforeEach(() => start());

    it.each([
      ['activeFrom = activeTo', `activeFrom=${at(100)}&activeTo=${at(100)}`],
      ['activeFrom > activeTo', `activeFrom=${at(200)}&activeTo=${at(100)}`],
    ])('%s → 400', async (_name, query) => {
      const { body } = await list(query).expect(400);
      expect(body.message).toEqual([ACTIVE_RANGE_MESSAGE]);
    });

    it.each([
      ['fecha sin zona', 'activeFrom=2026-10-31T20:00:00'],
      ['fecha inválida', 'activeTo=2026-02-30T00:00:00Z'],
      ['parámetro repetido', `activeFrom=${at(1)}&activeFrom=${at(2)}`],
    ])('%s → 400', async (_name, query) => {
      await list(query).expect(400);
    });
  });

  describe('paginación y cursores', () => {
    beforeEach(() => start());

    it('pagina con el período sin duplicados ni omisiones', async () => {
      const full = (await list(`${PERIOD}&limit=500`).expect(200))
        .body as ListBody;
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string =
          cursor === null
            ? `${PERIOD}&limit=1`
            : `${PERIOD}&limit=1&before=${cursor}`;
        const page = (await list(query).expect(200)).body as ListBody;
        ids.push(...page.alerts.map((a) => a.id));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(ids).toEqual(full.alerts.map((a) => a.id));
    });

    it('el cursor exige el mismo período: cambiarlo, quitarlo o agregarlo es otra consulta (400)', async () => {
      const first = (await list(`${PERIOD}&limit=1`).expect(200))
        .body as ListBody;
      const cursor = first.nextCursor as string;
      for (const query of [
        `before=${cursor}`,
        `activeFrom=${at(100)}&activeTo=${at(201)}&before=${cursor}`,
        `activeFrom=${at(100)}&before=${cursor}`,
      ]) {
        const { body } = await list(query).expect(400);
        expect(body.message).toEqual([ALERT_CURSOR_MISMATCH_MESSAGE]);
      }
      const plain = (await list('limit=1').expect(200)).body as ListBody;
      const { body } = await list(
        `${PERIOD}&before=${plain.nextCursor}`,
      ).expect(400);
      expect(body.message).toEqual([ALERT_CURSOR_MISMATCH_MESSAGE]);
    });

    it('compatibilidad con EA3-A3: sin período, nextCursor tiene exactamente la forma de A3 y sigue funcionando', async () => {
      const first = (await list('limit=3').expect(200)).body as ListBody;
      const payload = JSON.parse(
        Buffer.from(first.nextCursor as string, 'base64url').toString('utf8'),
      );
      expect(Object.keys(payload.q).sort()).toEqual([
        'daemonId',
        'from',
        'kind',
        'severity',
        'status',
        'to',
      ]);
      // Un cursor construido como lo hacía A3 (sin las claves nuevas) es el mismo texto.
      const last = first.alerts[2];
      const a3 = Buffer.from(
        JSON.stringify({
          v: 1,
          q: {
            daemonId: null,
            from: null,
            kind: null,
            severity: null,
            status: null,
            to: null,
          },
          d: last.detectedAt,
          i: last.id,
        }),
      ).toString('base64url');
      expect(first.nextCursor).toBe(a3);
      expect(
        encodeAlertCursor(normalizeAlertFilters({}), {
          detectedAt: last.detectedAt,
          id: last.id,
        }),
      ).toBe(a3);
      const second = (await list(`limit=500&before=${a3}`).expect(200))
        .body as ListBody;
      expect(second.alerts).toHaveLength(5);
      expect(second.nextCursor).toBeNull();
    });
  });

  describe('autenticación de lectura', () => {
    beforeEach(() => start({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY }));

    it('401 sin la clave de lectura, también con parámetros inválidos; 200 con ella', async () => {
      await list(PERIOD).expect(401);
      await list('activeFrom=mal').expect(401);
      await list(PERIOD, DASHBOARD_AUTH_HEADER).expect(200);
    });
  });
});
