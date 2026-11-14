import { MIN_REPORT_RETENTION_DAYS } from '../config/postgres-config';
import {
  MAX_FUTURE_SKEW_MS,
  MAX_REPORT_AGE_MS,
} from '../reports/reports.service';

// Invariante de D7 (R7): las reglas temporales de la API rechazan antes de llegar al
// almacenamiento toda muestra que pudiera estar fuera de la retención. Si alguien amplía la
// ventana de aceptación o reduce la retención mínima, esta prueba lo advierte.
describe('retención y ventana de aceptación', () => {
  const DAY_MS = 24 * 60 * 60_000;

  it('la retención mínima cubre la antigüedad máxima aceptada (24 h)', () => {
    expect(MIN_REPORT_RETENTION_DAYS * DAY_MS).toBeGreaterThanOrEqual(
      MAX_REPORT_AGE_MS,
    );
  });

  it('una muestra aceptada, incluso con el reloj del Daemon adelantado, nunca es anterior al corte', () => {
    // Muestra más antigua aceptable: now − 24 h. Corte con la retención mínima: now − 1 día.
    const now = Date.parse('2026-11-02T12:00:00.000Z');
    const oldestAccepted = now - MAX_REPORT_AGE_MS;
    const cutoff = now - MIN_REPORT_RETENTION_DAYS * DAY_MS;
    // La purga borra solo lo estrictamente anterior al corte.
    expect(oldestAccepted < cutoff).toBe(false);
    expect(MAX_FUTURE_SKEW_MS).toBeLessThan(DAY_MS);
  });
});
