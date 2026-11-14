import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, Max, Min } from 'class-validator';
import {
  IsStrictIsoUtcDate,
  ISO_UTC_PATTERN,
} from '../validation/is-strict-iso-utc-date';

const PERCENT_NUMBER = { allowNaN: false, allowInfinity: false } as const;
const PERCENT_TYPE_MESSAGE = '$property debe ser un número';
const PERCENT_RANGE_MESSAGE = '$property debe estar entre 0 y 100';

const PERCENT_DOC = { type: Number, minimum: 0, maximum: 100 } as const;

/** Documentación OpenAPI de las fechas ISO 8601 UTC estrictas del contrato. */
export const ISO_UTC_DOC = {
  type: String,
  format: 'date-time',
  pattern: ISO_UTC_PATTERN.source,
} as const;

/**
 * Muestra de recursos del servidor. Refleja sin cambios el contrato SystemMetrics
 * de followup-daemon (src/types/metrics.ts). No se exige un decimal: el Daemon
 * lo garantiza, pero la API acepta cualquier precisión dentro del rango.
 */
export class SystemMetricsDto {
  @ApiProperty({ ...PERCENT_DOC, description: 'Uso de CPU (%)', example: 25.4 })
  @IsNumber(PERCENT_NUMBER, { message: PERCENT_TYPE_MESSAGE })
  @Min(0, { message: PERCENT_RANGE_MESSAGE })
  @Max(100, { message: PERCENT_RANGE_MESSAGE })
  cpuUsagePercent!: number;

  @ApiProperty({ ...PERCENT_DOC, description: 'Uso de RAM (%)', example: 89.3 })
  @IsNumber(PERCENT_NUMBER, { message: PERCENT_TYPE_MESSAGE })
  @Min(0, { message: PERCENT_RANGE_MESSAGE })
  @Max(100, { message: PERCENT_RANGE_MESSAGE })
  memoryUsagePercent!: number;

  @ApiProperty({
    ...PERCENT_DOC,
    description: 'Uso de disco (%)',
    example: 9.5,
  })
  @IsNumber(PERCENT_NUMBER, { message: PERCENT_TYPE_MESSAGE })
  @Min(0, { message: PERCENT_RANGE_MESSAGE })
  @Max(100, { message: PERCENT_RANGE_MESSAGE })
  diskUsagePercent!: number;

  /** Momento de la muestra, declarado por el Daemon. */
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Momento de la muestra según el reloj del Daemon (ISO 8601 UTC con "Z", hasta 3 decimales). Identifica la muestra junto con daemonId. No puede ser posterior a sentAt, ni más de 5 min futura ni más de 24 h antigua respecto del reloj de la API.',
    example: '2026-10-31T20:42:24.735Z',
  })
  @IsStrictIsoUtcDate()
  timestamp!: string;
}
