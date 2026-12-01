import { BadRequestException, INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { BODY_NOT_OBJECT_MESSAGE } from './api-validation.pipe';

/**
 * Límite del cuerpo JSON (EA3-A1, H-04): 100 KB, el mismo valor que antes aplicaba por defecto
 * body-parser (102 400 bytes), ahora explícito para que una actualización de dependencias no lo
 * cambie sin aviso. Un cuerpo mayor recibe 413 antes de autenticar y de validar.
 */
export const JSON_BODY_LIMIT_BYTES = 100 * 1024;

/** Mensaje del 400 ante un cuerpo que no es JSON válido (EA3-A1, H-03). */
export const INVALID_JSON_MESSAGE =
  'El cuerpo de la solicitud no contiene un JSON válido.';

interface BodyParserError {
  readonly type?: unknown;
  readonly body?: unknown;
}

// body-parser marca con type "entity.parse.failed" solo los errores de análisis del JSON.
function isJsonParseError(
  error: unknown,
): error is SyntaxError & BodyParserError {
  return (
    error instanceof SyntaxError &&
    (error as BodyParserError).type === 'entity.parse.failed'
  );
}

// En modo estricto, body-parser también rechaza un JSON válido cuyo valor raíz no es un objeto
// ni un arreglo ("texto", 123, true): para ese caso se usa el mismo mensaje que da la validación
// ante un arreglo. El texto recibido solo se analiza aquí; nunca se devuelve ni se registra.
function isValidJson(body: unknown): boolean {
  if (typeof body !== 'string') return false;
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

/**
 * Traduce solo los errores de análisis del JSON a la forma de error de la API
 * ({ statusCode, error, message: string[] }, en español), sin el mensaje del analizador ni el
 * cuerpo recibido. Cualquier otro error (413 por tamaño, codificación...) sigue su camino sin
 * cambios hacia el manejo de excepciones de Nest.
 */
export function translateJsonParseError(
  error: unknown,
  _request: Request,
  _response: Response,
  next: NextFunction,
): void {
  if (!isJsonParseError(error)) {
    next(error);
    return;
  }
  next(
    new BadRequestException([
      isValidJson(error.body) ? BODY_NOT_OBJECT_MESSAGE : INVALID_JSON_MESSAGE,
    ]),
  );
}

/**
 * Registra el analizador JSON con el límite explícito y, a continuación, la traducción de sus
 * errores de análisis. Debe llamarse antes de app.init(): Nest solo agrega su analizador JSON
 * predeterminado si no hay ya uno registrado (isMiddlewareApplied('jsonParser')), así que no
 * queda duplicado. El analizador urlencoded predeterminado de Nest no cambia.
 */
export function configureJsonBody(app: INestApplication): void {
  (app as NestExpressApplication).useBodyParser('json', {
    limit: JSON_BODY_LIMIT_BYTES,
  });
  // Manejador de errores de Express (4 parámetros): solo recibe los errores del analizador
  // anterior, porque se registra inmediatamente después de él y antes de las rutas.
  app.use(translateJsonParseError);
}
