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
