import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConnectivitySweep } from '../src/alerts/connectivity-sweep';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { CLOCK } from '../src/common/clock';
import { ALERT_STORE, StoredAlert } from '../src/storage/alert-store';
import { InMemoryAlertStore } from '../src/storage/in-memory-alert-store';
import { InMemoryTelemetryStore } from '../src/storage/in-memory-telemetry-store';
import { TELEMETRY_STORE } from '../src/storage/telemetry-store';
import { FakeClock } from './support/fake-clock';
import { isoPlus, NOW, reportBody } from './support/report-fixtures';
import { AUTH_HEADER, testConfig } from './support/test-config';

// EA3-A1.4: desconexiones simultáneas por una pausa general y resolución de la alerta offline
// mediante duplicados y reportes desordenados. Solo documenta y fija el comportamiento vigente
// (DEC-06): no cambia las reglas de conectividad. Reloj controlado y barrido manual: sin esperas.

const PREFIX = 'followup-local-01';
const DEVICES = [
  `${PREFIX}-pc-01`,
  `${PREFIX}-pc-02`,
  ...Array.from({ length: 8 }, (_, i) => `${PREFIX}-cam-0${i + 1}`),
];
const INTERVAL = 30_000;
const OFFLINE_AFTER = 3 * INTERVAL;

// isoPlus (fixtures) suma segundos; aquí se trabaja en milisegundos, como intervalMs.
const plusMs = (iso: string, ms: number) =>
  new Date(Date.parse(iso) + ms).toISOString();

interface ServerView {
  daemonId: string;
  status: 'online' | 'offline';
  lastContactAt: string;
  offlineAt: string;
}

