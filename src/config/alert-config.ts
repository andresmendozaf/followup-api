import type { AnomalyRulesConfig } from '../alerts/anomaly-rules';
import { EnvReader, integerInRange } from './env-reader';

/**
 * Configuración de la detección de anomalías y alertas (definida en B2). Se lee con cualquier
 * almacenamiento. Desde B3 la usan AlertsService, que evalúa cada reporte nuevo que es la muestra
 * más reciente de su dispositivo, y ConnectivitySweep, el barrido periódico de conectividad.
 */
export interface AlertConfig extends AnomalyRulesConfig {
  /** Cada cuánto ConnectivitySweep revisa la conectividad y recupera evaluaciones pendientes. */
  readonly sweepIntervalMs: number;
}

// Valores aprobados en B1 (DP2 y DP3). Comparación ≥: el escenario de carga alta del Daemon
// genera valores de 85,0 a 100.
export const DEFAULT_ALERT_CPU_THRESHOLD = 85;
export const DEFAULT_ALERT_MEMORY_THRESHOLD = 85;
export const DEFAULT_ALERT_DISK_THRESHOLD = 90;
export const DEFAULT_ALERT_OPEN_AFTER_SAMPLES = 5;
export const DEFAULT_ALERT_RESOLVE_AFTER_SAMPLES = 3;
export const DEFAULT_ALERT_SWEEP_INTERVAL_MS = 15_000;

// Umbral entero de 1 a 100: con 0 toda muestra estaría elevada y la alerta nunca se resolvería.
export const MIN_ALERT_THRESHOLD = 1;
export const MAX_ALERT_THRESHOLD = 100;
export const MIN_ALERT_SAMPLES = 1;
export const MAX_ALERT_SAMPLES = 100;
export const MIN_ALERT_SWEEP_INTERVAL_MS = 1_000;
export const MAX_ALERT_SWEEP_INTERVAL_MS = 3_600_000;

/** Variables de la detección de anomalías. */
export const ALERT_ENV_NAMES = [
  'ALERT_CPU_THRESHOLD',
  'ALERT_MEMORY_THRESHOLD',
  'ALERT_DISK_THRESHOLD',
  'ALERT_OPEN_AFTER_SAMPLES',
  'ALERT_RESOLVE_AFTER_SAMPLES',
  'ALERT_SWEEP_INTERVAL_MS',
] as const;

/** Lee la configuración de alertas; los problemas se agregan a la lista del lector. */
export function readAlertConfig(read: EnvReader): AlertConfig {
  const threshold = integerInRange(MIN_ALERT_THRESHOLD, MAX_ALERT_THRESHOLD);
  const samples = integerInRange(MIN_ALERT_SAMPLES, MAX_ALERT_SAMPLES);

  const thresholds = Object.freeze({
    cpu: read(
      'ALERT_CPU_THRESHOLD',
      String(DEFAULT_ALERT_CPU_THRESHOLD),
      threshold,
    ),
    memory: read(
      'ALERT_MEMORY_THRESHOLD',
      String(DEFAULT_ALERT_MEMORY_THRESHOLD),
      threshold,
    ),
    disk: read(
      'ALERT_DISK_THRESHOLD',
      String(DEFAULT_ALERT_DISK_THRESHOLD),
      threshold,
    ),
  });
  return Object.freeze({
    thresholds,
    openAfterSamples: read(
      'ALERT_OPEN_AFTER_SAMPLES',
      String(DEFAULT_ALERT_OPEN_AFTER_SAMPLES),
      samples,
    ),
    resolveAfterSamples: read(
      'ALERT_RESOLVE_AFTER_SAMPLES',
      String(DEFAULT_ALERT_RESOLVE_AFTER_SAMPLES),
      samples,
    ),
    sweepIntervalMs: read(
      'ALERT_SWEEP_INTERVAL_MS',
      String(DEFAULT_ALERT_SWEEP_INTERVAL_MS),
      integerInRange(MIN_ALERT_SWEEP_INTERVAL_MS, MAX_ALERT_SWEEP_INTERVAL_MS),
    ),
  });
}
