import { DynamicModule, Module } from '@nestjs/common';
import { ClockModule } from './common/clock';
import { AppConfig } from './config/app-config';
import { AppConfigModule } from './config/app-config.module';
import { ReportsModule } from './reports/reports.module';
import { HealthModule } from './health/health.module';
import { ServersModule } from './servers/servers.module';

/** Módulo raíz. Recibe la configuración ya validada (en main.ts o en las pruebas). */
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.register(config),
        ClockModule,
        ReportsModule,
        ServersModule,
        HealthModule,
      ],
    };
  }
}
