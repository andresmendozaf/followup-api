import { Module } from '@nestjs/common';
import type { Pool } from 'pg';
import { requiredSamples } from '../alerts/anomaly-rules';
import { CLOCK, type Clock } from '../common/clock';
import { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';
import { ALERT_STORE, AlertStore } from './alert-store';
import { InMemoryAlertStore } from './in-memory-alert-store';
import { InMemoryTelemetryStore } from './in-memory-telemetry-store';
import { PostgresAlertStore } from './postgres-alert-store';
import {
  createPostgresPool,
  PostgresTelemetryStore,
} from './postgres-telemetry-store';
import { TELEMETRY_STORE, TelemetryStore } from './telemetry-store';

/**
 * Pool de PostgreSQL compartido por la telemetría y las alertas (B3); null con STORAGE=memory.
 * Crearlo no abre conexiones. Lo cierra PostgresTelemetryStore.onModuleDestroy, igual que
 * antes de B3: el ciclo de vida de la API no cambia.
 */
export const PG_POOL = Symbol('PG_POOL');

function createPool(config: AppConfig): Pool | null {
  return config.storage.kind === 'postgres'
    ? createPostgresPool(config.storage.connection)
    : null;
}

// STORAGE elige la implementación; el resto de la aplicación solo conoce las interfaces.
// Nest llama a onModuleInit (verificación inicial) y onModuleDestroy (cierre del pool)
// también en las instancias creadas por una fábrica.
function createTelemetryStore(
  config: AppConfig,
  clock: Clock,
  pool: Pool | null,
): TelemetryStore {
  switch (config.storage.kind) {
    case 'memory':
      return new InMemoryTelemetryStore({
        historyLimit: config.reportHistoryLimit,
        maxServers: config.maxServers,
      });
    case 'postgres':
      return new PostgresTelemetryStore({
        pool: pool as Pool,
        maxServers: config.maxServers,
        // Purga horaria con el reloj de la API (D7). Conserva las muestras que necesitan las
        // rachas del motor de anomalías, aunque estén vencidas.
        retention: {
          days: config.storage.retentionDays,
          clock,
          keepLatest: requiredSamples(config.alerts),
        },
      });
  }
}

function createAlertStore(config: AppConfig, pool: Pool | null): AlertStore {
  return config.storage.kind === 'postgres'
    ? new PostgresAlertStore(pool as Pool)
    : new InMemoryAlertStore();
}

@Module({
  providers: [
    { provide: PG_POOL, inject: [APP_CONFIG], useFactory: createPool },
    {
      provide: TELEMETRY_STORE,
      inject: [APP_CONFIG, CLOCK, PG_POOL],
      useFactory: createTelemetryStore,
    },
    {
      provide: ALERT_STORE,
      inject: [APP_CONFIG, PG_POOL],
      useFactory: createAlertStore,
    },
  ],
  exports: [TELEMETRY_STORE, ALERT_STORE, PG_POOL],
})
export class StorageModule {}
