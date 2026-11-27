import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PostgresAlertStore } from '../../src/storage/postgres-alert-store';
import { StorageUnavailableError } from '../../src/storage/telemetry-store';
import {
  alertInput,
  ALERT_T0,
  describeAlertStoreContract,
} from '../support/alert-store-contract';
import {
  createMigratedSchema,
  createTestPool,
  dropTestSchema,
  testConnection,
  withTestClient,
} from '../support/pg-test-env';
import { isoPlus } from '../support/report-fixtures';
import { TcpProxy } from '../support/tcp-proxy';

let schema: string;
const pools: Pool[] = [];

function newPool(target?: { host: string; port: number }): Pool {
  const pool = createTestPool(schema, target);
  pools.push(pool);
  return pool;
}

async function registerServer(daemonId: string): Promise<void> {
  await withTestClient((client) =>
    client.query(
      `INSERT INTO ${schema}.servers (daemon_id, first_seen_at, last_contact_at, interval_ms)
       VALUES ($1, $2, $2, 30000) ON CONFLICT DO NOTHING`,
      [daemonId, ALERT_T0],
    ),
  );
}

async function truncate(): Promise<void> {
  await withTestClient((client) =>
    client.query(
      `TRUNCATE ${schema}.alerts, ${schema}.reports, ${schema}.servers`,
    ),
  );
}

