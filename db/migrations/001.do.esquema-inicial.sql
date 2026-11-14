-- FollowUP · Migración 001: esquema inicial (diseño A2.0, decisión D1).
--
-- Reglas de las migraciones (D3 y N2):
-- - Solo hacia adelante: una corrección es una migración nueva; nunca se edita una aplicada
--   (Postgrator compara su md5 y se detiene si cambió).
-- - Sin BEGIN ni COMMIT: `npm run db:migrate` ejecuta todas las pendientes en una sola
--   transacción, con un bloqueo consultivo. Por eso tampoco se usa CREATE INDEX CONCURRENTLY.
-- - Sin nombres de esquema ni de roles: se crean en el search_path de quien migra (public en la
--   base real, un esquema temporal en las pruebas) y los permisos llegan por ALTER DEFAULT PRIVILEGES.
-- - Sin DEFAULT now(): todos los instantes los calcula la API con su reloj inyectable (CLOCK).

CREATE TABLE servers (
  -- COLLATE "C": el mismo orden que la API (unidades de código), independiente del locale.
  daemon_id       text COLLATE "C" NOT NULL,
  -- receivedAt del primer reporte aceptado.
  first_seen_at   timestamptz NOT NULL,
  -- Mayor receivedAt registrado (D6): nunca retrocede.
  last_contact_at timestamptz NOT NULL,
  -- Intervalo declarado en esa última comunicación.
  interval_ms     integer NOT NULL,

  CONSTRAINT servers_pkey PRIMARY KEY (daemon_id),
  CONSTRAINT servers_daemon_id_format CHECK (daemon_id ~ '^[A-Za-z0-9._-]{1,64}$'),
  CONSTRAINT servers_interval_ms_range CHECK (interval_ms BETWEEN 1000 AND 86400000),
  CONSTRAINT servers_contact_after_first_seen CHECK (last_contact_at >= first_seen_at)
);

CREATE TABLE reports (
  daemon_id            text COLLATE "C" NOT NULL,
  -- resources.timestamp: identifica la muestra junto con daemon_id.
  measured_at          timestamptz NOT NULL,
  sent_at              timestamptz NOT NULL,
  received_at          timestamptz NOT NULL,
  interval_ms          integer NOT NULL,
  -- integer y no bigint: pg devuelve bigint como texto. El dominio está acotado por las
  -- reglas temporales a [-300000, 86400000] ms.
  clock_skew_ms        integer NOT NULL,
  schema_version       smallint NOT NULL,
  -- double precision representa exactamente un number de JavaScript (detección de conflictos).
  cpu_usage_percent    double precision NOT NULL,
  memory_usage_percent double precision NOT NULL,
  disk_usage_percent   double precision NOT NULL,

  -- Clave de idempotencia; su índice sirve también al historial, a la última muestra y a la purga.
  CONSTRAINT reports_pkey PRIMARY KEY (daemon_id, measured_at),
  CONSTRAINT reports_server_fkey FOREIGN KEY (daemon_id)
    REFERENCES servers (daemon_id) ON DELETE RESTRICT,
  CONSTRAINT reports_interval_ms_range CHECK (interval_ms BETWEEN 1000 AND 86400000),
  CONSTRAINT reports_schema_version CHECK (schema_version IN (1)),
  CONSTRAINT reports_cpu_range CHECK (cpu_usage_percent BETWEEN 0 AND 100),
  CONSTRAINT reports_memory_range CHECK (memory_usage_percent BETWEEN 0 AND 100),
  CONSTRAINT reports_disk_range CHECK (disk_usage_percent BETWEEN 0 AND 100),
  CONSTRAINT reports_measured_not_after_sent CHECK (measured_at <= sent_at)
);

COMMENT ON TABLE servers IS
  'Servidores con al menos un reporte aceptado. El estado online/offline se calcula al consultar.';
COMMENT ON TABLE reports IS
  'Una fila por muestra (daemon_id, measured_at). Retención por tiempo (D7, purga en A2.6).';
