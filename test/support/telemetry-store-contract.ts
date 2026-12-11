import {
  StoredReport,
  TelemetryStore,
} from '../../src/storage/telemetry-store';
import { NOW, isoPlus, storedReport } from './report-fixtures';

/** Base de las muestras de la suite: cada prueba las indica en segundos respecto de T0. */
export const T0 = '2026-10-31T20:00:00.000Z';

// Reporte cuya muestra está `seconds` segundos después de T0.
export function sample(
  seconds: number,
  overrides: Parameters<typeof storedReport>[0] = {},
): StoredReport {
  return storedReport({
    ...overrides,
    resources: { timestamp: isoPlus(T0, seconds), ...overrides.resources },
  });
}

export function timestampsOf(reports: readonly StoredReport[]): number[] {
  return reports.map(
    (report) =>
      (Date.parse(report.resources.timestamp) - Date.parse(T0)) / 1000,
  );
}

/** Opciones que la suite necesita controlar en cualquier implementación. */
export interface ContractStoreOptions {
  readonly maxServers: number;
}

export interface ContractStore {
  readonly store: TelemetryStore;
  /** Libera los recursos de la prueba (por ejemplo, un esquema temporal de PostgreSQL). */
  readonly cleanup?: () => Promise<void>;
}

/**
 * Comportamiento que toda implementación de TelemetryStore debe cumplir.
 * La fábrica debe entregar un almacenamiento vacío y sin límite de historial
 * que interfiera: las pruebas guardan como máximo 10 muestras por servidor.
 * Lo propio de cada implementación (límite por cantidad, purga por tiempo,
 * objetos congelados...) se prueba aparte.
 */
