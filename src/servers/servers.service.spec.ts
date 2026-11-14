import { FakeClock } from '../../test/support/fake-clock';
import { NOW, isoPlus, storedReport } from '../../test/support/report-fixtures';
import { InMemoryTelemetryStore } from '../storage/in-memory-telemetry-store';
import { ServersService } from './servers.service';

describe('ServersService', () => {
  let clock: FakeClock;
  let store: InMemoryTelemetryStore;
  let service: ServersService;

  beforeEach(() => {
    clock = new FakeClock(NOW);
    store = new InMemoryTelemetryStore({ historyLimit: 10, maxServers: 10 });
    service = new ServersService(store, clock);
  });

  it('sin servidores devuelve una lista vacía con el instante de cálculo', async () => {
    expect(await service.list()).toEqual({
      generatedAt: NOW,
      offlineAfterMissedIntervals: 3,
      servers: [],
    });
  });

  it('proyecta cada servidor sin exponer campos internos del almacenamiento', async () => {
    await store.saveReport(storedReport());

    const { servers } = await service.list();

    expect(servers).toEqual([
      {
        daemonId: 'followup-local-01',
        status: 'online',
        firstSeenAt: NOW,
        lastContactAt: NOW,
        intervalMs: 30000,
        offlineAt: isoPlus(NOW, 90),
        latestReport: {
          sentAt: '2026-10-31T20:42:25.012Z',
          receivedAt: NOW,
          clockSkewMs: 4988,
          resources: {
            cpuUsagePercent: 25.4,
            memoryUsagePercent: 89.3,
            diskUsagePercent: 9.5,
            timestamp: '2026-10-31T20:42:24.735Z',
          },
        },
      },
    ]);
    expect(servers[0]).not.toHaveProperty('reportCount');
    expect(servers[0].latestReport).not.toHaveProperty('schemaVersion');
    expect(servers[0].latestReport).not.toHaveProperty('daemonId');
  });

  it('calcula el estado de todos los servidores con el mismo instante', async () => {
    await store.saveReport(
      storedReport({ daemonId: 'rapido', intervalMs: 10_000 }),
    );
    await store.saveReport(
      storedReport({ daemonId: 'lento', intervalMs: 60_000 }),
    );
    clock.advance(31_000);

    const result = await service.list();

    expect(result.generatedAt).toBe(isoPlus(NOW, 31));
    expect(
      result.servers.map(({ daemonId, status }) => [daemonId, status]),
    ).toEqual([
      ['lento', 'online'],
      ['rapido', 'offline'],
    ]);
  });

  it('el estado cambia solo con el paso del tiempo, sin nuevos reportes', async () => {
    await store.saveReport(storedReport());

    clock.advance(90_000);
    expect((await service.list()).servers[0].status).toBe('online');
    clock.advance(1);
    expect((await service.list()).servers[0].status).toBe('offline');
  });

  it('consultar no modifica el almacenamiento', async () => {
    await store.saveReport(storedReport());
    const before = await store.listServers();
    const reportsBefore = await store.listReports('followup-local-01');

    clock.advance(500_000);
    await service.list();
    await service.list();

    expect(await store.listServers()).toEqual(before);
    expect(await store.listReports('followup-local-01')).toEqual(reportsBefore);
  });
});
