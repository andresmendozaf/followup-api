import { NOW, isoPlus } from '../../test/support/report-fixtures';
import {
  describeTelemetryStoreContract,
  sample,
  T0,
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

// Validación complementaria de EA3-A2 (rangeRetention): semántica de getHistoryBounds en memoria.
describe('InMemoryTelemetryStore: disponibilidad del historial (EA3-A2)', () => {
  it('propiedad: con el límite alcanzado y reportes desordenados, nada ≥ oldestMeasuredAt se descarta nunca', async () => {
    const store = new InMemoryTelemetryStore({
      historyLimit: 7,
      maxServers: 1,
    });
    // Generador reproducible (mulberry32), sin dependencias.
    let seed = 20261127;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const accepted = new Set<number>();
    let rejected = 0;
    for (let i = 0; i < 400; i += 1) {
      // Mayormente en orden, a veces hasta 20 posiciones hacia atrás (desordenado).
      const seconds =
        i * 30 - Math.floor(random() * 20) * 30 * (random() < 0.3 ? 1 : 0);
      // EA3-A5: sentAt = timestamp (measured_at ≤ sent_at, como exige PostgreSQL).
      const result = await store.saveReport(
        sample(seconds, { sentAt: isoPlus(T0, seconds) }),
      );
      if (result.outcome === 'created') accepted.add(seconds);
      if (result.outcome === 'outside-retention') rejected += 1;

      const bounds = await store.getHistoryBounds('followup-local-01');
      const oldest = timestampsOf([
        sample(0, {
          resources: { timestamp: bounds?.oldestMeasuredAt as string },
        }),
      ])[0];
      const kept = timestampsOf(await store.listReports('followup-local-01'));
      // Todo lo aceptado desde la muestra más antigua conservada sigue ahí.
      expect(kept).toEqual(
        [...accepted].filter((s) => s >= oldest).sort((a, b) => a - b),
      );
    }
    expect(rejected).toBeGreaterThan(0); // hubo desordenados anteriores a todo lo conservado
  });

  it('limitación documentada: tras un reinicio (instancia nueva), lo anterior no existe para el almacenamiento', async () => {
    // Antes del reinicio se recibieron 0…150 s; el proceso se reinicia y todo se pierde.
    const restarted = new InMemoryTelemetryStore({
      historyLimit: 100,
      maxServers: 1,
    });
    await restarted.saveReport(sample(300, { receivedAt: isoPlus(NOW, 300) }));
    // Llega tarde un reporte desordenado de antes del reinicio (dentro de las 24 h).
    await restarted.saveReport(sample(60, { receivedAt: isoPlus(NOW, 301) }));

    // Pasa a ser la muestra más antigua: el tramo 60–300 s contenía muestras perdidas con el
    // reinicio que esta instancia nunca recibió. rangeRetention = retained en ese tramo solo
    // afirma que *esta* instancia no descartó nada.
    expect(await restarted.getHistoryBounds('followup-local-01')).toMatchObject(
      {
        firstSeenAt: isoPlus(NOW, 300),
        oldestMeasuredAt: isoPlus('2026-10-31T20:00:00.000Z', 60),
      },
    );
  });
});
