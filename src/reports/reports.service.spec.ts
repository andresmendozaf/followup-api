import {
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { FakeClock } from '../../test/support/fake-clock';
import { NOW, isoPlus, reportBody } from '../../test/support/report-fixtures';
import { InMemoryTelemetryStore } from '../storage/in-memory-telemetry-store';
import { ServerReportDto } from './dto/server-report.dto';
import { ReportsService } from './reports.service';

const MINUTE = 60;
const HOUR = 60 * MINUTE;

function dto(
  overrides: Parameters<typeof reportBody>[0] = {},
): ServerReportDto {
  return plainToInstance(ServerReportDto, reportBody(overrides));
}

// Cuerpo cuya muestra y envío están `secondsFromNow` segundos respecto de NOW.
function at(
  secondsFromNow: number,
  overrides: Parameters<typeof reportBody>[0] = {},
): ServerReportDto {
  const instant = isoPlus(NOW, secondsFromNow);
  return dto({
    sentAt: instant,
    ...overrides,
    resources: { timestamp: instant, ...overrides.resources },
  });
}

async function messagesOf(promise: Promise<unknown>): Promise<string[]> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return (error.getResponse() as { message: string[] }).message;
    }
    throw error;
  }
  throw new Error('Se esperaba HttpException');
}

