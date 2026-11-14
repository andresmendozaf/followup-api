import { inspect } from 'node:util';
import { ConfigError } from './env-reader';
import {
  DEFAULT_PGHOST,
  DEFAULT_PGPORT,
  DEFAULT_REPORT_RETENTION_DAYS,
  definedPostgresVariables,
  isLoopbackPostgresHost,
  loadPostgresConfig,
  toPgConnectionOptions,
} from './postgres-config';

// Valores ficticios, exclusivos de las pruebas. No son credenciales reales.
const PASSWORD = 'contraseña-ficticia-de-prueba-42';
const REQUIRED = {
  PGDATABASE: 'followup',
  PGUSER: 'followup_app',
  PGPASSWORD: PASSWORD,
};

function load(env: Record<string, string> = {}) {
  return loadPostgresConfig({ ...REQUIRED, ...env });
}

function issuesOf(fn: () => unknown): readonly string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.issues;
    }
    throw error;
  }
  throw new Error('Se esperaba ConfigError');
}

describe('loadPostgresConfig', () => {
  it('usa localhost:5432, sin TLS y 30 días de retención por defecto', () => {
    const config = load();
    expect(DEFAULT_PGHOST).toBe('localhost');
    expect(DEFAULT_PGPORT).toBe(5432);
    expect(DEFAULT_REPORT_RETENTION_DAYS).toBe(30);
    expect(config).toMatchObject({
      kind: 'postgres',
      retentionDays: 30,
      connection: {
        host: 'localhost',
        port: 5432,
        database: 'followup',
        user: 'followup_app',
        sslMode: 'disable',
      },
    });
    expect(config.connection.password.reveal()).toBe(PASSWORD);
  });

  it('devuelve una configuración inmutable', () => {
    const config = load();
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.connection)).toBe(true);
  });

  it('PGDATABASE, PGUSER y PGPASSWORD son obligatorias e informa todo a la vez', () => {
    expect(issuesOf(() => loadPostgresConfig({}))).toEqual([
      'PGDATABASE: es obligatoria',
      'PGUSER: es obligatoria',
      'PGPASSWORD: es obligatoria',
    ]);
  });

  it('no lee process.env cuando recibe el entorno de forma explícita', () => {
    const previous = process.env.PGHOST;
    process.env.PGHOST = 'servidor-del-entorno.example.cl';
    try {
      expect(load().connection.host).toBe('localhost');
    } finally {
      if (previous === undefined) {
        delete process.env.PGHOST;
      } else {
        process.env.PGHOST = previous;
      }
    }
  });

  describe('PGHOST', () => {
    it.each([
      'localhost',
      '127.0.0.1',
      '::1',
      '192.168.1.30',
      'db.example.cl',
      'servidor-bd',
      'DB01',
    ])('acepta %j', (host) => {
      expect(
        load({ PGHOST: host, PGSSLMODE: 'verify-full' }).connection.host,
      ).toBe(host);
    });

    it.each([
      ['postgres://localhost:5432/followup', 'no una URL'],
      ['localhost:5432', 'no debe incluir el puerto'],
      ['[::1]', 'sin corchetes'],
      ['db1.example.cl,db2.example.cl', 'un solo servidor'],
      ['/var/run/postgresql', 'rutas de socket'],
      ['\\\\.\\pipe\\postgres', 'rutas de socket'],
      ['256.0.0.1', 'nombre de host válido'],
      ['mi servidor', 'nombre de host válido'],
      ['-servidor', 'nombre de host válido'],
      ['servidor_bd', 'nombre de host válido'],
      ['db.example.cl.', 'nombre de host válido'],
      [`${'a'.repeat(64)}.cl`, 'nombre de host válido'],
    ])('rechaza %j', (host, reason) => {
      const issues = issuesOf(() =>
        load({ PGHOST: host, PGSSLMODE: 'verify-full' }),
      );
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^PGHOST: /);
      expect(issues[0]).toContain(reason);
    });

    it.each([
      ['localhost', true],
      ['LocalHost', true],
      ['127.0.0.1', true],
      ['127.10.20.30', true],
      ['::1', true],
      ['0:0:0:0:0:0:0:1', false],
      ['0.0.0.0', false],
      ['192.168.1.30', false],
      ['localhost.example.cl', false],
      ['db.example.cl', false],
    ])('isLoopbackPostgresHost(%j) = %j', (host, expected) => {
      expect(isLoopbackPostgresHost(host)).toBe(expected);
    });
  });

  describe('PGPORT, PGDATABASE y PGUSER', () => {
    it('acepta un PGPORT entre 1 y 65535', () => {
      expect(load({ PGPORT: '5433' }).connection.port).toBe(5433);
      expect(issuesOf(() => load({ PGPORT: '70000' }))).toEqual([
        'PGPORT: debe ser un entero entre 1 y 65535; se recibió "70000"',
      ]);
    });

    it.each(['followup', 'followup_test', 'Followup-01', 'a'.repeat(63)])(
      'acepta el nombre %j',
      (name) => {
        const { connection } = load({ PGDATABASE: name, PGUSER: name });
        expect(connection.database).toBe(name);
        expect(connection.user).toBe(name);
      },
    );

    it.each(['mi base', 'base;DROP', 'año', 'a'.repeat(64), '"followup"'])(
      'rechaza el nombre %j',
      (name) => {
        expect(
          issuesOf(() => load({ PGDATABASE: name, PGUSER: name })),
        ).toEqual([
          expect.stringMatching(/^PGDATABASE: debe tener entre 1 y 63/),
          expect.stringMatching(/^PGUSER: debe tener entre 1 y 63/),
        ]);
      },
    );
  });

  describe('PGPASSWORD', () => {
    it('conserva el valor exacto: no lo recorta', () => {
      expect(
        load({
          PGPASSWORD: 'con espacio interno',
        }).connection.password.reveal(),
      ).toBe('con espacio interno');
    });

    it.each([` ${PASSWORD}`, `${PASSWORD} `])(
      'rechaza espacios al inicio o al final (%j) sin mostrar el valor',
      (raw) => {
        const issues = issuesOf(() => load({ PGPASSWORD: raw }));
        expect(issues).toEqual([
          'PGPASSWORD: no puede empezar ni terminar con espacios',
        ]);
        expect(issues.join('\n')).not.toContain(PASSWORD);
      },
    );

    it('rechaza una contraseña definida pero vacía', () => {
      expect(issuesOf(() => load({ PGPASSWORD: '   ' }))).toEqual([
        'PGPASSWORD: está definida pero vacía',
      ]);
    });
  });

  describe('PGSSLMODE', () => {
    it.each([
      ['localhost', 'disable'],
      ['127.0.0.1', 'disable'],
      ['::1', 'disable'],
      ['db.example.cl', 'verify-full'],
      ['192.168.1.30', 'verify-full'],
    ])('con PGHOST=%j usa %s por defecto', (host, expected) => {
      expect(load({ PGHOST: host }).connection.sslMode).toBe(expected);
    });

    it('acepta verify-full también con un servidor local', () => {
      expect(load({ PGSSLMODE: 'verify-full' }).connection.sslMode).toBe(
        'verify-full',
      );
    });

    it('rechaza disable con un servidor remoto', () => {
      expect(
        issuesOf(() => load({ PGHOST: 'db.example.cl', PGSSLMODE: 'disable' })),
      ).toEqual([
        'PGSSLMODE: disable solo se permite con un servidor local (localhost, 127.x o ::1); con PGHOST="db.example.cl" use verify-full',
      ]);
    });

    it.each([
      ['prefer', 'sin cifrar en silencio'],
      ['allow', 'sin cifrar en silencio'],
      ['require', 'no verifica el certificado'],
      ['verify-ca', 'no comprueba que el certificado corresponda'],
      ['VERIFY-FULL', 'debe ser disable o verify-full'],
      ['tls', 'debe ser disable o verify-full'],
    ])('rechaza %j explicando el motivo', (mode, reason) => {
      const issues = issuesOf(() => load({ PGSSLMODE: mode }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^PGSSLMODE: /);
      expect(issues[0]).toContain(reason);
    });
  });

  describe('REPORT_RETENTION_DAYS', () => {
    it('acepta los límites 1 y 365', () => {
      expect(load({ REPORT_RETENTION_DAYS: '1' }).retentionDays).toBe(1);
      expect(load({ REPORT_RETENTION_DAYS: '365' }).retentionDays).toBe(365);
    });

    it.each(['0', '366', '7.5', 'treinta'])('rechaza %j', (raw) => {
      expect(issuesOf(() => load({ REPORT_RETENTION_DAYS: raw }))).toEqual([
        `REPORT_RETENTION_DAYS: debe ser un entero entre 1 y 365; se recibió ${JSON.stringify(raw)}`,
      ]);
    });
  });

  describe('sin exposición de secretos', () => {
    it('serializar o inspeccionar la configuración no revela la contraseña', () => {
      const config = load();
      expect(JSON.stringify(config)).not.toContain(PASSWORD);
      expect(inspect(config, { depth: 5 })).not.toContain(PASSWORD);
      expect(JSON.parse(JSON.stringify(config)).connection.password).toBe(
        '[contraseña oculta]',
      );
    });

    it('ningún mensaje de error incluye la contraseña, aunque otras variables fallen', () => {
      const issues = issuesOf(() =>
        load({ PGHOST: 'db.example.cl', PGSSLMODE: 'disable', PGPORT: 'x' }),
      );
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.join('\n')).not.toContain(PASSWORD);
    });
  });

  describe('toPgConnectionOptions', () => {
    it('entrega todos los campos a pg y desactiva TLS con disable', () => {
      expect(
        toPgConnectionOptions(load().connection, 'followup-api-prueba'),
      ).toEqual({
        host: 'localhost',
        port: 5432,
        database: 'followup',
        user: 'followup_app',
        password: PASSWORD,
        ssl: false,
        application_name: 'followup-api-prueba',
      });
    });

    it('con verify-full exige un certificado válido para el nombre del servidor', () => {
      const { ssl } = toPgConnectionOptions(
        load({ PGHOST: 'db.example.cl' }).connection,
        'followup-api-prueba',
      );
      expect(ssl).toEqual({
        rejectUnauthorized: true,
        servername: 'db.example.cl',
      });
    });
  });

  describe('definedPostgresVariables', () => {
    it('devuelve solo los nombres definidos, nunca los valores', () => {
      expect(
        definedPostgresVariables({
          PGDATABASE: 'followup',
          PGPASSWORD: PASSWORD,
          PORT: '3001',
        }),
      ).toEqual(['PGDATABASE', 'PGPASSWORD']);
      expect(definedPostgresVariables({})).toEqual([]);
    });
  });
});
