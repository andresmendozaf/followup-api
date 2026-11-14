import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsStrictIsoUtcDate } from '../validation/is-strict-iso-utc-date';
import { ISO_UTC_DOC, SystemMetricsDto } from './system-metrics.dto';

export const REPORT_SCHEMA_VERSION = 1;
export const DAEMON_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

// Más estricto que MONITOR_INTERVAL_MS del Daemon (1 a 2147483647); se alinea en su Etapa 2.
export const MIN_INTERVAL_MS = 1_000;
export const MAX_INTERVAL_MS = 86_400_000;

const INTERVAL_MESSAGE = `$property debe ser un entero entre ${MIN_INTERVAL_MS} y ${MAX_INTERVAL_MS}`;

/**
 * Reporte que un Daemon envía a la API (contrato versión 1).
 * Compone SystemMetrics en `resources` sin modificarlo.
 */
export class ServerReportDto {
  @ApiProperty({
    type: Number,
    enum: [REPORT_SCHEMA_VERSION],
    description: 'Versión del contrato; solo se acepta 1.',
    example: REPORT_SCHEMA_VERSION,
  })
  @Equals(REPORT_SCHEMA_VERSION, {
    message: `$property debe ser ${REPORT_SCHEMA_VERSION}`,
  })
  schemaVersion!: typeof REPORT_SCHEMA_VERSION;

  @ApiProperty({
    type: String,
    pattern: DAEMON_ID_PATTERN.source,
    minLength: 1,
    maxLength: 64,
    description:
      'Identificador del Daemon. El servidor se registra automáticamente con su primer reporte aceptado.',
    example: 'followup-local-01',
  })
  @IsString({ message: '$property debe ser un texto' })
  @Matches(DAEMON_ID_PATTERN, {
    message:
      '$property debe tener entre 1 y 64 caracteres: letras sin tilde, dígitos, ".", "_" o "-"',
  })
  daemonId!: string;

  /** Momento del envío, declarado por el Daemon. */
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Momento del envío según el reloj del Daemon (ISO 8601 UTC con "Z"). No puede estar más de 5 min en el futuro respecto del reloj de la API.',
    example: '2026-10-31T20:42:25.012Z',
  })
  @IsStrictIsoUtcDate()
  sentAt!: string;

  @ApiProperty({
    type: 'integer',
    minimum: MIN_INTERVAL_MS,
    maximum: MAX_INTERVAL_MS,
    description:
      'Intervalo de monitoreo del Daemon (ms). El servidor pasa a offline si no se comunica durante 3 intervalos.',
    example: 30000,
  })
  @IsInt({ message: INTERVAL_MESSAGE })
  @Min(MIN_INTERVAL_MS, { message: INTERVAL_MESSAGE })
  @Max(MAX_INTERVAL_MS, { message: INTERVAL_MESSAGE })
  intervalMs!: number;

  @ApiProperty({
    type: () => SystemMetricsDto,
    description: 'Métricas de la muestra (contrato SystemMetrics del Daemon).',
  })
  @IsObject({ message: '$property debe ser un objeto' })
  @ValidateNested()
  @Type(() => SystemMetricsDto)
  resources!: SystemMetricsDto;
}
