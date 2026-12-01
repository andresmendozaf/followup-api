import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { toInteger } from '../../alerts/dto/alert-query.dto';
import { DAEMON_ID_PATTERN } from '../../reports/dto/server-report.dto';
import { ISO_UTC_DOC } from '../../reports/dto/system-metrics.dto';
import { IsStrictIsoUtcDate } from '../../reports/validation/is-strict-iso-utc-date';
import {
  DEFAULT_REPORTS_LIMIT,
  DEFAULT_STATISTICS_BUCKET,
  MAX_CURSOR_LENGTH,
  MAX_REPORTS_LIMIT,
  MAX_STATISTICS_BUCKETS,
  STATISTICS_BUCKET_NAMES,
  type StatisticsBucket,
} from './history-rules';

const LIMIT_MESSAGE = `$property debe ser un entero entre 1 y ${MAX_REPORTS_LIMIT}`;

/** Parámetro de ruta :daemonId de las consultas por dispositivo (mismo patrón del contrato). */
export class DeviceParamsDto {
  @ApiProperty({
    type: String,
    pattern: DAEMON_ID_PATTERN.source,
    minLength: 1,
    maxLength: 64,
    description:
      'Dispositivo registrado (con al menos un reporte aceptado). Si no existe: 404.',
    example: 'followup-local-01-pc-01',
  })
  @IsString({ message: '$property debe ser un texto' })
  @Matches(DAEMON_ID_PATTERN, {
    message:
      '$property debe tener entre 1 y 64 caracteres: letras sin tilde, dígitos, ".", "_" o "-"',
  })
  daemonId!: string;
}

/** Rango semiabierto [from, to) común a los dos endpoints históricos. */
class RangeQueryDto {
  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Inicio **inclusivo** del período sobre el instante de la muestra (resources.timestamp), ISO 8601 UTC con "Z". Por defecto: to − 24 h.',
    example: '2026-11-26T12:00:00Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  from?: string;

  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Fin **exclusivo** del período, ISO 8601 UTC con "Z". Por defecto: el instante actual del reloj de la API. Debe ser posterior a from.',
    example: '2026-11-26T13:00:00Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  to?: string;
}

/** Consulta de GET /api/v1/servers/:daemonId/reports. */
export class ReportHistoryQueryDto extends RangeQueryDto {
  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: MAX_REPORTS_LIMIT,
    default: DEFAULT_REPORTS_LIMIT,
    description: 'Máximo de reportes de la página (los más recientes primero).',
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt({ message: LIMIT_MESSAGE })
  @Min(1, { message: LIMIT_MESSAGE })
  @Max(MAX_REPORTS_LIMIT, { message: LIMIT_MESSAGE })
  limit?: number;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_CURSOR_LENGTH,
    description:
      'Cursor exclusivo: el valor de nextCursor de la respuesta anterior. Conserva el dispositivo y el rango de la primera consulta; ' +
      'si además se envían from o to, deben ser los mismos. Es opaco, pero no está firmado ni cifrado.',
  })
  @IsOptional()
  @IsString({ message: '$property debe ser un texto' })
  @MaxLength(MAX_CURSOR_LENGTH, {
    message: `$property no puede superar ${MAX_CURSOR_LENGTH} caracteres`,
  })
  before?: string;
}

/** Consulta de GET /api/v1/servers/:daemonId/statistics. */
export class StatisticsQueryDto extends RangeQueryDto {
  @ApiPropertyOptional({
    enum: STATISTICS_BUCKET_NAMES,
    default: DEFAULT_STATISTICS_BUCKET,
    description: `Tamaño del intervalo de agrupación, alineado en UTC desde 1970-01-01T00:00:00Z. Como máximo ${MAX_STATISTICS_BUCKETS} intervalos por consulta, contando los parciales de los extremos.`,
  })
  @IsOptional()
  @IsIn(STATISTICS_BUCKET_NAMES, {
    message: `$property debe ser uno de: ${STATISTICS_BUCKET_NAMES.join(', ')}`,
  })
  bucket?: StatisticsBucket;
}

/**
 * Consulta de GET /api/v1/servers/:daemonId/completeness (EA3-A4): solo el rango [from, to), con
 * los mismos valores predeterminados que el histórico y como máximo 31 días.
 */
export class CompletenessQueryDto extends RangeQueryDto {}
