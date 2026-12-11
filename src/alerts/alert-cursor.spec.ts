import {
  ALERT_CURSOR_MISMATCH_MESSAGE,
  AlertCursorError,
  decodeAlertCursor,
  encodeAlertCursor,
  INVALID_ALERT_CURSOR_MESSAGE,
  MAX_ALERT_CURSOR_LENGTH,
  normalizeAlertFilters,
  resolveAlertCursor,
  sameAlertFilters,
} from './alert-cursor';

const NONE = normalizeAlertFilters({});
const POSITION = {
  detectedAt: '2026-11-29T12:00:00.000Z',
  id: 'f3a9c1e2-4b5d-4c6e-8f70-a1b2c3d4e5f6',
};
const encoded = (payload: unknown) =>
  Buffer.from(JSON.stringify(payload)).toString('base64url');
const valid = {
  v: 1,
  q: {
    daemonId: null,
    from: null,
    kind: null,
    severity: null,
    status: null,
    to: null,
  },
  d: POSITION.detectedAt,
  i: POSITION.id,
};

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AlertCursorError);
    return (error as Error).message;
  }
  throw new Error('no lanzó');
}

describe('normalizeAlertFilters', () => {
  it('ausentes como null y fechas a 3 decimales (ISO UTC)', () => {
    expect(NONE).toEqual({
      status: null,
      daemonId: null,
      kind: null,
      severity: null,
      from: null,
      to: null,
      // EA3-A4: claves de solapamiento, null si no se usan.
      activeFrom: null,
      activeTo: null,
    });
    expect(
      normalizeAlertFilters({
        status: 'resolved',
        daemonId: 'pc-01',
        kind: 'cpu_high',
        severity: 'warning',
        from: '2026-11-29T00:00:00Z',
        to: '2026-11-29T23:59:59.5Z',
      }),
    ).toEqual({
      status: 'resolved',
      daemonId: 'pc-01',
      kind: 'cpu_high',
      severity: 'warning',
      from: '2026-11-29T00:00:00.000Z',
      to: '2026-11-29T23:59:59.500Z',
      activeFrom: null,
      activeTo: null,
    });
  });

  it('dos escrituras del mismo instante son la misma consulta', () => {
    expect(
      sameAlertFilters(
        normalizeAlertFilters({ from: '2026-11-29T00:00:00Z' }),
        normalizeAlertFilters({ from: '2026-11-29T00:00:00.000Z' }),
      ),
    ).toBe(true);
  });
});

