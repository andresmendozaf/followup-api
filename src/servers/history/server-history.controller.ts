import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiExtension,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ReadApiKeyGuard } from '../../auth/read-api-key.guard';
import {
  ErrorResponseDto,
  SimpleErrorResponseDto,
} from '../../common/error-response.dto';
import { READ_ACCESS_EXTENSION } from '../../common/openapi';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../../common/storage-unavailable.filter';
import {
  MAX_COMPLETENESS_GAPS,
  MAX_COMPLETENESS_SAMPLES,
} from './completeness-rules';
import { MAX_STATISTICS_BUCKETS } from './history-rules';
import {
  CompletenessQueryDto as CompletenessQuery,
  DeviceParamsDto as Device,
  ReportHistoryQueryDto as ReportsQuery,
  StatisticsQueryDto as StatsQuery,
} from './history-query.dto';
import {
  CompletenessDto,
  ReportHistoryDto,
  StatisticsDto,
} from './history-response.dto';
import { ServerHistoryService } from './server-history.service';

// Respuestas comunes de los dos endpoints históricos. Se declaran antes de la clase porque los
// decoradores se evalúan al definirla.
const HISTORY_BAD_REQUEST = {
  type: ErrorResponseDto,
  description:
    'daemonId con formato inválido, fecha inválida, from ≥ to, limit fuera de rango, bucket desconocido, más intervalos que ' +
    'el máximo, cursor inválido o de otra consulta, período de completitud mayor que 31 días o con demasiadas muestras, ' +
    'o parámetro desconocido o repetido.',
  example: {
    statusCode: 400,
    error: 'Bad Request',
    message: ['from debe ser anterior a to'],
  },
};

const DEVICE_NOT_FOUND = {
  type: ErrorResponseDto,
  description:
    'El dispositivo no existe (nunca envió un reporte aceptado). Uno registrado sin muestras en el rango responde 200.',
  example: {
    statusCode: 404,
    error: 'Not Found',
    message: [
      'No existe el dispositivo followup-local-01-pc-09: no ha enviado ningún reporte aceptado',
    ],
  },
};

const STORAGE_UNAVAILABLE = {
  type: ErrorResponseDto,
  description:
    'El almacenamiento (PostgreSQL) no está disponible temporalmente.',
  example: {
    statusCode: 503,
    error: 'Service Unavailable',
    message: [STORAGE_UNAVAILABLE_MESSAGE],
  },
};

const INTERNAL_ERROR = {
  type: SimpleErrorResponseDto,
  description: 'Fallo inesperado; no expone detalles internos.',
};

/**
 * Histórico y estadísticas por dispositivo (EA3-A2), bajo /api/v1/servers/:daemonId/…, con el
 * mismo acceso de lectura que GET /api/v1/servers (ReadApiKeyGuard). Solo lee.
 *
 * Las firmas de los métodos y el constructor caben en una línea a propósito: así TypeScript emite
 * cada __metadata("design:paramtypes", …) en una sola línea, que es lo que espera la comprobación
 * de vigencia de dist/ de las demostraciones del Daemon (scripts/lib/demo-utils.mjs).
 */
@ApiTags('servers')
@Controller('servers')
export class ServerHistoryController {
  constructor(private readonly history: ServerHistoryService) {}

  @Get(':daemonId/reports')
  @UseGuards(ReadApiKeyGuard)
  @ApiExtension(READ_ACCESS_EXTENSION, true)
  @ApiOperation({
    summary: 'Histórico de reportes de un dispositivo',
    description:
      'Devuelve los reportes con from ≤ resources.timestamp < to (rango semiabierto), del más reciente al más antiguo, ' +
      'paginados con un cursor exclusivo (before = nextCursor de la página anterior). Sin from ni to: las últimas 24 h ' +
      'según el reloj de la API. Solo lee: no crea dispositivos. Mismo acceso de lectura que GET /api/v1/servers.',
  })
  @ApiOkResponse({ type: ReportHistoryDto })
  @ApiBadRequestResponse(HISTORY_BAD_REQUEST)
  @ApiNotFoundResponse(DEVICE_NOT_FOUND)
  @ApiServiceUnavailableResponse(STORAGE_UNAVAILABLE)
  @ApiInternalServerErrorResponse(INTERNAL_ERROR)
  reports(@Param() device: Device, @Query() query: ReportsQuery) {
    return this.history.reports(device.daemonId, query);
  }

  @Get(':daemonId/statistics')
  @UseGuards(ReadApiKeyGuard)
  @ApiExtension(READ_ACCESS_EXTENSION, true)
  @ApiOperation({
    summary: 'Estadísticas de CPU, RAM y disco por intervalos',
    description:
      'Agrupa las muestras con from ≤ resources.timestamp < to en intervalos de duración fija alineados en UTC y devuelve ' +
      'por intervalo la cantidad de muestras y el promedio, mínimo y máximo de cada métrica (2 decimales). Incluye los ' +
      `intervalos sin muestras (count 0 y métricas null). Como máximo ${MAX_STATISTICS_BUCKETS} intervalos. Sin from ni to: ` +
      'las últimas 24 h; bucket por defecto 15m. Solo lee. Mismo acceso de lectura que GET /api/v1/servers.',
  })
  @ApiOkResponse({ type: StatisticsDto })
  @ApiBadRequestResponse(HISTORY_BAD_REQUEST)
  @ApiNotFoundResponse(DEVICE_NOT_FOUND)
  @ApiServiceUnavailableResponse(STORAGE_UNAVAILABLE)
  @ApiInternalServerErrorResponse(INTERNAL_ERROR)
  statistics(@Param() device: Device, @Query() query: StatsQuery) {
    return this.history.statistics(device.daemonId, query);
  }

  @Get(':daemonId/completeness')
  @UseGuards(ReadApiKeyGuard)
  @ApiExtension(READ_ACCESS_EXTENSION, true)
  @ApiOperation({
    summary: 'Completitud del monitoreo de un dispositivo (EA3-A4)',
    description:
      'Compara las muestras conservadas con from ≤ resources.timestamp < to con las esperadas según el intervalo que el ' +
      'Daemon declaró en cada reporte (tolerancia de medio intervalo). availableSamples es una medición; expectedSamples y ' +
      'missingSamples son una inferencia. Lo descartado por la retención nunca cuenta como faltante: sin una muestra ' +
      'conservada anterior a from, la evaluación empieza en la primera del rango (partial) o es indeterminada. Sin from ' +
      'ni to: las últimas 24 h; como máximo 31 días y ' +
      `${MAX_COMPLETENESS_SAMPLES} muestras, y ${MAX_COMPLETENESS_GAPS} períodos sin reportes detallados. Solo lee: no ` +
      'crea dispositivos ni alertas. Mismo acceso de lectura que GET /api/v1/servers.',
  })
  @ApiOkResponse({ type: CompletenessDto })
  @ApiBadRequestResponse(HISTORY_BAD_REQUEST)
  @ApiNotFoundResponse(DEVICE_NOT_FOUND)
  @ApiServiceUnavailableResponse(STORAGE_UNAVAILABLE)
  @ApiInternalServerErrorResponse(INTERNAL_ERROR)
  completeness(@Param() device: Device, @Query() query: CompletenessQuery) {
    return this.history.completeness(device.daemonId, query);
  }
}