describe('Conectividad: pausas generales y recuperación (EA3-A1.4) (e2e)', () => {
  let clock: FakeClock;
  let telemetry: InMemoryTelemetryStore;
  let alerts: InMemoryAlertStore;
  const apps: INestApplication<App>[] = [];

  // API completa con reloj controlado. Los almacenamientos se comparten entre instancias para
  // simular un reinicio de la API sin perder los datos (como con PostgreSQL).
  async function startApp(): Promise<INestApplication<App>> {
    const moduleRef = await Test.createTestingModule({
      // Intervalo máximo: el barrido periódico no corre solo; la prueba lo ejecuta a mano.
      imports: [
        AppModule.register(testConfig({ ALERT_SWEEP_INTERVAL_MS: '3600000' })),
      ],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .overrideProvider(TELEMETRY_STORE)
      .useValue(telemetry)
      .overrideProvider(ALERT_STORE)
      .useValue(alerts)
      .compile();
    const app = moduleRef.createNestApplication<INestApplication<App>>({
      logger: false,
    });
    configureApp(app);
    await app.init();
    // El barrido de arranque (onApplicationBootstrap) ya terminó al volver de aquí.
    await app.get(ConnectivitySweep).runOnce();
    apps.push(app);
    return app;
  }

  beforeEach(() => {
    clock = new FakeClock(NOW);
    telemetry = new InMemoryTelemetryStore({
      historyLimit: 100,
      maxServers: 100,
    });
    alerts = new InMemoryAlertStore();
  });

  afterEach(async () => {
    while (apps.length > 0) await apps.pop()?.close();
  });

  function body(daemonId: string, timestamp: string, cpu = 20) {
    return reportBody({
      daemonId,
      sentAt: timestamp,
      intervalMs: INTERVAL,
      resources: {
        cpuUsagePercent: cpu,
        memoryUsagePercent: 30,
        diskUsagePercent: 40,
        timestamp,
      },
    });
  }

  const post = (app: INestApplication<App>, payload: object) =>
    request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', AUTH_HEADER)
      .send(payload);

  /** Un tick del Daemon: avanza un intervalo y cada dispositivo envía su reporte. Devuelve el timestamp. */
  async function tick(
    app: INestApplication<App>,
    devices: readonly string[] = DEVICES,
  ): Promise<string> {
    clock.advance(INTERVAL);
    const ts = isoPlus(clock.now().toISOString(), -1);
    for (const id of devices) await post(app, body(id, ts)).expect(201);
    return ts;
  }

  async function servers(app: INestApplication<App>): Promise<ServerView[]> {
    const response = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .expect(200);
    return response.body.servers as ServerView[];
  }

  const sweep = (app: INestApplication<App>) =>
    app.get(ConnectivitySweep).runOnce();

  const offlineAlerts = async (status?: 'active' | 'resolved') =>
    (await alerts.listAlerts({ kind: 'offline', status })).sort((a, b) =>
      a.daemonId < b.daemonId ? -1 : 1,
    );

  describe('desconexión simultánea por una pausa general', () => {
    it('pausa general: los 10 pasan a offline a la vez, el barrido abre 10 alertas y los reportes siguientes las resuelven', async () => {
      const app = await startApp();
      await tick(app);
      await tick(app);
      const lastContactAt = clock.now().toISOString();

      // Pausa general (equipo suspendido o red caída): nadie reporta. En el umbral exacto
      // todavía están online (≤ 3 intervalos).
      clock.advance(OFFLINE_AFTER);
      expect((await servers(app)).map((s) => s.status)).toEqual(
        DEVICES.map(() => 'online'),
      );

      // Un milisegundo después, todos están offline en GET /servers, pero las alertas solo las
      // abre el barrido: el estado se calcula al consultar y la alerta, al barrer.
      clock.advance(1);
      const offline = await servers(app);
      expect(offline.every((s) => s.status === 'offline')).toBe(true);
      expect(await offlineAlerts()).toEqual([]);

      const result = await sweep(app);
      expect(result.servers).toBe(10);
      expect(result.failures).toBe(0);
      const opened = await offlineAlerts('active');
      expect(opened).toHaveLength(10);
      for (const alert of opened) {
        expect(alert).toMatchObject({
          kind: 'offline',
          severity: 'critical',
          status: 'active',
          // detectedAt = offlineAt = lastContactAt + 3 × intervalMs (regla sin cambios).
          detectedAt: plusMs(lastContactAt, OFFLINE_AFTER),
          resolvedAt: null,
        });
      }

      // Barrer otra vez no duplica ni cambia nada.
      clock.advance(15_000);
      expect((await sweep(app)).changes).toEqual([]);
      expect(await offlineAlerts('active')).toHaveLength(10);

      // Recuperación: cada dispositivo vuelve a reportar y su POST resuelve su alerta al instante.
      clock.advance(INTERVAL);
      const ts = isoPlus(clock.now().toISOString(), -1);
      const recoveredAt = clock.now().toISOString();
      for (const id of DEVICES) {
        await post(app, body(id, ts)).expect(201);
      }
      expect(await offlineAlerts('active')).toEqual([]);
      const resolved = await offlineAlerts('resolved');
      expect(resolved).toHaveLength(10);
      expect(resolved.every((a) => a.resolvedAt === recoveredAt)).toBe(true);
      expect((await servers(app)).every((s) => s.status === 'online')).toBe(
        true,
      );
      // La pausa no abrió alertas de rendimiento.
      expect(
        (await alerts.listAlerts()).filter((a) => a.kind !== 'offline'),
      ).toEqual([]);
    });

    it('reinicio prolongado de la API (B5-D2): el barrido de arranque abre las alertas y los reportes siguientes las resuelven', async () => {
      const first = await startApp();
      await tick(first);
      const lastContactAt = clock.now().toISOString();
      await first.close();
      apps.pop();

      // La API estuvo detenida más de 3 intervalos; los datos se conservan (almacenamientos compartidos).
      clock.advance(OFFLINE_AFTER + 5_000);
      const second = await startApp();

      const opened = await offlineAlerts('active');
      expect(opened.map((a) => a.daemonId)).toEqual([...DEVICES].sort());
      expect(
        opened.every(
          (a) => a.detectedAt === plusMs(lastContactAt, OFFLINE_AFTER),
        ),
      ).toBe(true);

      await tick(second);
      expect(await offlineAlerts('active')).toEqual([]);
      expect(await offlineAlerts('resolved')).toHaveLength(10);
    });

    it('una pausa que no supera 3 intervalos no abre alertas', async () => {
      const app = await startApp();
      await tick(app);
      clock.advance(OFFLINE_AFTER);
      await sweep(app);
      expect(await offlineAlerts()).toEqual([]);
      await tick(app);
      expect(await offlineAlerts()).toEqual([]);
    });
  });

  describe('resolución de la alerta offline con duplicados y reportes desordenados', () => {
    const DEVICE = DEVICES[0];

    /** Deja al dispositivo con una alerta offline activa; devuelve el timestamp de su última muestra. */
    async function openOffline(app: INestApplication<App>): Promise<{
      ts: string;
      alert: StoredAlert;
    }> {
      // Dos muestras: la desordenada de la otra prueba cabe entre ambas.
      await tick(app, [DEVICE]);
      const ts = await tick(app, [DEVICE]);
      clock.advance(OFFLINE_AFTER + 1);
      await sweep(app);
      const [alert] = await offlineAlerts('active');
      expect(alert?.daemonId).toBe(DEVICE);
      return { ts, alert };
    }

    it('duplicado: renueva lastContactAt, la alerta sigue activa hasta el barrido y este la resuelve', async () => {
      const app = await startApp();
      const { ts, alert } = await openOffline(app);

      clock.advance(10_000);
      const contactAt = clock.now().toISOString();
      const duplicate = await post(app, body(DEVICE, ts)).expect(200);
      expect(duplicate.body).toMatchObject({ outcome: 'duplicate' });

      // El duplicado demuestra conectividad: GET /servers ya lo muestra online...
      const [server] = await servers(app);
      expect(server).toMatchObject({
        status: 'online',
        lastContactAt: contactAt,
      });
      // ...pero no dispara la evaluación de alertas (solo lo hace un reporte nuevo y más
      // reciente), así que la alerta offline sigue activa por ahora.
      expect(await offlineAlerts('active')).toEqual([alert]);

      // El barrido siguiente ve el contacto posterior a la detección y la resuelve.
      clock.advance(15_000);
      const result = await sweep(app);
      expect(result.changes.map((c) => c.action)).toEqual(['resolved']);
      expect(await offlineAlerts('active')).toEqual([]);
      const [resolved] = await offlineAlerts('resolved');
      expect(resolved).toMatchObject({ id: alert.id, resolvedAt: contactAt });
    });

    it('reporte desordenado: se guarda (latest: false), renueva lastContactAt y el barrido resuelve la alerta', async () => {
      const app = await startApp();
      const { ts, alert } = await openOffline(app);

      clock.advance(10_000);
      const contactAt = clock.now().toISOString();
      // Muestra anterior a la última guardada que todavía no existía.
      const older = plusMs(ts, -INTERVAL / 2);
      const response = await post(app, body(DEVICE, older)).expect(201);
      expect(response.body).toMatchObject({
        outcome: 'created',
        latest: false,
      });

      const [server] = await servers(app);
      expect(server).toMatchObject({
        status: 'online',
        lastContactAt: contactAt,
      });
      // La última medición no cambia y la alerta sigue activa hasta el barrido.
      expect(await offlineAlerts('active')).toEqual([alert]);

      clock.advance(15_000);
      await sweep(app);
      expect(await offlineAlerts('active')).toEqual([]);
      const [resolved] = await offlineAlerts('resolved');
      expect(resolved).toMatchObject({ id: alert.id, resolvedAt: contactAt });
    });

    it('control: un reporte nuevo y más reciente la resuelve en el propio POST, sin esperar al barrido', async () => {
      const app = await startApp();
      const { alert } = await openOffline(app);

      clock.advance(10_000);
      const contactAt = clock.now().toISOString();
      await post(app, body(DEVICE, isoPlus(contactAt, -1))).expect(201);
      const [resolved] = await offlineAlerts('resolved');
      expect(resolved).toMatchObject({ id: alert.id, resolvedAt: contactAt });
    });
  });
});
