import { Module } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock';
import { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';
import { InMemoryTelemetryStore } from './in-memory-telemetry-store';
import {
  createPostgresPool,
  PostgresTelemetryStore,
} from './postgres-telemetry-store';
import { TELEMETRY_STORE, TelemetryStore } from './telemetry-store';

// STORAGE elige la implementación; el resto de la aplicación solo conoce TelemetryStore.
// Nest llama a onModuleInit (verificación inicial) y onModuleDestroy (cierre del pool)
// también en las instancias creadas por una fábrica.
function createTelemetryStore(config: AppConfig, clock: Clock): TelemetryStore {
  switch (config.storage.kind) {
    case 'memory':
      return new InMemoryTelemetryStore({
        historyLimit: config.reportHistoryLimit,
        maxServers: config.maxServers,
      });
    case 'postgres':
      // Crear el pool no abre conexiones: la primera se abre en onModuleInit.
      return new PostgresTelemetryStore({
        pool: createPostgresPool(config.storage.connection),
        maxServers: config.maxServers,
        // Purga horaria con el reloj de la API (D7).
        retention: { days: config.storage.retentionDays, clock },
      });
  }
}

@Module({
  providers: [
    {
      provide: TELEMETRY_STORE,
      inject: [APP_CONFIG, CLOCK],
      useFactory: createTelemetryStore,
    },
  ],
  exports: [TELEMETRY_STORE],
})
export class StorageModule {}
