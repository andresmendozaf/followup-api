import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { ApiValidationPipe } from './common/api-validation.pipe';
import { setupOpenApi } from './common/openapi';
import { StorageUnavailableFilter } from './common/storage-unavailable.filter';
import type { AppConfig } from './config/app-config';
import { APP_CONFIG } from './config/app-config.module';

export const API_PREFIX = 'api';
export const API_DEFAULT_VERSION = '1';

/**
 * Validación de los cuerpos de entrada contra sus DTO:
 * - whitelist + forbidNonWhitelisted: rechaza propiedades no declaradas (también anidadas).
 * - forbidUnknownValues: rechaza valores que no correspondan a una clase con reglas.
 * - enableImplicitConversion: false: "30000" no se convierte en 30000; los tipos deben venir correctos.
 * - transform: el controlador recibe instancias de los DTO.
 * - maxErrorMessagesLength: acota el tamaño de la respuesta ante cuerpos con miles de errores
 *   (Nest permite 1 000 000 de caracteres por defecto).
 */
export function createValidationPipe(): ValidationPipe {
  return new ApiValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    maxErrorMessagesLength: 10_000,
  });
}

/**
 * CORS solo para los orígenes configurados, sin comodines ni credenciales de navegador
 * (cookies): el dashboard solo lee GET /api/v1/servers.
 * CORS no autentica: solo indica al navegador qué páginas pueden leer las respuestas;
 * cualquier cliente que no sea un navegador (curl, el Daemon) lo ignora.
 */
export function createCorsOptions(origins: readonly string[]): CorsOptions {
  return {
    origin: [...origins],
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
    maxAge: 600,
  };
}

/**
 * Configuración HTTP común a main.ts y a las pruebas e2e, para que ambas
 * expongan las rutas, validen los datos y apliquen CORS del mismo modo:
 * /api/v1/<recurso>, con la documentación en /api/docs y /api/docs-json.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get<AppConfig>(APP_CONFIG);
  // No anunciar la tecnología del servidor (X-Powered-By: Express).
  (
    app.getHttpAdapter().getInstance() as { disable(setting: string): void }
  ).disable('x-powered-by');
  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: API_DEFAULT_VERSION,
  });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new StorageUnavailableFilter());
  app.enableCors(createCorsOptions(config.corsOrigins));
  setupOpenApi(app);
}
