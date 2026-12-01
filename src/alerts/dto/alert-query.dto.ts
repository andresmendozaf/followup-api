import { ApiPropertyOptional } from '@nestjs/swagger';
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
import { MAX_ALERT_CURSOR_LENGTH } from '../alert-cursor';
import { ISO_UTC_DOC } from '../../reports/dto/system-metrics.dto';
import { DAEMON_ID_PATTERN } from '../../reports/dto/server-report.dto';
import { IsStrictIsoUtcDate } from '../../reports/validation/is-strict-iso-utc-date';
import {
  ALERT_KINDS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  type AlertKind,
  type AlertSeverity,
  type AlertStatus,
} from '../../storage/alert-store';

export const DEFAULT_ALERTS_LIMIT = 100;
export const MAX_ALERTS_LIMIT = 500;

const LIMIT_MESSAGE = `$property debe ser un entero entre 1 y ${MAX_ALERTS_LIMIT}`;
const oneOf = (values: readonly string[]) =>
  `$property debe ser uno de: ${values.join(', ')}`;

// Los parámetros de consulta llegan como texto y el ValidationPipe no convierte tipos
// (enableImplicitConversion: false). Solo un texto de dígitos se convierte en número; cualquier
// otro valor ("1e2", "-1", " 5", "abc", un arreglo) queda como está y falla IsInt.
// Exportada para reutilizar la misma conversión en los parámetros `limit` del histórico (EA3-A2).
export function toInteger({ value }: { value: unknown }): unknown {
  return typeof value === 'string' && /^\d{1,6}$/.test(value)
    ? Number(value)
    : value;
}

/**
 * Filtros de GET /api/v1/alerts. Todos son opcionales y se combinan. Un parámetro no declarado
 * se rechaza con 400 (forbidNonWhitelisted), igual que un valor repetido (llega como arreglo).
 */
export class AlertQueryDto {
  @ApiPropertyOptional({
    enum: ALERT_STATUSES,
    description: 'active: alertas vigentes. resolved: historial ya resuelto.',
  })
  @IsOptional()
  @IsIn(ALERT_STATUSES, { message: oneOf(ALERT_STATUSES) })
  status?: AlertStatus;

  @ApiPropertyOptional({
    type: String,
    pattern: DAEMON_ID_PATTERN.source,
    minLength: 1,
    maxLength: 64,
    description:
      'Solo las alertas de este dispositivo (historial por dispositivo). Un daemonId sin alertas devuelve una lista vacía.',
    example: 'followup-local-01-cam-03',
  })
  @IsOptional()
  @IsString({ message: '$property debe ser un texto' })
  @Matches(DAEMON_ID_PATTERN, {
    message:
      '$property debe tener entre 1 y 64 caracteres: letras sin tilde, dígitos, ".", "_" o "-"',
  })
  daemonId?: string;

  @ApiPropertyOptional({ enum: ALERT_KINDS })
  @IsOptional()
  @IsIn(ALERT_KINDS, { message: oneOf(ALERT_KINDS) })
  kind?: AlertKind;

  @ApiPropertyOptional({
    enum: ALERT_SEVERITIES,
    description: 'warning: anomalías de rendimiento. critical: offline.',
  })
  @IsOptional()
  @IsIn(ALERT_SEVERITIES, { message: oneOf(ALERT_SEVERITIES) })
  severity?: AlertSeverity;

  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Límite inferior inclusivo de detectedAt (ISO 8601 UTC con "Z").',
    example: '2026-11-20T00:00:00.000Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  from?: string;

  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Límite superior inclusivo de detectedAt (ISO 8601 UTC con "Z"). No puede ser anterior a from.',
    example: '2026-11-20T23:59:59.999Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  to?: string;

  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Solapamiento (EA3-A4): inicio **inclusivo** del período [activeFrom, activeTo). Devuelve las alertas que estuvieron ' +
      'activas en algún momento del período, aunque se hayan detectado antes: resolvedAt > activeFrom o todavía activas. ' +
      'Una alerta resuelta exactamente en activeFrom queda fuera. Se combina con from/to, que siguen filtrando por detectedAt.',
    example: '2026-11-29T10:00:00.000Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  activeFrom?: string;

  @ApiPropertyOptional({
    ...ISO_UTC_DOC,
    description:
      'Solapamiento (EA3-A4): fin **exclusivo** del período: detectedAt < activeTo. Debe ser posterior a activeFrom. Una alerta ' +
      'resuelta en el mismo instante en que se detectó (duración cero) se trata como un instante: se incluye si activeFrom ≤ ' +
      'detectedAt < activeTo.',
    example: '2026-11-29T11:00:00.000Z',
  })
  @IsOptional()
  @IsStrictIsoUtcDate()
  activeTo?: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: MAX_ALERTS_LIMIT,
    default: DEFAULT_ALERTS_LIMIT,
    description:
      'Máximo de alertas; se devuelven las de detección más reciente.',
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt({ message: LIMIT_MESSAGE })
  @Min(1, { message: LIMIT_MESSAGE })
  @Max(MAX_ALERTS_LIMIT, { message: LIMIT_MESSAGE })
  limit?: number;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_ALERT_CURSOR_LENGTH,
    description:
      'Cursor exclusivo de paginación (EA3-A3): el valor de nextCursor de la respuesta anterior. Exige los mismos ' +
      'status, daemonId, kind, severity, from, to, activeFrom y activeTo que la primera página (limit puede cambiar). Es opaco para el ' +
      'consumidor, pero no está firmado ni cifrado (base64url) y no es una credencial.',
  })
  @IsOptional()
  @IsString({ message: '$property debe ser un texto' })
  @MaxLength(MAX_ALERT_CURSOR_LENGTH, {
    message: `$property no puede superar ${MAX_ALERT_CURSOR_LENGTH} caracteres`,
  })
  before?: string;
}
