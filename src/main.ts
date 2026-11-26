import { INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { API_DEFAULT_VERSION, API_PREFIX, configureApp } from './app.setup';
import { DOCS_PATH } from './common/openapi';
import {
  AppConfig,
  ConfigError,
  isLoopbackHost,
  loadAppConfig,
} from './config/app-config';
import { definedPostgresVariables } from './config/postgres-config';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');

  let config: AppConfig;
  try {
    config = loadAppConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    // Los motivos nunca incluyen el valor de DAEMON_API_KEY ni el de PGPASSWORD.
    for (const issue of error.issues) {
      logger.error(`Configuración inválida: ${issue}`);
    }
    process.exitCode = 1;
    return;
  }

  let app: INestApplication | undefined;
  try {
    // abortOnError: false para informar el motivo y terminar con código 1, en lugar de
    // que Nest aborte el proceso.
    app = await NestFactory.create(AppModule.register(config), {
      abortOnError: false,
    });
    configureApp(app);
    // Cierra el pool de PostgreSQL al recibir SIGINT o SIGTERM (onModuleDestroy).
    app.enableShutdownHooks();
    // init() ejecuta onModuleInit: con PostgreSQL, espera a la base (con reintentos) y
    // verifica las migraciones. Si falla, la API no llega a escuchar.
    await app.init();
  } catch (error) {
    // Los mensajes del almacenamiento solo incluyen la operación y el código del error.
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(`No se pudo iniciar la API: ${reason}`);
    await app?.close().catch(() => {});
    process.exitCode = 1;
    return;
  }
  try {
    await app.listen(config.port, config.host);
  } catch (error) {
    // Por ejemplo, EADDRINUSE (puerto ocupado) o EADDRNOTAVAIL (HOST no pertenece a la máquina).
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(
      `No se pudo escuchar en ${config.host}:${config.port}: ${reason}`,
    );
    await app.close();
    process.exitCode = 1;
    return;
  }

  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  logger.log(
    `API escuchando en http://${host}:${config.port} (rutas bajo /${API_PREFIX}/v${API_DEFAULT_VERSION}; documentación en /${DOCS_PATH}).`,
  );
  if (!isLoopbackHost(config.host)) {
    logger.warn(
      `HOST=${config.host} no es una dirección local: la API es accesible desde la red.`,
    );
  }
  logger.log(
    `CORS permitido para: ${config.corsOrigins.join(', ')} (solo GET).`,
  );
  // Solo si está configurada, nunca su valor.
  logger.log(
    config.dashboardApiKey === null
      ? 'Lectura pública: GET /api/v1/servers y GET /api/v1/alerts no exigen clave (DASHBOARD_API_KEY no configurada).'
      : 'Lectura protegida: GET /api/v1/servers y GET /api/v1/alerts exigen DASHBOARD_API_KEY.',
  );
  if (config.storage.kind === 'postgres') {
    const { connection } = config.storage;
    // Sin la contraseña: solo usuario, servidor y base.
    logger.log(
      `Almacenamiento PostgreSQL (STORAGE=postgres): ${connection.user}@${connection.host}:${connection.port}/${connection.database}, TLS ${connection.sslMode}; hasta ${config.maxServers} servidores. Los datos se conservan al reiniciar.`,
    );
  } else {
    logger.log(
      `Almacenamiento en memoria (STORAGE=memory): hasta ${config.reportHistoryLimit} reportes por servidor y ${config.maxServers} servidores; los datos se pierden al reiniciar.`,
    );
    // Solo nombres, nunca valores: entre ellas puede estar PGPASSWORD.
    const ignored = definedPostgresVariables(process.env);
    if (ignored.length > 0) {
      logger.warn(
        `Hay variables de PostgreSQL definidas (${ignored.join(', ')}), pero STORAGE=memory: se ignoran y los datos no se persisten.`,
      );
    }
  }
}
void bootstrap();
