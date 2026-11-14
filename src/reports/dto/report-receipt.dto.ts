import { ApiProperty } from '@nestjs/swagger';
import type { ReportReceipt } from '../reports.service';
import { ISO_UTC_DOC } from './system-metrics.dto';

/** Documentación OpenAPI de la respuesta de POST /api/v1/reports (201 y 200). */
export class ReportReceiptDto implements ReportReceipt {
  @ApiProperty({ type: String, example: 'followup-local-01' })
  daemonId!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'resources.timestamp normalizado a 3 decimales.',
    example: '2026-10-31T20:42:24.735Z',
  })
  measuredAt!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Recepción según el reloj de la API; en un duplicado, la del reporte original.',
    example: '2026-10-31T20:42:30.000Z',
  })
  receivedAt!: string;

  @ApiProperty({
    enum: ['created', 'duplicate'],
    description:
      'created (201): reporte nuevo. duplicate (200): la misma muestra con las mismas métricas ya estaba guardada.',
    example: 'created',
  })
  outcome!: 'created' | 'duplicate';

  @ApiProperty({
    type: Boolean,
    description:
      'Si la muestra es la más reciente del servidor (false en reportes desordenados).',
    example: true,
  })
  latest!: boolean;
}
