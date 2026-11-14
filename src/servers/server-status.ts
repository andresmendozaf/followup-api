/** Intervalos sin comunicación que se toleran antes de considerar caído a un servidor. */
export const OFFLINE_AFTER_MISSED_INTERVALS = 3;

/**
 * Conectividad de reportes del servidor: indica si su Daemon sigue comunicándose
 * con la API, no necesariamente la salud física del hardware.
 */
export type ServerStatus = 'online' | 'offline';

export interface ConnectivityInput {
  /** Última comunicación según el reloj de la API (ISO 8601 UTC). */
  readonly lastContactAt: string;
  /** Intervalo declarado por el Daemon en esa comunicación. */
  readonly intervalMs: number;
}

export interface Connectivity {
  readonly status: ServerStatus;
  /**
   * Momento en que el servidor pasa (o pasó) a offline si no vuelve a comunicarse:
   * lastContactAt + intervalMs × OFFLINE_AFTER_MISSED_INTERVALS.
   */
  readonly offlineAt: string;
}

/**
 * Regla de estado, calculada en cada consulta y nunca almacenada:
 * - online  si now − lastContactAt ≤ intervalMs × 3
 * - offline si now − lastContactAt > intervalMs × 3
 * Usa solo tiempos del reloj de la API; sentAt y resources.timestamp no intervienen.
 */
export function computeServerStatus(
  { lastContactAt, intervalMs }: ConnectivityInput,
  now: Date,
): Connectivity {
  const offlineAtMs =
    Date.parse(lastContactAt) + intervalMs * OFFLINE_AFTER_MISSED_INTERVALS;
  return {
    status: now.getTime() <= offlineAtMs ? 'online' : 'offline',
    offlineAt: new Date(offlineAtMs).toISOString(),
  };
}