export function describeTelemetryStoreContract(
  name: string,
  createStore: (options: ContractStoreOptions) => Promise<ContractStore>,
): void {
  describe(`${name} (contrato de TelemetryStore)`, () => {
    let store: TelemetryStore;
    let cleanup: (() => Promise<void>) | undefined;

    beforeEach(async () => {
      ({ store, cleanup } = await createStore({ maxServers: 3 }));
    });

    afterEach(async () => {
      await cleanup?.();
    });

    describe('registro automático', () => {
      it('empieza sin servidores', async () => {
        expect(await store.listServers()).toEqual([]);
        expect(await store.listReports('desconocido')).toEqual([]);
      });

      it('da de alta un servidor con su primer reporte', async () => {
        const report = sample(0, { receivedAt: NOW, intervalMs: 15000 });

        expect(await store.saveReport(report)).toEqual({
          outcome: 'created',
          latest: true,
        });
        expect(await store.listServers()).toEqual([
          {
            daemonId: 'followup-local-01',
            firstSeenAt: NOW,
            lastContactAt: NOW,
            intervalMs: 15000,
            latestReport: report,
          },
        ]);
        expect(await store.listReports('followup-local-01')).toEqual([report]);
      });

      it('lista los servidores ordenados por daemonId', async () => {
        for (const daemonId of ['tienda-c', 'tienda-a', 'tienda-b']) {
          await store.saveReport(sample(0, { daemonId }));
        }
        const servers = await store.listServers();
        expect(servers.map((server) => server.daemonId)).toEqual([
          'tienda-a',
          'tienda-b',
          'tienda-c',
        ]);
      });

      it('rechaza servidores nuevos al alcanzar el máximo, sin afectar a los existentes', async () => {
        for (const daemonId of ['a', 'b', 'c']) {
          await store.saveReport(sample(0, { daemonId }));
        }

        expect(await store.saveReport(sample(0, { daemonId: 'd' }))).toEqual({
          outcome: 'server-limit',
        });
        expect(await store.saveReport(sample(30, { daemonId: 'a' }))).toEqual({
          outcome: 'created',
          latest: true,
        });
        expect(await store.listServers()).toHaveLength(3);
        expect(await store.listReports('d')).toEqual([]);
      });
    });

    describe('última comunicación y última medición', () => {
      it('actualiza lastContactAt e intervalMs con cada reporte aceptado y conserva firstSeenAt', async () => {
        await store.saveReport(sample(0, { receivedAt: isoPlus(NOW, 0) }));
        await store.saveReport(
          sample(30, { receivedAt: isoPlus(NOW, 30), intervalMs: 60000 }),
        );

        const [server] = await store.listServers();
        expect(server.firstSeenAt).toBe(NOW);
        expect(server.lastContactAt).toBe(isoPlus(NOW, 30));
        expect(server.intervalMs).toBe(60000);
        expect(server.latestReport.resources.timestamp).toBe(isoPlus(T0, 30));
        expect(await store.listReports('followup-local-01')).toHaveLength(2);
      });

      // D6: dos solicitudes concurrentes pueden llegar al almacenamiento en orden
      // inverso a su receivedAt; la última comunicación no debe retroceder.
      it('un reporte con receivedAt anterior se guarda sin hacer retroceder lastContactAt ni intervalMs', async () => {
        await store.saveReport(sample(0, { receivedAt: isoPlus(NOW, 10) }));

        expect(
          await store.saveReport(
            sample(30, { receivedAt: isoPlus(NOW, 5), intervalMs: 60000 }),
          ),
        ).toEqual({ outcome: 'created', latest: true });
        const [server] = await store.listServers();
        expect(server.lastContactAt).toBe(isoPlus(NOW, 10));
        expect(server.intervalMs).toBe(30000);
        expect(server.latestReport.resources.timestamp).toBe(isoPlus(T0, 30));
      });

      it('con el mismo receivedAt, la comunicación más reciente actualiza intervalMs', async () => {
        await store.saveReport(sample(0, { receivedAt: NOW }));
        await store.saveReport(
          sample(30, { receivedAt: NOW, intervalMs: 60000 }),
        );

        const [server] = await store.listServers();
        expect(server.lastContactAt).toBe(NOW);
        expect(server.intervalMs).toBe(60000);
      });
    });

    describe('duplicados', () => {
      it('reconoce la misma muestra con las mismas métricas como duplicado', async () => {
        const original = sample(0, { receivedAt: isoPlus(NOW, 0) });
        await store.saveReport(original);

        // Un reintento puede traer otro sentAt, receivedAt e intervalMs.
        const retry = sample(0, {
          receivedAt: isoPlus(NOW, 10),
          sentAt: isoPlus(T0, 5),
          intervalMs: 60000,
        });

        expect(await store.saveReport(retry)).toEqual({
          outcome: 'duplicate',
          original,
          latest: true,
        });
        const [server] = await store.listServers();
        expect(await store.listReports('followup-local-01')).toEqual([
          original,
        ]);
        expect(server.latestReport).toEqual(original);
        expect(server.lastContactAt).toBe(isoPlus(NOW, 10));
        expect(server.intervalMs).toBe(60000);
      });

      it('un duplicado con receivedAt anterior no hace retroceder lastContactAt ni intervalMs', async () => {
        const original = sample(0, { receivedAt: isoPlus(NOW, 10) });
        await store.saveReport(original);

        expect(
          await store.saveReport(
            sample(0, { receivedAt: isoPlus(NOW, 5), intervalMs: 60000 }),
          ),
        ).toEqual({ outcome: 'duplicate', original, latest: true });
        const [server] = await store.listServers();
        expect(server.lastContactAt).toBe(isoPlus(NOW, 10));
        expect(server.intervalMs).toBe(30000);
      });

      it('indica latest: false si el duplicado no es la muestra más reciente', async () => {
        await store.saveReport(sample(0));
        await store.saveReport(sample(30));

        const result = await store.saveReport(sample(0));
        expect(result).toMatchObject({ outcome: 'duplicate', latest: false });
      });

      it('la misma muestra de otro servidor no es un duplicado', async () => {
        await store.saveReport(sample(0, { daemonId: 'a' }));
        expect(await store.saveReport(sample(0, { daemonId: 'b' }))).toEqual({
          outcome: 'created',
          latest: true,
        });
      });
    });

    describe('conflictos', () => {
      it.each(['cpuUsagePercent', 'memoryUsagePercent', 'diskUsagePercent'])(
        'rechaza la misma muestra con %s distinto sin modificar nada',
        async (field) => {
          await store.saveReport(sample(0, { receivedAt: isoPlus(NOW, 0) }));
          const before = await store.listServers();

          const result = await store.saveReport(
            sample(0, {
              receivedAt: isoPlus(NOW, 10),
              resources: { [field]: 50 },
            }),
          );

          expect(result).toEqual({ outcome: 'conflict' });
          expect(await store.listServers()).toEqual(before);
          expect(await store.listReports('followup-local-01')).toHaveLength(1);
        },
      );
    });

    describe('reportes desordenados', () => {
      it('inserta en orden cronológico de la muestra y no reemplaza la última medición', async () => {
        await store.saveReport(sample(0));
        await store.saveReport(sample(60));

        expect(await store.saveReport(sample(30))).toEqual({
          outcome: 'created',
          latest: false,
        });
        expect(
          timestampsOf(await store.listReports('followup-local-01')),
        ).toEqual([0, 30, 60]);
        const [server] = await store.listServers();
        expect(server.latestReport.resources.timestamp).toBe(isoPlus(T0, 60));
      });

      it('un reporte desordenado actualiza igualmente la última comunicación', async () => {
        await store.saveReport(sample(60, { receivedAt: isoPlus(NOW, 0) }));
        await store.saveReport(sample(30, { receivedAt: isoPlus(NOW, 5) }));

        const [server] = await store.listServers();
        expect(server.lastContactAt).toBe(isoPlus(NOW, 5));
      });
    });

    describe('listReports', () => {
      beforeEach(async () => {
        for (const seconds of [0, 30, 60, 90, 120]) {
          await store.saveReport(sample(seconds));
        }
      });

      it('filtra por rango inclusivo de la muestra', async () => {
        const reports = await store.listReports('followup-local-01', {
          from: isoPlus(T0, 30),
          to: isoPlus(T0, 90),
        });
        expect(timestampsOf(reports)).toEqual([30, 60, 90]);
      });

      it('con limit devuelve las más recientes del rango, en orden cronológico', async () => {
        const reports = await store.listReports('followup-local-01', {
          limit: 2,
        });
        expect(timestampsOf(reports)).toEqual([90, 120]);
      });

      it('devuelve vacío con un rango sin muestras o invertido', async () => {
        expect(
          await store.listReports('followup-local-01', {
            from: isoPlus(T0, 200),
          }),
        ).toEqual([]);
        expect(
          await store.listReports('followup-local-01', {
            from: isoPlus(T0, 90),
            to: isoPlus(T0, 30),
          }),
        ).toEqual([]);
      });
    });

    // EA3-A2: rango semiabierto y cursor del histórico.
    describe('listReports con before (exclusivo)', () => {
      beforeEach(async () => {
        for (const seconds of [0, 30, 60, 90, 120]) {
          await store.saveReport(sample(seconds));
        }
      });

      it('before excluye la muestra exacta y las posteriores', async () => {
        const reports = await store.listReports('followup-local-01', {
          before: isoPlus(T0, 90),
        });
        expect(timestampsOf(reports)).toEqual([0, 30, 60]);
      });

      it('from (inclusivo) + before (exclusivo) forman el rango semiabierto [from, before)', async () => {
        const reports = await store.listReports('followup-local-01', {
          from: isoPlus(T0, 30),
          before: isoPlus(T0, 90),
        });
        expect(timestampsOf(reports)).toEqual([30, 60]);
      });

      it('con limit devuelve las más recientes anteriores a before', async () => {
        const reports = await store.listReports('followup-local-01', {
          before: isoPlus(T0, 120),
          limit: 2,
        });
        expect(timestampsOf(reports)).toEqual([60, 90]);
      });

      it('se combina con to: rige el límite más restrictivo', async () => {
        expect(
          timestampsOf(
            await store.listReports('followup-local-01', {
              to: isoPlus(T0, 60),
              before: isoPlus(T0, 120),
            }),
          ),
        ).toEqual([0, 30, 60]);
        expect(
          timestampsOf(
            await store.listReports('followup-local-01', {
              to: isoPlus(T0, 120),
              before: isoPlus(T0, 60),
            }),
          ),
        ).toEqual([0, 30]);
      });
    });

    describe('getHistoryBounds', () => {
      it('devuelve null para un servidor que no existe, sin crearlo', async () => {
        expect(await store.getHistoryBounds('no-existe')).toBeNull();
        expect(await store.listServers()).toEqual([]);
      });

      it('informa firstSeenAt y la muestra más antigua y más reciente, también con reportes desordenados', async () => {
        await store.saveReport(
          sample(60, { receivedAt: '2026-10-31T20:42:30.000Z' }),
        );
        await store.saveReport(
          sample(0, { receivedAt: '2026-10-31T20:42:31.000Z' }),
        );
        await store.saveReport(
          sample(120, { receivedAt: '2026-10-31T20:42:32.000Z' }),
        );

        expect(await store.getHistoryBounds('followup-local-01')).toEqual({
          firstSeenAt: '2026-10-31T20:42:30.000Z',
          oldestMeasuredAt: T0,
          newestMeasuredAt: isoPlus(T0, 120),
        });
      });
    });

    describe('aggregateReports', () => {
      const MINUTE = 60_000;
      const at = (seconds: number, cpu: number, memory: number, disk: number) =>
        sample(seconds, {
          resources: {
            cpuUsagePercent: cpu,
            memoryUsagePercent: memory,
            diskUsagePercent: disk,
          },
        });

      it('agrupa por intervalos alineados, solo los que tienen muestras, en el rango semiabierto [from, to)', async () => {
        // Valores exactos en binario: las sumas esperadas se calculan a mano.
        for (const report of [
          at(0, 10, 0, 100),
          at(20, 20.5, 50, 100),
          at(59.999, 30, 25, 99.5),
          at(60, 0, 100, 0),
          at(150, 100, 12.25, 50),
          at(180, 77, 77, 77), // igual a to: excluida
          at(-1, 77, 77, 77), // anterior a from: excluida
        ]) {
          await store.saveReport(report);
        }

        const buckets = await store.aggregateReports('followup-local-01', {
          from: T0,
          to: isoPlus(T0, 180),
          bucketMs: MINUTE,
        });

        expect(buckets).toEqual([
          {
            start: T0,
            count: 3,
            sum: { cpu: 60.5, memory: 75, disk: 299.5 },
            min: { cpu: 10, memory: 0, disk: 99.5 },
            max: { cpu: 30, memory: 50, disk: 100 },
          },
          {
            start: isoPlus(T0, 60),
            count: 1,
            sum: { cpu: 0, memory: 100, disk: 0 },
            min: { cpu: 0, memory: 100, disk: 0 },
            max: { cpu: 0, memory: 100, disk: 0 },
          },
          {
            start: isoPlus(T0, 120),
            count: 1,
            sum: { cpu: 100, memory: 12.25, disk: 50 },
            min: { cpu: 100, memory: 12.25, disk: 50 },
            max: { cpu: 100, memory: 12.25, disk: 50 },
          },
        ]);
      });

      it('suma en orden cronológico de la muestra aunque los reportes lleguen desordenados', async () => {
        // En coma flotante, (0.1 + 0.2) + 0.3 ≠ (0.3 + 0.2) + 0.1: fija el orden de la suma.
        for (const [seconds, cpu] of [
          [2, 0.3],
          [1, 0.2],
          [0, 0.1],
        ]) {
          await store.saveReport(at(seconds, cpu, 1, 1));
        }
        const [bucket] = await store.aggregateReports('followup-local-01', {
          from: T0,
          to: isoPlus(T0, 60),
          bucketMs: MINUTE,
        });
        expect(bucket.sum.cpu).toBe(0.1 + 0.2 + 0.3);
        expect(bucket.sum.cpu).not.toBe(0.3 + 0.2 + 0.1);
      });

      it('alinea a la época Unix (UTC) aunque from no esté alineado, y no cruza el día', async () => {
        // T0 = 20:00Z: con intervalos de 1 día, 23:59:59 y 00:00:00 caen en días distintos.
        // sentAt = timestamp: PostgreSQL exige measured_at ≤ sent_at (reports_measured_not_after_sent),
        // como la regla de la API; el sentAt fijo del fixture (20:42) sería anterior a estas muestras.
        for (const [seconds, value] of [
          [3 * 3600 + 59 * 60 + 59, 10],
          [4 * 3600, 20],
        ]) {
          await store.saveReport(
            sample(seconds, {
              sentAt: isoPlus(T0, seconds),
              resources: {
                cpuUsagePercent: value,
                memoryUsagePercent: value,
                diskUsagePercent: value,
              },
            }),
          );
        }
        const buckets = await store.aggregateReports('followup-local-01', {
          from: isoPlus(T0, 30),
          to: isoPlus(T0, 5 * 3600),
          bucketMs: 24 * 3600_000,
        });
        expect(buckets.map((b) => [b.start, b.count])).toEqual([
          ['2026-10-31T00:00:00.000Z', 1],
          ['2026-11-01T00:00:00.000Z', 1],
        ]);
      });

      it('devuelve vacío sin muestras en el rango o para un servidor inexistente', async () => {
        await store.saveReport(at(0, 1, 1, 1));
        const query = {
          from: isoPlus(T0, 60),
          to: isoPlus(T0, 120),
          bucketMs: MINUTE,
        };
        expect(
          await store.aggregateReports('followup-local-01', query),
        ).toEqual([]);
        expect(await store.aggregateReports('no-existe', query)).toEqual([]);
        expect(await store.listServers()).toHaveLength(1);
      });

      it('rechaza una consulta inválida (from ≥ to o bucketMs no positivo)', async () => {
        await expect(
          store.aggregateReports('followup-local-01', {
            from: T0,
            to: T0,
            bucketMs: MINUTE,
          }),
        ).rejects.toThrow(RangeError);
        await expect(
          store.aggregateReports('followup-local-01', {
            from: T0,
            to: isoPlus(T0, 60),
            bucketMs: 0,
          }),
        ).rejects.toThrow(RangeError);
      });
    });

    it('ping (EA3-A5): resuelve con el almacenamiento disponible, sin crear nada', async () => {
      await expect(store.ping()).resolves.toBeUndefined();
      expect(await store.listServers()).toEqual([]);
    });

    describe('reportes no guardables (EA3-A5): las mismas reglas que las restricciones de reports', () => {
      it.each([
        ['daemonId con formato inválido', { daemonId: 'con espacio' }],
        ['schemaVersion distinto de 1', { schemaVersion: 2 as 1 }],
        ['intervalMs menor que 1000', { intervalMs: 999 }],
        ['intervalMs mayor que 86400000', { intervalMs: 86_400_001 }],
        [
          'cpuUsagePercent mayor que 100',
          { resources: { cpuUsagePercent: 100.5 } },
        ],
        ['diskUsagePercent negativo', { resources: { diskUsagePercent: -1 } }],
        ['timestamp posterior a sentAt', { sentAt: isoPlus(T0, -1) }],
      ])(
        '%s: rechaza con RangeError y no guarda nada',
        async (_name, overrides) => {
          await expect(
            store.saveReport(
              sample(0, overrides as Parameters<typeof sample>[1]),
            ),
          ).rejects.toThrow(RangeError);
          expect(await store.listServers()).toEqual([]);
        },
      );

      it('admite los bordes: 0 y 100 %, intervalos de 1000 y 86400000 ms y timestamp = sentAt', async () => {
        const result = await store.saveReport(
          sample(0, {
            intervalMs: 1000,
            sentAt: T0,
            resources: { cpuUsagePercent: 0, memoryUsagePercent: 100 },
          }),
        );
        expect(result.outcome).toBe('created');
        const other = await store.saveReport(
          sample(30, {
            intervalMs: 86_400_000,
            resources: { diskUsagePercent: 100 },
          }),
        );
        expect(other.outcome).toBe('created');
      });
    });

    describe('listSamplePoints (EA3-A4)', () => {
      const points = (seconds: number[], intervalMs = 30000) =>
        seconds.map((s) => ({ timestamp: isoPlus(T0, s), intervalMs }));

      it('devuelve vacío para un servidor que no existe, sin crearlo', async () => {
        expect(
          await store.listSamplePoints('no-existe', {
            before: isoPlus(T0, 600),
            limit: 10,
          }),
        ).toEqual([]);
        expect(await store.listServers()).toEqual([]);
      });

      it('devuelve solo timestamp e intervalMs de [from, before), en orden cronológico, aunque lleguen desordenados', async () => {
        for (const seconds of [90, 0, 120, 30, 60]) {
          await store.saveReport(sample(seconds));
        }
        expect(
          await store.listSamplePoints('followup-local-01', {
            from: isoPlus(T0, 30),
            before: isoPlus(T0, 120),
            limit: 10,
          }),
        ).toEqual(points([30, 60, 90]));
      });

      it('sin from empieza en la muestra más antigua; con limit devuelve las más recientes', async () => {
        for (const seconds of [0, 30, 60, 90]) {
          await store.saveReport(sample(seconds));
        }
        expect(
          await store.listSamplePoints('followup-local-01', {
            before: isoPlus(T0, 90),
            limit: 1,
          }),
        ).toEqual(points([60]));
        expect(
          await store.listSamplePoints('followup-local-01', {
            before: isoPlus(T0, 91),
            limit: 10,
          }),
        ).toEqual(points([0, 30, 60, 90]));
      });

      it('conserva el intervalo declarado en cada reporte (no el actual del servidor)', async () => {
        await store.saveReport(sample(0, { intervalMs: 30000 }));
        await store.saveReport(sample(30, { intervalMs: 60000 }));
        await store.saveReport(sample(90, { intervalMs: 1000 }));
        expect(
          await store.listSamplePoints('followup-local-01', {
            before: isoPlus(T0, 600),
            limit: 10,
          }),
        ).toEqual([
          { timestamp: isoPlus(T0, 0), intervalMs: 30000 },
          { timestamp: isoPlus(T0, 30), intervalMs: 60000 },
          { timestamp: isoPlus(T0, 90), intervalMs: 1000 },
        ]);
      });

      it('normaliza las fechas y rechaza un limit inválido', async () => {
        await store.saveReport(sample(30));
        expect(
          await store.listSamplePoints('followup-local-01', {
            from: '2026-10-31T20:00:30Z',
            before: '2026-10-31T20:00:30.001Z',
            limit: 1,
          }),
        ).toEqual(points([30]));
        await expect(
          store.listSamplePoints('followup-local-01', {
            before: isoPlus(T0, 60),
            limit: 0,
          }),
        ).rejects.toThrow(RangeError);
      });
    });

    describe('independencia de los datos devueltos', () => {
      it('modificar el objeto original después de guardarlo no altera lo guardado', async () => {
        const input = sample(0) as {
          -readonly [K in keyof StoredReport]: StoredReport[K];
        };
        await store.saveReport(input);
        input.daemonId = 'modificado';

        const [stored] = await store.listReports('followup-local-01');
        expect(stored.daemonId).toBe('followup-local-01');
      });

      it('listReports devuelve un arreglo nuevo en cada llamada', async () => {
        await store.saveReport(sample(0));
        const first = await store.listReports('followup-local-01');
        first.pop();
        expect(await store.listReports('followup-local-01')).toHaveLength(1);
      });
    });

    // En memoria se resuelven en orden; en PostgreSQL ejercitan los bloqueos (D5).
    describe('solicitudes simultáneas', () => {
      it('el mismo reporte enviado 10 veces a la vez se guarda una sola vez', async () => {
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, index) =>
            store.saveReport(sample(0, { receivedAt: isoPlus(NOW, index) })),
          ),
        );

        const outcomes = results.map((result) => result.outcome);
        expect(
          outcomes.filter((outcome) => outcome === 'created'),
        ).toHaveLength(1);
        expect(
          outcomes.filter((outcome) => outcome === 'duplicate'),
        ).toHaveLength(9);
        expect(await store.listReports('followup-local-01')).toHaveLength(1);
        const [server] = await store.listServers();
        expect(server.lastContactAt).toBe(isoPlus(NOW, 9));
      });

      it('servidores nuevos simultáneos nunca superan el máximo', async () => {
        const results = await Promise.all(
          ['a', 'b', 'c', 'd', 'e', 'f'].map((daemonId) =>
            store.saveReport(sample(0, { daemonId })),
          ),
        );

        const outcomes = results.map((result) => result.outcome);
        expect(
          outcomes.filter((outcome) => outcome === 'created'),
        ).toHaveLength(3);
        expect(
          outcomes.filter((outcome) => outcome === 'server-limit'),
        ).toHaveLength(3);
        expect(await store.listServers()).toHaveLength(3);
      });
    });
  });
}
