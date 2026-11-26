import {
  computeServerStatus,
  type ConnectivityInput,
} from '../servers/server-status';

/**
 * Regla pura de conectividad para las alertas (B2). Reutiliza computeServerStatus, por lo
 * que conserva exactamente la política de GET /api/v1/servers:
 * - online  si now − lastContactAt ≤ intervalMs × 3 (el límite exacto es online)
 * - offline si now − lastContactAt > intervalMs × 3
 * No crea temporizadores ni guarda nada: `now` lo entrega quien la llama (reloj CLOCK).
 *
 * Resultado:
 * - open: el servidor está offline y no tenía una alerta de conectividad activa.
 * - keep-active: sigue offline con la alerta activa.
 * - resolve: volvió a online (hubo contacto nuevo) con la alerta activa.
 * - none: está online y no tenía alerta.
 */
export type ConnectivityAction = 'open' | 'keep-active' | 'resolve' | 'none';

export interface ConnectivityDecision {
  readonly action: ConnectivityAction;
  readonly status: 'online' | 'offline';
  /**
   * Instante en que el servidor pasa (o pasó) a offline: lastContactAt + intervalMs × 3.
   * Es el momento de detección propuesto para una alerta que se abre.
   */
  readonly offlineAt: string;
  /** Última comunicación: el momento de recuperación propuesto para una alerta que se resuelve. */
  readonly lastContactAt: string;
}

export function evaluateConnectivity(
  contact: ConnectivityInput,
  offlineAlertActive: boolean,
  now: Date,
): ConnectivityDecision {
  const { status, offlineAt } = computeServerStatus(contact, now);
  const action: ConnectivityAction =
    status === 'offline'
      ? offlineAlertActive
        ? 'keep-active'
        : 'open'
      : offlineAlertActive
        ? 'resolve'
        : 'none';
  return {
    action,
    status,
    offlineAt,
    lastContactAt: new Date(contact.lastContactAt).toISOString(),
  };
}
