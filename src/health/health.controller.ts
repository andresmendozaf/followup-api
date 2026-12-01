import { Controller, Get, HttpCode, Inject } from '@nestjs/common';
import {
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  ErrorResponseDto,
  SimpleErrorResponseDto,
} from '../common/error-response.dto';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../common/storage-unavailable.filter';
import {
  TELEMETRY_STORE,
  type TelemetryStore,
} from '../storage/telemetry-store';

/** Cuerpo de GET /api/v1/health: solo el estado, sin versiones ni detalles internos. */
export class HealthDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' })
  status!: 'ok';
}

/**
 * Salud operativa (EA3-A5, DEC-10). Público a propósito (monitoreo local), sin clave: no expone
 * datos, versiones, configuración ni credenciales. 200 si el almacenamiento responde; 503 (con el
 * contrato existente de StorageUnavailableFilter) si no. Solo lee: una consulta trivial.
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(TELEMETRY_STORE) private readonly store: TelemetryStore,
  ) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Salud operativa de la API',
    description:
      'Público y sin parámetros. 200 { "status": "ok" } si la API y su almacenamiento responden; 503 si el ' +
      'almacenamiento no está disponible. No informa versiones, configuración ni detalles internos.',
  })
  @ApiOkResponse({ type: HealthDto })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description: 'El almacenamiento (PostgreSQL) no responde.',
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
  async check(): Promise<HealthDto> {
    await this.store.ping();
    return { status: 'ok' };
  }
}
