import { isoPlus, NOW } from '../../test/support/report-fixtures';
import { computeServerStatus } from '../servers/server-status';
import { evaluateConnectivity } from './connectivity-rules';

const contact = { lastContactAt: NOW, intervalMs: 30_000 };

function at(seconds: number): Date {
  return new Date(isoPlus(NOW, seconds));
}

describe('evaluateConnectivity', () => {
  it('online y sin alerta: ninguna acción', () => {
    expect(evaluateConnectivity(contact, false, at(10))).toEqual({
      action: 'none',
      status: 'online',
      offlineAt: isoPlus(NOW, 90),
      lastContactAt: NOW,
    });
  });

  it('exactamente en el límite (now − lastContactAt = intervalMs × 3) sigue online: no abre', () => {
    expect(evaluateConnectivity(contact, false, at(90)).action).toBe('none');
  });

  it('un milisegundo después del límite: offline, abre la alerta con offlineAt como detección', () => {
    const decision = evaluateConnectivity(contact, false, at(90.001));
    expect(decision).toEqual({
      action: 'open',
      status: 'offline',
      offlineAt: isoPlus(NOW, 90),
      lastContactAt: NOW,
    });
  });

  it('offline con la alerta ya activa: se mantiene (no se duplica)', () => {
    expect(evaluateConnectivity(contact, true, at(3600)).action).toBe(
      'keep-active',
    );
  });

  it('online con la alerta activa en el límite exacto: resuelve', () => {
    expect(evaluateConnectivity(contact, true, at(90)).action).toBe('resolve');
  });

  it('recuperación: un contacto nuevo vuelve a online y resuelve en lastContactAt', () => {
    // El servidor estaba offline (alerta activa) y vuelve a reportar 10 minutos después.
    const reconnected = {
      lastContactAt: isoPlus(NOW, 600),
      intervalMs: 30_000,
    };
    expect(evaluateConnectivity(contact, true, at(601)).action).toBe(
      'keep-active',
    );
    expect(evaluateConnectivity(reconnected, true, at(601))).toEqual({
      action: 'resolve',
      status: 'online',
      offlineAt: isoPlus(NOW, 690),
      lastContactAt: isoPlus(NOW, 600),
    });
  });

  it('usa el intervalo declarado en la última comunicación', () => {
    const slow = { lastContactAt: NOW, intervalMs: 60_000 };
    expect(evaluateConnectivity(slow, false, at(180)).action).toBe('none');
    expect(evaluateConnectivity(slow, false, at(180.001)).action).toBe('open');
  });

  it('normaliza lastContactAt a ISO con 3 decimales', () => {
    const decision = evaluateConnectivity(
      { lastContactAt: '2026-10-31T20:42:30Z', intervalMs: 30_000 },
      false,
      at(0),
    );
    expect(decision.lastContactAt).toBe(NOW);
  });

  it('coincide siempre con computeServerStatus (misma política que GET /api/v1/servers)', () => {
    for (const seconds of [-10, 0, 45, 89.999, 90, 90.001, 3600]) {
      for (const activeAlert of [false, true]) {
        const decision = evaluateConnectivity(
          contact,
          activeAlert,
          at(seconds),
        );
        const expected = computeServerStatus(contact, at(seconds));
        expect(decision.status).toBe(expected.status);
        expect(decision.offlineAt).toBe(expected.offlineAt);
      }
    }
  });
});
