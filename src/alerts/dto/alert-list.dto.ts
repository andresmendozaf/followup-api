import { ApiProperty } from '@nestjs/swagger';
import { ISO_UTC_DOC } from '../../reports/dto/system-metrics.dto';
import {
  ALERT_KINDS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  type AlertKind,
  type AlertSeverity,
  type AlertStatus,
} from '../../storage/alert-store';
import type { AlertListView, AlertView } from '../alerts.service';

// Clases solo para documentar el contrato en OpenAPI; implementan las interfaces reales para
// que el compilador detecte cualquier diferencia entre documentación y respuesta.

export class AlertViewDto implements AlertView {
  @ApiProperty({
    type: String,
    format: 'uuid',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  id!: string;

  @ApiProperty({ type: String, example: 'followup-local-01-cam-03' })
  daemonId!: string;

  @ApiProperty({
    enum: ALERT_KINDS,
    description:
      'cpu_high, memory_high y disk_high: anomalías de rendimiento. offline: pérdida de conectividad.',
    example: 'cpu_high',
  })
  kind!: AlertKind;

  @ApiProperty({
    enum: ALERT_SEVERITIES,
    description: 'warning para el rendimiento y critical para offline.',
    example: 'warning',
  })
  severity!: AlertSeverity;

  @ApiProperty({ enum: ALERT_STATUSES, example: 'active' })
  status!: AlertStatus;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Rendimiento: recepción de la muestra que completó la racha elevada. Offline: lastContactAt + intervalMs × 3.',
    example: '2026-11-20T19:55:00.000Z',
  })
  detectedAt!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    type: String,
    nullable: true,
    description:
      'null mientras está activa. Rendimiento: recepción de la muestra que completó la racha normal. Offline: primer contacto posterior a la detección.',
    example: null,
  })
  resolvedAt!: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 100,
    description:
      'Valor (%) de la muestra que abrió la alerta; null en offline.',
    example: 95,
  })
  observedValue!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 100,
    description: 'Umbral (%) aplicado; null en offline.',
    example: 85,
  })
  threshold!: number | null;
}

export class AlertListDto implements AlertListView {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Instante del reloj de la API en que se generó la respuesta.',
    example: '2026-11-20T20:00:00.000Z',
  })
  generatedAt!: string;

  @ApiProperty({
    type: () => [AlertViewDto],
    description:
      'Alertas que cumplen los filtros, de la detección más reciente a la más antigua (y por id, descendente, ante empates).',
  })
  alerts!: AlertViewDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'EA3-A3: siempre presente. Valor para el parámetro before de la página siguiente, o null si no hay más alertas que ' +
      'cumplan los filtros (también con una lista vacía).',
    example: null,
  })
  nextCursor!: string | null;
}
