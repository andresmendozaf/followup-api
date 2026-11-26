import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { StorageModule } from '../storage/storage.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [StorageModule, AlertsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
