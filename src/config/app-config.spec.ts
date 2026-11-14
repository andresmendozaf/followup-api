import { inspect } from 'node:util';
import { TEST_API_KEY } from '../../test/support/test-config';
import {
  ConfigError,
  DEFAULT_CORS_ORIGINS,
  DEFAULT_HOST,
  DEFAULT_MAX_SERVERS,
  DEFAULT_PORT,
  DEFAULT_REPORT_HISTORY_LIMIT,
  DEFAULT_STORAGE,
  isLoopbackHost,
  loadAppConfig,
  STORAGE_DEFAULT_HINT,
} from './app-config';

// Configuración válida mínima: DAEMON_API_KEY es obligatoria. STORAGE=memory para que cada prueba
// verifique solo su variable (el valor predeterminado, postgres, exige además las PG*).
function load(env: Record<string, string> = {}) {
  return loadAppConfig({
    DAEMON_API_KEY: TEST_API_KEY,
    STORAGE: 'memory',
    ...env,
  });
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

describe('loadAppConfig', () => {
  it('usa el puerto 3001 cuando PORT no está definida', () => {
    expect(DEFAULT_PORT).toBe(3001);
    expect(load().port).toBe(3001);
  });

  it('acepta un PORT válido e ignora los espacios alrededor', () => {
    expect(load({ PORT: '8080' }).port).toBe(8080);
    expect(load({ PORT: ' 4000 ' }).port).toBe(4000);
  });

  it('acepta los límites 1 y 65535', () => {
    expect(load({ PORT: '1' }).port).toBe(1);
    expect(load({ PORT: '65535' }).port).toBe(65535);
  });

  it('rechaza PORT definida pero vacía', () => {
    expect(issuesOf(() => load({ PORT: '  ' }))).toEqual([
      'PORT: está definida pero vacía',
    ]);
  });

  it.each(['0', '65536', 'abc', '-1', '3001.5', '1e3', '0x10'])(
    'rechaza PORT=%j',
    (raw) => {
      const issues = issuesOf(() => load({ PORT: raw }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^PORT: debe ser un entero entre 1 y 65535/);
    },
  );

  it('devuelve una configuración inmutable', () => {
    const config = load();
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.corsOrigins)).toBe(true);
  });

  describe('límites del almacenamiento en memoria', () => {
    it('usa 2880 reportes por servidor y 100 servidores por defecto', () => {
      const config = load();
      expect(config.reportHistoryLimit).toBe(DEFAULT_REPORT_HISTORY_LIMIT);
      expect(config.reportHistoryLimit).toBe(2880);
      expect(config.maxServers).toBe(DEFAULT_MAX_SERVERS);
      expect(config.maxServers).toBe(100);
    });

    it.each(['REPORT_HISTORY_LIMIT', 'MAX_SERVERS'])(
      'acepta %s entre 1 y 10000',
      (name) => {
        const key =
          name === 'REPORT_HISTORY_LIMIT' ? 'reportHistoryLimit' : 'maxServers';
        expect(load({ [name]: '1' })[key]).toBe(1);
        expect(load({ [name]: '10000' })[key]).toBe(10000);
      },
    );

    it.each(['REPORT_HISTORY_LIMIT', 'MAX_SERVERS'])(
      'rechaza %s fuera de rango o no entero',
      (name) => {
        for (const raw of ['0', '10001', '2.5', 'mil']) {
          expect(issuesOf(() => load({ [name]: raw }))).toEqual([
            `${name}: debe ser un entero entre 1 y 10000; se recibió ${JSON.stringify(raw)}`,
          ]);
        }
      },
    );

    it('informa todos los problemas a la vez', () => {
      expect(
        issuesOf(() =>
          loadAppConfig({
            STORAGE: 'memory',
            PORT: '',
            REPORT_HISTORY_LIMIT: '0',
            MAX_SERVERS: 'x',
          }),
        ),
      ).toEqual([
        'PORT: está definida pero vacía',
        'DAEMON_API_KEY: es obligatoria',
        expect.stringMatching(/^REPORT_HISTORY_LIMIT: /),
        expect.stringMatching(/^MAX_SERVERS: /),
      ]);
    });
  });

  describe('HOST', () => {
    it('escucha solo en 127.0.0.1 por defecto', () => {
      expect(DEFAULT_HOST).toBe('127.0.0.1');
      expect(load().host).toBe('127.0.0.1');
    });

    it.each(['0.0.0.0', '192.168.1.20', '::1', '::'])('acepta %j', (host) => {
      expect(load({ HOST: host }).host).toBe(host);
    });

    it.each([
      'localhost',
      '256.0.0.1',
      '127.0.0',
      'mi-servidor',
      '127.0.0.1:3001',
    ])('rechaza %j (solo direcciones IP)', (host) => {
      expect(issuesOf(() => load({ HOST: host }))).toEqual([
        `HOST: debe ser una dirección IPv4 o IPv6 (por ejemplo 127.0.0.1); se recibió ${JSON.stringify(host)}`,
      ]);
    });

    it.each([
      ['127.0.0.1', true],
      ['127.1.2.3', true],
      ['::1', true],
      ['0.0.0.0', false],
      ['::', false],
      ['192.168.1.20', false],
    ])('isLoopbackHost(%j) = %j', (host, expected) => {
      expect(isLoopbackHost(host)).toBe(expected);
    });
  });

  describe('CORS_ORIGINS', () => {
    it('permite solo http://localhost:3000 por defecto', () => {
      expect(DEFAULT_CORS_ORIGINS).toBe('http://localhost:3000');
      expect(load().corsOrigins).toEqual(['http://localhost:3000']);
    });

    it('acepta varios orígenes separados por coma, sin duplicados', () => {
      expect(
        load({
          CORS_ORIGINS:
            'http://localhost:3000, https://dashboard.example.cl,http://localhost:3000',
        }).corsOrigins,
      ).toEqual(['http://localhost:3000', 'https://dashboard.example.cl']);
    });

    it.each([
      ['*', 'no se permite el comodín "*"'],
      ['http://localhost:3000,*', 'no se permite el comodín "*"'],
      ['localhost:3000', 'debe usar http o https'],
      ['ftp://localhost', 'debe usar http o https'],
      ['no es url', 'no es un origen válido'],
      ['http://localhost:3000/', 'debe escribirse como origen normalizado'],
      [
        'http://localhost:3000/panel',
        'debe escribirse como origen normalizado',
      ],
      ['http://LOCALHOST:3000', 'debe escribirse como origen normalizado'],
      ['http://localhost:80', 'debe escribirse como origen normalizado'],
      ['http://localhost:3000,,http://a.cl', 'contiene un origen vacío'],
    ])('rechaza %j', (raw, reason) => {
      const issues = issuesOf(() => load({ CORS_ORIGINS: raw }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^CORS_ORIGINS: /);
      expect(issues[0]).toContain(reason);
    });

    it('sugiere la forma normalizada del origen', () => {
      expect(
        issuesOf(() => load({ CORS_ORIGINS: 'http://localhost:3000/' }))[0],
      ).toContain('"http://localhost:3000"');
    });
  });

  describe('DAEMON_API_KEY', () => {
    it('es obligatoria: sin ella la configuración falla', () => {
      expect(issuesOf(() => loadAppConfig({ STORAGE: 'memory' }))).toEqual([
        'DAEMON_API_KEY: es obligatoria',
      ]);
    });

    it('rechaza una clave definida pero vacía', () => {
      expect(
        issuesOf(() =>
          loadAppConfig({ STORAGE: 'memory', DAEMON_API_KEY: '   ' }),
        ),
      ).toEqual(['DAEMON_API_KEY: está definida pero vacía']);
    });

    it.each([
      ['de 31 caracteres', 'abcdefghijklmnopqrstuvwxyz01234', 'entre 32 y 256'],
      [
        'de 257 caracteres',
        'abcdefghij'.repeat(26).slice(0, 257),
        'entre 32 y 256',
      ],
      ['con espacios', 'abcdefghij klmnopqrstuvwxyz0123456', 'solo admite'],
      ['con tilde', 'abcdefghijklmnñopqrstuvwxyz0123456', 'solo admite'],
      [
        'trivial (pocos caracteres distintos)',
        'ab'.repeat(20),
        'demasiado simple',
      ],
    ])('rechaza una clave %s', (_case, key, reason) => {
      const issues = issuesOf(() =>
        loadAppConfig({ STORAGE: 'memory', DAEMON_API_KEY: key }),
      );
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^DAEMON_API_KEY: /);
      expect(issues[0]).toContain(reason);
    });

    it('acepta una clave generada con crypto.randomBytes(32).toString("base64url")', () => {
      const generated = 'q5bS0e3Wq1x_mH2u8zK-4pVtYc9rN7aL6dF0gJ1hE2o';
      expect(() =>
        loadAppConfig({ STORAGE: 'memory', DAEMON_API_KEY: generated }),
      ).not.toThrow();
    });

    it('la clave válida se reconoce y una distinta no', () => {
      const { daemonApiKey } = load();
      expect(daemonApiKey.matches(TEST_API_KEY)).toBe(true);
      expect(daemonApiKey.matches(`${TEST_API_KEY}x`)).toBe(false);
      expect(daemonApiKey.matches('')).toBe(false);
    });
  });

  describe('STORAGE', () => {
    // Valores ficticios, exclusivos de las pruebas. No son credenciales reales.
    const POSTGRES_ENV = {
      STORAGE: 'postgres',
      PGDATABASE: 'followup',
      PGUSER: 'followup_app',
      PGPASSWORD: 'contraseña-ficticia-de-prueba-42',
    };

    it('usa PostgreSQL por defecto desde el cierre de A2 (D11, opción A)', () => {
      expect(DEFAULT_STORAGE).toBe('postgres');
      const { STORAGE: _explicit, ...withoutStorage } = POSTGRES_ENV;
      const config = loadAppConfig({
        DAEMON_API_KEY: TEST_API_KEY,
        ...withoutStorage,
      });
      expect(config.storage.kind).toBe('postgres');
    });

    it('sin STORAGE ni variables PG*, no arranca y explica cómo trabajar sin base de datos', () => {
      expect(
        issuesOf(() => loadAppConfig({ DAEMON_API_KEY: TEST_API_KEY })),
      ).toEqual([
        'PGDATABASE: es obligatoria',
        'PGUSER: es obligatoria',
        'PGPASSWORD: es obligatoria',
        STORAGE_DEFAULT_HINT,
      ]);
      expect(STORAGE_DEFAULT_HINT).toContain('STORAGE=memory');
    });

    it('con STORAGE=memory explícito no exige PostgreSQL', () => {
      expect(load().storage).toEqual({ kind: 'memory' });
      expect(load({ STORAGE: ' memory ' }).storage).toEqual({ kind: 'memory' });
    });

    it('con memory ignora las variables de PostgreSQL, aunque sean inválidas o falten', () => {
      const config = load({
        PGHOST: 'postgres://no-es-un-host',
        PGPORT: 'abc',
        PGSSLMODE: 'prefer',
        PGPASSWORD: ' con espacios ',
        REPORT_RETENTION_DAYS: '0',
      });
      expect(config.storage).toEqual({ kind: 'memory' });
    });

    it('no lee process.env cuando recibe el entorno de forma explícita', () => {
      const previous = process.env.STORAGE;
      process.env.STORAGE = 'memory';
      try {
        // Sin STORAGE en el entorno explícito rige el valor predeterminado, no process.env.
        expect(() => loadAppConfig({ DAEMON_API_KEY: TEST_API_KEY })).toThrow(
          ConfigError,
        );
      } finally {
        if (previous === undefined) {
          delete process.env.STORAGE;
        } else {
          process.env.STORAGE = previous;
        }
      }
    });

    it('con postgres lee y valida la conexión', () => {
      const { storage } = load(POSTGRES_ENV);
      expect(storage).toMatchObject({
        kind: 'postgres',
        retentionDays: 30,
        connection: {
          host: 'localhost',
          database: 'followup',
          sslMode: 'disable',
        },
      });
      expect(Object.isFrozen(storage)).toBe(true);
    });

    it('con postgres exige las credenciales y lo informa junto con los demás problemas', () => {
      expect(
        issuesOf(() => loadAppConfig({ STORAGE: 'postgres', PORT: 'x' })),
      ).toEqual([
        'PORT: debe ser un entero entre 1 y 65535; se recibió "x"',
        'DAEMON_API_KEY: es obligatoria',
        'PGDATABASE: es obligatoria',
        'PGUSER: es obligatoria',
        'PGPASSWORD: es obligatoria',
      ]);
    });

    it.each(['Memory', 'POSTGRES', 'postgresql', 'pg', 'firestore'])(
      'rechaza STORAGE=%j (solo memory o postgres, en minúsculas)',
      (raw) => {
        expect(issuesOf(() => load({ STORAGE: raw }))).toEqual([
          `STORAGE: debe ser memory o postgres (en minúsculas); se recibió ${JSON.stringify(raw)}`,
        ]);
      },
    );

    it('serializar o inspeccionar la configuración no revela la contraseña de PostgreSQL', () => {
      const config = load(POSTGRES_ENV);
      expect(JSON.stringify(config)).not.toContain(POSTGRES_ENV.PGPASSWORD);
      expect(inspect(config, { depth: 10 })).not.toContain(
        POSTGRES_ENV.PGPASSWORD,
      );
    });
  });

  describe('sin exposición de secretos', () => {
    it('los errores de la clave nunca incluyen su valor', () => {
      const secret = 'SECRETO-con espacio-que-no-debe-aparecer-123456';
      const issues = issuesOf(() =>
        loadAppConfig({ STORAGE: 'memory', DAEMON_API_KEY: secret }),
      );
      expect(issues.join('\n')).not.toContain(secret);
      expect(issues.join('\n')).not.toContain('SECRETO');
    });

    it('serializar o inspeccionar la configuración no revela la clave', () => {
      const config = load();
      expect(JSON.stringify(config)).not.toContain(TEST_API_KEY);
      expect(inspect(config, { depth: 5 })).not.toContain(TEST_API_KEY);
      expect(String(config.daemonApiKey)).toBe('[clave oculta]');
      expect(JSON.parse(JSON.stringify(config)).daemonApiKey).toBe(
        '[clave oculta]',
      );
    });
  });
});
