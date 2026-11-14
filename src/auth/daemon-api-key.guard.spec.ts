import {
  ExecutionContext,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { TEST_API_KEY, testConfig } from '../../test/support/test-config';
import {
  DaemonApiKeyGuard,
  UNAUTHORIZED_MESSAGE,
} from './daemon-api-key.guard';

function contextWith(authorization: string | undefined) {
  const setHeader = jest.fn();
  const request = {
    headers: authorization === undefined ? {} : { authorization },
    method: 'POST',
    path: '/api/v1/reports',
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

describe('DaemonApiKeyGuard', () => {
  const guard = new DaemonApiKeyGuard(testConfig());
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('permite el acceso con la clave correcta', () => {
    const { context } = contextWith(`Bearer ${TEST_API_KEY}`);
    expect(guard.canActivate(context)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('acepta el esquema Bearer sin distinguir mayúsculas', () => {
    expect(
      guard.canActivate(contextWith(`bearer ${TEST_API_KEY}`).context),
    ).toBe(true);
    expect(
      guard.canActivate(contextWith(`BEARER ${TEST_API_KEY}`).context),
    ).toBe(true);
  });

  it.each([
    ['sin encabezado', undefined, 'sin encabezado Authorization'],
    ['vacío', '', 'formato no Bearer'],
    ['solo el esquema', 'Bearer', 'formato no Bearer'],
    ['con otro esquema', `Basic ${TEST_API_KEY}`, 'formato no Bearer'],
    ['sin esquema', TEST_API_KEY, 'formato no Bearer'],
    ['con dos espacios', `Bearer  ${TEST_API_KEY}`, 'formato no Bearer'],
    [
      'con texto adicional',
      `Bearer ${TEST_API_KEY} extra`,
      'formato no Bearer',
    ],
    [
      'con clave incorrecta',
      'Bearer otra-clave-incorrecta-0123456789-abcdef',
      'clave incorrecta',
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
      message: [UNAUTHORIZED_MESSAGE],
    });
    expect(setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="followup-api"',
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(reason);
  });

  it('no registra ni devuelve la clave recibida ni la configurada', () => {
    const received = 'Bearer clave-recibida-que-no-debe-aparecer-0123456789';
    const { context } = contextWith(received);

    let body: unknown;
    try {
      guard.canActivate(context);
    } catch (error) {
      body = (error as HttpException).getResponse();
    }

    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    for (const text of [logged, JSON.stringify(body)]) {
      expect(text).not.toContain('clave-recibida-que-no-debe-aparecer');
      expect(text).not.toContain(TEST_API_KEY);
    }
  });
});
