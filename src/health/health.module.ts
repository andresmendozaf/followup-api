import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { HealthController } from './health.controller';

/** GET /api/v1/health (EA3-A5, DEC-10). */
@Module({
  imports: [StorageModule],
  controllers: [HealthController],
})
export class HealthModule {}
