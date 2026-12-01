import {
  Body,
  Controller,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { DaemonApiKeyGuard } from '../auth/daemon-api-key.guard';
import { DAEMON_API_KEY_SECURITY } from '../common/openapi';
import {
  ErrorResponseDto,
  SimpleErrorResponseDto,
} from '../common/error-response.dto';
import { ReportReceiptDto } from './dto/report-receipt.dto';
import { ServerReportDto } from './dto/server-report.dto';
import { ReportReceipt, ReportsService } from './reports.service';

const REPORT_EXAMPLE = {
  schemaVersion: 1,
  daemonId: 'followup-local-01',
  sentAt: '2026-10-31T20:42:25.012Z',
  intervalMs: 30000,
  resources: {
    cpuUsagePercent: 25.4,
    memoryUsagePercent: 89.3,
    diskUsagePercent: 9.5,
    timestamp: '2026-10-31T20:42:24.735Z',
  },
};

function errorExample(
  statusCode: number,
  error: string,
  message: string[],
): { statusCode: number; error: string; message: string[] } {
  return { statusCode, error, message };
}

@ApiTags('reports')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  /** 201 si el reporte es nuevo; 200 si es un duplicado idéntico de uno ya guardado. */
  @Post()
  @UseGuards(DaemonApiKeyGuard)
  @ApiBearerAuth(DAEMON_API_KEY_SECURITY)
  @ApiOperation({
    summary: 'Recibir el reporte de un Daemon',
    description:
      'Valida el reporte (contrato versión 1), aplica las reglas temporales con el reloj de la API y lo guarda. ' +
      'La muestra se identifica por daemonId + resources.timestamp: un reenvío idéntico es un duplicado (200) y ' +
      'una muestra repetida con métricas distintas es un conflicto (409). Un reporte desordenado se guarda sin ' +
      'reemplazar la última medición. Requiere la clave compartida DAEMON_API_KEY.',
  })
  @ApiBody({
    type: ServerReportDto,
    examples: { reporte: { value: REPORT_EXAMPLE } },
  })
  @ApiCreatedResponse({
    type: ReportReceiptDto,
    description: 'Reporte nuevo guardado.',
  })
  @ApiOkResponse({
    type: ReportReceiptDto,
    description:
      'Duplicado idéntico: no se guarda de nuevo, pero renueva la última comunicación. receivedAt es la del original.',
    example: {
      daemonId: 'followup-local-01',
      measuredAt: '2026-10-31T20:42:24.735Z',
      receivedAt: '2026-10-31T20:42:30.000Z',
      outcome: 'duplicate',
      latest: true,
    },
  })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Cuerpo que no cumple el contrato: tipos, rangos, campos obligatorios, fechas o propiedades desconocidas. ' +
      'Un cuerpo que no es JSON válido recibe el único mensaje "El cuerpo de la solicitud no contiene un JSON válido.", ' +
      'sin detalles del analizador ni el contenido recibido.',
    example: errorExample(400, 'Bad Request', [
      'intervalMs debe ser un entero entre 1000 y 86400000',
    ]),
  })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description:
      'Clave ausente o incorrecta. Se evalúa antes que el cuerpo. Incluye el encabezado WWW-Authenticate: Bearer.',
    example: errorExample(401, 'Unauthorized', [
      'Se requiere una clave válida en el encabezado Authorization: Bearer <clave>',
    ]),
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'La misma muestra ya existe con métricas distintas.',
    example: errorExample(409, 'Conflict', [
      'Ya existe un reporte de followup-local-01 con resources.timestamp 2026-10-31T20:42:24.735Z y métricas distintas',
    ]),
  })
  @ApiPayloadTooLargeResponse({
    type: SimpleErrorResponseDto,
    description:
      'Cuerpo mayor a 100 KB (102 400 bytes, límite explícito de la API). Se evalúa antes que la clave y que el contrato.',
  })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponseDto,
    description:
      'Reglas temporales: muestra posterior a sentAt, fechas más de 5 min en el futuro, muestra con más de 24 h, ' +
      'o muestra anterior a todo el historial retenido.',
    example: errorExample(422, 'Unprocessable Entity', [
      'sentAt está más de 5 minutos en el futuro respecto del reloj de la API',
    ]),
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description:
      'Se alcanzó el máximo de servidores (MAX_SERVERS) y el daemonId es nuevo, o el almacenamiento (PostgreSQL) ' +
      'no está disponible temporalmente. Se puede reintentar: si el reporte ya se había guardado, el reintento ' +
      'responde 200 (duplicado).',
    example: errorExample(503, 'Service Unavailable', [
      'Se alcanzó el máximo de servidores admitidos; no se pueden registrar servidores nuevos',
    ]),
  })
  @ApiInternalServerErrorResponse({
    type: SimpleErrorResponseDto,
    description: 'Fallo inesperado; no expone detalles internos.',
  })
  async receive(
    @Body() report: ServerReportDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReportReceipt> {
    const receipt = await this.reportsService.receive(report);
    response.status(
      receipt.outcome === 'created' ? HttpStatus.CREATED : HttpStatus.OK,
    );
    return receipt;
  }
}
