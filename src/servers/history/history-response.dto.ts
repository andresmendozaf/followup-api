import { ApiProperty } from '@nestjs/swagger';
import { ISO_UTC_DOC } from '../../reports/dto/system-metrics.dto';
import { LatestReportViewDto } from '../dto/server-list.dto';
import {
  type HistoryAvailability,
  type RangeRetention,
  STATISTICS_BUCKET_NAMES,
  type StatisticsBucket,
} from './history-rules';
import {
  COMPLETENESS_EVALUATIONS,
  COMPLETENESS_LIMITATIONS,
  type CompletenessEvaluation,
  type CompletenessGap,
  type CompletenessLimitation,
  MAX_COMPLETENESS_GAPS,
} from './completeness-rules';
import type {
  CompletenessView,
  MetricStatisticsView,
  ReportHistoryView,
  StatisticsBucketView,
  StatisticsView,
} from './server-history.service';

// Clases solo para documentar el contrato en OpenAPI; implementan las interfaces reales para
// que el compilador detecte cualquier diferencia entre documentación y respuesta.

const NULLABLE_ISO = { ...ISO_UTC_DOC, type: String, nullable: true } as const;

export class HistoryAvailabilityDto implements HistoryAvailability {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Recepción del primer reporte aceptado (reloj de la API). Informativo: no se purga.',
    example: '2026-11-20T10:00:00.000Z',
  })
  firstSeenAt!: string;

  @ApiProperty({
    ...NULLABLE_ISO,
    description:
      'Instante (resources.timestamp) de la muestra más antigua que conserva el almacenamiento. Ninguna muestra con un instante igual o posterior que haya recibido la instancia actual del almacenamiento fue descartada por la purga (PostgreSQL) o por el límite de cantidad (memoria). Con STORAGE=memory, lo recibido antes de un reinicio de la API no cuenta: se perdió con el proceso.',
    example: '2026-11-25T10:00:00.000Z',
  })
  oldestAvailableAt!: string | null;

  @ApiProperty({
    ...NULLABLE_ISO,
    description: 'Instante de la muestra más reciente conservada.',
    example: '2026-11-26T12:59:30.000Z',
  })
  newestAvailableAt!: string | null;

  @ApiProperty({
    enum: ['retained', 'partially-retained', 'not-retained'],
    description:
      'Compara el rango pedido con oldestAvailableAt (disponibilidad observada; no es completitud del monitoreo). ' +
      'retained: from ≥ oldestAvailableAt; el almacenamiento no descartó muestras del rango que hubiera recibido (puede haber huecos de muestras que nunca llegaron, y en memoria no se conoce lo anterior a un reinicio). ' +
      'partially-retained: from < oldestAvailableAt < to; antes de oldestAvailableAt pudo haber muestras descartadas por la retención o el límite de la memoria, o no haber monitoreo: no se puede distinguir. ' +
      'not-retained: to ≤ oldestAvailableAt (o no hay muestras); nada del rango está disponible.',
    example: 'retained',
  })
  rangeRetention!: RangeRetention;
}

export class ReportHistoryDto implements ReportHistoryView {
  @ApiProperty({ type: String, example: 'followup-local-01-pc-01' })
  daemonId!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Inicio inclusivo efectivo del rango [from, to).',
    example: '2026-11-26T12:00:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Fin exclusivo efectivo del rango.',
    example: '2026-11-26T13:00:00.000Z',
  })
  to!: string;

  @ApiProperty({ type: () => HistoryAvailabilityDto })
  availability!: HistoryAvailabilityDto;

  @ApiProperty({
    type: () => [LatestReportViewDto],
    description:
      'Reportes con from ≤ resources.timestamp < to, del más reciente al más antiguo. Misma forma que latestReport de GET /api/v1/servers. Vacío si no hay muestras en el rango.',
  })
  reports!: LatestReportViewDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Valor para el parámetro before de la página siguiente; null si no hay más reportes en el rango.',
    example: null,
  })
  nextCursor!: string | null;
}

