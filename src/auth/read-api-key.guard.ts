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

export const READ_UNAUTHORIZED_MESSAGE =
  'Se requiere la clave de lectura en el encabezado Authorization: Bearer <clave>';

// Esquema sin distinguir mayúsculas (RFC 7235) y un único espacio antes del token.
const BEARER = /^Bearer ([^\s]+)$/i;

/**
 * Lectura opcional con DASHBOARD_API_KEY (B4), para GET /api/v1/servers y GET /api/v1/alerts.
 * - Sin DASHBOARD_API_KEY configurada, deja pasar todo: la lectura es pública, como antes de B4.
 * - Con ella, exige Authorization: Bearer <DASHBOARD_API_KEY>. DAEMON_API_KEY no sirve para leer
 *   (la configuración impide que sean iguales).
 * Se ejecuta antes del ValidationPipe: sin credenciales válidas no se validan los filtros.
 * Ni la clave recibida ni la configurada se registran o se devuelven.
 */
@Injectable()
export class ReadApiKeyGuard implements CanActivate {
  readonly #logger = new Logger('Auth');

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const key = this.config.dashboardApiKey;
    if (key === null) {
      return true;
    }
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const match = BEARER.exec(request.headers.authorization ?? '');

    if (match !== null && key.matches(match[1])) {
      return true;
    }

    const reason =
      request.headers.authorization === undefined
        ? 'sin encabezado Authorization'
        : match === null
          ? 'encabezado Authorization con formato no Bearer'
          : 'clave de lectura incorrecta';
    this.#logger.warn(
      `Lectura rechazada (401) en ${request.method} ${request.path} desde ${request.ip ?? 'origen desconocido'}: ${reason}`,
    );
    http
      .getResponse<Response>()
      .setHeader('WWW-Authenticate', 'Bearer realm="followup-api"');
    throw new UnauthorizedException([READ_UNAUTHORIZED_MESSAGE]);
  }
}
