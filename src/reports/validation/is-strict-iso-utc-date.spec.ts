import { isStrictIsoUtcDate } from './is-strict-iso-utc-date';

describe('isStrictIsoUtcDate', () => {
  it.each([
    '2026-10-31T20:42:24.735Z', // formato de toISOString(), el que envía el Daemon
    '2026-10-31T20:42:24Z',
    '2026-10-31T20:42:24.7Z',
    '2026-10-31T20:42:24.73Z',
    '2024-02-29T00:00:00.000Z', // año bisiesto
    '2000-02-29T12:00:00Z', // bisiesto por divisible entre 400
    '2026-12-31T23:59:59.999Z',
    '2026-01-01T00:00:00.000Z',
  ])('acepta %j', (value) => {
    expect(isStrictIsoUtcDate(value)).toBe(true);
  });

  it.each([
    ['sin sufijo Z', '2026-10-31T20:42:24.735'],
    ['con desfase +00:00', '2026-10-31T20:42:24.735+00:00'],
    ['con desfase -03:00', '2026-10-31T17:42:24.735-03:00'],
    ['z minúscula', '2026-10-31T20:42:24.735z'],
    ['solo fecha', '2026-10-31'],
    ['sin segundos', '2026-10-31T20:42Z'],
    ['espacio en lugar de T', '2026-10-31 20:42:24.735Z'],
    ['más de 3 decimales', '2026-10-31T20:42:24.7351Z'],
    ['punto sin decimales', '2026-10-31T20:42:24.Z'],
    ['30 de febrero', '2026-02-30T00:00:00.000Z'],
    ['29 de febrero en año no bisiesto', '2025-02-29T00:00:00.000Z'],
    ['29 de febrero de 1900', '1900-02-29T00:00:00.000Z'],
    ['31 de abril', '2026-04-31T00:00:00.000Z'],
    ['mes 13', '2026-13-01T00:00:00.000Z'],
    ['mes 00', '2026-00-10T00:00:00.000Z'],
    ['día 00', '2026-01-00T00:00:00.000Z'],
    ['hora 24', '2026-10-31T24:00:00.000Z'],
    ['minuto 60', '2026-10-31T20:60:00.000Z'],
    ['segundo intercalar 60', '2026-12-31T23:59:60.000Z'],
    ['año de 6 dígitos', '+002026-10-31T20:42:24.735Z'],
    ['espacios alrededor', ' 2026-10-31T20:42:24.735Z '],
    ['texto vacío', ''],
  ])('rechaza %s (%j)', (_case, value) => {
    expect(isStrictIsoUtcDate(value)).toBe(false);
  });

  it.each([
    ['número (epoch)', 1_793_400_000_000],
    ['objeto Date', new Date('2026-10-31T20:42:24.735Z')],
    ['null', null],
    ['undefined', undefined],
  ])('rechaza valores que no son texto: %s', (_case, value) => {
    expect(isStrictIsoUtcDate(value)).toBe(false);
  });
});
