import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config.module';
import { AlertsService, SweepResult } from './alerts.service';

/**
 * Barrido periódico de alertas (B3): cada ALERT_SWEEP_INTERVAL_MS reevalúa todos los servidores.
 * - Detecta los servidores offline aunque no lleguen reportes y resuelve las alertas offline
 *   de los que volvieron a comunicarse.
 * - Recupera las evaluaciones de rendimiento que fallaron o quedaron pendientes.
 * Se ejecuta una vez al terminar el arranque (recuperación después de un reinicio) y luego de
 * forma periódica. El tiempo lo da CLOCK, a través de AlertsService. Un fallo nunca afecta a la
 * API: se registra y se reintenta en la próxima ejecución.
 */
@Injectable()
export class ConnectivitySweep
  implements OnApplicationBootstrap, OnModuleDestroy
{
  readonly #logger = new Logger('ConnectivitySweep');
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<SweepResult> | undefined;
  #stopped = false;

  constructor(
    private readonly alerts: AlertsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // Después de onModuleInit: con PostgreSQL, la base ya respondió y el esquema está verificado.
  onApplicationBootstrap(): void {
    void this.#scheduled();
    this.#timer = setInterval(
      () => void this.#scheduled(),
      this.config.alerts.sweepIntervalMs,
    );
    // El temporizador no mantiene vivo el proceso.
    this.#timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running?.catch(() => {});
  }

  /** Un barrido; si ya hay uno en curso en esta instancia, devuelve ese mismo. */
  runOnce(): Promise<SweepResult> {
    this.#running ??= this.alerts.sweep().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #scheduled(): Promise<void> {
    if (this.#stopped) return;
    try {
      const result = await this.runOnce();
      if (result.skipped) {
        this.#logger.debug('Barrido omitido: otra instancia está barriendo');
      } else if (result.failures > 0) {
        this.#logger.warn(
          `Barrido con ${result.failures} servidores sin evaluar de ${result.servers}; se reintentará`,
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#logger.warn(
        `El barrido de alertas falló y se reintentará en la próxima ejecución: ${reason}`,
      );
    }
  }
}
