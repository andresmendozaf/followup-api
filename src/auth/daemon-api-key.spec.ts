import { inspect } from 'node:util';
import { TEST_API_KEY } from '../../test/support/test-config';
import { apiKeyProblem, DaemonApiKey } from './daemon-api-key';

describe('DaemonApiKey', () => {
  const key = new DaemonApiKey(TEST_API_KEY);

  it('reconoce la clave exacta', () => {
    expect(key.matches(TEST_API_KEY)).toBe(true);
  });

  it.each([
    ['vacía', ''],
    ['prefijo', TEST_API_KEY.slice(0, -1)],
    ['con un carácter extra', `${TEST_API_KEY}0`],
    ['en mayúsculas', TEST_API_KEY.toUpperCase()],
    ['muy larga', TEST_API_KEY.repeat(100)],
  ])('rechaza una clave %s sin lanzar errores', (_case, candidate) => {
    expect(key.matches(candidate)).toBe(false);
  });

  it('no expone la clave al convertirla, serializarla o inspeccionarla', () => {
    expect(String(key)).toBe('[clave oculta]');
    expect(JSON.stringify({ key })).toBe('{"key":"[clave oculta]"}');
    expect(inspect(key)).toBe('[clave oculta]');
    expect(Object.keys(key)).toEqual([]);
  });

  it('no se puede construir con una clave insegura', () => {
    expect(() => new DaemonApiKey('corta')).toThrow(RangeError);
  });

  it('apiKeyProblem devuelve null para una clave válida', () => {
    expect(apiKeyProblem(TEST_API_KEY)).toBeNull();
  });

  it('acepta relleno "=" solo al final (formato base64)', () => {
    expect(apiKeyProblem(`${TEST_API_KEY}==`)).toBeNull();
    expect(
      apiKeyProblem(`${TEST_API_KEY.slice(0, 10)}=${TEST_API_KEY}`),
    ).toMatch(/solo admite/);
  });
});
