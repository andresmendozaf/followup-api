import { BadRequestException } from '@nestjs/common';
import { createValidationPipe } from '../../app.setup';
import { ServerReportDto } from './server-report.dto';
import { SystemMetricsDto } from './system-metrics.dto';

// Se valida con el mismo ValidationPipe que configureApp() registra en la aplicación.
const pipe = createValidationPipe();

function validateBody(body: unknown): Promise<unknown> {
  return pipe.transform(body, { type: 'body', metatype: ServerReportDto });
}

async function errorsOf(body: unknown): Promise<string[]> {
  try {
    await validateBody(body);
  } catch (error) {
    if (error instanceof BadRequestException) {
      return (error.getResponse() as { message: string[] }).message;
    }
    throw error;
  }
  throw new Error('Se esperaba BadRequestException');
}

function validReport(): Record<string, any> {
  return {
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
}

function withRoot(changes: Record<string, unknown>): Record<string, any> {
  return { ...validReport(), ...changes };
}

function withResources(changes: Record<string, unknown>): Record<string, any> {
  const report = validReport();
  return { ...report, resources: { ...report.resources, ...changes } };
}

function without(
  report: Record<string, any>,
  key: string,
): Record<string, any> {
  const copy = { ...report };
  delete copy[key];
  return copy;
}

describe('ServerReportDto (validación)', () => {
  describe('reporte válido', () => {
    it('devuelve instancias de los DTO con los mismos valores', async () => {
      const result = await validateBody(validReport());

      expect(result).toBeInstanceOf(ServerReportDto);
      expect((result as ServerReportDto).resources).toBeInstanceOf(
        SystemMetricsDto,
      );
      expect(result).toEqual(validReport());
    });

    it.each([
      ['intervalMs mínimo', withRoot({ intervalMs: 1000 })],
      ['intervalMs máximo', withRoot({ intervalMs: 86_400_000 })],
      ['daemonId de 1 carácter', withRoot({ daemonId: 'a' })],
      ['daemonId de 64 caracteres', withRoot({ daemonId: 'x'.repeat(64) })],
      ['daemonId con . _ -', withRoot({ daemonId: 'Tienda_07.srv-A' })],
      ['sentAt sin decimales', withRoot({ sentAt: '2026-10-31T20:42:25Z' })],
      [
        'porcentajes en 0',
        withResources({
          cpuUsagePercent: 0,
          memoryUsagePercent: 0,
          diskUsagePercent: 0,
        }),
      ],
      [
        'porcentajes en 100',
        withResources({
          cpuUsagePercent: 100,
          memoryUsagePercent: 100,
          diskUsagePercent: 100,
        }),
      ],
      [
        'porcentaje con varios decimales',
        withResources({ cpuUsagePercent: 33.333 }),
      ],
      [
        'timestamp en 29 de febrero bisiesto',
        withResources({ timestamp: '2028-02-29T10:00:00.000Z' }),
      ],
    ])('acepta %s', async (_case, body) => {
      await expect(validateBody(body)).resolves.toBeInstanceOf(ServerReportDto);
    });
  });

  describe('schemaVersion', () => {
    it.each([
      ['2', 2],
      ['0', 0],
      ['"1" (texto)', '1'],
      ['1.0 como texto', '1.0'],
      ['true', true],
      ['null', null],
    ])('rechaza %s', async (_case, schemaVersion) => {
      expect(await errorsOf(withRoot({ schemaVersion }))).toEqual([
        'schemaVersion debe ser 1',
      ]);
    });

    it('es obligatorio', async () => {
      expect(await errorsOf(without(validReport(), 'schemaVersion'))).toEqual([
        'schemaVersion debe ser 1',
      ]);
    });
  });

  describe('daemonId', () => {
    it.each([
      ['vacío', ''],
      ['de 65 caracteres', 'x'.repeat(65)],
      ['con espacios', 'tienda 07'],
      ['con tilde o ñ', 'peñalolén-01'],
      ['con barra', 'tienda/07'],
      ['con salto de línea', 'srv\n01'],
    ])('rechaza un daemonId %s', async (_case, daemonId) => {
      const errors = await errorsOf(withRoot({ daemonId }));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^daemonId debe tener entre 1 y 64 caracteres/);
    });

    it.each([
      ['número', 7],
      ['null', null],
    ])('rechaza un daemonId que no es texto (%s)', async (_case, daemonId) => {
      expect(await errorsOf(withRoot({ daemonId }))).toContain(
        'daemonId debe ser un texto',
      );
    });

    it('es obligatorio', async () => {
      expect(await errorsOf(without(validReport(), 'daemonId'))).toContain(
        'daemonId debe ser un texto',
      );
    });
  });

  describe('fechas (sentAt y resources.timestamp)', () => {
    const INVALID_DATES = [
      ['con desfase', '2026-10-31T20:42:25.012+00:00'],
      ['sin Z', '2026-10-31T20:42:25.012'],
      ['solo fecha', '2026-10-31'],
      ['imposible (30 de febrero)', '2026-02-30T10:00:00.000Z'],
      ['imposible (hora 25)', '2026-10-31T25:00:00.000Z'],
      ['epoch numérico', 1_793_400_000_000],
      ['null', null],
    ] as const;

    it.each(INVALID_DATES)('rechaza sentAt %s', async (_case, sentAt) => {
      expect(await errorsOf(withRoot({ sentAt }))).toEqual([
        'sentAt debe ser una fecha real en formato ISO 8601 UTC (AAAA-MM-DDTHH:mm:ss[.sss]Z)',
      ]);
    });

    it.each(INVALID_DATES)(
      'rechaza resources.timestamp %s',
      async (_case, timestamp) => {
        expect(await errorsOf(withResources({ timestamp }))).toEqual([
          'resources.timestamp debe ser una fecha real en formato ISO 8601 UTC (AAAA-MM-DDTHH:mm:ss[.sss]Z)',
        ]);
      },
    );

    it('sentAt es obligatorio', async () => {
      expect(await errorsOf(without(validReport(), 'sentAt'))).toHaveLength(1);
    });
  });

  describe('intervalMs', () => {
    const MESSAGE = 'intervalMs debe ser un entero entre 1000 y 86400000';

    it.each([
      ['debajo del mínimo', 999],
      ['sobre el máximo', 86_400_001],
      ['cero', 0],
      ['negativo', -30000],
      ['decimal', 1500.5],
    ])('rechaza un intervalo %s', async (_case, intervalMs) => {
      expect(await errorsOf(withRoot({ intervalMs }))).toContain(MESSAGE);
    });

    it.each([
      ['texto numérico (sin conversión implícita)', '30000'],
      ['booleano', true],
      ['null', null],
    ])(
      'rechaza %s con un único mensaje (sin repeticiones)',
      async (_case, intervalMs) => {
        expect(await errorsOf(withRoot({ intervalMs }))).toEqual([MESSAGE]);
      },
    );

    it('un porcentaje como texto informa tipo y rango una sola vez cada uno', async () => {
      const errors = await errorsOf(withResources({ cpuUsagePercent: '50' }));
      expect([...errors].sort()).toEqual([
        'resources.cpuUsagePercent debe estar entre 0 y 100',
        'resources.cpuUsagePercent debe ser un número',
      ]);
    });

    it('es obligatorio', async () => {
      expect(await errorsOf(without(validReport(), 'intervalMs'))).toContain(
        MESSAGE,
      );
    });
  });

  describe('resources (validación anidada)', () => {
    it.each(['cpuUsagePercent', 'memoryUsagePercent', 'diskUsagePercent'])(
      'valida el rango de resources.%s',
      async (field) => {
        const range = `resources.${field} debe estar entre 0 y 100`;
        expect(await errorsOf(withResources({ [field]: -0.1 }))).toEqual([
          range,
        ]);
        expect(await errorsOf(withResources({ [field]: 100.1 }))).toEqual([
          range,
        ]);
      },
    );

    it.each([
      ['texto numérico', '50'],
      ['null', null],
      ['booleano', false],
    ])('rechaza un porcentaje %s', async (_case, value) => {
      expect(
        await errorsOf(withResources({ cpuUsagePercent: value })),
      ).toContain('resources.cpuUsagePercent debe ser un número');
    });

    it('exige cada campo de resources', async () => {
      const report = validReport();
      report.resources = without(report.resources, 'memoryUsagePercent');
      expect(await errorsOf(report)).toContain(
        'resources.memoryUsagePercent debe ser un número',
      );
    });

    it.each([
      ['ausente', undefined],
      ['null', null],
      ['texto', 'cpu=25'],
      ['número', 25],
    ])('rechaza resources %s', async (_case, resources) => {
      const body =
        resources === undefined
          ? without(validReport(), 'resources')
          : withRoot({ resources });
      expect(await errorsOf(body)).toContain('resources debe ser un objeto');
    });

    it('rechaza resources como arreglo', async () => {
      const errors = await errorsOf(
        withRoot({ resources: [validReport().resources] }),
      );
      expect(errors).toContain('resources debe ser un objeto');
    });

    it('rechaza resources vacío informando cada campo', async () => {
      const errors = await errorsOf(withRoot({ resources: {} }));
      expect(errors).toEqual(
        expect.arrayContaining([
          'resources.cpuUsagePercent debe ser un número',
          'resources.memoryUsagePercent debe ser un número',
          'resources.diskUsagePercent debe ser un número',
          expect.stringMatching(/^resources\.timestamp debe ser una fecha/),
        ]),
      );
    });
  });

  describe('propiedades desconocidas', () => {
    it('rechaza una propiedad desconocida en la raíz', async () => {
      expect(await errorsOf(withRoot({ cliente: 'ACME' }))).toEqual([
        'cliente no es una propiedad permitida',
      ]);
    });

    it('rechaza una propiedad desconocida dentro de resources', async () => {
      expect(await errorsOf(withResources({ gpuUsagePercent: 10 }))).toEqual([
        'resources.gpuUsagePercent no es una propiedad permitida',
      ]);
    });
  });

  describe('cuerpo que no es un objeto', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['arreglo', [validReport()]],
      ['arreglo vacío', []],
      ['texto', 'reporte'],
      ['número', 1],
      ['booleano', true],
    ])('rechaza %s con un único mensaje', async (_case, body) => {
      expect(await errorsOf(body)).toEqual([
        'el cuerpo debe ser un objeto JSON',
      ]);
    });

    it('un objeto vacío informa cada campo obligatorio', async () => {
      const errors = await errorsOf({});
      expect(errors).toEqual(
        expect.arrayContaining([
          'schemaVersion debe ser 1',
          'daemonId debe ser un texto',
          'resources debe ser un objeto',
        ]),
      );
    });
  });

  it('informa todos los errores a la vez', async () => {
    const errors = await errorsOf({
      ...withResources({ diskUsagePercent: 101 }),
      schemaVersion: 2,
      daemonId: '',
      intervalMs: 10,
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'schemaVersion debe ser 1',
        expect.stringMatching(/^daemonId /),
        'intervalMs debe ser un entero entre 1000 y 86400000',
        'resources.diskUsagePercent debe estar entre 0 y 100',
      ]),
    );
  });
});
