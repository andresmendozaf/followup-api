import { AlertStore, ExclusiveResult } from '../../src/storage/alert-store';
import { InMemoryAlertStore } from '../../src/storage/in-memory-alert-store';
import { StorageUnavailableError } from '../../src/storage/telemetry-store';

/**
 * AlertStore en memoria que puede fallar a pedido, como PostgreSQL caído justo después de
 * guardar un reporte. `inner` permite inspeccionar las alertas sin provocar el fallo.
 */
export class FlakyAlertStore implements AlertStore {
  failing = false;
  readonly inner = new InMemoryAlertStore();

  #check(): void {
    if (this.failing) {
      throw new StorageUnavailableError(
        'PostgreSQL no está disponible (simulado)',
      );
    }
  }

  openAlert(...args: Parameters<AlertStore['openAlert']>) {
    this.#check();
    return this.inner.openAlert(...args);
  }

  resolveAlert(...args: Parameters<AlertStore['resolveAlert']>) {
    this.#check();
    return this.inner.resolveAlert(...args);
  }

  listActiveAlerts(daemonId?: string) {
    this.#check();
    return this.inner.listActiveAlerts(daemonId);
  }

  listAlerts(...args: Parameters<AlertStore['listAlerts']>) {
    this.#check();
    return this.inner.listAlerts(...args);
  }

  runExclusive<T>(
    name: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveResult<T>> {
    return this.inner.runExclusive(name, work);
  }
}
