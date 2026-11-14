import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { StorageUnavailableError } from '../storage/telemetry-store';

export const STORAGE_UNAVAILABLE_MESSAGE =
  'El almacenamiento no está disponible temporalmente; intente de nuevo más tarde';

/**
 * Respuesta controlada cuando PostgreSQL no está disponible (A2.5, D9): 503 con el mismo
 * formato que los demás errores de la API y sin detalles internos. El Daemon puede
 * reintentar: si el reporte sí se había guardado, el reintento resulta en un duplicado.
 */
@Catch(StorageUnavailableError)
export class StorageUnavailableFilter implements ExceptionFilter {
  readonly #logger = new Logger('Storage');

  catch(exception: StorageUnavailableError, host: ArgumentsHost): void {
    // El mensaje solo contiene la operación y el código del error, nunca datos ni credenciales.
    this.#logger.warn(`Respuesta 503: ${exception.message}`);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.SERVICE_UNAVAILABLE)
      .json({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Service Unavailable',
        message: [STORAGE_UNAVAILABLE_MESSAGE],
      });
  }
}
