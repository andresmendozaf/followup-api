import { randomUUID } from 'node:crypto';
import {
  AlertKind,
  AlertStore,
  OpenAlertInput,
} from '../../src/storage/alert-store';
import { isoPlus } from './report-fixtures';

/** Base de las detecciones de la suite. */
export const ALERT_T0 = '2026-10-31T20:00:00.000Z';

/** Datos de apertura válidos: una anomalía de CPU detectada `seconds` después de ALERT_T0. */
export function alertInput(
  overrides: Partial<OpenAlertInput> & { seconds?: number } = {},
): OpenAlertInput {
  const { seconds = 0, ...rest } = overrides;
  const kind: AlertKind = rest.kind ?? 'cpu_high';
  const offline = kind === 'offline';
  return {
    id: randomUUID(),
    daemonId: 'srv-a',
    kind,
    severity: offline ? 'critical' : 'warning',
    detectedAt: isoPlus(ALERT_T0, seconds),
    observedValue: offline ? null : 97.5,
    threshold: offline ? null : 85,
    ...rest,
  };
}

export interface ContractAlertStore {
  readonly alerts: AlertStore;
  /** Registra un servidor (en PostgreSQL, la clave foránea lo exige). */
  readonly registerServer: (daemonId: string) => Promise<void>;
  readonly cleanup?: () => Promise<void>;
}

/**
 * Comportamiento que toda implementación de AlertStore debe cumplir (memoria y PostgreSQL).
 * La fábrica entrega un almacenamiento vacío; las pruebas registran los servidores srv-a,
 * srv-b y srv-c antes de usarlos.
 */
