import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ServerHistoryController } from './history/server-history.controller';
import { ServerHistoryService } from './history/server-history.service';
import { ServersController } from './servers.controller';
import { ServersService } from './servers.service';

// StorageModule es un singleton de Nest: ReportsModule y ServersModule comparten el mismo almacenamiento.
// EA3-A2: ServerHistoryController agrega /servers/:daemonId/reports y /statistics.
@Module({
  imports: [StorageModule],
  controllers: [ServersController, ServerHistoryController],
  providers: [ServersService, ServerHistoryService],
})
export class ServersModule {}
