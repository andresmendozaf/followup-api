import { inspect } from 'node:util';
import {
  databasePasswordProblem,
  DatabasePassword,
  MAX_DATABASE_PASSWORD_LENGTH,
} from './database-password';

// Valor ficticio, exclusivo de las pruebas. No es una contraseña real.
const SECRET = 'contraseña-ficticia-de-prueba-42';

describe('DatabasePassword', () => {
  it('reveal() entrega el valor exacto, sin recortarlo ni transformarlo', () => {
    expect(new DatabasePassword(SECRET).reveal()).toBe(SECRET);
    expect(new DatabasePassword('a b').reveal()).toBe('a b');
  });

  it('no revela el valor al convertirse a texto, a JSON o al inspeccionarse', () => {
    const password = new DatabasePassword(SECRET);
    expect(String(password)).toBe('[contraseña oculta]');
    expect(JSON.stringify({ password })).toBe(
      '{"password":"[contraseña oculta]"}',
    );
    expect(inspect({ password }, { depth: 5 })).not.toContain(SECRET);
    expect(Object.keys(password)).toEqual([]);
  });

  it.each([
    ['vacía', '', 'está vacía'],
    ['con un espacio al inicio', ` ${SECRET}`, 'espacios'],
    ['con un espacio al final', `${SECRET} `, 'espacios'],
    ['con un salto de línea al final', `${SECRET}\n`, 'espacios'],
    [
      'demasiado larga',
      'x'.repeat(MAX_DATABASE_PASSWORD_LENGTH + 1),
      `como máximo ${MAX_DATABASE_PASSWORD_LENGTH}`,
    ],
  ])(
    'rechaza una contraseña %s sin incluirla en el error',
    (_case, raw, reason) => {
      expect(() => new DatabasePassword(raw)).toThrow(RangeError);
      expect(() => new DatabasePassword(raw)).toThrow(reason);
      try {
        new DatabasePassword(raw);
      } catch (error) {
        if (raw !== '') {
          expect((error as Error).message).not.toContain(raw.trim());
        }
      }
    },
  );

  it('no exige complejidad: la define quien administra la base de datos', () => {
    expect(databasePasswordProblem('postgres')).toBeNull();
    expect(
      databasePasswordProblem('x'.repeat(MAX_DATABASE_PASSWORD_LENGTH)),
    ).toBeNull();
  });
});
