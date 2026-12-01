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
import {
  AlertCursorError,
  type AlertPosition,
  normalizeAlertFilters,
  resolveAlertCursor,
} from './alert-cursor';
import { AlertListView, AlertsService } from './alerts.service';
import { AlertListDto } from './dto/alert-list.dto';
import { AlertQueryDto, DEFAULT_ALERTS_LIMIT } from './dto/alert-query.dto';

export const RANGE_MESSAGE = 'from no puede ser posterior a to';
/** EA3-A4: el período de solapamiento es semiabierto y no puede estar vacío. */
export const ACTIVE_RANGE_MESSAGE = 'activeFrom debe ser anterior a activeTo';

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
      'lectura en Authorization: Bearer; si no, es pública (demo local). Paginación por cursor (EA3-A3): si hay más ' +
      'alertas, nextCursor trae el valor para before; la página siguiente se pide con los mismos filtros. Sin cambios ' +
      'concurrentes no hay duplicados ni omisiones; no es una instantánea. Solapamiento (EA3-A4): activeFrom y activeTo ' +
      'devuelven las alertas activas en algún momento de [activeFrom, activeTo), aunque se detectaran antes.',
  })
  @ApiOkResponse({ type: AlertListDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Filtro con un valor inválido, parámetro desconocido o repetido, from posterior a to, activeFrom no anterior a ' +
      'activeTo, o un cursor (before) inválido o de otra consulta.',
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
    const { status, daemonId, kind, severity, from, to, limit, before } = query;
    const { activeFrom, activeTo } = query;
    if (
      from !== undefined &&
      to !== undefined &&
      Date.parse(from) > Date.parse(to)
    ) {
      throw new BadRequestException([RANGE_MESSAGE]);
    }
    if (
      activeFrom !== undefined &&
      activeTo !== undefined &&
      !(Date.parse(activeFrom) < Date.parse(activeTo))
    ) {
      throw new BadRequestException([ACTIVE_RANGE_MESSAGE]);
    }
    // EA3-A3: el cursor se valida después de los filtros y antes de consultar el almacenamiento.
    let after: AlertPosition | undefined;
    if (before !== undefined) {
      try {
        after = resolveAlertCursor(
          before,
          normalizeAlertFilters({
            status,
            daemonId,
            kind,
            severity,
            from,
            to,
            activeFrom,
            activeTo,
          }),
        );
      } catch (error) {
        if (error instanceof AlertCursorError) {
          throw new BadRequestException([error.message]);
        }
        throw error;
      }
    }
    return this.alertsService.list({
      status,
      daemonId,
      kind,
      severity,
      from,
      to,
      activeFrom,
      activeTo,
      limit: limit ?? DEFAULT_ALERTS_LIMIT,
      after,
    });
  }
}
