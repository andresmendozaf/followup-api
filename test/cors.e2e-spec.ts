import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { createTestApp } from './support/create-test-app';
import { reportBody } from './support/report-fixtures';
import { AUTH_HEADER, testConfig } from './support/test-config';

const DASHBOARD = 'http://localhost:3000';

describe('CORS (e2e)', () => {
  let app: INestApplication<App>;

  afterEach(async () => {
    await app.close();
  });

  describe('con la configuración predeterminada', () => {
    beforeEach(async () => {
      app = await createTestApp();
    });

    it('4. permite el origen del dashboard (http://localhost:3000)', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .set('Origin', DASHBOARD)
        .expect(200);

      expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
      expect(response.headers['vary']).toMatch(/Origin/);
      expect(
        response.headers['access-control-allow-credentials'],
      ).toBeUndefined();
    });

    it.each([
      'http://localhost:3001',
      'http://127.0.0.1:3000',
      'https://localhost:3000',
      'http://evil.example',
      'null',
    ])('4. no autoriza el origen %s', async (origin) => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .set('Origin', origin)
        .expect(200); // CORS no bloquea la petición: el navegador oculta la respuesta.

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('nunca responde con el comodín "*"', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    // B4 (H7): desde el navegador solo se lee.
    it.each(['/api/v1/servers', '/api/v1/alerts'])(
      'responde la verificación previa (preflight) de un GET a %s desde un origen permitido',
      async (path) => {
        const response = await request(app.getHttpServer())
          .options(path)
          .set('Origin', DASHBOARD)
          .set('Access-Control-Request-Method', 'GET')
          .expect(204);

        expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
        expect(response.headers['access-control-allow-methods']).toBe('GET');
        expect(response.headers['access-control-max-age']).toBe('600');
        expect(
          response.headers['access-control-allow-credentials'],
        ).toBeUndefined();
      },
    );

    it('B4: no autoriza POST desde el navegador (el Daemon no usa CORS)', async () => {
      const response = await request(app.getHttpServer())
        .options('/api/v1/reports')
        .set('Origin', DASHBOARD)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type,authorization');

      expect(response.headers['access-control-allow-methods']).toBe('GET');
      expect(response.headers['access-control-allow-methods']).not.toContain(
        'POST',
      );
    });

    it('B4: no autoriza el encabezado Authorization desde el navegador (la clave de lectura es solo para el servidor)', async () => {
      const response = await request(app.getHttpServer())
        .options('/api/v1/alerts')
        .set('Origin', DASHBOARD)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization');

      // Sin Access-Control-Allow-Headers, el navegador cancela la solicitud con la clave.
      expect(response.headers['access-control-allow-headers']).toBeUndefined();
    });

    it('B4: la consulta actual del dashboard (GET con Accept, solicitud simple) sigue permitida', async () => {
      for (const path of ['/api/v1/servers', '/api/v1/alerts']) {
        const response = await request(app.getHttpServer())
          .get(path)
          .set('Origin', DASHBOARD)
          .set('Accept', 'application/json')
          .expect(200);
        expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
      }
    });

    it('la verificación previa de un origen no permitido no autoriza nada', async () => {
      const response = await request(app.getHttpServer())
        .options('/api/v1/reports')
        .set('Origin', 'http://evil.example')
        .set('Access-Control-Request-Method', 'POST');

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('CORS no es autenticación: un origen permitido sin clave recibe 401 en el POST', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Origin', DASHBOARD)
        .send(reportBody())
        .expect(401);
    });

    it('los clientes que no son navegadores (sin Origin) funcionan igual', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody())
        .expect(201);
    });
  });

  it('respeta los orígenes configurados en CORS_ORIGINS', async () => {
    app = await createTestApp(
      testConfig({
        CORS_ORIGINS: 'https://panel.followup.cl,http://localhost:4000',
      }),
    );

    const allowed = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .set('Origin', 'http://localhost:4000');
    const previousDefault = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .set('Origin', DASHBOARD);

    expect(allowed.headers['access-control-allow-origin']).toBe(
      'http://localhost:4000',
    );
    expect(
      previousDefault.headers['access-control-allow-origin'],
    ).toBeUndefined();
  });
});
