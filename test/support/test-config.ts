import { AppConfig, loadAppConfig } from '../../src/config/app-config';

/** Clave ficticia, exclusiva de las pruebas automatizadas. No es un secreto real. */
export const TEST_API_KEY = 'prueba-clave-ficticia-0123456789-abcdefXYZ';

export const AUTH_HEADER = `Bearer ${TEST_API_KEY}`;

/** Clave de lectura ficticia (DASHBOARD_API_KEY), exclusiva de las pruebas. No es un secreto real. */
export const TEST_DASHBOARD_KEY =
  'lectura-ficticia-de-prueba-9876543210-QRSTuvw';

export const DASHBOARD_AUTH_HEADER = `Bearer ${TEST_DASHBOARD_KEY}`;

/**
 * Configuración de la API para las pruebas, con la clave de prueba y los cambios indicados.
 * Usa STORAGE=memory salvo que `env` indique otra cosa: npm test y test:e2e no necesitan
 * PostgreSQL aunque el valor predeterminado de la API sea postgres.
 */
export function testConfig(
  env: Record<string, string> = {},
  overrides: Partial<AppConfig> = {},
): AppConfig {
  return {
    ...loadAppConfig({
      DAEMON_API_KEY: TEST_API_KEY,
      STORAGE: 'memory',
      ...env,
    }),
    ...overrides,
  };
}