describe('encodeAlertCursor / decodeAlertCursor', () => {
  it('ida y vuelta: conserva filtros y posición; base64url sin secretos', () => {
    const filters = normalizeAlertFilters({
      status: 'active',
      daemonId: 'pc-01',
    });
    const cursor = encodeAlertCursor(filters, POSITION);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeAlertCursor(cursor)).toEqual({ filters, position: POSITION });
    // Codificación, no cifrado: el contenido es legible.
    expect(
      JSON.parse(Buffer.from(cursor, 'base64url').toString()),
    ).toMatchObject({
      v: 1,
      d: POSITION.detectedAt,
      i: POSITION.id,
    });
  });

  it('es determinista: misma consulta y posición, mismo cursor', () => {
    const a = encodeAlertCursor(
      normalizeAlertFilters({ kind: 'offline' }),
      POSITION,
    );
    const b = encodeAlertCursor(
      normalizeAlertFilters({ kind: 'offline' }),
      POSITION,
    );
    expect(a).toBe(b);
  });

  it('con todos los filtros en su longitud máxima no supera 512 caracteres', () => {
    const cursor = encodeAlertCursor(
      normalizeAlertFilters({
        status: 'resolved',
        daemonId: 'x'.repeat(64),
        kind: 'memory_high',
        severity: 'critical',
        from: '2026-11-29T00:00:00.000Z',
        to: '2026-11-29T23:59:59.999Z',
      }),
      POSITION,
    );
    expect(cursor.length).toBeLessThanOrEqual(MAX_ALERT_CURSOR_LENGTH);
    expect(cursor.length).toBeLessThan(450);
  });

  it.each([
    ['vacío', ''],
    ['caracteres fuera de base64url', 'no es un cursor!'],
    ['demasiado largo', 'A'.repeat(MAX_ALERT_CURSOR_LENGTH + 1)],
    ['base64url que no es JSON', Buffer.from('hola').toString('base64url')],
    ['JSON que no es un objeto', encoded([1, 2])],
    ['null', encoded(null)],
    ['otra versión', encoded({ ...valid, v: 2 })],
    ['versión como texto', encoded({ ...valid, v: '1' })],
    ['campo inesperado', encoded({ ...valid, x: 1 })],
    ['campo faltante', encoded({ v: 1, q: valid.q, d: valid.d })],
    ['filtro inesperado', encoded({ ...valid, q: { ...valid.q, limit: 10 } })],
    ['filtro faltante', encoded({ ...valid, q: { status: null } })],
    [
      'status inválido',
      encoded({ ...valid, q: { ...valid.q, status: 'open' } }),
    ],
    ['kind inválido', encoded({ ...valid, q: { ...valid.q, kind: 'cpu' } })],
    [
      'severity inválida',
      encoded({ ...valid, q: { ...valid.q, severity: 'low' } }),
    ],
    [
      'daemonId inválido',
      encoded({ ...valid, q: { ...valid.q, daemonId: 'con espacio' } }),
    ],
    [
      'from sin milisegundos',
      encoded({ ...valid, q: { ...valid.q, from: '2026-11-29T00:00:00Z' } }),
    ],
    [
      'from posterior a to',
      encoded({
        ...valid,
        q: {
          ...valid.q,
          from: '2026-11-29T02:00:00.000Z',
          to: '2026-11-29T01:00:00.000Z',
        },
      }),
    ],
    [
      'fecha sin milisegundos',
      encoded({ ...valid, d: '2026-11-29T12:00:00Z' }),
    ],
    ['fecha imposible', encoded({ ...valid, d: '2026-02-30T12:00:00.000Z' })],
    [
      'fecha con desfase',
      encoded({ ...valid, d: '2026-11-29T12:00:00.000+00:00' }),
    ],
    ['id que no es UUID', encoded({ ...valid, i: 'abc' })],
    ['id en mayúsculas', encoded({ ...valid, i: POSITION.id.toUpperCase() })],
    ['id numérico', encoded({ ...valid, i: 1 })],
  ])('rechaza un cursor inválido: %s', (_label, cursor) => {
    expect(errorOf(() => decodeAlertCursor(cursor))).toBe(
      INVALID_ALERT_CURSOR_MESSAGE,
    );
  });
});

describe('resolveAlertCursor: compatibilidad con los filtros', () => {
  const filters = normalizeAlertFilters({
    status: 'resolved',
    daemonId: 'pc-01',
    kind: 'cpu_high',
    severity: 'warning',
    from: '2026-11-29T00:00:00Z',
    to: '2026-11-29T23:00:00Z',
  });
  const cursor = encodeAlertCursor(filters, POSITION);

  it('con los mismos filtros devuelve la posición', () => {
    expect(resolveAlertCursor(cursor, filters)).toEqual(POSITION);
  });

  it.each([
    ['status', { status: 'active' as const }],
    ['daemonId', { daemonId: 'pc-02' }],
    ['kind', { kind: 'disk_high' as const }],
    ['severity', { severity: 'critical' as const }],
    ['from', { from: '2026-11-29T00:00:01.000Z' }],
    ['to', { to: '2026-11-29T22:00:00.000Z' }],
    ['un filtro omitido', { daemonId: null }],
  ])('rechaza el cursor con otro valor de %s', (_label, change) => {
    expect(
      errorOf(() => resolveAlertCursor(cursor, { ...filters, ...change })),
    ).toBe(ALERT_CURSOR_MISMATCH_MESSAGE);
  });

  it('un cursor emitido sin filtros no sirve con filtros, y viceversa', () => {
    const plain = encodeAlertCursor(NONE, POSITION);
    expect(
      errorOf(() =>
        resolveAlertCursor(plain, normalizeAlertFilters({ status: 'active' })),
      ),
    ).toBe(ALERT_CURSOR_MISMATCH_MESSAGE);
    expect(errorOf(() => resolveAlertCursor(cursor, NONE))).toBe(
      ALERT_CURSOR_MISMATCH_MESSAGE,
    );
  });
});

