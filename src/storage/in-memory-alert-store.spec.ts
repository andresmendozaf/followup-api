import {
  alertInput,
  ALERT_T0,
  describeAlertStoreContract,
} from '../../test/support/alert-store-contract';
import { isoPlus } from '../../test/support/report-fixtures';
import { InMemoryAlertStore } from './in-memory-alert-store';

describeAlertStoreContract('InMemoryAlertStore', () =>
  Promise.resolve({
    alerts: new InMemoryAlertStore(),
    registerServer: () => Promise.resolve(),
  }),
);

describe('InMemoryAlertStore (propio de la implementación)', () => {
  it('conserva como máximo resolvedPerServer alertas resueltas por servidor', async () => {
    const store = new InMemoryAlertStore({ resolvedPerServer: 2 });
    for (let i = 0; i < 3; i += 1) {
      await store.openAlert(alertInput({ seconds: i * 100 }));
      await store.resolveAlert(
        'srv-a',
        'cpu_high',
        isoPlus(ALERT_T0, i * 100 + 50),
      );
    }
    const history = await store.listAlerts();
    expect(history.map((a) => a.detectedAt)).toEqual([
      isoPlus(ALERT_T0, 200),
      isoPlus(ALERT_T0, 100),
    ]);
  });

  it('devuelve alertas congeladas', async () => {
    const store = new InMemoryAlertStore();
    const { alert } = await store.openAlert(alertInput());
    expect(Object.isFrozen(alert)).toBe(true);
  });

  it('rechaza un límite inválido', () => {
    expect(() => new InMemoryAlertStore({ resolvedPerServer: 0 })).toThrow(
      RangeError,
    );
  });
});