describe('ReportsService', () => {
  let clock: FakeClock;
  let store: InMemoryTelemetryStore;
  let service: ReportsService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    clock = new FakeClock(NOW);
    store = new InMemoryTelemetryStore({ historyLimit: 3, maxServers: 2 });
    service = new ReportsService(store, clock);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('reporte nuevo', () => {
    it('lo guarda con receivedAt del reloj de la API y devuelve el comprobante', async () => {
      const receipt = await service.receive(dto());

      expect(receipt).toEqual({
        daemonId: 'followup-local-01',
        measuredAt: '2026-10-31T20:42:24.735Z',
        receivedAt: NOW,
        outcome: 'created',
        latest: true,
      });
      expect(await store.listReports('followup-local-01')).toEqual([
        {
          daemonId: 'followup-local-01',
          schemaVersion: 1,
          intervalMs: 30000,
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
      ]);
    });

    it('normaliza las fechas a 3 decimales', async () => {
      const receipt = await service.receive(
        dto({
          sentAt: '2026-10-31T20:42:25Z',
          resources: { timestamp: '2026-10-31T20:42:24.7Z' },
        }),
      );
      expect(receipt.measuredAt).toBe('2026-10-31T20:42:24.700Z');
      const [stored] = await store.listReports('followup-local-01');
      expect(stored.sentAt).toBe('2026-10-31T20:42:25.000Z');
    });
  });

  describe('duplicados y conflictos', () => {
    it('reconoce como duplicada la misma muestra escrita con otra precisión', async () => {
      await service.receive(
        dto({ resources: { timestamp: '2026-10-31T20:42:24.000Z' } }),
      );
      clock.advance(10_000);

      const receipt = await service.receive(
        dto({ resources: { timestamp: '2026-10-31T20:42:24Z' } }),
      );

      expect(receipt).toEqual({
        daemonId: 'followup-local-01',
        measuredAt: '2026-10-31T20:42:24.000Z',
        receivedAt: NOW, // la del reporte original
        outcome: 'duplicate',
        latest: true,
      });
      const [server] = await store.listServers();
      expect(server.lastContactAt).toBe(isoPlus(NOW, 10));
    });

    it('lanza 409 si la misma muestra trae métricas distintas', async () => {
      await service.receive(dto());
      const promise = service.receive(
        dto({ resources: { cpuUsagePercent: 99 } }),
      );

      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      expect(
        await messagesOf(
          service.receive(dto({ resources: { cpuUsagePercent: 99 } })),
        ),
      ).toEqual([
        'Ya existe un reporte de followup-local-01 con resources.timestamp 2026-10-31T20:42:24.735Z y métricas distintas',
      ]);
    });
  });

  describe('reglas temporales', () => {
    it('acepta muestra y envío justo en el límite de 5 minutos en el futuro', async () => {
      await expect(service.receive(at(5 * MINUTE))).resolves.toMatchObject({
        outcome: 'created',
      });
    });

    it('rechaza sentAt más de 5 minutos en el futuro', async () => {
      const body = at(0, { sentAt: isoPlus(NOW, 5 * MINUTE + 0.001) });
      expect(await messagesOf(service.receive(body))).toEqual([
        'sentAt está más de 5 minutos en el futuro respecto del reloj de la API',
      ]);
    });

    it('rechaza resources.timestamp más de 5 minutos en el futuro', async () => {
      const instant = isoPlus(NOW, 5 * MINUTE + 1);
      const body = at(0, {
        sentAt: instant,
        resources: { timestamp: instant },
      });
      const promise = service.receive(body);

      await expect(promise).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(await messagesOf(service.receive(body))).toEqual([
        'sentAt está más de 5 minutos en el futuro respecto del reloj de la API',
        'resources.timestamp está más de 5 minutos en el futuro respecto del reloj de la API',
      ]);
    });

    it('rechaza una muestra posterior a su envío', async () => {
      const body = at(0, { resources: { timestamp: isoPlus(NOW, 0.001) } });
      expect(await messagesOf(service.receive(body))).toEqual([
        'resources.timestamp no puede ser posterior a sentAt',
      ]);
    });

    it('acepta una muestra igual a su envío', async () => {
      await expect(service.receive(at(0))).resolves.toMatchObject({
        outcome: 'created',
      });
    });

    it('acepta una muestra de exactamente 24 horas de antigüedad', async () => {
      await expect(service.receive(at(-24 * HOUR))).resolves.toMatchObject({
        outcome: 'created',
      });
    });

    it('rechaza una muestra de más de 24 horas de antigüedad', async () => {
      const body = at(-24 * HOUR - 0.001);
      expect(await messagesOf(service.receive(body))).toEqual([
        'resources.timestamp tiene más de 24 horas de antigüedad respecto del reloj de la API',
      ]);
    });

    it('acepta un reloj atrasado dentro de 24 horas, guarda el desfase y avisa', async () => {
      await service.receive(at(-2 * HOUR));

      const [stored] = await store.listReports('followup-local-01');
      expect(stored.clockSkewMs).toBe(2 * HOUR * 1000);
      expect(warn).toHaveBeenCalledWith(
        'Desfase de reloj de 7200000 ms en daemonId=followup-local-01',
      );
    });

    it('no avisa con un desfase menor o igual a 5 minutos', async () => {
      await service.receive(at(-5 * MINUTE));
      expect(warn).not.toHaveBeenCalled();
    });

    it('un reporte rechazado por tiempo no llega al almacenamiento', async () => {
      await messagesOf(service.receive(at(-25 * HOUR)));
      expect(await store.listServers()).toEqual([]);
    });
  });

  describe('límites del almacenamiento', () => {
    it('lanza 422 si la muestra es anterior a todo el historial lleno', async () => {
      for (const seconds of [-60, -30, 0]) {
        await service.receive(at(seconds));
      }
      const promise = service.receive(at(-90));

      await expect(promise).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(await messagesOf(service.receive(at(-90)))).toEqual([
        'resources.timestamp es anterior a todo el historial retenido para este servidor',
      ]);
    });

    it('lanza 503 al alcanzar el máximo de servidores', async () => {
      await service.receive(dto({ daemonId: 'a' }));
      await service.receive(dto({ daemonId: 'b' }));
      const promise = service.receive(dto({ daemonId: 'c' }));

      await expect(promise).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(await messagesOf(service.receive(dto({ daemonId: 'c' })))).toEqual(
        [
          'Se alcanzó el máximo de servidores admitidos; no se pueden registrar servidores nuevos',
        ],
      );
    });
  });

  it('propaga los errores inesperados del almacenamiento', async () => {
    jest
      .spyOn(store, 'saveReport')
      .mockRejectedValue(new Error('fallo simulado'));
    await expect(service.receive(dto())).rejects.toThrow('fallo simulado');
  });
});
