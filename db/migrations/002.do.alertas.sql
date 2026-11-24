-- FollowUP · Migración 002: alertas persistentes (diseño B1, implementación B3).
--
-- Mismas reglas que la 001: solo hacia adelante, sin BEGIN/COMMIT, sin nombres de esquema ni
-- de roles (los permisos de followup_app llegan por ALTER DEFAULT PRIVILEGES) y sin valores
-- generados por la base: el id (UUID) y todos los instantes los calcula la API.
-- No modifica servers ni reports.

CREATE TABLE alerts (
  -- UUID generado por la API (crypto.randomUUID): no requiere secuencias ni permisos sobre ellas.
  id              uuid NOT NULL,
  daemon_id       text COLLATE "C" NOT NULL,
  -- cpu_high, memory_high y disk_high: anomalías de rendimiento. offline: conectividad.
  kind            text NOT NULL,
  severity        text NOT NULL,
  status          text NOT NULL,
  -- Rendimiento: receivedAt de la muestra que completó la racha elevada.
  -- Conectividad: offlineAt (lastContactAt + intervalMs × 3).
  detected_at     timestamptz NOT NULL,
  -- Rendimiento: receivedAt de la muestra que completó la racha normal.
  -- Conectividad: el primer contacto posterior a la detección.
  resolved_at     timestamptz,
  -- Valor de la métrica en la muestra que abrió la alerta y umbral aplicado (NULL en offline).
  observed_value  double precision,
  threshold       double precision,

  CONSTRAINT alerts_pkey PRIMARY KEY (id),
  -- Las alertas conservan el historial del servidor: no se puede borrar uno que tenga alertas.
  CONSTRAINT alerts_server_fkey FOREIGN KEY (daemon_id)
    REFERENCES servers (daemon_id) ON DELETE RESTRICT,
  CONSTRAINT alerts_kind CHECK (kind IN ('cpu_high', 'memory_high', 'disk_high', 'offline')),
  CONSTRAINT alerts_severity CHECK (severity IN ('warning', 'critical')),
  CONSTRAINT alerts_status CHECK (status IN ('active', 'resolved')),
  -- Activa sin fecha de resolución; resuelta con ella, nunca anterior a la detección.
  CONSTRAINT alerts_resolution CHECK ((status = 'active') = (resolved_at IS NULL)),
  CONSTRAINT alerts_resolved_after_detected CHECK (resolved_at IS NULL OR resolved_at >= detected_at),
  -- Rendimiento: valor y umbral obligatorios. Conectividad: ninguno de los dos.
  CONSTRAINT alerts_values CHECK (
    (kind = 'offline' AND observed_value IS NULL AND threshold IS NULL)
    OR (kind <> 'offline' AND observed_value IS NOT NULL AND threshold IS NOT NULL)
  ),
  CONSTRAINT alerts_observed_value_range CHECK (observed_value IS NULL OR observed_value BETWEEN 0 AND 100),
  CONSTRAINT alerts_threshold_range CHECK (threshold IS NULL OR threshold BETWEEN 0 AND 100)
);

-- A lo sumo una alerta activa de cada tipo por servidor, también con solicitudes simultáneas o
-- varias instancias de la API. Sirve además para buscar las alertas activas de un servidor.
CREATE UNIQUE INDEX alerts_one_active ON alerts (daemon_id, kind) WHERE status = 'active';
-- Historial de un servidor, de la más reciente a la más antigua.
CREATE INDEX alerts_by_server ON alerts (daemon_id, detected_at DESC);
-- Alertas activas o resueltas de todos los servidores, de la más reciente a la más antigua.
CREATE INDEX alerts_by_status ON alerts (status, detected_at DESC);

COMMENT ON TABLE alerts IS
  'Anomalías de rendimiento y pérdidas de conectividad. Historial completo: la purga de reports no las borra.';
