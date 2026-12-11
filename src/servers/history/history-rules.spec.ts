import {
  availabilityOf,
  bucketWindows,
  countBuckets,
  CURSOR_MISMATCH_MESSAGE,
  decodeCursor,
  encodeCursor,
  HistoryQueryError,
  INVALID_CURSOR_MESSAGE,
  MAX_STATISTICS_BUCKETS,
  RANGE_ORDER_MESSAGE,
  resolvePageRange,
  resolveRange,
  roundTo2,
  STATISTICS_BUCKETS,
} from './history-rules';

const NOW = new Date('2026-11-26T13:00:00.000Z');
const DEVICE = 'followup-local-01-pc-01';
const RANGE = {
  from: '2026-11-26T12:00:00.000Z',
  to: '2026-11-26T13:00:00.000Z',
};

const errorOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HistoryQueryError);
    return (error as Error).message;
  }
  throw new Error('no lanzó');
};

describe('resolveRange: rango semiabierto [from, to) con valores predeterminados', () => {
  it('sin from ni to: las últimas 24 h hasta now', () => {
    expect(resolveRange(undefined, undefined, NOW)).toEqual({
      from: '2026-11-25T13:00:00.000Z',
      to: '2026-11-26T13:00:00.000Z',
    });
  });

  it('solo from: hasta now; solo to: 24 h antes de to', () => {
    expect(resolveRange('2026-11-26T12:30:00Z', undefined, NOW)).toEqual({
      from: '2026-11-26T12:30:00.000Z',
      to: NOW.toISOString(),
    });
    expect(resolveRange(undefined, '2026-11-20T00:00:00Z', NOW)).toEqual({
      from: '2026-11-19T00:00:00.000Z',
      to: '2026-11-20T00:00:00.000Z',
    });
  });

  it('normaliza a 3 decimales', () => {
    expect(
      resolveRange('2026-11-26T12:00:00.5Z', '2026-11-26T12:00:01Z', NOW),
    ).toEqual({
      from: '2026-11-26T12:00:00.500Z',
      to: '2026-11-26T12:00:01.000Z',
    });
  });

  it.each([
    ['invertido', '2026-11-26T12:00:01Z', '2026-11-26T12:00:00Z'],
    ['vacío (from = to)', '2026-11-26T12:00:00Z', '2026-11-26T12:00:00.000Z'],
  ])('rechaza un rango %s', (_label, from, to) => {
    expect(errorOf(() => resolveRange(from, to, NOW))).toBe(
      RANGE_ORDER_MESSAGE,
    );
  });

  it('rechaza un from futuro sin to (el rango hasta now quedaría vacío)', () => {
    expect(
      errorOf(() => resolveRange('2026-11-26T14:00:00Z', undefined, NOW)),
    ).toBe(RANGE_ORDER_MESSAGE);
  });
});

describe('cursor del histórico', () => {
  const BEFORE = '2026-11-26T12:30:00.000Z';

  it('ida y vuelta: conserva dispositivo, rango y la muestra exclusiva; es base64url sin datos sensibles', () => {
    const cursor = encodeCursor(DEVICE, RANGE, BEFORE);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toEqual({
      daemonId: DEVICE,
      range: RANGE,
      before: BEFORE,
    });
  });

  const tampered = (payload: unknown) =>
    Buffer.from(JSON.stringify(payload)).toString('base64url');
  const valid = { v: 1, d: DEVICE, f: RANGE.from, t: RANGE.to, b: BEFORE };

  it.each([
    ['texto que no es base64url', 'no es un cursor!'],
    ['base64url que no es JSON', Buffer.from('hola').toString('base64url')],
    ['JSON que no es un objeto', tampered([1, 2])],
    ['otra versión', tampered({ ...valid, v: 2 })],
    ['campo adicional', tampered({ ...valid, x: 1 })],
    [
      'campo faltante',
      tampered({ v: 1, d: DEVICE, f: RANGE.from, t: RANGE.to }),
    ],
    ['daemonId inválido', tampered({ ...valid, d: 'con espacio' })],
    [
      'fecha sin milisegundos',
      tampered({ ...valid, b: '2026-11-26T12:30:00Z' }),
    ],
    ['fecha imposible', tampered({ ...valid, b: '2026-02-30T12:30:00.000Z' })],
    ['before fuera del rango (≥ to)', tampered({ ...valid, b: RANGE.to })],
    [
      'before anterior a from',
      tampered({ ...valid, b: '2026-11-26T11:00:00.000Z' }),
    ],
    ['rango invertido', tampered({ ...valid, f: RANGE.to, t: RANGE.from })],
    ['demasiado largo', 'A'.repeat(600)],
  ])('rechaza un cursor inválido: %s', (_label, cursor) => {
    expect(errorOf(() => decodeCursor(cursor))).toBe(INVALID_CURSOR_MESSAGE);
  });

  it('con cursor, el rango es el de la primera consulta aunque now avance (la ventana no se desplaza)', () => {
    const cursor = encodeCursor(DEVICE, RANGE, BEFORE);
    const later = new Date('2026-11-27T00:00:00.000Z');
    expect(resolvePageRange(DEVICE, { before: cursor }, later)).toEqual({
      range: RANGE,
      before: BEFORE,
    });
  });

  it('acepta from y to explícitos iguales a los del cursor, también escritos sin milisegundos', () => {
    const cursor = encodeCursor(DEVICE, RANGE, BEFORE);
    expect(
      resolvePageRange(
        DEVICE,
        { before: cursor, from: '2026-11-26T12:00:00Z', to: RANGE.to },
        NOW,
      ).range,
    ).toEqual(RANGE);
  });

  it.each([
    ['otro dispositivo', 'followup-local-01-cam-01', {}],
    ['otro from', DEVICE, { from: '2026-11-26T12:00:01Z' }],
    ['otro to', DEVICE, { to: '2026-11-26T12:59:00Z' }],
  ])('rechaza el cursor usado con %s', (_label, device, extra) => {
    const cursor = encodeCursor(DEVICE, RANGE, BEFORE);
    expect(
      errorOf(() =>
        resolvePageRange(device, { before: cursor, ...extra }, NOW),
      ),
    ).toBe(CURSOR_MISMATCH_MESSAGE);
  });
});

