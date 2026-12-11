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

    // EA3-A3: posición exclusiva del cursor (after). Ids con letras a–f y varios empates de
    // detectedAt: el orden esperado está escrito a mano (detectedAt desc, id desc como texto).
    describe('paginación con after (EA3-A3)', () => {
      const ID: Record<string, string> = {
        f1: 'f1000000-0000-4000-8000-000000000000',
        a5: 'a5000000-0000-4000-8000-000000000000',
        '9c': '9c000000-0000-4000-8000-000000000000',
        '0e': '0e000000-0000-4000-8000-000000000000',
        b7f: 'b7000000-0000-4000-8000-00000000000f',
        b7a: 'b7000000-0000-4000-8000-00000000000a',
        c3: 'c3000000-0000-4000-8000-000000000000',
        e2: 'e2000000-0000-4000-8000-000000000000',
        d4: 'd4000000-0000-4000-8000-000000000000',
        '1f': '1f000000-0000-4000-8000-000000000000',
      };
      const LABEL = Object.fromEntries(
        Object.entries(ID).map(([label, id]) => [id, label]),
      );
      // Orden completo esperado: t=50 (4 empatadas), t=40 (2 empatadas, difieren en la última
      // letra), t=30, t=20 (2 empatadas) y t=10.
      const ALL = [
        'f1',
        'a5',
        '9c',
        '0e',
        'b7f',
        'b7a',
        'c3',
        'e2',
        'd4',
        '1f',
      ];
      const ACTIVE = ['a5', '0e', 'b7a', 'c3', '1f'];
      const labels = (list: { id: string }[]) => list.map((a) => LABEL[a.id]);
      const at = (label: string) => {
        const seconds: Record<string, number> = {
          f1: 50,
          a5: 50,
          '9c': 50,
          '0e': 50,
          b7f: 40,
          b7a: 40,
          c3: 30,
          e2: 20,
          d4: 20,
          '1f': 10,
        };
        return { detectedAt: isoPlus(ALERT_T0, seconds[label]), id: ID[label] };
      };

      beforeEach(async () => {
        const open = async (
          label: string,
          daemonId: string,
          kind: AlertKind,
          seconds: number,
          resolveAt?: number,
        ) => {
          await alerts.openAlert(
            alertInput({ id: ID[label], daemonId, kind, seconds }),
          );
          if (resolveAt !== undefined) {
            await alerts.resolveAlert(
              daemonId,
              kind,
              isoPlus(ALERT_T0, resolveAt),
            );
          }
        };
        await open('f1', 'srv-a', 'cpu_high', 50, 55);
        await open('a5', 'srv-a', 'memory_high', 50);
        await open('9c', 'srv-b', 'cpu_high', 50, 52);
        await open('0e', 'srv-c', 'disk_high', 50);
        await open('b7f', 'srv-b', 'memory_high', 40, 45);
        await open('b7a', 'srv-c', 'memory_high', 40);
        await open('c3', 'srv-a', 'offline', 30);
        await open('e2', 'srv-b', 'disk_high', 20, 25);
        await open('d4', 'srv-c', 'cpu_high', 20, 22);
        await open('1f', 'srv-b', 'offline', 10);
      });

      it('sin after: el orden completo, con desempate por id que incluye letras a–f', async () => {
        expect(labels(await alerts.listAlerts())).toEqual(ALL);
      });

      it.each([1, 2, 3, 4, 7, 10, 20])(
        'recorrido completo con limit %i: misma secuencia, sin duplicados ni omisiones',
        async (limit) => {
          const seen: string[] = [];
          const sizes: number[] = [];
          let after: { detectedAt: string; id: string } | undefined;
          for (let page = 0; page < 20; page += 1) {
            const list = await alerts.listAlerts({ limit, after });
            if (list.length === 0) break;
            sizes.push(list.length);
            seen.push(...labels(list));
            const last = list[list.length - 1];
            after = { detectedAt: last.detectedAt, id: last.id };
          }
          expect(seen).toEqual(ALL);
          expect(sizes.every((n) => n <= limit)).toBe(true);
          expect(sizes.slice(0, -1).every((n) => n === limit)).toBe(true);
        },
      );

      it('after es exclusivo: no repite la alerta de la posición, también dentro de un empate', async () => {
        expect(labels(await alerts.listAlerts({ after: at('a5') }))).toEqual(
          ALL.slice(2),
        );
        expect(labels(await alerts.listAlerts({ after: at('b7f') }))).toEqual([
          'b7a',
          'c3',
          'e2',
          'd4',
          '1f',
        ]);
        expect(await alerts.listAlerts({ after: at('1f') })).toEqual([]);
      });

      it('la alerta de la posición no necesita existir: sigue desde el lugar que le correspondería', async () => {
        // Entre a5 y 9c en el mismo instante (t=50): a0… < a5… y > 9c….
        const missing = {
          detectedAt: isoPlus(ALERT_T0, 50),
          id: 'a0000000-0000-4000-8000-000000000000',
        };
        expect(labels(await alerts.listAlerts({ after: missing }))).toEqual(
          ALL.slice(2),
        );
        // Posición posterior a todo (antes de t=10) y anterior a todo (después de t=50).
        expect(
          await alerts.listAlerts({
            after: { detectedAt: isoPlus(ALERT_T0, 5), id: ID.f1 },
          }),
        ).toEqual([]);
        expect(
          labels(
            await alerts.listAlerts({
              after: { detectedAt: isoPlus(ALERT_T0, 60), id: ID['0e'] },
            }),
          ),
        ).toEqual(ALL);
      });

      it('after se combina con status, daemonId y from/to inclusivos', async () => {
        expect(
          labels(
            await alerts.listAlerts({ status: 'active', after: at('a5') }),
          ),
        ).toEqual(ACTIVE.slice(1));
        expect(
          labels(
            await alerts.listAlerts({
              daemonId: 'srv-b',
              after: at('9c'),
            }),
          ),
        ).toEqual(['b7f', 'e2', '1f']);
        expect(
          labels(
            await alerts.listAlerts({
              from: isoPlus(ALERT_T0, 20),
              to: isoPlus(ALERT_T0, 40),
            }),
          ),
        ).toEqual(['b7f', 'b7a', 'c3', 'e2', 'd4']);
        expect(
          labels(
            await alerts.listAlerts({
              from: isoPlus(ALERT_T0, 20),
              to: isoPlus(ALERT_T0, 40),
              after: at('b7a'),
              limit: 2,
            }),
          ),
        ).toEqual(['c3', 'e2']);
      });

      it('una alerta resuelta entre páginas: deja de aparecer con status=active, sin duplicar la ya devuelta', async () => {
        const page1 = await alerts.listAlerts({ status: 'active', limit: 2 });
        expect(labels(page1)).toEqual(['a5', '0e']);
        // a5 (ya devuelta) y c3 (pendiente) se resuelven entre páginas.
        await alerts.resolveAlert(
          'srv-a',
          'memory_high',
          isoPlus(ALERT_T0, 70),
        );
        await alerts.resolveAlert('srv-a', 'offline', isoPlus(ALERT_T0, 70));
        const last = page1[1];
        const page2 = await alerts.listAlerts({
          status: 'active',
          after: { detectedAt: last.detectedAt, id: last.id },
        });
        expect(labels(page2)).toEqual(['b7a', '1f']);
      });

      it('precisión de milisegundos: instantes a 1 ms de distancia no se mezclan ni se pierden', async () => {
        const near = [
          ['e1000000-0000-4000-8000-000000000001', 60.001],
          ['e1000000-0000-4000-8000-000000000002', 60.002],
          ['e1000000-0000-4000-8000-000000000003', 60.002],
        ] as const;
        for (const [id, seconds] of near) {
          await alerts.openAlert(
            alertInput({ id, daemonId: 'srv-a', kind: 'disk_high', seconds }),
          );
          await alerts.resolveAlert(
            'srv-a',
            'disk_high',
            isoPlus(ALERT_T0, seconds),
          );
        }
        const head = await alerts.listAlerts({ limit: 3 });
        expect(head.map((a) => [a.detectedAt, a.id])).toEqual([
          [isoPlus(ALERT_T0, 60.002), near[2][0]],
          [isoPlus(ALERT_T0, 60.002), near[1][0]],
          [isoPlus(ALERT_T0, 60.001), near[0][0]],
        ]);
        // La posición viaja como ISO con 3 decimales y vuelve a compararse en el almacenamiento.
        const after = { detectedAt: head[1].detectedAt, id: head[1].id };
        expect(
          (await alerts.listAlerts({ after, limit: 2 })).map((a) => a.id),
        ).toEqual([near[0][0], ID.f1]);
      });

      it('rechaza una posición inválida (id que no es UUID en minúsculas o fecha inválida)', async () => {
        await expect(
          alerts.listAlerts({
            after: { detectedAt: ALERT_T0, id: ID.f1.toUpperCase() },
          }),
        ).rejects.toThrow(RangeError);
        await expect(
          alerts.listAlerts({
            after: { detectedAt: 'no-es-fecha', id: ID.f1 },
          }),
        ).rejects.toThrow(RangeError);
      });
    });

    describe('solapamiento con activeFrom y activeTo (EA3-A4)', () => {
      // Período consultado: [100, 200) segundos desde ALERT_T0. Una alerta por servidor y tipo
      // (12 combinaciones), con los escenarios de la sección 13.2 de la orden de trabajo.
      const CASES: Record<
        string,
        {
          daemonId: string;
          kind: AlertKind;
          detected: number;
          resolved: number | null;
        }
      > = {
        antesYDentro: {
          daemonId: 'srv-a',
          kind: 'cpu_high',
          detected: 50,
          resolved: 150,
        },
        dentro: {
          daemonId: 'srv-a',
          kind: 'memory_high',
          detected: 120,
          resolved: null,
        },
        todoActiva: {
          daemonId: 'srv-a',
          kind: 'disk_high',
          detected: 50,
          resolved: null,
        },
        resueltaAntes: {
          daemonId: 'srv-a',
          kind: 'offline',
          detected: 10,
          resolved: 90,
        },
        despues: {
          daemonId: 'srv-b',
          kind: 'cpu_high',
          detected: 250,
          resolved: 260,
        },
        resueltaEnInicio: {
          daemonId: 'srv-b',
          kind: 'memory_high',
          detected: 20,
          resolved: 100,
        },
        detectadaEnFinal: {
          daemonId: 'srv-b',
          kind: 'disk_high',
          detected: 200,
          resolved: null,
        },
        ceroDentro: {
          daemonId: 'srv-b',
          kind: 'offline',
          detected: 150,
          resolved: 150,
        },
        ceroEnInicio: {
          daemonId: 'srv-c',
          kind: 'cpu_high',
          detected: 100,
          resolved: 100,
        },
        ceroEnFinal: {
          daemonId: 'srv-c',
          kind: 'memory_high',
          detected: 200,
          resolved: 200,
        },
        todoResuelta: {
          daemonId: 'srv-c',
          kind: 'disk_high',
          detected: 50,
          resolved: 300,
        },
        detectadaEnInicio: {
          daemonId: 'srv-c',
          kind: 'offline',
          detected: 100,
          resolved: 120,
        },
      };
      const names = new Map<string, string>();
      const at = (seconds: number) => isoPlus(ALERT_T0, seconds);
      const labels = (list: { id: string }[]) =>
        list.map((a) => names.get(a.id) as string).sort();

      beforeEach(async () => {
        names.clear();
        for (const [label, c] of Object.entries(CASES)) {
          const input = alertInput({
            daemonId: c.daemonId,
            kind: c.kind,
            seconds: c.detected,
          });
          names.set(input.id, label);
          await alerts.openAlert(input);
          if (c.resolved !== null) {
            await alerts.resolveAlert(c.daemonId, c.kind, at(c.resolved));
          }
        }
      });

      it('[activeFrom, activeTo): incluye las activas en algún momento del período, con los bordes semiabiertos', async () => {
        const found = await alerts.listAlerts({
          activeFrom: at(100),
          activeTo: at(200),
        });
        expect(labels(found)).toEqual(
          [
            'antesYDentro',
            'dentro',
            'todoActiva',
            'ceroDentro',
            'ceroEnInicio',
            'todoResuelta',
            'detectadaEnInicio',
          ].sort(),
        );
        // Mismo orden que sin solapamiento: detectedAt e id, descendentes.
        const all = await alerts.listAlerts();
        expect(found.map((a) => a.id)).toEqual(
          all.filter((a) => found.some((f) => f.id === a.id)).map((a) => a.id),
        );
      });

      it('solo activeFrom: las que siguen activas o se resolvieron después (sin límite superior)', async () => {
        expect(
          labels(await alerts.listAlerts({ activeFrom: at(100) })),
        ).toEqual(
          [
            'antesYDentro',
            'dentro',
            'todoActiva',
            'despues',
            'detectadaEnFinal',
            'ceroDentro',
            'ceroEnInicio',
            'ceroEnFinal',
            'todoResuelta',
            'detectadaEnInicio',
          ].sort(),
        );
      });

      it('solo activeTo: las detectadas antes del fin exclusivo', async () => {
        expect(labels(await alerts.listAlerts({ activeTo: at(200) }))).toEqual(
          [
            'antesYDentro',
            'dentro',
            'todoActiva',
            'resueltaAntes',
            'resueltaEnInicio',
            'ceroDentro',
            'ceroEnInicio',
            'todoResuelta',
            'detectadaEnInicio',
          ].sort(),
        );
      });

      it('se combina con status, daemonId y from/to (que siguen filtrando por detectedAt)', async () => {
        const period = { activeFrom: at(100), activeTo: at(200) };
        expect(
          labels(await alerts.listAlerts({ ...period, status: 'active' })),
        ).toEqual(['dentro', 'todoActiva']);
        expect(
          labels(await alerts.listAlerts({ ...period, daemonId: 'srv-a' })),
        ).toEqual(['antesYDentro', 'dentro', 'todoActiva']);
        expect(
          labels(
            await alerts.listAlerts({ ...period, from: at(100), to: at(200) }),
          ),
        ).toEqual(
          ['ceroDentro', 'ceroEnInicio', 'dentro', 'detectadaEnInicio'].sort(),
        );
        expect(
          labels(await alerts.listAlerts({ ...period, kind: 'offline' })),
        ).toEqual(['ceroDentro', 'detectadaEnInicio']);
      });

      it('pagina con after sin duplicados ni omisiones', async () => {
        const period = { activeFrom: at(100), activeTo: at(200) };
        const full = await alerts.listAlerts(period);
        const pages: string[] = [];
        let after: { detectedAt: string; id: string } | undefined;
        for (;;) {
          const page = await alerts.listAlerts({ ...period, limit: 2, after });
          pages.push(...page.map((a) => a.id));
          if (page.length < 2) break;
          const last = page[page.length - 1];
          after = { detectedAt: last.detectedAt, id: last.id };
        }
        expect(pages).toEqual(full.map((a) => a.id));
      });

      it('normaliza las fechas (sin milisegundos) y rechaza una fecha inválida', async () => {
        const found = await alerts.listAlerts({
          activeFrom: '2026-10-31T20:01:40Z',
          activeTo: '2026-10-31T20:03:20Z',
        });
        expect(found).toHaveLength(7);
        await expect(alerts.listAlerts({ activeFrom: 'mal' })).rejects.toThrow(
          RangeError,
        );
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
