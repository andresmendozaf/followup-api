import { ValidateBy, ValidationOptions } from 'class-validator';

// Fecha y hora completas en UTC con sufijo "Z" y, opcionalmente, hasta 3 decimales de segundo
// (la precisión de Date). Es el formato que produce Date.prototype.toISOString().
export const ISO_UTC_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,3}))?Z$/;

/**
 * Indica si el valor es una fecha ISO 8601 UTC estricta que además representa
 * un instante real: rechaza desfases (+00:00), fechas sin hora y fechas
 * imposibles como 2026-02-30, 25:00:00 o 23:59:60.
 */
export function isStrictIsoUtcDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = ISO_UTC_PATTERN.exec(value);
  if (match === null) {
    return false;
  }
  // Se normaliza a 3 decimales y se compara con la ida y vuelta por Date:
  // si Date desbordó algún componente (día 30 de febrero), el texto no coincide.
  const fraction = (match[1] ?? '').padEnd(3, '0');
  const normalized = `${value.slice(0, 19)}.${fraction}Z`;
  const date = new Date(normalized);
  return !Number.isNaN(date.getTime()) && date.toISOString() === normalized;
}

export function IsStrictIsoUtcDate(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isStrictIsoUtcDate',
      validator: {
        validate: (value: unknown) => isStrictIsoUtcDate(value),
        defaultMessage: () =>
          '$property debe ser una fecha real en formato ISO 8601 UTC (AAAA-MM-DDTHH:mm:ss[.sss]Z)',
      },
    },
    validationOptions,
  );
}
