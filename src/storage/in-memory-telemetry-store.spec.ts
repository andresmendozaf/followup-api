import { NOW, isoPlus } from '../../test/support/report-fixtures';
import {
  describeTelemetryStoreContract,
  sample,
  timestampsOf,
} from '../../test/support/telemetry-store-contract';
import { InMemoryTelemetryStore } from './in-memory-telemetry-store';

// Historial amplio para que el límite por cantidad no interfiera con el contrato.
describeTelemetryStoreContract('InMemoryTelemetryStore', ({ maxServers }) =>
  Promise.resolve({
    store: new InMemoryTelemetryStore({ historyLimit: 100, maxServers }),
  }),
);

describe('InMemoryTelemetryStore (propio de la implementación)', () => {
  let store: InMemoryTelemetryStore;

  beforeEach(() => {
    store = new InMemoryTelemetryStore({ historyLimit: 5, maxServers: 3 });
  });

  describe('construcción', () => {
    it.each([
      [{ historyLimit: 0, maxServers: 1 }],
      [{ historyLimit: 1.5, maxServers: 1 }],
      [{ historyLimit: 1, maxServers: 0 }],
    ])('rechaza límites inválidos %j', (options) => {
      expect(() => new InMemoryTelemetryStore(options)).toThrow(RangeError);
    });
  });

  describe('historial', () => {
    it('conserva solo los reportes aceptados: no cuenta duplicados ni conflictos', async () => {
      await store.saveReport(sample(0));
      await store.saveReport(sample(30));
      await store.saveReport(sample(30));
      await store.saveReport(
        sample(30, { resources: { cpuUsagePercent: 50 } }),
      );

      expect(await store.listReports('followup-local-01')).toHaveLength(2);
    });
  });

  describe('límite del historial', () => {
    it('descarta la muestra más antigua al superar el límite', async () => {
      for (const seconds of [0, 30, 60, 90, 120, 150]) {
        await store.saveReport(sample(seconds));
      }
      expect(
        timestampsOf(await store.listReports('followup-local-01')),
      ).toEqual([30, 60, 90, 120, 150]);
    });

    it('una muestra descartada puede volver a guardarse si entra en la ventana', async () => {
      for (const seconds of [0, 30, 60, 90, 120, 150]) {
        await store.saveReport(sample(seconds));
      }
      // 0 ya salió del historial; 45 cae dentro y desplaza a 30.
      expect(await store.saveReport(sample(45))).toEqual({
        outcome: 'created',
        latest: false,
      });
      expect(
        timestampsOf(await store.listReports('followup-local-01')),
      ).toEqual([45, 60, 90, 120, 150]);
    });

    it('rechaza una muestra más antigua que todo el historial lleno, sin modificar nada', async () => {
      for (const seconds of [30, 60, 90, 120, 150]) {
        await store.saveReport(sample(seconds, { receivedAt: NOW }));
      }

      expect(
        await store.saveReport(sample(0, { receivedAt: isoPlus(NOW, 99) })),
      ).toEqual({ outcome: 'outside-retention' });
      const [server] = await store.listServers();
      expect(server.lastContactAt).toBe(NOW);
      expect(await store.listReports('followup-local-01')).toHaveLength(5);
    });

    it('acepta una muestra antigua mientras el historial no esté lleno', async () => {
      await store.saveReport(sample(60));
      expect(await store.saveReport(sample(0))).toEqual({
        outcome: 'created',
        latest: false,
      });
    });

    it('el límite se aplica por servidor', async () => {
      for (const seconds of [0, 30, 60, 90, 120]) {
        await store.saveReport(sample(seconds, { daemonId: 'a' }));
      }
      await store.saveReport(sample(0, { daemonId: 'b' }));
      expect(await store.listReports('a')).toHaveLength(5);
      expect(await store.listReports('b')).toHaveLength(1);
    });
  });

  describe('inmutabilidad', () => {
    it('guarda y devuelve los reportes congelados', async () => {
      await store.saveReport(sample(0));

      const [stored] = await store.listReports('followup-local-01');
      expect(Object.isFrozen(stored)).toBe(true);
      expect(Object.isFrozen(stored.resources)).toBe(true);
    });
  });
});
