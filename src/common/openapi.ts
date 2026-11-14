import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

export const DOCS_PATH = 'api/docs';
export const DOCS_JSON_PATH = 'api/docs-json';
/** Nombre del esquema de seguridad de la clave de los Daemons en el documento OpenAPI. */
export const DAEMON_API_KEY_SECURITY = 'daemon-api-key';

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('FollowUP API')
    .setDescription(
      'API central de FollowUP: recibe, valida y almacena la telemetría de los Daemons y expone el estado de ' +
        'los servidores al dashboard. Almacenamiento en memoria durante A1 (se pierde al reiniciar); ' +
        'PostgreSQL en A2.',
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
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Swagger UI en /api/docs y el documento OpenAPI en /api/docs-json. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup(DOCS_PATH, app, () => createOpenApiDocument(app), {
    jsonDocumentUrl: DOCS_JSON_PATH,
  });
}