export class MetricStatisticsDto implements MetricStatisticsView {
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Promedio simple de las muestras del intervalo, redondeado a 2 decimales; null sin muestras.',
    example: 45.23,
  })
  avg!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Mínimo (2 decimales); null sin muestras.',
    example: 30.1,
  })
  min!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Máximo (2 decimales); null sin muestras.',
    example: 61.8,
  })
  max!: number | null;
}

export class StatisticsBucketDto implements StatisticsBucketView {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Inicio inclusivo efectivo del intervalo (recortado al rango pedido).',
    example: '2026-11-26T12:00:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Fin exclusivo efectivo del intervalo.',
    example: '2026-11-26T12:05:00.000Z',
  })
  to!: string;

  @ApiProperty({
    type: Boolean,
    description:
      'true si el rango pedido recorta el intervalo alineado (primer o último intervalo de un rango no alineado).',
    example: false,
  })
  partial!: boolean;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description: 'Muestras del intervalo; 0 si no hay ninguna.',
    example: 10,
  })
  count!: number;

  @ApiProperty({ type: () => MetricStatisticsDto, description: 'CPU (%)' })
  cpu!: MetricStatisticsDto;

  @ApiProperty({ type: () => MetricStatisticsDto, description: 'RAM (%)' })
  memory!: MetricStatisticsDto;

  @ApiProperty({ type: () => MetricStatisticsDto, description: 'Disco (%)' })
  disk!: MetricStatisticsDto;
}

export class StatisticsDto implements StatisticsView {
  @ApiProperty({ type: String, example: 'followup-local-01-pc-01' })
  daemonId!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Inicio inclusivo efectivo del rango [from, to).',
    example: '2026-11-26T12:00:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Fin exclusivo efectivo del rango.',
    example: '2026-11-26T13:00:00.000Z',
  })
  to!: string;

  @ApiProperty({ enum: STATISTICS_BUCKET_NAMES, example: '5m' })
  bucket!: StatisticsBucket;

  @ApiProperty({ type: () => HistoryAvailabilityDto })
  availability!: HistoryAvailabilityDto;

  @ApiProperty({
    type: () => [StatisticsBucketDto],
    description:
      'Todos los intervalos que toca el rango, en orden cronológico, incluidos los que no tienen muestras (count 0 y métricas null).',
  })
  buckets!: StatisticsBucketDto[];
}

// --- Completitud del monitoreo (EA3-A4) ------------------------------------------------------

const NULLABLE_COUNT = { type: 'integer', nullable: true, minimum: 0 } as const;

export class EvaluatedRangeDto {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Inicio inclusivo de la ventana evaluada: from si hay una muestra conservada anterior a from; si no, la primera muestra del rango.',
    example: '2026-11-29T10:00:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Fin exclusivo de la ventana evaluada: el menor entre to y el instante actual (extendido hasta justo después de una muestra adelantada).',
    example: '2026-11-29T11:00:00.000Z',
  })
  to!: string;
}

export class CompletenessGapDto implements CompletenessGap {
  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Última muestra antes del período (o el inicio de la ventana evaluada, si es posterior).',
    example: '2026-11-29T10:20:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description:
      'Muestra que cerró el período, o el fin de la ventana evaluada si sigue abierto.',
    example: '2026-11-29T10:25:00.000Z',
  })
  to!: string;

  @ApiProperty({ type: 'integer', minimum: 1, example: 300000 })
  durationMs!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
    description:
      'Muestras faltantes inferidas del intervalo declarado (solo dentro de la ventana evaluada).',
    example: 9,
  })
  missingSamples!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'Intervalo usado: el declarado por la muestra anterior; si cambió dentro del período, el mayor de los dos.',
    example: 30000,
  })
  intervalMs!: number;

  @ApiProperty({
    type: Boolean,
    description:
      'false si el período sigue abierto al final de la ventana evaluada (todavía sin un reporte que lo cierre).',
  })
  endedByReport!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'true si el intervalo declarado cambió dentro del período: sus faltantes son una estimación.',
  })
  intervalChanged!: boolean;
}

