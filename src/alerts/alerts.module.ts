import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { ConnectivitySweep } from './connectivity-sweep';

// Un solo AlertsService por aplicación: ReportsModule y el barrido comparten su cola por servidor.
@Module({
  imports: [StorageModule],
  controllers: [AlertsController],
  providers: [AlertsService, ConnectivitySweep],
  exports: [AlertsService],
})
export class AlertsModule {}
