import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiExtension,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ReadApiKeyGuard } from '../auth/read-api-key.guard';
import {
  ErrorResponseDto,
  SimpleErrorResponseDto,
} from '../common/error-response.dto';
import { READ_ACCESS_EXTENSION } from '../common/openapi';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../common/storage-unavailable.filter';
import { AlertListView, AlertsService } from './alerts.service';
import { AlertListDto } from './dto/alert-list.dto';
import { AlertQueryDto, DEFAULT_ALERTS_LIMIT } from './dto/alert-query.dto';

export const RANGE_MESSAGE = 'from no puede ser posterior a to';

@ApiTags('alerts')
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alertsService: AlertsService) {}

  /** Alertas activas e históricas, con filtros combinables. Solo lectura. */
  @Get()
  @UseGuards(ReadApiKeyGuard)
  @ApiExtension(READ_ACCESS_EXTENSION, true)
  @ApiOperation({
    summary: 'Consultar alertas activas e históricas',
    description:
      'Devuelve las alertas de rendimiento (cpu_high, memory_high, disk_high) y de conectividad (offline) que ' +
      'cumplen todos los filtros indicados, de la detección más reciente a la más antigua. Solo lee: consultar ' +
      'no abre, resuelve ni modifica alertas. Si la API tiene configurada DASHBOARD_API_KEY, exige esa clave de ' +
      'lectura en Authorization: Bearer; si no, es pública (demo local).',
  })
  @ApiOkResponse({ type: AlertListDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Filtro con un valor inválido, parámetro desconocido o repetido, o from posterior a to.',
    example: {
      statusCode: 400,
      error: 'Bad Request',
      message: ['status debe ser uno de: active, resolved'],
    },
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description:
      'El almacenamiento (PostgreSQL) no está disponible temporalmente.',
    example: {
      statusCode: 503,
      error: 'Service Unavailable',
      message: [STORAGE_UNAVAILABLE_MESSAGE],
    },
  })
  @ApiInternalServerErrorResponse({
    type: SimpleErrorResponseDto,
    description: 'Fallo inesperado; no expone detalles internos.',
  })
  list(@Query() query: AlertQueryDto): Promise<AlertListView> {
    const { status, daemonId, kind, severity, from, to, limit } = query;
    if (
      from !== undefined &&
      to !== undefined &&
      Date.parse(from) > Date.parse(to)
    ) {
      throw new BadRequestException([RANGE_MESSAGE]);
    }
    return this.alertsService.list({
      status,
      daemonId,
      kind,
      severity,
      from,
      to,
      limit: limit ?? DEFAULT_ALERTS_LIMIT,
    });
  }
}
