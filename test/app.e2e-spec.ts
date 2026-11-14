import { Body, Controller, Get, INestApplication, Post } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { testConfig } from './support/test-config';
import { ServerReportDto } from './../src/reports/dto/server-report.dto';
import { SystemMetricsDto } from './../src/reports/dto/system-metrics.dto';

// Controlador exclusivo de la prueba: la API todavía no tiene rutas propias
// y se necesita una para comprobar el prefijo, el versionado y la validación global.
@Controller('probe')
class ProbeController {
  @Get()
  probe(): { ok: true } {
    return { ok: true };
  }

  @Post('report')
  probeReport(@Body() report: ServerReportDto): {
    isDto: boolean;
    resourcesIsDto: boolean;
  } {
    return {
      isDto: report instanceof ServerReportDto,
      resourcesIsDto: report.resources instanceof SystemMetricsDto,
    };
  }
}

const VALID_REPORT = {
  schemaVersion: 1,
  daemonId: 'followup-local-01',
  sentAt: '2026-10-31T20:42:25.012Z',
  intervalMs: 30000,
  resources: {
    cpuUsagePercent: 25.4,
    memoryUsagePercent: 89.3,
    diskUsagePercent: 9.5,
    timestamp: '2026-10-31T20:42:24.735Z',
  },
};

describe('Prefijo y versionado de la API (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule.register(testConfig())],
      controllers: [ProbeController],
    }).compile();

    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('expone las rutas bajo /api/v1', () => {
    return request(app.getHttpServer())
      .get('/api/v1/probe')
      .expect(200)
      .expect({ ok: true });
  });

  it.each(['/probe', '/api/probe', '/v1/probe', '/api/v2/probe'])(
    'no expone la ruta fuera de /api/v1: %s',
    (path) => {
      return request(app.getHttpServer()).get(path).expect(404);
    },
  );

  it('ya no expone el "Hello World!" de la plantilla en /', () => {
    return request(app.getHttpServer()).get('/').expect(404);
  });

  it('no anuncia la tecnología del servidor (sin X-Powered-By)', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/probe')
      .expect(200);
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('una ruta inexistente responde 404 en JSON, no en HTML', () => {
    return request(app.getHttpServer())
      .get('/api/v1/nada')
      .expect(404)
      .expect('Content-Type', /application\/json/)
      .expect({
        message: 'Cannot GET /api/v1/nada',
        error: 'Not Found',
        statusCode: 404,
      });
  });

  describe('ValidationPipe global', () => {
    it('entrega al controlador instancias de los DTO cuando el cuerpo es válido', () => {
      return request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .send(VALID_REPORT)
        .expect(201)
        .expect({ isDto: true, resourcesIsDto: true });
    });

    it('responde 400 en JSON con la lista de errores', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .send({
          ...VALID_REPORT,
          intervalMs: '30000',
          resources: { ...VALID_REPORT.resources, cpuUsagePercent: 120 },
        })
        .expect(400)
        .expect('Content-Type', /application\/json/);

      expect(response.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: expect.arrayContaining([
          'intervalMs debe ser un entero entre 1000 y 86400000',
          'resources.cpuUsagePercent debe estar entre 0 y 100',
        ]),
      });
    });

    it('rechaza propiedades desconocidas', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .send({ ...VALID_REPORT, token: 'no-declarado' })
        .expect(400);

      expect(response.body.message).toEqual([
        'token no es una propiedad permitida',
      ]);
    });

    it('descarta __proto__ y constructor sin contaminar el prototipo global', async () => {
      const raw = JSON.stringify({
        ...VALID_REPORT,
        resources: {
          ...VALID_REPORT.resources,
          constructor: { prototype: { contaminado: true } },
        },
      }).replace('{', '{"__proto__":{"contaminado":true},');

      await request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(201);

      expect(({} as Record<string, unknown>).contaminado).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('contaminado');
    });

    it('rechaza un cuerpo JSON que no es un objeto', () => {
      return request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .set('Content-Type', 'application/json')
        .send('[]')
        .expect(400)
        .expect(({ body }) => {
          expect(body.message).toEqual(['el cuerpo debe ser un objeto JSON']);
        });
    });

    it('rechaza una petición sin cuerpo JSON', () => {
      return request(app.getHttpServer())
        .post('/api/v1/probe/report')
        .set('Content-Type', 'text/plain')
        .send('schemaVersion=1')
        .expect(400)
        .expect(({ body }) => {
          expect(body.message).toEqual(['el cuerpo debe ser un objeto JSON']);
        });
    });
  });
});