describe('solapamiento en el cursor (EA3-A4)', () => {
  const PERIOD = normalizeAlertFilters({
    activeFrom: '2026-11-29T10:00:00Z',
    activeTo: '2026-11-29T11:00:00Z',
  });

  it('sin solapamiento, el cursor es idéntico al de EA3-A3 (6 claves): los cursores emitidos siguen sirviendo', () => {
    // El cursor literal que emitía A3 para esta consulta y posición.
    const a3 = encoded(valid);
    expect(encodeAlertCursor(NONE, POSITION)).toBe(a3);
    expect(resolveAlertCursor(a3, NONE)).toEqual(POSITION);
    expect(decodeAlertCursor(a3).filters).toEqual(NONE);
  });

  it('con solapamiento, q agrega activeFrom y activeTo y la ida y vuelta los conserva', () => {
    const cursor = encodeAlertCursor(PERIOD, POSITION);
    const payload = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    expect(Object.keys(payload.q)).toEqual([
      'daemonId',
      'from',
      'kind',
      'severity',
      'status',
      'to',
      'activeFrom',
      'activeTo',
    ]);
    expect(payload.q.activeFrom).toBe('2026-11-29T10:00:00.000Z');
    expect(decodeAlertCursor(cursor)).toEqual({
      filters: PERIOD,
      position: POSITION,
    });
    expect(resolveAlertCursor(cursor, PERIOD)).toEqual(POSITION);
  });

  it('solo uno de los dos extremos también forma parte de la identidad', () => {
    const onlyFrom = normalizeAlertFilters({
      activeFrom: '2026-11-29T10:00:00Z',
    });
    const cursor = encodeAlertCursor(onlyFrom, POSITION);
    expect(resolveAlertCursor(cursor, onlyFrom)).toEqual(POSITION);
    expect(errorOf(() => resolveAlertCursor(cursor, PERIOD))).toBe(
      ALERT_CURSOR_MISMATCH_MESSAGE,
    );
  });

  it('cambiar o quitar el período, o agregarlo a un cursor de A3, es otra consulta', () => {
    const cursor = encodeAlertCursor(PERIOD, POSITION);
    expect(errorOf(() => resolveAlertCursor(cursor, NONE))).toBe(
      ALERT_CURSOR_MISMATCH_MESSAGE,
    );
    const other = normalizeAlertFilters({
      activeFrom: '2026-11-29T10:00:00Z',
      activeTo: '2026-11-29T11:00:00.001Z',
    });
    expect(errorOf(() => resolveAlertCursor(cursor, other))).toBe(
      ALERT_CURSOR_MISMATCH_MESSAGE,
    );
    expect(errorOf(() => resolveAlertCursor(encoded(valid), PERIOD))).toBe(
      ALERT_CURSOR_MISMATCH_MESSAGE,
    );
    expect(sameAlertFilters(PERIOD, NONE)).toBe(false);
  });

  it.each([
    [
      '8 claves con el período vacío (forma que la API no emite)',
      { activeFrom: null, activeTo: null },
    ],
    [
      'activeFrom = activeTo',
      {
        activeFrom: '2026-11-29T10:00:00.000Z',
        activeTo: '2026-11-29T10:00:00.000Z',
      },
    ],
    [
      'activeFrom > activeTo',
      {
        activeFrom: '2026-11-29T11:00:00.000Z',
        activeTo: '2026-11-29T10:00:00.000Z',
      },
    ],
    [
      'fecha sin milisegundos',
      { activeFrom: '2026-11-29T10:00:00Z', activeTo: null },
    ],
    ['tipo inválido', { activeFrom: 5, activeTo: null }],
  ])('rechaza %s', (_name, overlap) => {
    const cursor = encoded({ ...valid, q: { ...valid.q, ...overlap } });
    expect(errorOf(() => decodeAlertCursor(cursor))).toBe(
      INVALID_ALERT_CURSOR_MESSAGE,
    );
  });

  it('rechaza 7 claves (solo una de las de solapamiento)', () => {
    const cursor = encoded({
      ...valid,
      q: { ...valid.q, activeFrom: '2026-11-29T10:00:00.000Z' },
    });
    expect(errorOf(() => decodeAlertCursor(cursor))).toBe(
      INVALID_ALERT_CURSOR_MESSAGE,
    );
  });

  it('con todos los filtros y el período en su longitud máxima no supera 512 caracteres', () => {
    const cursor = encodeAlertCursor(
      normalizeAlertFilters({
        status: 'resolved',
        daemonId: 'x'.repeat(64),
        kind: 'memory_high',
        severity: 'critical',
        from: '2026-11-29T00:00:00Z',
        to: '2026-11-29T23:59:59Z',
        activeFrom: '2026-11-29T00:00:00Z',
        activeTo: '2026-11-29T23:59:59Z',
      }),
      POSITION,
    );
    expect(cursor.length).toBeLessThanOrEqual(MAX_ALERT_CURSOR_LENGTH);
    expect(decodeAlertCursor(cursor).filters.daemonId).toBe('x'.repeat(64));
  });
});
