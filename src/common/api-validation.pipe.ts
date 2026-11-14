import {
  ArgumentMetadata,
  BadRequestException,
  ValidationError,
  ValidationPipe,
} from '@nestjs/common';

export const BODY_NOT_OBJECT_MESSAGE = 'el cuerpo debe ser un objeto JSON';

// Mensajes fijos de class-validator y de Nest que no admiten personalización por decorador.
const UNKNOWN_PROPERTY = /^(?:(.+)\.)?property (.+) should not exist$/;
const FIXED_MESSAGES: Readonly<Record<string, string>> = {
  'an unknown value was passed to the validate function':
    BODY_NOT_OBJECT_MESSAGE,
  'Validation failed (object is expected)': BODY_NOT_OBJECT_MESSAGE,
};

function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function translateValidationMessage(message: string): string {
  const unknown = UNKNOWN_PROPERTY.exec(message);
  if (unknown !== null) {
    const [, parentPath, property] = unknown;
    const path =
      parentPath === undefined ? property : `${parentPath}.${property}`;
    return `${path} no es una propiedad permitida`;
  }
  return FIXED_MESSAGES[message] ?? message;
}

/**
 * ValidationPipe de Nest con tres ajustes:
 * - Un cuerpo que no es un objeto JSON (arreglo, texto, número, null o ausente) se rechaza
 *   con un único mensaje claro, en lugar de un error por cada campo del DTO.
 * - Los mensajes fijos se traducen al español:
 *   "resources.property x should not exist" pasa a "resources.x no es una propiedad permitida".
 * - Los mensajes repetidos se informan una sola vez (IsInt, Min y Max de intervalMs comparten
 *   texto, y "30000" como texto incumple los tres).
 */
export class ApiValidationPipe extends ValidationPipe {
  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    if (
      metadata.type === 'body' &&
      this.toValidate(metadata) &&
      !isPlainObject(value)
    ) {
      throw new BadRequestException([BODY_NOT_OBJECT_MESSAGE]);
    }
    return super.transform(value, metadata);
  }

  protected override flattenValidationErrors(
    validationErrors: ValidationError[],
  ): string[] {
    const messages = super
      .flattenValidationErrors(validationErrors)
      .map(translateValidationMessage);
    return [...new Set(messages)];
  }
}
