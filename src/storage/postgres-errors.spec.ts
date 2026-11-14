import {
  isRetryableError,
  isUnavailableError,
  toStorageError,
} from './postgres-errors';
import { StorageUnavailableError } from './telemetry-store';

function pgError(code: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`error ${code}`), { code, ...extra });
}

describe('errores de PostgreSQL', () => {
  describe('isUnavailableError: PostgreSQL no disponible por un motivo transitorio', () => {
    it.each([
      ['ECONNREFUSED', 'nadie escucha en el puerto'],
      ['ECONNRESET', 'conexión cortada'],
      ['ETIMEDOUT', 'tiempo de espera de red'],
      ['ENOTFOUND', 'nombre de host desconocido'],
      ['EPIPE', 'escritura en una conexión cerrada'],
      ['08006', 'connection_failure'],
      ['08P01', 'protocol_violation'],
      ['53300', 'too_many_connections'],
      ['57014', 'statement_timeout'],
      ['57P01', 'admin_shutdown'],
      ['57P03', 'cannot_connect_now'],
      ['58030', 'io_error'],
    ])('%s (%s)', (code) => {
      expect(isUnavailableError(pgError(code))).toBe(true);
    });

    it.each([
      'timeout exceeded when trying to connect',
      'Connection terminated unexpectedly',
      'Connection terminated due to connection timeout',
      'Query read timeout',
      'Cannot use a pool after calling end on the pool',
    ])('mensaje de pg sin código: %j', (message) => {
      expect(isUnavailableError(new Error(message))).toBe(true);
    });

    it('AggregateError de Node cuando fallan IPv6 e IPv4 (localhost)', () => {
      const error = new AggregateError([
        pgError('ECONNREFUSED'),
        pgError('ECONNREFUSED'),
      ]);
      expect(isUnavailableError(error)).toBe(true);
    });

    it.each([
      ['23505', 'unique_violation'],
      ['23514', 'check_violation'],
      ['23001', 'restrict_violation (ON DELETE RESTRICT)'],
      ['42P01', 'undefined_table'],
      ['42501', 'insufficient_privilege'],
      ['22P02', 'invalid_text_representation'],
      ['40001', 'serialization_failure (se reintenta, no es indisponibilidad)'],
    ])('no considera transitorio %s (%s)', (code) => {
      expect(isUnavailableError(pgError(code))).toBe(false);
    });

    it('no considera transitorio un error sin código ni mensaje conocido', () => {
      expect(isUnavailableError(new Error('algo inesperado'))).toBe(false);
      expect(isUnavailableError('texto')).toBe(false);
      expect(isUnavailableError(undefined)).toBe(false);
    });

    it('un mensaje parecido con un código SQL definido se clasifica por el código', () => {
      expect(
        isUnavailableError(
          pgError('23505', { message: 'Connection terminated' }),
        ),
      ).toBe(false);
    });
  });

  describe('isRetryableError', () => {
    it.each(['40001', '40P01'])('repite %s', (code) => {
      expect(isRetryableError(pgError(code))).toBe(true);
    });

    it.each(['23505', 'ECONNREFUSED', '57014'])('no repite %s', (code) => {
      expect(isRetryableError(pgError(code))).toBe(false);
    });
  });

  describe('toStorageError', () => {
    it('convierte la indisponibilidad en StorageUnavailableError con la causa original', () => {
      const original = pgError('ECONNREFUSED');
      const error = toStorageError(original, 'el guardado de un reporte');
      expect(error).toBeInstanceOf(StorageUnavailableError);
      expect(error.message).toBe(
        'PostgreSQL no está disponible (ECONNREFUSED) durante el guardado de un reporte',
      );
      expect(error.cause).toBe(original);
    });

    it('otros errores son defectos (500) y su mensaje no incluye los datos del texto original', () => {
      const original = pgError('23505', {
        message:
          'duplicate key value violates unique constraint "reports_pkey" Key (daemon_id)=(tienda-secreta)',
        constraint: 'reports_pkey',
      });
      const error = toStorageError(original, 'el guardado de un reporte');
      expect(error).not.toBeInstanceOf(StorageUnavailableError);
      expect(error.message).toBe(
        'Error de PostgreSQL (23505, restricción reports_pkey) durante el guardado de un reporte',
      );
      expect(error.message).not.toContain('tienda-secreta');
      expect(error.stack).not.toContain('tienda-secreta');
    });

    it('acepta errores sin código', () => {
      expect(toStorageError(new Error('x'), 'una consulta').message).toBe(
        'Error de PostgreSQL (sin código) durante una consulta',
      );
    });
  });
});
