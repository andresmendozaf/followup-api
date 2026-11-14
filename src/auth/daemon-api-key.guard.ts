import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';

export const UNAUTHORIZED_MESSAGE =
  'Se requiere una clave válida en el encabezado Authorization: Bearer <clave>';

// Esquema sin distinguir mayúsculas (RFC 7235) y un único espacio antes del token.
const BEARER = /^Bearer ([^\s]+)$/i;

/**
 * Exige la clave compartida de los Daemons (DAEMON_API_KEY) en Authorization: Bearer.
 * Se ejecuta antes del ValidationPipe: sin credenciales válidas no se revela nada del contrato.
 * Ni la clave recibida ni la configurada se registran o se devuelven.
 */
@Injectable()
export class DaemonApiKeyGuard implements CanActivate {
  readonly #logger = new Logger('Auth');

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const match = BEARER.exec(request.headers.authorization ?? '');

    if (match !== null && this.config.daemonApiKey.matches(match[1])) {
      return true;
    }

    const reason =
      request.headers.authorization === undefined
        ? 'sin encabezado Authorization'
        : match === null
          ? 'encabezado Authorization con formato no Bearer'
          : 'clave incorrecta';
    this.#logger.warn(
      `Acceso rechazado (401) a ${request.method} ${request.path} desde ${request.ip ?? 'origen desconocido'}: ${reason}`,
    );
    http
      .getResponse<Response>()
      .setHeader('WWW-Authenticate', 'Bearer realm="followup-api"');
    throw new UnauthorizedException([UNAUTHORIZED_MESSAGE]);
  }
}
