import { ApiProperty } from '@nestjs/swagger';
import {
  ISO_UTC_DOC,
  SystemMetricsDto,
} from '../../reports/dto/system-metrics.dto';
import { OFFLINE_AFTER_MISSED_INTERVALS } from '../server-status';
import type {
  LatestReportView,
  ServerListView,
  ServerView,
} from '../servers.service';

// Clases solo para documentar el contrato en OpenAPI; implementan las interfaces reales
// para que el compilador detecte cualquier diferencia entre documentación y respuesta.

export class LatestReportViewDto implements LatestReportView {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Envío según el reloj del Daemon.',
    example: '2026-10-31T20:42:25.012Z',
  })
  sentAt!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Recepción según el reloj de la API.',
    example: '2026-10-31T20:42:30.000Z',
  })
  receivedAt!: string;

  @ApiProperty({
    type: 'integer',
    description:
      'receivedAt − sentAt en ms: desfase de reloj del Daemon más latencia de red.',
    example: 4988,
  })
  clockSkewMs!: number;

  @ApiProperty({ type: () => SystemMetricsDto })
  resources!: SystemMetricsDto;
}

export class ServerViewDto implements ServerView {
  @ApiProperty({ type: String, example: 'followup-local-01' })
  daemonId!: string;

  @ApiProperty({
    enum: ['online', 'offline'],
    description: `Conectividad de reportes (no salud física del hardware): online si now − lastContactAt ≤ intervalMs × ${OFFLINE_AFTER_MISSED_INTERVALS}; se calcula en cada consulta con el reloj de la API.`,
    example: 'online',
  })
  status!: 'online' | 'offline';

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Recepción del primer reporte aceptado.',
    example: '2026-10-31T20:42:30.000Z',
  })
  firstSeenAt!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Última comunicación (reporte nuevo, desordenado o duplicado) según el reloj de la API.',
    example: '2026-10-31T20:42:30.000Z',
  })
  lastContactAt!: string;

  @ApiProperty({
    type: 'integer',
    description: 'Intervalo declarado en la última comunicación (ms).',
    example: 30000,
  })
  intervalMs!: number;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: `lastContactAt + intervalMs × ${OFFLINE_AFTER_MISSED_INTERVALS}: cuándo pasa (o pasó) a offline si no vuelve a comunicarse.`,
    example: '2026-10-31T20:44:00.000Z',
  })
  offlineAt!: string;

  @ApiProperty({
    type: () => LatestReportViewDto,
    description:
      'Reporte con la muestra más reciente (mayor resources.timestamp).',
  })
  latestReport!: LatestReportViewDto;
}

export class ServerListDto implements ServerListView {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Instante del reloj de la API con el que se calcularon los estados.',
    example: '2026-10-31T20:42:31.000Z',
  })
  generatedAt!: string;

  @ApiProperty({
    type: 'integer',
    enum: [OFFLINE_AFTER_MISSED_INTERVALS],
    example: OFFLINE_AFTER_MISSED_INTERVALS,
  })
  offlineAfterMissedIntervals!: number;

  @ApiProperty({
    type: () => [ServerViewDto],
    description:
      'Servidores con al menos un reporte aceptado, ordenados por daemonId.',
  })
  servers!: ServerViewDto[];
}
