import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { createValidationPipe } from './../src/app.setup';
import { ALERT_STORE, AlertStore } from './../src/storage/alert-store';
import {
  DAEMON_ID_PATTERN,
  MAX_INTERVAL_MS,
  MIN_INTERVAL_MS,
  ServerReportDto,
} from './../src/reports/dto/server-report.dto';
import { ISO_UTC_PATTERN } from './../src/reports/validation/is-strict-iso-utc-date';
import { createTestApp } from './support/create-test-app';
import { isoPlus, reportBody } from './support/report-fixtures';
import {
  AUTH_HEADER,
  TEST_API_KEY,
  TEST_DASHBOARD_KEY,
  testConfig,
} from './support/test-config';

type Schema = Record<string, any>;

describe('Documentación OpenAPI (e2e)', () => {
  let app: INestApplication<App>;
  let doc: Record<string, any>;

  beforeAll(async () => {
    app = await createTestApp();
    const response = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200)
      .expect('Content-Type', /application\/json/);
    doc = response.body;
  });

  afterAll(async () => {
    await app.close();
  });

  // Resuelve un $ref local (#/components/schemas/X) y falla si no existe.
  // Swagger envuelve en allOf: [{ $ref }] las referencias que llevan descripción propia.
  function resolve(schema: Schema): Schema {
    if (Array.isArray(schema.allOf) && schema.allOf.length === 1) {
      return resolve(schema.allOf[0]);
    }
    if (typeof schema.$ref !== 'string') {
      return schema;
    }
    const name = schema.$ref.replace('#/components/schemas/', '');
    const target = doc.components?.schemas?.[name];
    if (target === undefined) {
      throw new Error(`$ref sin destino: ${schema.$ref}`);
    }
    return target;
  }

  function schemaOf(name: string): Schema {
    return resolve({ $ref: `#/components/schemas/${name}` });
  }

  // Recorre todo el documento y devuelve cada $ref encontrado.
  function collectRefs(node: unknown, refs: string[] = []): string[] {
    if (Array.isArray(node)) {
      node.forEach((item) => collectRefs(item, refs));
    } else if (node !== null && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string') {
          refs.push(value);
        } else {
          collectRefs(value, refs);
        }
      }
    }
    return refs;
  }

  // Claves de un objeto real comparadas con las propiedades del esquema, recursivamente.
  function expectMatchesSchema(
    value: unknown,
    schema: Schema,
    path = '$',
  ): void {
    const resolved = resolve(schema);
    if (resolved.type === 'array') {
      expect(Array.isArray(value)).toBe(true);
      (value as unknown[]).forEach((item, i) =>
        expectMatchesSchema(item, resolved.items, `${path}[${i}]`),
      );
      return;
    }
    if (resolved.properties !== undefined) {
      const actual = Object.keys(value as object).sort();
      const documented = Object.keys(resolved.properties).sort();
      expect({ path, keys: actual }).toEqual({ path, keys: documented });
      for (const key of resolved.required ?? []) {
        expect({ path, key, present: key in (value as object) }).toEqual({
          path,
          key,
          present: true,
        });
      }
      for (const [key, child] of Object.entries(resolved.properties)) {
        expectMatchesSchema(
          (value as any)[key],
          child as Schema,
          `${path}.${key}`,
        );
      }
    }
  }

  it('1. Swagger UI está disponible en /api/docs', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/docs')
      .expect(200)
      .expect('Content-Type', /text\/html/);
    expect(response.text).toContain('swagger-ui');
  });

  it('2. el documento OpenAPI es JSON con versión 3 y metadatos', () => {
    expect(doc.openapi).toMatch(/^3\.\d+\.\d+$/);
    expect(doc.info).toMatchObject({ title: 'FollowUP API', version: '1' });
  });

  it('documenta solo los endpoints implementados, con su ruta real', () => {
    const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.keys(item as object).map(
        (method) => `${method.toUpperCase()} ${path}`,
      ),
    );
    // EA3-A2: de tres a cinco endpoints de negocio (histórico y estadísticas por dispositivo).
    // EA3-A4: seis, con la completitud del monitoreo. EA3-A5: siete, con la salud operativa.
    expect(operations.sort()).toEqual([
      'GET /api/v1/alerts',
      'GET /api/v1/health',
      'GET /api/v1/servers',
      'GET /api/v1/servers/{daemonId}/completeness',
      'GET /api/v1/servers/{daemonId}/reports',
      'GET /api/v1/servers/{daemonId}/statistics',
      'POST /api/v1/reports',
    ]);
  });

  it('es estructuralmente válido: todos los $ref apuntan a esquemas existentes', () => {
    const refs = collectRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\/\w+$/);
      expect(() => resolve({ $ref: ref })).not.toThrow();
    }
    for (const [name, schema] of Object.entries(doc.components.schemas)) {
      const props = Object.keys((schema as Schema).properties ?? {});
      for (const required of (schema as Schema).required ?? []) {
        expect({ name, required, declared: props.includes(required) }).toEqual({
          name,
          required,
          declared: true,
        });
      }
    }
  });

  describe('3. POST /api/v1/reports', () => {
    let operation: Record<string, any>;

    beforeAll(() => {
      operation = doc.paths['/api/v1/reports'].post;
    });

    it('exige la clave Bearer y declara el esquema de seguridad', () => {
      expect(operation.security).toEqual([{ 'daemon-api-key': [] }]);
      expect(doc.components.securitySchemes['daemon-api-key']).toMatchObject({
        type: 'http',
        scheme: 'bearer',
      });
    });

    it('documenta exactamente los códigos HTTP implementados', () => {
      expect(Object.keys(operation.responses).sort()).toEqual([
        '200',
        '201',
        '400',
        '401',
        '409',
        '413',
        '422',
        '500',
        '503',
      ]);
    });

    it('EA3-A1: documenta el 400 por JSON malformado (string[]) y el límite explícito del 413', () => {
      const bad = operation.responses['400'];
      expect(bad.description).toContain(
        'El cuerpo de la solicitud no contiene un JSON válido.',
      );
      expect(bad.content['application/json'].schema.$ref).toBe(
        '#/components/schemas/ErrorResponseDto',
      );
      expect(operation.responses['413'].description).toContain('102 400 bytes');
    });

    it('el esquema del cuerpo refleja las reglas de los DTO', () => {
      const body = resolve(
        operation.requestBody.content['application/json'].schema,
      );
      expect(body.required.sort()).toEqual([
        'daemonId',
        'intervalMs',
        'resources',
        'schemaVersion',
        'sentAt',
      ]);
      expect(body.properties.schemaVersion.enum).toEqual([1]);
      expect(body.properties.daemonId.pattern).toBe(DAEMON_ID_PATTERN.source);
      expect(body.properties.intervalMs).toMatchObject({
        type: 'integer',
        minimum: MIN_INTERVAL_MS,
        maximum: MAX_INTERVAL_MS,
      });
      expect(body.properties.sentAt.pattern).toBe(ISO_UTC_PATTERN.source);

      const metrics = resolve(body.properties.resources);
      expect(metrics.required.sort()).toEqual([
        'cpuUsagePercent',
        'diskUsagePercent',
        'memoryUsagePercent',
        'timestamp',
      ]);
      for (const field of [
        'cpuUsagePercent',
        'memoryUsagePercent',
        'diskUsagePercent',
      ]) {
        expect(metrics.properties[field]).toMatchObject({
          type: 'number',
          minimum: 0,
          maximum: 100,
        });
      }
      expect(metrics.properties.timestamp.pattern).toBe(ISO_UTC_PATTERN.source);
    });

    it('el ejemplo documentado del cuerpo es aceptado por la validación real', async () => {
      const example =
        operation.requestBody.content['application/json'].examples.reporte
          .value;
      await expect(
        createValidationPipe().transform(example, {
          type: 'body',
          metatype: ServerReportDto,
        }),
      ).resolves.toBeInstanceOf(ServerReportDto);
    });

    it('la respuesta real 201 coincide con el esquema documentado', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody({ daemonId: 'openapi-check' }))
        .expect(201);
      expectMatchesSchema(
        response.body,
        operation.responses['201'].content['application/json'].schema,
      );
    });

    it('la respuesta real 401 coincide con el esquema de error documentado', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/reports')
        .send(reportBody())
        .expect(401);
      expectMatchesSchema(
        response.body,
        operation.responses['401'].content['application/json'].schema,
      );
    });
  });

  describe('3. GET /api/v1/servers', () => {
    it('no exige autenticación y documenta 200, 500 y 503', () => {
      const operation = doc.paths['/api/v1/servers'].get;
      expect(operation.security).toBeUndefined();
      expect(Object.keys(operation.responses).sort()).toEqual([
        '200',
        '500',
        '503',
      ]);
    });

    it('la respuesta real coincide con el esquema documentado, campo por campo', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody({ daemonId: 'openapi-servers' }))
        .expect((r) => expect([200, 201]).toContain(r.status));

      const response = await request(app.getHttpServer())
        .get('/api/v1/servers')
        .expect(200);
      expect(response.body.servers.length).toBeGreaterThan(0);

      const schema =
        doc.paths['/api/v1/servers'].get.responses['200'].content[
          'application/json'
        ].schema;
      expectMatchesSchema(response.body, schema);
      expect(schemaOf('ServerViewDto').properties.status.enum).toEqual([
        'online',
        'offline',
      ]);
    });
  });

  describe('3. GET /api/v1/alerts (B4)', () => {
    let operation: Record<string, any>;

    beforeAll(() => {
      operation = doc.paths['/api/v1/alerts'].get;
    });

    it('sin DASHBOARD_API_KEY es pública y documenta 200, 400, 500 y 503', () => {
      expect(operation.security).toBeUndefined();
      expect(Object.keys(operation.responses).sort()).toEqual([
        '200',
        '400',
        '500',
        '503',
      ]);
      expect(
        doc.components.securitySchemes['dashboard-api-key'],
      ).toBeUndefined();
      // La marca interna de lectura protegida no queda en el documento.
      expect(JSON.stringify(doc)).not.toContain('x-followup-read-access');
    });

    // EA3-A3 (DP-3, adaptación autorizada): a los 7 filtros se agrega el cursor `before`.
    it('documenta los 7 filtros, el solapamiento (activeFrom, activeTo) y el cursor before como parámetros de consulta opcionales, con las reglas del DTO', () => {
      const params = Object.fromEntries(
        (operation.parameters as Schema[]).map((p) => [p.name, p]),
      );
      // EA3-A4: más activeFrom y activeTo (solapamiento), también opcionales.
      expect(Object.keys(params).sort()).toEqual([
        'activeFrom',
        'activeTo',
        'before',
        'daemonId',
        'from',
        'kind',
        'limit',
        'severity',
        'status',
        'to',
      ]);
      expect(params.before.schema).toMatchObject({
        type: 'string',
        maxLength: 512,
      });
      for (const param of Object.values(params)) {
        expect(param).toMatchObject({ in: 'query', required: false });
      }
      expect(params.status.schema.enum).toEqual(['active', 'resolved']);
      expect(params.kind.schema.enum).toEqual([
        'cpu_high',
        'memory_high',
        'disk_high',
        'offline',
      ]);
      expect(params.severity.schema.enum).toEqual(['warning', 'critical']);
      expect(params.daemonId.schema.pattern).toBe(DAEMON_ID_PATTERN.source);
      expect(params.from.schema.pattern).toBe(ISO_UTC_PATTERN.source);
      expect(params.to.schema.pattern).toBe(ISO_UTC_PATTERN.source);
      expect(params.activeFrom.schema.pattern).toBe(ISO_UTC_PATTERN.source);
      expect(params.activeTo.schema.pattern).toBe(ISO_UTC_PATTERN.source);
      expect(params.limit.schema).toMatchObject({
        type: 'integer',
        minimum: 1,
        maximum: 500,
        default: 100,
      });
    });

    it('EA3-A3: la respuesta declara nextCursor (texto o null) y una respuesta real con cursor coincide con el esquema', async () => {
      const list = schemaOf('AlertListDto');
      expect(Object.keys(list.properties).sort()).toEqual([
        'alerts',
        'generatedAt',
        'nextCursor',
      ]);
      expect(list.properties.nextCursor).toMatchObject({
        type: 'string',
        nullable: true,
      });
      // Dos reportes con CPU, RAM y disco altos durante 5 muestras abren 3 alertas: con limit=1
      // la respuesta trae un cursor real.
      for (let i = 0; i < 5; i += 1) {
        const ts = isoPlus('2026-10-31T20:42:00.000Z', i);
        await request(app.getHttpServer())
          .post('/api/v1/reports')
          .set('Authorization', AUTH_HEADER)
          .send(
            reportBody({
              daemonId: 'openapi-cursor',
              sentAt: ts,
              resources: {
                cpuUsagePercent: 99,
                memoryUsagePercent: 99,
                diskUsagePercent: 99,
                timestamp: ts,
              },
            }),
          )
          .expect((r) => expect([200, 201]).toContain(r.status));
      }
      const response = await request(app.getHttpServer())
        .get('/api/v1/alerts?daemonId=openapi-cursor&limit=1')
        .expect(200);
      expect(response.body.nextCursor).toEqual(expect.any(String));
      expectMatchesSchema(
        response.body,
        operation.responses['200'].content['application/json'].schema,
      );
    });

    it('el esquema de cada alerta declara los tipos del contrato', () => {
      const alert = schemaOf('AlertViewDto');
      expect(Object.keys(alert.properties).sort()).toEqual([
        'daemonId',
        'detectedAt',
        'id',
        'kind',
        'observedValue',
        'resolvedAt',
        'severity',
        'status',
        'threshold',
      ]);
      expect(alert.properties.id).toMatchObject({
        type: 'string',
        format: 'uuid',
      });
      expect(alert.properties.resolvedAt.nullable).toBe(true);
      expect(alert.properties.observedValue.nullable).toBe(true);
      expect(alert.properties.threshold.nullable).toBe(true);
      expect(alert.properties.status.enum).toEqual(['active', 'resolved']);
    });

    it('la respuesta real coincide con el esquema documentado, campo por campo', async () => {
      const store = app.get<AlertStore>(ALERT_STORE);
      await store.openAlert({
        id: randomUUID(),
        daemonId: 'openapi-alerts',
        kind: 'cpu_high',
        severity: 'warning',
        detectedAt: '2026-10-31T20:42:00.000Z',
        observedValue: 95,
        threshold: 85,
      });
      const response = await request(app.getHttpServer())
        .get('/api/v1/alerts')
        .expect(200);
      expect(response.body.alerts.length).toBeGreaterThan(0);
      expectMatchesSchema(
        response.body,
        operation.responses['200'].content['application/json'].schema,
      );
    });

    it('la respuesta real 400 coincide con el esquema de error documentado', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/alerts?status=abierta')
        .expect(400);
      expectMatchesSchema(
        response.body,
        operation.responses['400'].content['application/json'].schema,
      );
    });
  });

  describe('EA3-A2: GET /servers/{daemonId}/reports y /statistics', () => {
    const REPORTS = '/api/v1/servers/{daemonId}/reports';
    const STATISTICS = '/api/v1/servers/{daemonId}/statistics';
    const params = (path: string) =>
      (doc.paths[path].get.parameters as Schema[])
        .map((p) => `${p.in}:${p.name}${p.required ? '*' : ''}`)
        .sort();

    it('documentan sus parámetros de ruta y de consulta', () => {
      expect(params(REPORTS)).toEqual([
        'path:daemonId*',
        'query:before',
        'query:from',
        'query:limit',
        'query:to',
      ]);
      expect(params(STATISTICS)).toEqual([
        'path:daemonId*',
        'query:bucket',
        'query:from',
        'query:to',
      ]);
      const byName = (path: string, name: string) =>
        (doc.paths[path].get.parameters as Schema[]).find(
          (p) => p.name === name,
        )?.schema as Schema;
      expect(byName(REPORTS, 'limit')).toMatchObject({
        minimum: 1,
        maximum: 2880,
        default: 100,
      });
      expect(byName(STATISTICS, 'bucket').enum).toEqual([
        '1m',
        '5m',
        '15m',
        '1h',
        '6h',
        '1d',
      ]);
      expect(byName(REPORTS, 'daemonId').pattern).toBe(
        DAEMON_ID_PATTERN.source,
      );
    });

    it('sin DASHBOARD_API_KEY son públicas y documentan 200, 400, 404, 500 y 503', () => {
      for (const path of [REPORTS, STATISTICS]) {
        const operation = doc.paths[path].get;
        expect(operation.security).toBeUndefined();
        expect(Object.keys(operation.responses).sort()).toEqual([
          '200',
          '400',
          '404',
          '500',
          '503',
        ]);
      }
    });

    it('las respuestas reales coinciden con los esquemas documentados, campo por campo', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody({ daemonId: 'openapi-historial' }))
        .expect((r) => expect([200, 201]).toContain(r.status));
      const range = 'from=2026-10-31T20:00:00Z&to=2026-10-31T21:00:00Z';

      const history = await request(app.getHttpServer())
        .get(`/api/v1/servers/openapi-historial/reports?${range}`)
        .expect(200);
      expect(history.body.reports).toHaveLength(1);
      expectMatchesSchema(
        history.body,
        doc.paths[REPORTS].get.responses['200'].content['application/json']
          .schema,
      );

      const stats = await request(app.getHttpServer())
        .get(`/api/v1/servers/openapi-historial/statistics?${range}&bucket=15m`)
        .expect(200);
      expect(stats.body.buckets).toHaveLength(4);
      expectMatchesSchema(
        stats.body,
        doc.paths[STATISTICS].get.responses['200'].content['application/json']
          .schema,
      );
    });
  });

  describe('EA3-A4: GET /servers/{daemonId}/completeness', () => {
    const COMPLETENESS = '/api/v1/servers/{daemonId}/completeness';

    it('documenta solo daemonId (ruta) y from/to (consulta, opcionales, ISO UTC)', () => {
      const parameters = doc.paths[COMPLETENESS].get.parameters as Schema[];
      expect(
        parameters
          .map((p) => `${p.in}:${p.name}${p.required ? '*' : ''}`)
          .sort(),
      ).toEqual(['path:daemonId*', 'query:from', 'query:to']);
      for (const name of ['from', 'to']) {
        expect(parameters.find((p) => p.name === name)?.schema.pattern).toBe(
          ISO_UTC_PATTERN.source,
        );
      }
    });

    it('sin DASHBOARD_API_KEY es pública y documenta 200, 400, 404, 500 y 503', () => {
      const operation = doc.paths[COMPLETENESS].get;
      expect(operation.security).toBeUndefined();
      expect(Object.keys(operation.responses).sort()).toEqual([
        '200',
        '400',
        '404',
        '500',
        '503',
      ]);
    });

    it('declara los campos del resultado, los estados y las limitaciones', () => {
      const schema = schemaOf('CompletenessDto');
      expect(Object.keys(schema.properties).sort()).toEqual(
        [
          'daemonId',
          'from',
          'to',
          'evaluated',
          'evaluation',
          'availableSamples',
          'expectedSamples',
          'coveredSamples',
          'additionalSamples',
          'missingSamples',
          'completenessPct',
          'declaredIntervalsMs',
          'estimated',
          'limitations',
          'gaps',
          'gapCount',
          'gapsTruncated',
          'availability',
        ].sort(),
      );
      expect(schema.properties.evaluation.enum).toEqual([
        'full',
        'partial',
        'indeterminate',
      ]);
      expect(schema.properties.completenessPct).toMatchObject({
        nullable: true,
        minimum: 0,
        maximum: 100,
      });
      for (const key of [
        'expectedSamples',
        'coveredSamples',
        'additionalSamples',
        'missingSamples',
      ]) {
        expect(schema.properties[key]).toMatchObject({ nullable: true });
      }
      expect(schema.properties.limitations.items.enum).toEqual([
        'history-starts-within-range',
        'no-history-for-range',
        'range-extends-into-future',
        'interval-changed',
        'no-expected-samples',
        'history-since-process-start',
      ]);
      expect(
        Object.keys(schemaOf('CompletenessGapDto').properties).sort(),
      ).toEqual([
        'durationMs',
        'endedByReport',
        'from',
        'intervalChanged',
        'intervalMs',
        'missingSamples',
        'to',
      ]);
    });

    it('la respuesta real coincide con el esquema documentado, campo por campo', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reports')
        .set('Authorization', AUTH_HEADER)
        .send(reportBody({ daemonId: 'openapi-completitud' }))
        .expect((r) => expect([200, 201]).toContain(r.status));
      const { body } = await request(app.getHttpServer())
        .get(
          '/api/v1/servers/openapi-completitud/completeness?from=2026-10-31T20:00:00Z&to=2026-10-31T21:00:00Z',
        )
        .expect(200);
      expect(body.evaluated).not.toBeNull();
      expect(body.availableSamples).toBe(1);
      expectMatchesSchema(
        body,
        doc.paths[COMPLETENESS].get.responses['200'].content['application/json']
          .schema,
      );
    });
  });

  describe('EA3-A5: GET /health', () => {
    const HEALTH = '/api/v1/health';

    it('es pública, sin parámetros, y documenta 200, 500 y 503', () => {
      const operation = doc.paths[HEALTH].get;
      expect(operation.security).toBeUndefined();
      expect(operation.parameters ?? []).toEqual([]);
      expect(Object.keys(operation.responses).sort()).toEqual([
        '200',
        '500',
        '503',
      ]);
    });

    it('la respuesta real coincide con el esquema documentado (solo status)', async () => {
      const { body } = await request(app.getHttpServer())
        .get(HEALTH)
        .expect(200);
      expect(Object.keys(schemaOf('HealthDto').properties)).toEqual(['status']);
      expectMatchesSchema(
        body,
        doc.paths[HEALTH].get.responses['200'].content['application/json']
          .schema,
      );
    });
  });

  describe('con DASHBOARD_API_KEY configurada (B4)', () => {
    let secured: INestApplication<App>;
    let securedDoc: Record<string, any>;

    beforeAll(async () => {
      secured = await createTestApp(
        testConfig({ DASHBOARD_API_KEY: TEST_DASHBOARD_KEY }),
      );
      securedDoc = (
        await request(secured.getHttpServer()).get('/api/docs-json').expect(200)
      ).body;
    });

    afterAll(async () => {
      await secured.close();
    });

    it('declara el esquema Bearer de lectura y lo exige en GET /servers y GET /alerts', () => {
      expect(
        securedDoc.components.securitySchemes['dashboard-api-key'],
      ).toMatchObject({
        type: 'http',
        scheme: 'bearer',
      });
      for (const path of [
        '/api/v1/servers',
        '/api/v1/alerts',
        '/api/v1/servers/{daemonId}/reports',
        '/api/v1/servers/{daemonId}/statistics',
      ]) {
        const operation = securedDoc.paths[path].get;
        expect(operation.security).toEqual([{ 'dashboard-api-key': [] }]);
        expect(operation.responses['401']).toBeDefined();
      }
    });

    it('EA3-A5: GET /health sigue siendo pública con la clave de lectura configurada', () => {
      const operation = securedDoc.paths['/api/v1/health'].get;
      expect(operation.security).toBeUndefined();
      expect(operation.responses['401']).toBeUndefined();
    });

    it('EA3-A4: exige la clave de lectura en GET /servers/{daemonId}/completeness', () => {
      const operation =
        securedDoc.paths['/api/v1/servers/{daemonId}/completeness'].get;
      expect(operation.security).toEqual([{ 'dashboard-api-key': [] }]);
      expect(operation.responses['401']).toBeDefined();
    });

    it('POST /reports conserva exactamente su seguridad y sus códigos', () => {
      const operation = securedDoc.paths['/api/v1/reports'].post;
      expect(operation).toEqual(doc.paths['/api/v1/reports'].post);
    });

    it('fuera de la seguridad y del 401, GET /servers no cambia respecto del documento público', () => {
      const { security, responses, ...rest } =
        securedDoc.paths['/api/v1/servers'].get;
      const { responses: publicResponses, ...publicRest } =
        doc.paths['/api/v1/servers'].get;
      expect(security).toBeDefined();
      expect(rest).toEqual(publicRest);
      const { '401': unauthorized, ...others } = responses;
      expect(unauthorized).toBeDefined();
      expect(others).toEqual(publicResponses);
    });

    it('nunca incluye el valor de ninguna clave', () => {
      const text = JSON.stringify(securedDoc);
      expect(text).not.toContain(TEST_DASHBOARD_KEY);
      expect(text).not.toContain(TEST_API_KEY);
      expect(text).not.toContain('x-followup-read-access');
    });

    it('la respuesta real 401 coincide con el esquema documentado', async () => {
      const response = await request(secured.getHttpServer())
        .get('/api/v1/alerts')
        .expect(401);
      expectMatchesSchema(
        response.body,
        securedDoc.paths['/api/v1/alerts'].get.responses['401'].content[
          'application/json'
        ].schema,
      );
    });
  });
});
