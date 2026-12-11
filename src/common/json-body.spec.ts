import { BadRequestException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BODY_NOT_OBJECT_MESSAGE } from './api-validation.pipe';
import {
  INVALID_JSON_MESSAGE,
  JSON_BODY_LIMIT_BYTES,
  translateJsonParseError,
} from './json-body';

// Error con la forma que produce body-parser (http-errors): status, type y el cuerpo recibido.
function parserError(
  message: string,
  props: Record<string, unknown>,
  Kind: new (message: string) => Error = SyntaxError,
): Error {
  return Object.assign(new Kind(message), props);
}

function run(error: unknown): unknown {
  const next = jest.fn();
  translateJsonParseError(error, {} as Request, {} as Response, next);
  expect(next).toHaveBeenCalledTimes(1);
  return next.mock.calls[0][0];
}

describe('translateJsonParseError (H-03)', () => {
  it('es un manejador de errores de Express (4 parámetros)', () => {
    expect(translateJsonParseError).toHaveLength(4);
  });

  it('JSON malformado: 400 con un único mensaje en español, sin el texto del analizador ni el cuerpo', () => {
    const body = '{"schemaVersion": 1, "daemonId": "secreto-del-cuerpo",';
    const result = run(
      parserError(
        'Expected double-quoted property name in JSON at position 52',
        {
          status: 400,
          statusCode: 400,
          expose: true,
          type: 'entity.parse.failed',
          body,
        },
      ),
    );

    expect(result).toBeInstanceOf(BadRequestException);
    const response = (result as BadRequestException).getResponse();
    expect(response).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: [INVALID_JSON_MESSAGE],
    });
    expect(JSON.stringify(response)).not.toMatch(/secreto|position|Expected/);
  });

  it('JSON válido cuyo valor raíz no es un objeto (modo estricto): el mensaje de la validación', () => {
    const result = run(
      parserError('Unexpected token', {
        type: 'entity.parse.failed',
        body: '"texto"',
      }),
    );
    expect((result as BadRequestException).getResponse()).toMatchObject({
      message: [BODY_NOT_OBJECT_MESSAGE],
    });
  });

  it('sin el cuerpo disponible: se trata como JSON malformado', () => {
    const result = run(parserError('x', { type: 'entity.parse.failed' }));
    expect((result as BadRequestException).getResponse()).toMatchObject({
      message: [INVALID_JSON_MESSAGE],
    });
  });

  it.each([
    [
      'cuerpo demasiado grande (413)',
      parserError(
        'request entity too large',
        {
          status: 413,
          statusCode: 413,
          expose: true,
          type: 'entity.too.large',
        },
        Error,
      ),
    ],
    [
      'codificación no admitida (415)',
      parserError(
        'unsupported charset',
        { status: 415, type: 'charset.unsupported' },
        Error,
      ),
    ],
    ['SyntaxError sin el tipo de body-parser', new SyntaxError('otro')],
    ['error cualquiera', new Error('fallo')],
    ['valor que no es un error', 'texto'],
  ])('no modifica otros errores: %s', (_label, error) => {
    expect(run(error)).toBe(error);
  });
});

describe('JSON_BODY_LIMIT_BYTES (H-04)', () => {
  it('conserva el límite anterior de body-parser: 100 KB = 102 400 bytes', () => {
    expect(JSON_BODY_LIMIT_BYTES).toBe(102_400);
  });
});
