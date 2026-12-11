import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { BODY_NOT_OBJECT_MESSAGE } from '../src/common/api-validation.pipe';
import {
  INVALID_JSON_MESSAGE,
  JSON_BODY_LIMIT_BYTES,
} from '../src/common/json-body';
import { createTestApp } from './support/create-test-app';
import { reportBody } from './support/report-fixtures';
import { AUTH_HEADER } from './support/test-config';

const URL = '/api/v1/reports';

/** Reporte válido completado con espacios (JSON válido) hasta exactamente `bytes` bytes. */
function paddedReport(bytes: number): string {
  const json = JSON.stringify(reportBody());
  expect(bytes).toBeGreaterThan(json.length);
  const raw = json + ' '.repeat(bytes - json.length);
  expect(Buffer.byteLength(raw)).toBe(bytes);
  return raw;
}

describe('Cuerpo JSON: límite explícito y JSON malformado (EA3-A1, H-03 y H-04) (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  const postRaw = (raw: string, auth = true) => {
    const req = request(app.getHttpServer())
      .post(URL)
      .set('Content-Type', 'application/json');
    return (auth ? req.set('Authorization', AUTH_HEADER) : req).send(raw);
  };

  const servers = async () =>
    (await request(app.getHttpServer()).get('/api/v1/servers').expect(200)).body
      .servers as unknown[];

  it('hay un solo analizador JSON registrado (el de la API, no además el predeterminado de Nest)', () => {
    const router = (
      app.getHttpAdapter().getInstance() as {
        router: { stack: { handle: { name: string } }[] };
      }
    ).router;
    const names = router.stack.map((layer) => layer.handle.name);
    expect(names.filter((name) => name === 'jsonParser')).toHaveLength(1);
    expect(names.filter((name) => name === 'urlencodedParser')).toHaveLength(1);
    // El traductor de errores va inmediatamente después del analizador JSON.
    expect(names[names.indexOf('jsonParser') + 1]).toBe(
      'translateJsonParseError',
    );
  });

  describe('límite de 100 KB', () => {
    it('un reporte válido de exactamente 102 400 bytes se acepta (201)', async () => {
      await postRaw(paddedReport(JSON_BODY_LIMIT_BYTES)).expect(201);
      expect(await servers()).toHaveLength(1);
    });

    it('el mismo reporte válido con 1 byte más se rechaza por tamaño (413), sin guardar nada', async () => {
      const response = await postRaw(
        paddedReport(JSON_BODY_LIMIT_BYTES + 1),
      ).expect(413);

      // Forma del 413 sin cambios (SimpleErrorResponseDto): no es un error de validación.
      expect(response.body).toEqual({
        statusCode: 413,
        message: 'request entity too large',
      });
      expect(await servers()).toEqual([]);
    });

    it('el límite se aplica antes que la clave: sin Authorization también es 413', async () => {
      await postRaw(paddedReport(JSON_BODY_LIMIT_BYTES + 1), false).expect(413);
    });
  });

  describe('JSON malformado', () => {
    const MALFORMED = '{"schemaVersion": 1, "daemonId": "dato-del-cuerpo",';

    it('400 con message: string[] en español, sin el texto del analizador ni el cuerpo', async () => {
      const response = await postRaw(MALFORMED).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: [INVALID_JSON_MESSAGE],
      });
      const text = JSON.stringify(response.body);
      expect(text).not.toContain('dato-del-cuerpo');
      expect(text).not.toMatch(/position|Expected|Unexpected|JSON at/);
      expect(await servers()).toEqual([]);
    });

    it('el análisis del JSON ocurre antes que la clave: sin Authorization también es 400 (como antes de EA3-A1)', async () => {
      await postRaw(MALFORMED, false)
        .expect(400)
        .expect(({ body }) =>
          expect(body.message).toEqual([INVALID_JSON_MESSAGE]),
        );
    });

    it('JSON malformado dentro del límite pero grande: sigue siendo 400, no 413', async () => {
      const raw = MALFORMED + ' '.repeat(50 * 1024);
      await postRaw(raw)
        .expect(400)
        .expect(({ body }) =>
          expect(body.message).toEqual([INVALID_JSON_MESSAGE]),
        );
    });

    it.each(['"texto"', '123', 'true', 'null'])(
      'JSON válido que no es un objeto (%s): el mensaje habitual de la validación',
      async (raw) => {
        await postRaw(raw)
          .expect(400)
          .expect(({ body }) =>
            expect(body).toEqual({
              statusCode: 400,
              error: 'Bad Request',
              message: [BODY_NOT_OBJECT_MESSAGE],
            }),
          );
      },
    );

    it('las demás respuestas no cambian: validación (400), clave (401) y reporte válido (201)', async () => {
      await postRaw(JSON.stringify({ ...reportBody(), extra: 1 }))
        .expect(400)
        .expect(({ body }) =>
          expect(body.message).toEqual(['extra no es una propiedad permitida']),
        );
      await postRaw(JSON.stringify(reportBody()), false).expect(401);
      await postRaw(JSON.stringify(reportBody())).expect(201);
      // Reenvío idéntico: duplicado, como antes.
      await postRaw(JSON.stringify(reportBody())).expect(200);
    });
  });
});