// Inserta una fila directamente (sin la API) para comprobar las restricciones de la tabla.
async function rawInsert(
  values: Record<string, unknown>,
): Promise<string | undefined> {
  const row = {
    id: randomUUID(),
    daemon_id: 'srv-a',
    kind: 'cpu_high',
    severity: 'warning',
    status: 'active',
    detected_at: ALERT_T0,
    resolved_at: null,
    observed_value: 90,
    threshold: 85,
    ...values,
  };
  const columns = Object.keys(row);
  try {
    await withTestClient((client) =>
      client.query(
        `INSERT INTO ${schema}.alerts (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      ),
    );
    return undefined;
  } catch (error) {
    const { code, constraint } = error as {
      code?: string;
      constraint?: string;
    };
    return `${code}:${constraint}`;
  }
}

beforeAll(async () => {
  schema = await createMigratedSchema('alertas');
});

afterAll(async () => {
  for (const pool of pools) await pool.end().catch(() => {});
  await dropTestSchema(schema);
});

// La misma suite que pasa la memoria, ahora contra PostgreSQL real.
describeAlertStoreContract('PostgresAlertStore', () => {
  const pool = newPool();
  return Promise.resolve({
    alerts: new PostgresAlertStore(pool),
    registerServer,
    cleanup: async () => {
      await pool.end();
      await truncate();
    },
  });
});

describe('PostgresAlertStore (propio de la implementación)', () => {
  beforeEach(async () => {
    for (const id of ['srv-a', 'srv-b']) await registerServer(id);
  });

  afterEach(truncate);

  describe('restricciones de la tabla alerts (integridad)', () => {
    it('acepta una fila válida', async () => {
      expect(await rawInsert({})).toBeUndefined();
    });

    it('clave foránea: no admite alertas de un servidor inexistente', async () => {
      expect(await rawInsert({ daemon_id: 'no-existe' })).toBe(
        '23503:alerts_server_fkey',
      );
    });

    // ON DELETE RESTRICT informa 23001 (restrict_violation), no 23503.
    it('clave foránea: no se puede borrar un servidor con alertas (historial)', async () => {
      await rawInsert({});
      const error = await withTestClient((client) =>
        client
          .query(`DELETE FROM ${schema}.servers WHERE daemon_id = 'srv-a'`)
          .then(() => undefined)
          .catch(
            (e: { code: string; constraint: string }) =>
              `${e.code}:${e.constraint}`,
          ),
      );
      expect(error).toBe('23001:alerts_server_fkey');
    });

    it('índice único parcial: dos alertas activas del mismo tipo y servidor se rechazan', async () => {
      await rawInsert({});
      expect(await rawInsert({})).toBe('23505:alerts_one_active');
      // Resueltas del mismo tipo, todas las que hagan falta (historial).
      for (let i = 0; i < 2; i += 1) {
        expect(
          await rawInsert({
            status: 'resolved',
            resolved_at: isoPlus(ALERT_T0, 60),
          }),
        ).toBeUndefined();
      }
    });

    it.each([
      [{ kind: 'ram_high' }, 'alerts_kind'],
      [{ severity: 'info' }, 'alerts_severity'],
      [
        { status: 'closed', resolved_at: isoPlus(ALERT_T0, 60) },
        'alerts_status',
      ],
      [{ resolved_at: isoPlus(ALERT_T0, 60) }, 'alerts_resolution'],
      [{ status: 'resolved' }, 'alerts_resolution'],
      [
        { status: 'resolved', resolved_at: isoPlus(ALERT_T0, -1) },
        'alerts_resolved_after_detected',
      ],
      [{ observed_value: null }, 'alerts_values'],
      [{ kind: 'offline' }, 'alerts_values'],
      [{ observed_value: 100.5 }, 'alerts_observed_value_range'],
      [{ threshold: -1 }, 'alerts_threshold_range'],
    ])('CHECK rechaza %j (%s)', async (values, constraint) => {
      expect(await rawInsert(values)).toBe(`23514:${constraint}`);
    });

    it('la API (followup_app por ALTER DEFAULT PRIVILEGES) no necesita secuencias: el id lo genera la API', async () => {
      const store = new PostgresAlertStore(newPool());
      const { alert } = await store.openAlert(alertInput());
      expect(alert.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('openAlert de un servidor inexistente falla como defecto (no como indisponibilidad)', async () => {
      const store = new PostgresAlertStore(newPool());
      const error = await store
        .openAlert(alertInput({ daemonId: 'no-existe' }))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(StorageUnavailableError);
      expect(String(error)).toContain('23503');
      expect(String(error)).toContain('alerts_server_fkey');
    });
  });

  describe('varias instancias de la API (pools distintos)', () => {
    it('aperturas simultáneas desde dos instancias: una sola alerta activa', async () => {
      const a = new PostgresAlertStore(newPool());
      const b = new PostgresAlertStore(newPool());
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (i % 2 === 0 ? a : b).openAlert(alertInput({ seconds: i })),
        ),
      );
      expect(results.filter((r) => r.outcome === 'opened')).toHaveLength(1);
      expect(await a.listAlerts()).toHaveLength(1);
    });

    it('resoluciones simultáneas desde dos instancias: solo una resuelve', async () => {
      const a = new PostgresAlertStore(newPool());
      const b = new PostgresAlertStore(newPool());
      await a.openAlert(alertInput());
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          (i % 2 === 0 ? a : b).resolveAlert(
            'srv-a',
            'cpu_high',
            isoPlus(ALERT_T0, 60 + i),
          ),
        ),
      );
      expect(results.filter((r) => r.outcome === 'resolved')).toHaveLength(1);
    });

    it('runExclusive excluye entre instancias y libera el bloqueo al terminar o fallar', async () => {
      const a = new PostgresAlertStore(newPool());
      const b = new PostgresAlertStore(newPool());
      let release!: () => void;
      let locked!: () => void;
      const hasLock = new Promise<void>((resolve) => (locked = resolve));
      const held = a.runExclusive('prueba-instancias', () => {
        locked();
        return new Promise<string>((resolve) => (release = () => resolve('a')));
      });
      await hasLock;
      expect(
        await b.runExclusive('prueba-instancias', () => Promise.resolve('b')),
      ).toEqual({
        acquired: false,
      });
      release();
      expect(await held).toEqual({ acquired: true, value: 'a' });
      await expect(
        a.runExclusive('prueba-instancias', () =>
          Promise.reject(new Error('falla')),
        ),
      ).rejects.toThrow('falla');
      expect(
        await b.runExclusive('prueba-instancias', () => Promise.resolve('b')),
      ).toEqual({
        acquired: true,
        value: 'b',
      });
    });
  });

  it('persistencia: las alertas sobreviven al cierre del pool (reinicio de la API)', async () => {
    const before = new PostgresAlertStore(newPool());
    const opened = await before.openAlert(
      alertInput({ kind: 'memory_high', seconds: 10 }),
    );
    await before.openAlert(alertInput({ kind: 'offline', seconds: 0 }));
    await before.resolveAlert('srv-a', 'offline', isoPlus(ALERT_T0, 30));
    await before.pool.end();

    const after = new PostgresAlertStore(newPool());
    expect(await after.listActiveAlerts()).toEqual([opened.alert]);
    expect(
      (await after.listAlerts()).map((a) => `${a.kind}:${a.status}`),
    ).toEqual(['memory_high:active', 'offline:resolved']);
    // Reabrir tras el reinicio sigue siendo idempotente.
    expect(
      (await after.openAlert(alertInput({ kind: 'memory_high' }))).outcome,
    ).toBe('already-active');
  });

  it('fidelidad: devuelve los mismos números y milisegundos', async () => {
    const store = new PostgresAlertStore(newPool());
    const input = alertInput({
      seconds: 0.123,
      observedValue: 85.00000000000001,
      threshold: 85,
    });
    const { alert } = await store.openAlert(input);
    expect(alert.detectedAt).toBe('2026-10-31T20:00:00.123Z');
    expect(alert.observedValue).toBe(85.00000000000001);
    expect((await store.listAlerts())[0]).toEqual(alert);
  });

  describe('indisponibilidad y recuperación', () => {
    it('con PostgreSQL caído rechaza con StorageUnavailableError sin la contraseña y se recupera', async () => {
      const { host, port } = testConnection();
      const proxy = new TcpProxy({ host, port });
      await proxy.start();
      const pool = newPool({ host: '127.0.0.1', port: proxy.port });
      // En la API este manejador lo agrega PostgresTelemetryStore, dueño del pool compartido:
      // sin él, el corte de una conexión inactiva terminaría el proceso.
      pool.on('error', () => {});
      const store = new PostgresAlertStore(pool);
      try {
        await store.openAlert(alertInput());
        await proxy.stop();
        const failures = await Promise.all([
          store
            .openAlert(alertInput({ kind: 'disk_high' }))
            .catch((e: unknown) => e),
          store
            .resolveAlert('srv-a', 'cpu_high', ALERT_T0)
            .catch((e: unknown) => e),
          store.listActiveAlerts().catch((e: unknown) => e),
          store.listAlerts().catch((e: unknown) => e),
          store
            .runExclusive('x', () => Promise.resolve(1))
            .catch((e: unknown) => e),
        ]);
        const password = testConnection().password.reveal();
        for (const failure of failures) {
          expect(failure).toBeInstanceOf(StorageUnavailableError);
          expect(String(failure)).not.toContain(password);
        }
        await proxy.start();
        expect((await store.listActiveAlerts()).map((a) => a.kind)).toEqual([
          'cpu_high',
        ]);
      } finally {
        await proxy.stop();
      }
    });
  });
});
