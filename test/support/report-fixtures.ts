import { StoredReport } from '../../src/storage/telemetry-store';

/** Instante fijo del reloj de la API en las pruebas. */
export const NOW = '2026-10-31T20:42:30.000Z';

type ReportBody = {
  schemaVersion: number;
  daemonId: string;
  sentAt: string;
  intervalMs: number;
  resources: {
    cpuUsagePercent: number;
    memoryUsagePercent: number;
    diskUsagePercent: number;
    timestamp: string;
  };
};

/** Cuerpo válido de POST /api/v1/reports, 5 s antes de NOW. */
export function reportBody(
  overrides: Partial<Omit<ReportBody, 'resources'>> & {
    resources?: Partial<ReportBody['resources']>;
  } = {},
): ReportBody {
  const { resources, ...root } = overrides;
  return {
    schemaVersion: 1,
    daemonId: 'followup-local-01',
    sentAt: '2026-10-31T20:42:25.012Z',
    intervalMs: 30000,
    ...root,
    resources: {
      cpuUsagePercent: 25.4,
      memoryUsagePercent: 89.3,
      diskUsagePercent: 9.5,
      timestamp: '2026-10-31T20:42:24.735Z',
      ...resources,
    },
  };
}

/**
 * Reporte ya normalizado, como lo recibe el almacenamiento.
 * `timestamp` y `receivedAt` se pueden indicar como texto ISO.
 */
export function storedReport(
  overrides: Partial<Omit<StoredReport, 'resources'>> & {
    resources?: Partial<StoredReport['resources']>;
  } = {},
): StoredReport {
  const { resources, ...root } = overrides;
  return {
    daemonId: 'followup-local-01',
    schemaVersion: 1,
    intervalMs: 30000,
    sentAt: '2026-10-31T20:42:25.012Z',
    receivedAt: NOW,
    clockSkewMs: 4988,
    ...root,
    resources: {
      cpuUsagePercent: 25.4,
      memoryUsagePercent: 89.3,
      diskUsagePercent: 9.5,
      timestamp: '2026-10-31T20:42:24.735Z',
      ...resources,
    },
  };
}

/** Marca de tiempo ISO desplazada `seconds` segundos (admite milésimas) respecto de una base. */
export function isoPlus(base: string, seconds: number): string {
  return new Date(Date.parse(base) + Math.round(seconds * 1000)).toISOString();
}
