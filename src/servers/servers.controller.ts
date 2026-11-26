import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiExtension,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  ErrorResponseDto,
  SimpleErrorResponseDto,
} from '../common/error-response.dto';
import { ReadApiKeyGuard } from '../auth/read-api-key.guard';
import { READ_ACCESS_EXTENSION } from '../common/openapi';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../common/storage-unavailable.filter';
import { ServerListDto } from './dto/server-list.dto';
import { ServerListView, ServersService } from './servers.service';

@ApiTags('servers')
@Controller('servers')
export class ServersController {
  constructor(private readonly serversService: ServersService) {}

  /** Servidores que han reportado al menos una vez, con su estado calculado al consultar. */
  @Get()
  // B4: público salvo que DASHBOARD_API_KEY esté configurada (lectura opcional).
  @UseGuards(ReadApiKeyGuard)
  @ApiExtension(READ_ACCESS_EXTENSION, true)
  @ApiOperation({
    summary: 'Listar los servidores y su estado de conectividad',
    description:
      'Devuelve los servidores con al menos un reporte aceptado y su última medición. El estado se calcula en ' +
      'cada consulta con el reloj de la API (online si now − lastContactAt ≤ intervalMs × 3) y representa la ' +
      'conectividad de los reportes, no la salud física del hardware. Si la API tiene configurada DASHBOARD_API_KEY, ' +
      'exige esa clave de lectura en Authorization: Bearer; si no, es pública (demo local).',
  })
  @ApiOkResponse({ type: ServerListDto })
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
  list(): Promise<ServerListView> {
    return this.serversService.list();
  }
}
