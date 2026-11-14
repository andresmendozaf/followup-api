import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CLOCK } from '../../src/common/clock';
import { AppConfig } from '../../src/config/app-config';
import { FakeClock } from './fake-clock';
import { NOW } from './report-fixtures';
import { testConfig } from './test-config';

/** Aplicación completa, configurada como en main.ts, con reloj controlado y sin logs. */
export async function createTestApp(
  config: AppConfig = testConfig(),
  clock: FakeClock = new FakeClock(NOW),
): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule.register(config)],
  })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>({
    logger: false,
  });
  configureApp(app);
  await app.init();
  return app;
}
