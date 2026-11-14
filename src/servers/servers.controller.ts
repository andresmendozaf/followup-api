import { Controller, Get } from '@nestjs/common';
import {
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
import { STORAGE_UNAVAILABLE_MESSAGE } from '../common/storage-unavailable.filter';
import { ServerListDto } from './dto/server-list.dto';
import { ServerListView, ServersService } from './servers.service';

@ApiTags('servers')
@Controller('servers')
export class ServersController {
  constructor(private readonly serversService: ServersService) {}

  /** Servidores que han reportado al menos una vez, con su estado calculado al consultar. */
  @Get()
  @ApiOperation({
    summary: 'Listar los servidores y su estado de conectividad',
    description:
      'Devuelve los servidores con al menos un reporte aceptado y su última medición. El estado se calcula en ' +
      'cada consulta con el reloj de la API (online si now − lastContactAt ≤ intervalMs × 3) y representa la ' +
      'conectividad de los reportes, no la salud física del hardware. Sin autenticación solo para la demo local.',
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
