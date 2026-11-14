import { NOW, isoPlus } from '../../test/support/report-fixtures';
import {
  computeServerStatus,
  OFFLINE_AFTER_MISSED_INTERVALS,
} from './server-status';

const contact = { lastContactAt: NOW, intervalMs: 30_000 };

function at(seconds: number): Date {
  return new Date(isoPlus(NOW, seconds));
}

describe('computeServerStatus', () => {
  it('tolera 3 intervalos sin comunicación', () => {
    expect(OFFLINE_AFTER_MISSED_INTERVALS).toBe(3);
  });

  it('online justo después de la última comunicación', () => {
    expect(computeServerStatus(contact, at(0)).status).toBe('online');
  });

  it('online exactamente en el umbral (now − lastContactAt = intervalMs × 3)', () => {
    expect(computeServerStatus(contact, at(90)).status).toBe('online');
  });

  it('offline un milisegundo después del umbral', () => {
    expect(computeServerStatus(contact, at(90.001)).status).toBe('offline');
  });

  it('offline mucho tiempo después', () => {
    expect(computeServerStatus(contact, at(24 * 3600)).status).toBe('offline');
  });

  it('online si el reloj de la API retrocedió y now es anterior a lastContactAt', () => {
    expect(computeServerStatus(contact, at(-10)).status).toBe('online');
  });

  it('informa offlineAt = lastContactAt + intervalMs × 3, sin importar now', () => {
    expect(computeServerStatus(contact, at(0)).offlineAt).toBe(
      isoPlus(NOW, 90),
    );
    expect(computeServerStatus(contact, at(500)).offlineAt).toBe(
      isoPlus(NOW, 90),
    );
  });

  it.each([
    [1_000, 3, 3.001],
    [60_000, 180, 180.001],
    [86_400_000, 3 * 86_400, 3 * 86_400 + 0.001],
  ])(
    'con intervalMs=%i: online a los %i s y offline a los %f s',
    (intervalMs, onlineAt, offlineAfter) => {
      const input = { lastContactAt: NOW, intervalMs };
      expect(computeServerStatus(input, at(onlineAt)).status).toBe('online');
      expect(computeServerStatus(input, at(offlineAfter)).status).toBe(
        'offline',
      );
    },
  );
});