export class CompletenessDto implements CompletenessView {
  @ApiProperty({ type: String, example: 'followup-local-01-cam-01' })
  daemonId!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Inicio inclusivo efectivo del rango pedido [from, to).',
    example: '2026-11-29T10:00:00.000Z',
  })
  from!: string;

  @ApiProperty({
    ...ISO_UTC_DOC,
    description: 'Fin exclusivo efectivo del rango pedido.',
    example: '2026-11-29T11:00:00.000Z',
  })
  to!: string;

  @ApiProperty({
    type: () => EvaluatedRangeDto,
    nullable: true,
    description:
      'Ventana efectivamente evaluada; null si no se pudo evaluar nada del rango.',
  })
  evaluated!: EvaluatedRangeDto | null;

  @ApiProperty({
    enum: COMPLETENESS_EVALUATIONS,
    description:
      'full: se evaluó todo el rango. partial: solo la ventana evaluated (el historial empieza dentro del rango o el rango llega al futuro). ' +
      'indeterminate: no hay información suficiente o no se esperaba ninguna muestra; completenessPct es null.',
    example: 'full',
  })
  evaluation!: CompletenessEvaluation;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      'Medición: muestras conservadas con from ≤ resources.timestamp < to.',
    example: 108,
  })
  availableSamples!: number;

  @ApiProperty({
    ...NULLABLE_COUNT,
    description:
      'Inferencia: posiciones esperadas en la ventana evaluada según el intervalo declarado en cada reporte (coveredSamples + missingSamples). null si no se pudo evaluar.',
    example: 120,
  })
  expectedSamples!: number | null;

  @ApiProperty({
    ...NULLABLE_COUNT,
    description: 'Muestras disponibles que cubren una posición esperada.',
    example: 108,
  })
  coveredSamples!: number | null;

  @ApiProperty({
    ...NULLABLE_COUNT,
    description:
      'Muestras disponibles llegadas antes de medio intervalo desde la anterior: no cubren ninguna posición (no inflan el porcentaje).',
    example: 0,
  })
  additionalSamples!: number | null;

  @ApiProperty({
    ...NULLABLE_COUNT,
    description:
      'Posiciones esperadas sin muestra (nunca negativo). Lo descartado por la retención no se cuenta como faltante.',
    example: 12,
  })
  missingSamples!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 100,
    description:
      'coveredSamples / expectedSamples × 100, a 2 decimales; null sin muestras esperadas.',
    example: 90,
  })
  completenessPct!: number | null;

  @ApiProperty({
    type: [Number],
    description:
      'Intervalos (ms) declarados por las muestras usadas, incluida la anterior a from, de menor a mayor.',
    example: [30000],
  })
  declaredIntervalsMs!: number[];

  @ApiProperty({
    type: Boolean,
    description:
      'true si el intervalo cambió dentro de algún período: los faltantes de ese período son una estimación conservadora.',
  })
  estimated!: boolean;

  @ApiProperty({
    enum: COMPLETENESS_LIMITATIONS,
    isArray: true,
    description:
      'history-starts-within-range: sin muestras conservadas antes de from; la evaluación empieza en la primera del rango. ' +
      'no-history-for-range: sin muestras antes ni dentro del rango. range-extends-into-future: to es posterior al reloj de la API. ' +
      'interval-changed: algún período tiene faltantes estimados. no-expected-samples: la ventana es más corta que medio intervalo. ' +
      'history-since-process-start: almacenamiento en memoria; lo anterior al último inicio de la API no se conoce.',
    example: [],
  })
  limitations!: CompletenessLimitation[];

  @ApiProperty({
    type: () => [CompletenessGapDto],
    description: `Períodos sin reportes con al menos una muestra faltante, del más reciente al más antiguo; como máximo ${MAX_COMPLETENESS_GAPS}. Un período sin reportes no es una desconexión confirmada.`,
  })
  gaps!: CompletenessGapDto[];

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description: 'Total de períodos sin reportes.',
    example: 1,
  })
  gapCount!: number;

  @ApiProperty({
    type: Boolean,
    description: `true si hay más de ${MAX_COMPLETENESS_GAPS} períodos y gaps solo trae los más recientes.`,
  })
  gapsTruncated!: boolean;

  @ApiProperty({ type: () => HistoryAvailabilityDto })
  availability!: HistoryAvailabilityDto;
}