export function describeAlertStoreContract(
  name: string,
  createStore: () => Promise<ContractAlertStore>,
): void {
  describe(`${name} (contrato de AlertStore)`, () => {
    let alerts: AlertStore;
    let cleanup: (() => Promise<void>) | undefined;

    beforeEach(async () => {
      const created = await createStore();
      alerts = created.alerts;
      cleanup = created.cleanup;
      for (const id of ['srv-a', 'srv-b', 'srv-c']) {
        await created.registerServer(id);
      }
    });

    afterEach(async () => {
      await cleanup?.();
    });

    describe('apertura', () => {
      it('empieza sin alertas', async () => {
        expect(await alerts.listActiveAlerts()).toEqual([]);
        expect(await alerts.listAlerts()).toEqual([]);
      });

      it('abre una alerta activa con todos sus datos', async () => {
        const input = alertInput({ seconds: 1.5 });
        const result = await alerts.openAlert(input);
        expect(result).toEqual({
          outcome: 'opened',
          alert: {
            id: input.id,
            daemonId: 'srv-a',
            kind: 'cpu_high',
            severity: 'warning',
            status: 'active',
            detectedAt: '2026-10-31T20:00:01.500Z',
            resolvedAt: null,
            observedValue: 97.5,
            threshold: 85,
          },
        });
        expect(await alerts.listActiveAlerts('srv-a')).toEqual([result.alert]);
      });

      it('abre una alerta offline sin valor ni umbral', async () => {
        const result = await alerts.openAlert(alertInput({ kind: 'offline' }));
        expect(result.alert).toMatchObject({
          kind: 'offline',
          severity: 'critical',
          observedValue: null,
          threshold: null,
        });
      });

      it('es idempotente: una segunda apertura devuelve la activa sin crear otra', async () => {
        const first = await alerts.openAlert(alertInput({ observedValue: 90 }));
        const second = await alerts.openAlert(
          alertInput({ seconds: 30, observedValue: 99 }),
        );
        expect(second).toEqual({
          outcome: 'already-active',
          alert: first.alert,
        });
        expect(await alerts.listAlerts()).toHaveLength(1);
      });

      it('admite varias alertas activas de tipos distintos para un servidor', async () => {
        for (const kind of [
          'cpu_high',
          'memory_high',
          'disk_high',
          'offline',
        ] as const) {
          expect((await alerts.openAlert(alertInput({ kind }))).outcome).toBe(
            'opened',
          );
        }
        const active = await alerts.listActiveAlerts('srv-a');
        expect(active.map((a) => a.kind)).toEqual([
          'cpu_high',
          'disk_high',
          'memory_high',
          'offline',
        ]);
      });

      it('las alertas de servidores distintos son independientes', async () => {
        await alerts.openAlert(alertInput({ daemonId: 'srv-a' }));
        const b = await alerts.openAlert(alertInput({ daemonId: 'srv-b' }));
        expect(b.outcome).toBe('opened');
        expect(
          (await alerts.listActiveAlerts()).map((a) => a.daemonId),
        ).toEqual(['srv-a', 'srv-b']);
        expect(await alerts.listActiveAlerts('srv-c')).toEqual([]);
      });
    });

    describe('resolución e historial', () => {
      it('resuelve la alerta activa y la conserva en el historial', async () => {
        const opened = await alerts.openAlert(alertInput());
        const result = await alerts.resolveAlert(
          'srv-a',
          'cpu_high',
          isoPlus(ALERT_T0, 90),
        );
        expect(result).toEqual({
          outcome: 'resolved',
          alert: {
            ...opened.alert,
            status: 'resolved',
            resolvedAt: isoPlus(ALERT_T0, 90),
          },
        });
        expect(await alerts.listActiveAlerts()).toEqual([]);
        expect(await alerts.listAlerts()).toEqual([
          result.outcome === 'resolved' ? result.alert : undefined,
        ]);
      });

      it('es idempotente: una segunda resolución no modifica nada', async () => {
        await alerts.openAlert(alertInput());
        const first = await alerts.resolveAlert(
          'srv-a',
          'cpu_high',
          isoPlus(ALERT_T0, 60),
        );
        const second = await alerts.resolveAlert(
          'srv-a',
          'cpu_high',
          isoPlus(ALERT_T0, 120),
        );
        expect(second).toEqual({ outcome: 'not-active' });
        expect(await alerts.listAlerts()).toEqual([
          first.outcome === 'resolved' ? first.alert : undefined,
        ]);
      });

      it('resolver sin alerta activa (o de otro tipo o servidor) no hace nada', async () => {
        await alerts.openAlert(alertInput());
        expect(
          await alerts.resolveAlert('srv-a', 'memory_high', ALERT_T0),
        ).toEqual({
          outcome: 'not-active',
        });
        expect(
          await alerts.resolveAlert('srv-b', 'cpu_high', ALERT_T0),
        ).toEqual({
          outcome: 'not-active',
        });
        expect(await alerts.listActiveAlerts()).toHaveLength(1);
      });

      it('resolvedAt nunca es anterior a detectedAt (reloj que retrocede)', async () => {
        await alerts.openAlert(alertInput({ seconds: 100 }));
        const result = await alerts.resolveAlert(
          'srv-a',
          'cpu_high',
          isoPlus(ALERT_T0, 40),
        );
        expect(result.outcome === 'resolved' && result.alert.resolvedAt).toBe(
          isoPlus(ALERT_T0, 100),
        );
      });

      it('después de resolver, una nueva apertura crea otra alerta y el historial conserva ambas', async () => {
        const first = await alerts.openAlert(alertInput({ seconds: 0 }));
        await alerts.resolveAlert('srv-a', 'cpu_high', isoPlus(ALERT_T0, 60));
        const second = await alerts.openAlert(alertInput({ seconds: 120 }));
        expect(second.outcome).toBe('opened');
        expect(second.alert.id).not.toBe(first.alert.id);
        const history = await alerts.listAlerts({ daemonId: 'srv-a' });
        expect(history.map((a) => [a.id, a.status])).toEqual([
          [second.alert.id, 'active'],
          [first.alert.id, 'resolved'],
        ]);
      });
    });

    describe('consultas', () => {
      beforeEach(async () => {
        // srv-a: cpu (resuelta), memory (activa). srv-b: offline (resuelta), disk (activa).
        await alerts.openAlert(alertInput({ daemonId: 'srv-a', seconds: 10 }));
        await alerts.resolveAlert('srv-a', 'cpu_high', isoPlus(ALERT_T0, 50));
        await alerts.openAlert(
          alertInput({ daemonId: 'srv-a', kind: 'memory_high', seconds: 40 }),
        );
        await alerts.openAlert(
          alertInput({ daemonId: 'srv-b', kind: 'offline', seconds: 20 }),
        );
        await alerts.resolveAlert('srv-b', 'offline', isoPlus(ALERT_T0, 70));
        await alerts.openAlert(
          alertInput({ daemonId: 'srv-b', kind: 'disk_high', seconds: 30 }),
        );
      });

      const summary = (
        list: { daemonId: string; kind: string; status: string }[],
      ) => list.map((a) => `${a.daemonId}:${a.kind}:${a.status}`);

      it('historial completo de la detección más reciente a la más antigua', async () => {
        expect(summary(await alerts.listAlerts())).toEqual([
          'srv-a:memory_high:active',
          'srv-b:disk_high:active',
          'srv-b:offline:resolved',
          'srv-a:cpu_high:resolved',
        ]);
      });

      it('filtra por servidor, por estado y por ambos', async () => {
        expect(summary(await alerts.listAlerts({ daemonId: 'srv-b' }))).toEqual(
          ['srv-b:disk_high:active', 'srv-b:offline:resolved'],
        );
        expect(
          summary(await alerts.listAlerts({ status: 'resolved' })),
        ).toEqual(['srv-b:offline:resolved', 'srv-a:cpu_high:resolved']);
        expect(
          summary(
            await alerts.listAlerts({ daemonId: 'srv-a', status: 'active' }),
          ),
        ).toEqual(['srv-a:memory_high:active']);
        expect(await alerts.listAlerts({ daemonId: 'srv-c' })).toEqual([]);
      });

      it('limit devuelve las más recientes', async () => {
        expect(summary(await alerts.listAlerts({ limit: 2 }))).toEqual([
          'srv-a:memory_high:active',
          'srv-b:disk_high:active',
        ]);
      });

      it('las activas se ordenan por servidor y tipo', async () => {
        expect(summary(await alerts.listActiveAlerts())).toEqual([
          'srv-a:memory_high:active',
          'srv-b:disk_high:active',
        ]);
      });
    });

    describe('filtros del historial (B4)', () => {
      // Ids fijos para comprobar el desempate (id descendente) igual en todas las implementaciones.
      const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

      beforeEach(async () => {
        // t=10 srv-a cpu (resuelta) · t=20 srv-a offline (activa) · t=30 srv-b cpu (activa)
        // t=30 srv-c memory (resuelta, empate con la anterior) · t=40 srv-b disk (activa)
        await alerts.openAlert(
          alertInput({ id: ID(1), daemonId: 'srv-a', seconds: 10 }),
        );
        await alerts.resolveAlert('srv-a', 'cpu_high', isoPlus(ALERT_T0, 15));
        await alerts.openAlert(
          alertInput({
            id: ID(2),
            daemonId: 'srv-a',
            kind: 'offline',
            seconds: 20,
          }),
        );
        await alerts.openAlert(
          alertInput({ id: ID(3), daemonId: 'srv-b', seconds: 30 }),
        );
        await alerts.openAlert(
          alertInput({
            id: ID(4),
            daemonId: 'srv-c',
            kind: 'memory_high',
            seconds: 30,
          }),
        );
        await alerts.resolveAlert(
          'srv-c',
          'memory_high',
          isoPlus(ALERT_T0, 35),
        );
        await alerts.openAlert(
          alertInput({
            id: ID(5),
            daemonId: 'srv-b',
            kind: 'disk_high',
            seconds: 40,
          }),
        );
      });

      const ids = (list: { id: string }[]) =>
        list.map((a) => Number(a.id.at(-1)));

      it('sin filtros: orden por detectedAt descendente y, a igualdad, por id descendente', async () => {
        expect(ids(await alerts.listAlerts())).toEqual([5, 4, 3, 2, 1]);
      });

      it('filtra por kind', async () => {
        expect(ids(await alerts.listAlerts({ kind: 'cpu_high' }))).toEqual([
          3, 1,
        ]);
        expect(ids(await alerts.listAlerts({ kind: 'offline' }))).toEqual([2]);
      });

      it('filtra por severity', async () => {
        expect(ids(await alerts.listAlerts({ severity: 'critical' }))).toEqual([
          2,
        ]);
        expect(ids(await alerts.listAlerts({ severity: 'warning' }))).toEqual([
          5, 4, 3, 1,
        ]);
      });

      it('filtra por rango de detectedAt, con ambos límites inclusivos', async () => {
        expect(
          ids(
            await alerts.listAlerts({
              from: isoPlus(ALERT_T0, 20),
              to: isoPlus(ALERT_T0, 30),
            }),
          ),
        ).toEqual([4, 3, 2]);
        expect(
          ids(await alerts.listAlerts({ from: isoPlus(ALERT_T0, 30) })),
        ).toEqual([5, 4, 3]);
        expect(
          ids(await alerts.listAlerts({ to: isoPlus(ALERT_T0, 10) })),
        ).toEqual([1]);
        // Un milisegundo fuera del límite ya no se incluye.
        expect(
          ids(await alerts.listAlerts({ from: isoPlus(ALERT_T0, 40.001) })),
        ).toEqual([]);
      });

      it('normaliza las fechas: el mismo instante sin milisegundos', async () => {
        expect(
          ids(await alerts.listAlerts({ from: '2026-10-31T20:00:40Z' })),
        ).toEqual([5]);
      });

      it('combina todos los filtros (Y lógico)', async () => {
        expect(
          ids(
            await alerts.listAlerts({
              daemonId: 'srv-b',
              status: 'active',
              kind: 'cpu_high',
              severity: 'warning',
              from: isoPlus(ALERT_T0, 0),
              to: isoPlus(ALERT_T0, 30),
              limit: 10,
            }),
          ),
        ).toEqual([3]);
        expect(
          await alerts.listAlerts({ daemonId: 'srv-a', kind: 'disk_high' }),
        ).toEqual([]);
        expect(
          ids(
            await alerts.listAlerts({
              status: 'resolved',
              severity: 'warning',
            }),
          ),
        ).toEqual([4, 1]);
      });

      it('un rango invertido o vacío devuelve una lista vacía', async () => {
        expect(
          await alerts.listAlerts({
            from: isoPlus(ALERT_T0, 30),
            to: isoPlus(ALERT_T0, 20),
          }),
        ).toEqual([]);
      });

      it('limit devuelve las más recientes respetando el desempate', async () => {
        expect(ids(await alerts.listAlerts({ limit: 1 }))).toEqual([5]);
        expect(ids(await alerts.listAlerts({ limit: 3 }))).toEqual([5, 4, 3]);
        expect(ids(await alerts.listAlerts({ limit: 500 }))).toEqual([
          5, 4, 3, 2, 1,
        ]);
      });

      it('rechaza un limit inválido o una fecha inválida', async () => {
        for (const limit of [0, -1, 2.5]) {
          await expect(alerts.listAlerts({ limit })).rejects.toThrow(
            RangeError,
          );
        }
        await expect(
          alerts.listAlerts({ from: 'no-es-fecha' }),
        ).rejects.toThrow(RangeError);
      });

      it('consultar no tiene efectos secundarios', async () => {
        const before = await alerts.listAlerts();
        const activeBefore = await alerts.listActiveAlerts();
        await alerts.listAlerts({ status: 'active', limit: 1 });
        await alerts.listAlerts({ kind: 'offline', from: ALERT_T0 });
        expect(await alerts.listAlerts()).toEqual(before);
        expect(await alerts.listActiveAlerts()).toEqual(activeBefore);
      });
    });

    describe('concurrencia', () => {
      it('20 aperturas simultáneas de la misma alerta: una abierta y 19 ya activas', async () => {
        const results = await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            alerts.openAlert(alertInput({ seconds: i })),
          ),
        );
        const opened = results.filter((r) => r.outcome === 'opened');
        expect(opened).toHaveLength(1);
        expect(new Set(results.map((r) => r.alert.id))).toEqual(
          new Set([opened[0].alert.id]),
        );
        expect(await alerts.listAlerts()).toHaveLength(1);
      });

      it('10 resoluciones simultáneas: solo una resuelve', async () => {
        await alerts.openAlert(alertInput());
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            alerts.resolveAlert('srv-a', 'cpu_high', isoPlus(ALERT_T0, 60 + i)),
          ),
        );
        expect(results.filter((r) => r.outcome === 'resolved')).toHaveLength(1);
        const [alert] = await alerts.listAlerts();
        expect(alert.status).toBe('resolved');
      });

      it('aperturas y resoluciones mezcladas nunca dejan dos alertas activas del mismo tipo', async () => {
        const operations = Array.from({ length: 30 }, (_, i) =>
          i % 3 === 2
            ? alerts.resolveAlert(
                'srv-a',
                'cpu_high',
                isoPlus(ALERT_T0, 1000 + i),
              )
            : alerts.openAlert(alertInput({ seconds: i })),
        );
        await Promise.all(operations);
        expect(
          (await alerts.listActiveAlerts('srv-a')).length,
        ).toBeLessThanOrEqual(1);
        for (const alert of await alerts.listAlerts()) {
          if (alert.resolvedAt !== null) {
            expect(alert.resolvedAt >= alert.detectedAt).toBe(true);
          }
        }
      });

      it('runExclusive: mientras uno tiene el bloqueo, otro no ejecuta su trabajo', async () => {
        let release!: () => void;
        let locked!: () => void;
        const holding = new Promise<void>((resolve) => (release = resolve));
        const hasLock = new Promise<void>((resolve) => (locked = resolve));
        const first = alerts.runExclusive('prueba', async () => {
          locked();
          await holding;
          return 'primero';
        });
        // El trabajo del primero ya empezó: tiene el bloqueo.
        await hasLock;
        const second = await alerts.runExclusive('prueba', () =>
          Promise.resolve('segundo'),
        );
        expect(second).toEqual({ acquired: false });
        release();
        expect(await first).toEqual({ acquired: true, value: 'primero' });
        // Liberado el bloqueo (también si el trabajo falla), otro puede tomarlo.
        await expect(
          alerts.runExclusive('prueba', () =>
            Promise.reject(new Error('falla')),
          ),
        ).rejects.toThrow('falla');
        expect(
          await alerts.runExclusive('prueba', () => Promise.resolve(3)),
        ).toEqual({
          acquired: true,
          value: 3,
        });
      });

      it('runExclusive: bloqueos de nombres distintos no se excluyen', async () => {
        const results = await Promise.all([
          alerts.runExclusive('uno', () => Promise.resolve(1)),
          alerts.runExclusive('dos', () => Promise.resolve(2)),
        ]);
        expect(results).toEqual([
          { acquired: true, value: 1 },
          { acquired: true, value: 2 },
        ]);
      });
    });
  });
}
