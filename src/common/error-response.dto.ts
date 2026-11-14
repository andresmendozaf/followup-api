import { ApiProperty } from '@nestjs/swagger';

/**
 * Error con la lista de motivos: lo usan las respuestas propias de la API
 * (400, 401, 409, 422 y 503). Solo se usa para documentar el contrato en OpenAPI.
 */
export class ErrorResponseDto {
  @ApiProperty({ type: Number, example: 400 })
  statusCode!: number;

  @ApiProperty({ type: String, example: 'Bad Request' })
  error!: string;

  @ApiProperty({
    type: [String],
    example: ['intervalMs debe ser un entero entre 1000 y 86400000'],
  })
  message!: string[];
}

/** Error generado por Nest o Express con un único mensaje de texto (413 y 500). */
export class SimpleErrorResponseDto {
  @ApiProperty({ type: Number, example: 500 })
  statusCode!: number;

  @ApiProperty({ type: String, example: 'Internal server error' })
  message!: string;

  @ApiProperty({
    type: String,
    required: false,
    description: 'Ausente en el error 500.',
    example: 'Payload Too Large',
  })
  error?: string;
}
