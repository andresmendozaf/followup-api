import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { FakeClock } from '../../test/support/fake-clock';
import { isoPlus, NOW, reportBody } from '../../test/support/report-fixtures';
import { testConfig } from '../../test/support/test-config';
import { ServerReportDto } from '../reports/dto/server-report.dto';
import { ReportsService } from '../reports/reports.service';
import { FlakyAlertStore } from '../../test/support/flaky-alert-store';
import { AlertKind, StoredAlert } from '../storage/alert-store';
import { InMemoryTelemetryStore } from '../storage/in-memory-telemetry-store';
import { StorageUnavailableError } from '../storage/telemetry-store';
import { AlertsService } from './alerts.service';

const INTERVAL = 30_000;
const E = 95; // elevado para las tres métricas
const N = 10; // normal

type Values = { cpu?: number; memory?: number; disk?: number };

describe('AlertsService', () => {
  let clock: FakeClock;
  let telemetry: InMemoryTelemetryStore;
  let store: FlakyAlertStore;
  let service: AlertsService;
  let reports: ReportsService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    clock = new FakeClock(NOW);
    telemetry = new InMemoryTelemetryStore({
      historyLimit: 100,
      maxServers: 20,
    });
    store = new FlakyAlertStore();
    service = new AlertsService(telemetry, store, testConfig(), clock);
    reports = new ReportsService(telemetry, clock, service);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function body(daemonId: string, values: Values, timestamp: string) {
    return plainToInstance(
      ServerReportDto,
      reportBody({
        daemonId,
        sentAt: timestamp,
        intervalMs: INTERVAL,
        resources: {
          cpuUsagePercent: values.cpu ?? N,
          memoryUsagePercent: values.memory ?? N,
          diskUsagePercent: values.disk ?? N,
          timestamp,
        },
      }),
    );
  }

  /** Avanza un intervalo y envía un reporte cuya muestra es 1 s anterior a la recepción. */
  async function send(daemonId: string, values: Values = {}) {
    clock.advance(INTERVAL);
    return reports.receive(
      body(daemonId, values, isoPlus(clock.now().toISOString(), -1)),
    );
  }

  async function sendMany(daemonId: string, count: number, values: Values) {
    for (let i = 0; i < count; i += 1) await send(daemonId, values);
  }

  const active = async (daemonId?: string) =>
    (await store.inner.listActiveAlerts(daemonId)).map(
      (a) => `${a.daemonId}:${a.kind}`,
    );

  const find = async (
    kind: AlertKind,
    daemonId = 'pc-01',
  ): Promise<StoredAlert[]> =>
    (await store.inner.listAlerts({ daemonId })).filter((a) => a.kind === kind);

  describe('rendimiento al recibir reportes', () => {
    it('abre una alerta con la 5.ª muestra elevada consecutiva, con su valor, umbral y recepción', async () => {
      await sendMany('pc-01', 4, { cpu: 90 });
      expect(await active()).toEqual([]);
      const fifth = await send('pc-01', { cpu: 97.5 });
      const [alert] = await find('cpu_high');
      expect(alert).toMatchObject({
        status: 'active',
        severity: 'warning',
        detectedAt: fifth.receivedAt,
        observedValue: 97.5,
        threshold: 85,
        resolvedAt: null,
      });
    });

    it('no abre con 4 elevadas seguidas de una normal', async () => {
      await sendMany('pc-01', 4, { memory: E });
      await send('pc-01', { memory: N });
      expect(await active()).toEqual([]);
    });

    it('resuelve con la 3.ª muestra normal consecutiva y conserva el historial', async () => {
      await sendMany('pc-01', 5, { disk: E });
      await sendMany('pc-01', 2, { disk: N });
      expect(await active()).toEqual(['pc-01:disk_high']);
      const third = await send('pc-01', { disk: N });
      expect(await active()).toEqual([]);
      const [alert] = await find('disk_high');
      expect(alert).toMatchObject({
        status: 'resolved',
        resolvedAt: third.receivedAt,
      });
    });

    it('varias anomalías simultáneas e independientes en un mismo dispositivo', async () => {
      await sendMany('pc-01', 5, { cpu: E, memory: E });
      expect(await active()).toEqual(['pc-01:cpu_high', 'pc-01:memory_high']);
      await sendMany('pc-01', 3, { cpu: N, memory: E });
      expect(await active()).toEqual(['pc-01:memory_high']);
    });

    it('cada dispositivo se evalúa por separado (10 dispositivos del Daemon)', async () => {
      const ids = [
        'pc-01',
        'pc-02',
        ...Array.from({ length: 8 }, (_, i) => `cam-0${i + 1}`),
      ];
      for (let round = 0; round < 5; round += 1) {
        clock.advance(INTERVAL);
        const ts = isoPlus(clock.now().toISOString(), -1);
        for (const id of ids) {
          await reports.receive(
            body(id, id === 'cam-03' ? { cpu: E } : {}, ts),
          );
        }
      }
      expect(await active()).toEqual(['cam-03:cpu_high']);
    });

    it('solo evalúa reportes nuevos que son la muestra más reciente', async () => {
      const evaluate = jest.spyOn(service, 'onReportAccepted');
      await send('pc-01');
      expect(evaluate).toHaveBeenCalledTimes(1);

      // Duplicado idéntico (200): no se evalúa.
      const now = clock.now().toISOString();
      await reports.receive(body('pc-01', {}, isoPlus(now, -1)));
      expect(evaluate).toHaveBeenCalledTimes(1);

      // Reporte desordenado (latest: false): no se evalúa.
      const receipt = await reports.receive(
        body('pc-01', {}, isoPlus(now, -10)),
      );
      expect(receipt).toMatchObject({ outcome: 'created', latest: false });
      expect(evaluate).toHaveBeenCalledTimes(1);
    });

    it('un reporte histórico desordenado no completa ni interrumpe una racha', async () => {
      await sendMany('pc-01', 4, { cpu: E });
      // Muestra elevada antigua, intercalada: no es latest y no se evalúa.
      await reports.receive(body('pc-01', { cpu: E }, isoPlus(NOW, 5)));
      expect(await active()).toEqual([]);
    });
  });

  describe('conectividad (barrido)', () => {
    beforeEach(async () => {
      await send('pc-01'); // lastContactAt = NOW + 30 s
    });
    const lastContact = () => isoPlus(NOW, 30);

    it('en el límite exacto de 3 intervalos no abre; 1 ms después abre con offlineAt', async () => {
      clock.set(isoPlus(lastContact(), 90));
      expect((await service.sweep()).changes).toEqual([]);
      clock.advance(1);
      const result = await service.sweep();
      expect(result.changes.map((c) => c.action)).toEqual(['opened']);
      expect(result.changes[0].alert).toMatchObject({
        kind: 'offline',
        severity: 'critical',
        detectedAt: isoPlus(lastContact(), 90),
        observedValue: null,
        threshold: null,
      });
    });

    it('barridos repetidos no duplican la alerta offline', async () => {
      clock.set(isoPlus(lastContact(), 600));
      await service.sweep();
      clock.advance(60_000);
      expect((await service.sweep()).changes).toEqual([]);
      expect(await find('offline')).toHaveLength(1);
    });

    it('al reconectar, el reporte resuelve la alerta offline con su recepción', async () => {
      clock.set(isoPlus(lastContact(), 600));
      await service.sweep();
      const receipt = await send('pc-01');
      const [alert] = await find('offline');
      expect(alert).toMatchObject({
        status: 'resolved',
        resolvedAt: receipt.receivedAt,
      });
    });

    it('si el contacto llega sin evaluación (duplicado), el barrido resuelve con lastContactAt', async () => {
      clock.set(isoPlus(lastContact(), 600));
      await service.sweep();
      // Reenvío de la última muestra: duplicado, cuenta como contacto pero no evalúa.
      await reports.receive(body('pc-01', {}, isoPlus(lastContact(), -1)));
      expect(await active()).toEqual(['pc-01:offline']);
      await service.sweep();
      const [alert] = await find('offline');
      expect(alert).toMatchObject({
        status: 'resolved',
        resolvedAt: clock.now().toISOString(),
      });
    });

    it('conserva el historial de desconexiones', async () => {
      for (let i = 0; i < 2; i += 1) {
        clock.advance(10 * 60_000);
        await service.sweep();
        await send('pc-01');
      }
      const offline = await find('offline');
      expect(offline.map((a) => a.status)).toEqual(['resolved', 'resolved']);
    });

    it('un reloj que retrocede no resuelve la alerta offline sin contacto nuevo', async () => {
      clock.set(isoPlus(lastContact(), 600));
      await service.sweep();
      clock.set(isoPlus(lastContact(), 10)); // "online" según el reloj, sin contacto
      expect((await service.sweep()).changes).toEqual([]);
      expect(await active()).toEqual(['pc-01:offline']);
    });

    it('la falta de contacto no resuelve una anomalía de rendimiento', async () => {
      await sendMany('pc-01', 5, { cpu: E });
      clock.advance(3600_000);
      await service.sweep();
      expect(await active()).toEqual(['pc-01:cpu_high', 'pc-01:offline']);
    });
  });

  describe('fallos y recuperación', () => {
    it('si la evaluación falla, el reporte se acepta igual y queda registrado', async () => {
      await sendMany('pc-01', 4, { cpu: E });
      store.failing = true;
      const receipt = await send('pc-01', { cpu: E });
      expect(receipt.outcome).toBe('created');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'Evaluación de alertas pendiente daemonId=pc-01',
        ),
      );
      store.failing = false;
      expect(await active()).toEqual([]);
    });

    it('el barrido recupera la evaluación pendiente sin esperar otro reporte', async () => {
      await sendMany('pc-01', 4, { cpu: E });
      store.failing = true;
      const fifth = await send('pc-01', { cpu: E });
      store.failing = false;
      const result = await service.sweep();
      expect(result.changes.map((c) => `${c.action}:${c.alert.kind}`)).toEqual([
        'opened:cpu_high',
      ]);
      // La detección es la recepción de la muestra que completó la racha, no la del barrido.
      expect((await find('cpu_high'))[0].detectedAt).toBe(fifth.receivedAt);
    });

    it('reinicio: un servicio nuevo reconcilia lo guardado antes de evaluar', async () => {
      // Reportes guardados sin evaluación (por ejemplo, la API se detuvo en medio).
      const raw = new ReportsService(telemetry, clock);
      for (let i = 0; i < 5; i += 1) {
        clock.advance(INTERVAL);
        await raw.receive(
          body('pc-01', { memory: E }, isoPlus(clock.now().toISOString(), -1)),
        );
      }
      const restarted = new AlertsService(
        telemetry,
        store,
        testConfig(),
        clock,
      );
      await restarted.sweep();
      expect(await active()).toEqual(['pc-01:memory_high']);
    });

    it('un fallo en un servidor no impide barrer los demás', async () => {
      await send('pc-01');
      await send('pc-02');
      const original = store.listActiveAlerts.bind(store);
      jest
        .spyOn(store, 'listActiveAlerts')
        .mockImplementation((daemonId?: string) =>
          daemonId === 'pc-01'
            ? Promise.reject(new StorageUnavailableError('simulado'))
            : original(daemonId),
        );
      clock.advance(3600_000);
      const result = await service.sweep();
      expect(result).toMatchObject({ skipped: false, servers: 2, failures: 1 });
      expect(await active()).toEqual(['pc-02:offline']);
    });

    it('si no puede leer los servidores, el barrido rechaza (se reintenta en el siguiente)', async () => {
      jest
        .spyOn(telemetry, 'listServers')
        .mockRejectedValueOnce(new StorageUnavailableError('simulado'));
      await expect(service.sweep()).rejects.toThrow(StorageUnavailableError);
    });
  });

  describe('concurrencia', () => {
    it('evaluaciones simultáneas del mismo dispositivo abren una sola alerta', async () => {
      await sendMany('pc-01', 5, { cpu: E });
      const last = (await telemetry.listReports('pc-01')).at(-1);
      if (last === undefined) throw new Error('sin reportes');
      await Promise.all([
        ...Array.from({ length: 10 }, () => service.onReportAccepted(last)),
        service.sweep(),
        service.sweep(),
      ]);
      expect(await find('cpu_high')).toHaveLength(1);
    });

    it('evaluaciones fuera de orden convergen al estado de los datos guardados', async () => {
      await sendMany('pc-01', 5, { cpu: E });
      const elevated = (await telemetry.listReports('pc-01')).at(-1);
      await sendMany('pc-01', 3, { cpu: N });
      expect(await active()).toEqual([]);
      // Llega tarde la evaluación del reporte elevado: lee los datos actuales y no reabre.
      if (elevated === undefined) throw new Error('sin reportes');
      await service.onReportAccepted(elevated);
      expect(await active()).toEqual([]);
    });

    it('si otra instancia está barriendo, el barrido se omite', async () => {
      let release!: () => void;
      const held = store.runExclusive(
        'alert-sweep',
        () => new Promise<void>((resolve) => (release = resolve)),
      );
      expect(await service.sweep()).toEqual({
        skipped: true,
        servers: 0,
        failures: 0,
        changes: [],
      });
      release();
      await held;
    });
  });
});
