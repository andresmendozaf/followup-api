import {
  ExecutionContext,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import {
  TEST_API_KEY,
  TEST_DASHBOARD_KEY,
  testConfig,
} from '../../test/support/test-config';
import {
  READ_UNAUTHORIZED_MESSAGE,
  ReadApiKeyGuard,
} from './read-api-key.guard';

function contextWith(authorization: string | undefined) {
  const setHeader = jest.fn();
  const request = {
    headers: authorization === undefined ? {} : { authorization },
    method: 'GET',
    path: '/api/v1/alerts',
    ip: '127.0.0.1',
  };
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ setHeader }),
    }),
  } as unknown as ExecutionContext;
  return { context, setHeader };
}

function errorOf(guard: ReadApiKeyGuard, header: string | undefined) {
  try {
    guard.canActivate(contextWith(header).context);
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('ReadApiKeyGuard', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sin DASHBOARD_API_KEY configurada', () => {
    const guard = new ReadApiKeyGuard(testConfig());

    it.each([
      ['sin encabezado', undefined],
      ['con una clave cualquiera', 'Bearer cualquier-cosa'],
      ['con la clave del Daemon', `Bearer ${TEST_API_KEY}`],
    ])('la lectura es pública: permite el acceso %s', (_case, header) => {
      expect(guard.canActivate(contextWith(header).context)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('con DASHBOARD_API_KEY configurada', () => {
    const guard = new ReadApiKeyGuard(
      testConfig({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY }),
    );

    it('permite el acceso con la clave de lectura (Bearer sin distinguir mayúsculas)', () => {
      for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
        expect(
          guard.canActivate(
            contextWith(`${scheme} ${TEST_DASHBOARD_KEY}`).context,
          ),
        ).toBe(true);
      }
    });

    it.each([
      ['sin encabezado', undefined, 'sin encabezado Authorization'],
      ['vacío', '', 'formato no Bearer'],
      ['con otro esquema', `Basic ${TEST_DASHBOARD_KEY}`, 'formato no Bearer'],
      [
        'con dos espacios',
        `Bearer  ${TEST_DASHBOARD_KEY}`,
        'formato no Bearer',
      ],
      [
        'con clave incorrecta',
        'Bearer otra-clave-incorrecta-0123456789-abcdef',
        'clave de lectura incorrecta',
      ],
      [
        'con la clave del Daemon (no sirve para leer)',
        `Bearer ${TEST_API_KEY}`,
        'clave de lectura incorrecta',
      ],
    ])('rechaza con 401 un encabezado %s', (_case, header, reason) => {
      const { context, setHeader } = contextWith(header);
      let thrown: unknown;
      try {
        guard.canActivate(context);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(UnauthorizedException);
      expect((thrown as HttpException).getResponse()).toEqual({
        statusCode: 401,
        error: 'Unauthorized',
        message: [READ_UNAUTHORIZED_MESSAGE],
      });
      expect(setHeader).toHaveBeenCalledWith(
        'WWW-Authenticate',
        'Bearer realm="followup-api"',
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain(reason);
    });

    it('no registra ni devuelve la clave recibida ni las configuradas', () => {
      const received = 'Bearer clave-recibida-que-no-debe-aparecer-0123456789';
      const body = (errorOf(guard, received) as HttpException).getResponse();
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      for (const text of [logged, JSON.stringify(body)]) {
        expect(text).not.toContain('clave-recibida-que-no-debe-aparecer');
        expect(text).not.toContain(TEST_DASHBOARD_KEY);
        expect(text).not.toContain(TEST_API_KEY);
      }
    });
  });
});
