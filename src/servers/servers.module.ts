import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ServersController } from './servers.controller';
import { ServersService } from './servers.service';

// StorageModule es un singleton de Nest: ReportsModule y ServersModule comparten el mismo almacenamiento.
@Module({
  imports: [StorageModule],
  controllers: [ServersController],
  providers: [ServersService],
})
export class ServersModule {}