describe('intervalos de las estadísticas (UTC)', () => {
  const FIVE = STATISTICS_BUCKETS['5m'];

  it('1 h alineada con 5m: 12 intervalos completos', () => {
    expect(countBuckets(RANGE, FIVE)).toBe(12);
    const windows = bucketWindows(RANGE, FIVE);
    expect(windows).toHaveLength(12);
    expect(windows.every((w) => !w.partial)).toBe(true);
    expect(windows[0]).toEqual({
      start: RANGE.from,
      from: RANGE.from,
      to: '2026-11-26T12:05:00.000Z',
      partial: false,
    });
    expect(windows[11].to).toBe(RANGE.to);
  });

  it('12:02–12:13 con 5m: 3 intervalos, recortados y marcados como parciales en los extremos', () => {
    const range = {
      from: '2026-11-26T12:02:00.000Z',
      to: '2026-11-26T12:13:00.000Z',
    };
    expect(countBuckets(range, FIVE)).toBe(3);
    expect(bucketWindows(range, FIVE)).toEqual([
      {
        start: '2026-11-26T12:00:00.000Z',
        from: '2026-11-26T12:02:00.000Z',
        to: '2026-11-26T12:05:00.000Z',
        partial: true,
      },
      {
        start: '2026-11-26T12:05:00.000Z',
        from: '2026-11-26T12:05:00.000Z',
        to: '2026-11-26T12:10:00.000Z',
        partial: false,
      },
      {
        start: '2026-11-26T12:10:00.000Z',
        from: '2026-11-26T12:10:00.000Z',
        to: '2026-11-26T12:13:00.000Z',
        partial: true,
      },
    ]);
  });

  it('1d se alinea a la medianoche UTC, no a la hora local', () => {
    const range = {
      from: '2026-11-25T21:00:00.000Z',
      to: '2026-11-27T03:00:00.000Z',
    };
    expect(
      bucketWindows(range, STATISTICS_BUCKETS['1d']).map((w) => w.start),
    ).toEqual([
      '2026-11-25T00:00:00.000Z',
      '2026-11-26T00:00:00.000Z',
      '2026-11-27T00:00:00.000Z',
    ]);
  });

  it('cuenta los parciales de los extremos para el máximo de intervalos', () => {
    const minute = STATISTICS_BUCKETS['1m'];
    const exact = {
      from: '2026-11-26T00:00:00.000Z',
      to: new Date(
        Date.parse('2026-11-26T00:00:00.000Z') +
          MAX_STATISTICS_BUCKETS * minute,
      ).toISOString(),
    };
    expect(countBuckets(exact, minute)).toBe(MAX_STATISTICS_BUCKETS);
    expect(
      countBuckets({ ...exact, from: '2026-11-25T23:59:30.000Z' }, minute),
    ).toBe(MAX_STATISTICS_BUCKETS + 1);
  });
});

describe('roundTo2: mitad hacia arriba sobre la representación decimal', () => {
  it.each([
    [45.225, 45.23],
    [1.005, 1.01],
    [2.675, 2.68],
    [45.224, 45.22],
    [99.995, 100],
    [0, 0],
    [100, 100],
    [33.333333333333336, 33.33],
    [66.66666666666667, 66.67],
    [1e-7, 0],
    [0.0049, 0],
    [0.005, 0.01],
  ])('%p → %p', (value, expected) => {
    expect(roundTo2(value)).toBe(expected);
  });
});

describe('availabilityOf: sin garantías de completitud', () => {
  const bounds = {
    firstSeenAt: '2026-11-26T10:00:05.000Z',
    oldestMeasuredAt: '2026-11-26T12:30:00.000Z',
    newestMeasuredAt: '2026-11-26T12:59:30.000Z',
  };

  it.each([
    ['retained', '2026-11-26T12:30:00.000Z', '2026-11-26T13:00:00.000Z'],
    [
      'partially-retained',
      '2026-11-26T12:00:00.000Z',
      '2026-11-26T13:00:00.000Z',
    ],
    ['not-retained', '2026-11-26T11:00:00.000Z', '2026-11-26T12:30:00.000Z'],
  ])('%s', (expected, from, to) => {
    expect(availabilityOf(bounds, { from, to })).toEqual({
      firstSeenAt: bounds.firstSeenAt,
      oldestAvailableAt: bounds.oldestMeasuredAt,
      newestAvailableAt: bounds.newestMeasuredAt,
      rangeRetention: expected,
    });
  });

  it('sin ninguna muestra conservada: not-retained', () => {
    expect(
      availabilityOf(
        { ...bounds, oldestMeasuredAt: null, newestMeasuredAt: null },
        RANGE,
      ).rangeRetention,
    ).toBe('not-retained');
  });
});
