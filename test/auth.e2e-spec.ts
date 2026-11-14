import { INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { UNAUTHORIZED_MESSAGE } from './../src/auth/daemon-api-key.guard';
import { createTestApp } from './support/create-test-app';
import { NOW, reportBody } from './support/report-fixtures';
import { AUTH_HEADER, TEST_API_KEY } from './support/test-config';

const URL = '/api/v1/reports';
const UNAUTHORIZED_BODY = {
  statusCode: 401,
  error: 'Unauthorized',
  message: [UNAUTHORIZED_MESSAGE],
};

describe('Autenticación de POST /api/v1/reports (e2e)', () => {
  let app: INestApplication<App>;
  let warn: jest.SpyInstance;

  beforeEach(async () => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  async function serverCount(): Promise<number> {
    const response = await request(app.getHttpServer())
      .get('/api/v1/servers')
      .expect(200);
    return response.body.servers.length;
  }

  it('5. sin clave: 401 con WWW-Authenticate y no registra el servidor', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .send(reportBody())
      .expect(401)
      .expect('WWW-Authenticate', 'Bearer realm="followup-api"')
      .expect(UNAUTHORIZED_BODY);
    expect(await serverCount()).toBe(0);
  });

  it('6. con clave incorrecta: 401', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer clave-incorrecta-0123456789-abcdefghijk')
      .send(reportBody())
      .expect(401)
      .expect(UNAUTHORIZED_BODY);
    expect(await serverCount()).toBe(0);
  });

  it.each([
    ['esquema Basic', `Basic ${TEST_API_KEY}`],
    ['clave sin esquema', TEST_API_KEY],
    ['Bearer vacío', 'Bearer '],
  ])('6b. con %s: 401', async (_case, header) => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', header)
      .send(reportBody())
      .expect(401);
  });

  it('la autenticación se evalúa antes que el cuerpo: un cuerpo inválido sin clave da 401, no 400', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .send({ cualquier: 'cosa' })
      .expect(401)
      .expect(UNAUTHORIZED_BODY);
  });

  it('7. con la clave válida conserva el comportamiento existente (201 y luego 200 por duplicado)', async () => {
    const created = await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', AUTH_HEADER)
      .send(reportBody())
      .expect(201);
    expect(created.body).toEqual({
      daemonId: 'followup-local-01',
      measuredAt: '2026-10-31T20:42:24.735Z',
      receivedAt: NOW,
      outcome: 'created',
      latest: true,
    });

    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', AUTH_HEADER)
      .send(reportBody())
      .expect(200);

    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', AUTH_HEADER)
      .send({ ...reportBody(), extra: 1 })
      .expect(400);
  });

  it('8. GET /api/v1/servers no requiere autenticación', async () => {
    await request(app.getHttpServer()).get('/api/v1/servers').expect(200);
  });

  it('10. ni la clave recibida ni la configurada aparecen en respuestas o logs', async () => {
    const wrong = 'clave-enviada-por-un-atacante-0123456789-XYZ';
    const responses = [
      await request(app.getHttpServer())
        .post(URL)
        .set('Authorization', `Bearer ${wrong}`)
        .send(reportBody()),
      await request(app.getHttpServer())
        .post(URL)
        .set('Authorization', AUTH_HEADER)
        .send(reportBody()),
      await request(app.getHttpServer()).get('/api/v1/servers'),
      await request(app.getHttpServer()).get('/api/docs-json'),
    ];

    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('Acceso rechazado (401)');
    for (const text of [logged, ...responses.map((r) => r.text)]) {
      expect(text).not.toContain(wrong);
      expect(text).not.toContain(TEST_API_KEY);
    }
    for (const response of responses) {
      expect(JSON.stringify(response.headers)).not.toContain(TEST_API_KEY);
    }
  });
});
