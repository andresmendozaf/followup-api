import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';
import { READ_UNAUTHORIZED_MESSAGE } from '../auth/read-api-key.guard';

export const DOCS_PATH = 'api/docs';
export const DOCS_JSON_PATH = 'api/docs-json';
/** Nombre del esquema de seguridad de la clave de los Daemons en el documento OpenAPI. */
export const DAEMON_API_KEY_SECURITY = 'daemon-api-key';
/** Nombre del esquema de seguridad de la clave de lectura (B4), solo si está configurada. */
export const DASHBOARD_API_KEY_SECURITY = 'dashboard-api-key';
/**
 * Marca de las operaciones de lectura protegidas por ReadApiKeyGuard. createOpenApiDocument la
 * reemplaza por el requisito de seguridad (si DASHBOARD_API_KEY está configurada) y la quita.
 */
export const READ_ACCESS_EXTENSION = 'x-followup-read-access';

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'options',
  'head',
] as const;

/**
 * El documento describe la instancia en ejecución: GET /api/v1/servers y GET /api/v1/alerts
 * solo declaran la seguridad de lectura y la respuesta 401 cuando DASHBOARD_API_KEY está
 * configurada, porque solo entonces la exigen. Nunca incluye el valor de ninguna clave.
 */
function applyReadAccess(
  document: OpenAPIObject,
  protectedReads: boolean,
): void {
  for (const item of Object.values(document.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method] as
        | (Record<string, unknown> & { responses: Record<string, unknown> })
        | undefined;
      if (operation === undefined || !(READ_ACCESS_EXTENSION in operation)) {
        continue;
      }
      delete operation[READ_ACCESS_EXTENSION];
      if (!protectedReads) continue;
      operation.security = [{ [DASHBOARD_API_KEY_SECURITY]: [] }];
      operation.responses['401'] = {
        description:
          'Falta la clave de lectura o es incorrecta (DAEMON_API_KEY no sirve para leer). Incluye el encabezado WWW-Authenticate: Bearer.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponseDto' },
            example: {
              statusCode: 401,
              error: 'Unauthorized',
              message: [READ_UNAUTHORIZED_MESSAGE],
            },
          },
        },
      };
    }
  }
}

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = app.get<AppConfig>(APP_CONFIG);
  const protectedReads = config.dashboardApiKey !== null;
  const builder = new DocumentBuilder()
    .setTitle('FollowUP API')
    .setDescription(
      'API central de FollowUP: recibe, valida y almacena la telemetría de los Daemons, detecta anomalías ' +
        'y pérdidas de conectividad, y expone al dashboard el estado de los servidores y sus alertas. ' +
        'Almacenamiento en PostgreSQL (o en memoria con STORAGE=memory).',
    )
    .setVersion('1')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description:
          'Clave compartida DAEMON_API_KEY, exigida por POST /api/v1/reports.',
      },
      DAEMON_API_KEY_SECURITY,
    );
  if (protectedReads) {
    builder.addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description:
          'Clave de lectura DASHBOARD_API_KEY, exigida por GET /api/v1/servers y GET /api/v1/alerts. ' +
          'Solo para el servidor del dashboard (Next.js): nunca en componentes cliente ni en variables NEXT_PUBLIC_*.',
      },
      DASHBOARD_API_KEY_SECURITY,
    );
  }
  const document = SwaggerModule.createDocument(app, builder.build());
  applyReadAccess(document, protectedReads);
  return document;
}

/** Swagger UI en /api/docs y el documento OpenAPI en /api/docs-json. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup(DOCS_PATH, app, () => createOpenApiDocument(app), {
    jsonDocumentUrl: DOCS_JSON_PATH,
  });
}
