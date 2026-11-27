import { BadRequestException } from '@nestjs/common';
import { createValidationPipe } from '../../app.setup';
import { AlertQueryDto } from './alert-query.dto';

const pipe = createValidationPipe();

/** Valida los parámetros como lo hace la API con @Query(). */
function validate(query: Record<string, unknown>): Promise<AlertQueryDto> {
  return pipe.transform(query, {
    type: 'query',
    metatype: AlertQueryDto,
  }) as Promise<AlertQueryDto>;
}

async function messagesOf(query: Record<string, unknown>): Promise<string[]> {
  try {
    await validate(query);
  } catch (error) {
    if (error instanceof BadRequestException) {
      return (error.getResponse() as { message: string[] }).message;
    }
    throw error;
  }
  throw new Error('Se esperaba BadRequestException');
}

describe('AlertQueryDto (filtros de GET /api/v1/alerts)', () => {
  it('sin filtros es válido', async () => {
    const dto = await validate({});
    expect(dto).toBeInstanceOf(AlertQueryDto);
    expect(dto.limit).toBeUndefined();
  });

  it('acepta todos los filtros válidos a la vez y convierte limit a número', async () => {
    const dto = await validate({
      status: 'active',
      daemonId: 'followup-local-01-cam-03',
      kind: 'cpu_high',
      severity: 'warning',
      from: '2026-11-20T00:00:00Z',
      to: '2026-11-20T23:59:59.999Z',
      limit: '25',
    });
    expect(dto).toMatchObject({
      status: 'active',
      daemonId: 'followup-local-01-cam-03',
      kind: 'cpu_high',
      severity: 'warning',
      from: '2026-11-20T00:00:00Z',
      to: '2026-11-20T23:59:59.999Z',
      limit: 25,
    });
  });

  it.each([
    ['status', ['active', 'resolved']],
    ['kind', ['cpu_high', 'memory_high', 'disk_high', 'offline']],
    ['severity', ['warning', 'critical']],
  ])('acepta cada valor de %s', async (name, values) => {
    for (const value of values) {
      expect((await validate({ [name]: value }))[name as 'status']).toBe(value);
    }
  });

  it.each([
    ['status', 'abierta', 'status debe ser uno de: active, resolved'],
    ['status', 'ACTIVE', 'status debe ser uno de: active, resolved'],
    ['status', '', 'status debe ser uno de: active, resolved'],
    [
      'kind',
      'ram_high',
      'kind debe ser uno de: cpu_high, memory_high, disk_high, offline',
    ],
    ['severity', 'info', 'severity debe ser uno de: warning, critical'],
  ])('rechaza %s=%j', async (name, value, message) => {
    expect(await messagesOf({ [name]: value })).toEqual([message]);
  });

  describe('limit', () => {
    it.each([
      ['1', 1],
      ['500', 500],
      ['100', 100],
    ])('acepta %s', async (raw, value) => {
      expect((await validate({ limit: raw })).limit).toBe(value);
    });

    it.each(['0', '501', '-1', '2.5', '1e2', 'abc', ' 5', '', '9999999'])(
      'rechaza limit=%j',
      async (raw) => {
        expect(await messagesOf({ limit: raw })).toEqual([
          'limit debe ser un entero entre 1 y 500',
        ]);
      },
    );
  });

  describe('fechas', () => {
    it.each([
      '2026-11-20',
      '2026-11-20T10:00:00',
      '2026-11-20T10:00:00+00:00',
      '2026-02-30T00:00:00Z',
      'ayer',
    ])('rechaza from=%j', async (raw) => {
      const messages = await messagesOf({ from: raw });
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(
        /^from debe ser una fecha real en formato ISO 8601 UTC/,
      );
    });

    it('rechaza también un to inválido', async () => {
      expect((await messagesOf({ to: 'mañana' }))[0]).toMatch(/^to debe ser/);
    });
  });

  it.each([
    ['vacío', ''],
    ['con tilde', 'cámara-01'],
    ['de 65 caracteres', 'a'.repeat(65)],
  ])('rechaza un daemonId %s', async (_case, value) => {
    expect((await messagesOf({ daemonId: value }))[0]).toMatch(
      /^daemonId debe tener entre 1 y 64/,
    );
  });

  it('rechaza parámetros desconocidos, en español', async () => {
    expect(await messagesOf({ estado: 'active' })).toEqual([
      'estado no es una propiedad permitida',
    ]);
  });

  it('rechaza un parámetro repetido (llega como arreglo)', async () => {
    expect(await messagesOf({ status: ['active', 'resolved'] })).toEqual([
      'status debe ser uno de: active, resolved',
    ]);
    expect(await messagesOf({ limit: ['1', '2'] })).toEqual([
      'limit debe ser un entero entre 1 y 500',
    ]);
  });

  it('informa todos los problemas a la vez', async () => {
    const messages = await messagesOf({ status: 'x', limit: '0', extra: '1' });
    expect(messages).toHaveLength(3);
  });
});
