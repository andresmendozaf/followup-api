import { translateValidationMessage } from './api-validation.pipe';

describe('translateValidationMessage', () => {
  it.each([
    [
      'property cliente should not exist',
      'cliente no es una propiedad permitida',
    ],
    [
      'resources.property gpuUsagePercent should not exist',
      'resources.gpuUsagePercent no es una propiedad permitida',
    ],
    ['a.b.property c should not exist', 'a.b.c no es una propiedad permitida'],
    [
      'an unknown value was passed to the validate function',
      'el cuerpo debe ser un objeto JSON',
    ],
    [
      'Validation failed (object is expected)',
      'el cuerpo debe ser un objeto JSON',
    ],
  ])('traduce %j', (message, expected) => {
    expect(translateValidationMessage(message)).toBe(expected);
  });

  it('deja intactos los mensajes propios, que ya están en español', () => {
    const message = 'resources.cpuUsagePercent debe estar entre 0 y 100';
    expect(translateValidationMessage(message)).toBe(message);
  });
});
