-- FollowUP · Preparación única de PostgreSQL (A2.3): roles y bases de datos.
--
-- La ejecuta la persona responsable, con un superusuario, desde psql:
--   & "C:\Program Files\PostgreSQL\19\bin\psql.exe" -h localhost -U postgres -d postgres -f db\setup\001-roles-y-bases.sql
-- o, con las credenciales locales de demostración del .env:  .\scripts\preparar-postgres.ps1
--
-- - No contiene contraseñas: \password las pide por teclado y psql envía al servidor solo su
--   hash SCRAM-SHA-256, nunca el texto. Opcionalmente se leen de variables de entorno (sección 0).
-- - Se ejecuta una sola vez. Ante cualquier error se detiene (ON_ERROR_STOP); las comprobaciones
--   previas se hacen antes de crear nada, y las finales verifican cada permiso.
-- - No es una migración de Postgrator: crea lo que las migraciones necesitan para existir.
--
-- Resultado:
--   followup       (dueño followup_migrator): base real. followup_app solo lee y escribe datos.
--   followup_test  (dueño followup_tester):  pruebas automatizadas (esquemas temporales) y la
--                  prueba de persistencia con la API real, que usa followup_app como en producción.

\set ON_ERROR_STOP on

-- 0. Comprobaciones previas: no se crea nada si fallan.

-- Contraseñas. Si existen las tres variables de entorno FOLLOWUP_CLAVE_MIGRATOR, FOLLOWUP_CLAVE_APP
-- y FOLLOWUP_CLAVE_TESTER (las define scripts/preparar-postgres.ps1 con las credenciales locales de
-- demostración del .env, sin pasarlas por la línea de comandos), se asignan con ALTER ROLE: el
-- servidor las guarda como hash SCRAM-SHA-256, pero el texto viaja en la sentencia. Si no existe
-- ninguna, \password las pide por teclado y solo envía el hash. Si faltan algunas, se detiene.
\getenv clave_migrator FOLLOWUP_CLAVE_MIGRATOR
\getenv clave_app FOLLOWUP_CLAVE_APP
\getenv clave_tester FOLLOWUP_CLAVE_TESTER
\if :{?clave_migrator}
  \if :{?clave_app}
    \if :{?clave_tester}
      \set claves_entorno 1
    \else
      \echo 'Falta FOLLOWUP_CLAVE_TESTER: defina las tres variables o ninguna'
      SELECT 1/0 AS faltan_variables;
    \endif
  \else
    \echo 'Falta FOLLOWUP_CLAVE_APP: defina las tres variables o ninguna'
    SELECT 1/0 AS faltan_variables;
  \endif
\elif :{?clave_app}
  \echo 'Falta FOLLOWUP_CLAVE_MIGRATOR: defina las tres variables o ninguna'
  SELECT 1/0 AS faltan_variables;
\elif :{?clave_tester}
  \echo 'Falta FOLLOWUP_CLAVE_MIGRATOR: defina las tres variables o ninguna'
  SELECT 1/0 AS faltan_variables;
\endif

DO $$
BEGIN
  IF current_setting('server_version_num')::int < 150000 THEN
    RAISE EXCEPTION 'Se requiere PostgreSQL 15 o superior (propiedad del esquema public); versión actual %',
      current_setting('server_version');
  END IF;
  IF current_setting('password_encryption') <> 'scram-sha-256' THEN
    RAISE EXCEPTION 'password_encryption es %, se requiere scram-sha-256 (MD5 está obsoleto en PostgreSQL 18)',
      current_setting('password_encryption');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles
             WHERE rolname IN ('followup_migrator', 'followup_app', 'followup_tester')) THEN
    RAISE EXCEPTION 'Ya existe algún rol de FollowUP: la preparación ya se ejecutó';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datname IN ('followup', 'followup_test')) THEN
    RAISE EXCEPTION 'Ya existe la base followup o followup_test: la preparación ya se ejecutó';
  END IF;
END
$$;

-- 1. Roles (D4). Ninguno es superusuario ni puede crear bases o roles.
--    followup_migrator: dueño de la base real; solo lo usa `npm run db:migrate` (DDL).
--    followup_app:      la API; solo lee y escribe datos (DML), sin crear ni alterar tablas.
--    followup_tester:   dueño de la base de pruebas; no tiene acceso a la base real.
CREATE ROLE followup_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE followup_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  CONNECTION LIMIT 20;
CREATE ROLE followup_tester LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

-- Contraseñas: modo elegido en la sección 0 (con variables de entorno o por teclado).
\if :{?claves_entorno}
  \set QUIET on
  ALTER ROLE followup_migrator PASSWORD :'clave_migrator';
  ALTER ROLE followup_app PASSWORD :'clave_app';
  ALTER ROLE followup_tester PASSWORD :'clave_tester';
  \set QUIET off
\else
  \password followup_migrator
  \password followup_app
  \password followup_tester
\endif

-- 2. Bases (I4): UTF8 con locale C, igual en Windows y Linux. daemon_id se ordena con
--    COLLATE "C" en el esquema, así que el locale no cambia ningún resultado de la API.
CREATE DATABASE followup
  OWNER followup_migrator ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0;
CREATE DATABASE followup_test
  OWNER followup_tester ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0;

-- Por defecto PUBLIC (todos los roles) puede conectarse y crear tablas temporales: se quita.
REVOKE ALL ON DATABASE followup FROM PUBLIC;
REVOKE ALL ON DATABASE followup_test FROM PUBLIC;
GRANT CONNECT ON DATABASE followup TO followup_app;
GRANT CONNECT ON DATABASE followup_test TO followup_app;

-- 3. Permisos dentro de cada base. Mismo esquema en las dos: solo cambia el dueño.
--    En PostgreSQL 15+ public pertenece a pg_database_owner (el dueño de la base), que ya puede
--    crear en él. Se le asigna de forma explícita para que no dependa de esa regla implícita.
--    Las tablas que cree el dueño reciben los permisos de followup_app automáticamente
--    (ALTER DEFAULT PRIVILEGES), así las migraciones no nombran roles.
--    followup_migrations guarda la tabla de versiones de Postgrator (N10): la API puede leer
--    la versión del esquema, pero no modificarla.

\connect followup
ALTER SCHEMA public OWNER TO followup_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO followup_app;
CREATE SCHEMA followup_migrations AUTHORIZATION followup_migrator;
GRANT USAGE ON SCHEMA followup_migrations TO followup_app;
ALTER DEFAULT PRIVILEGES FOR ROLE followup_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO followup_app;
ALTER DEFAULT PRIVILEGES FOR ROLE followup_migrator IN SCHEMA followup_migrations
  GRANT SELECT ON TABLES TO followup_app;

\connect followup_test
ALTER SCHEMA public OWNER TO followup_tester;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO followup_app;
CREATE SCHEMA followup_migrations AUTHORIZATION followup_tester;
GRANT USAGE ON SCHEMA followup_migrations TO followup_app;
ALTER DEFAULT PRIVILEGES FOR ROLE followup_tester IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO followup_app;
ALTER DEFAULT PRIVILEGES FOR ROLE followup_tester IN SCHEMA followup_migrations
  GRANT SELECT ON TABLES TO followup_app;

-- 4. Verificación final. Además de consultar los permisos, crea como el dueño una tabla de
--    prueba en cada esquema dentro de una transacción que se deshace (ROLLBACK): así se
--    comprueba de verdad que el dueño puede crear y que followup_app recibe exactamente sus
--    permisos. No queda nada creado.

\connect followup
BEGIN;
SET LOCAL ROLE followup_migrator;
CREATE TABLE public.verificacion_permisos (x integer);
CREATE TABLE followup_migrations.verificacion_permisos (x integer);
RESET ROLE;
DO $$
BEGIN
  IF NOT has_database_privilege('followup_app', 'followup', 'CONNECT')
     OR has_database_privilege('followup_app', 'followup', 'CREATE')
     OR has_database_privilege('followup_app', 'followup', 'TEMP')
     OR has_database_privilege('followup_tester', 'followup', 'CONNECT') THEN
    RAISE EXCEPTION 'Permisos de la base followup incorrectos';
  END IF;
  IF NOT has_schema_privilege('followup_migrator', 'public', 'CREATE')
     OR has_schema_privilege('followup_app', 'public', 'CREATE')
     OR NOT has_schema_privilege('followup_app', 'public', 'USAGE')
     OR has_schema_privilege('followup_app', 'followup_migrations', 'CREATE') THEN
    RAISE EXCEPTION 'Permisos de esquema en followup incorrectos';
  END IF;
  -- Con varios privilegios separados por coma, has_table_privilege es verdadero si tiene
  -- ALGUNO: los que deben estar todos se comprueban uno por uno; los prohibidos, juntos.
  IF NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'SELECT')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'INSERT')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'UPDATE')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'DELETE')
     OR has_table_privilege('followup_app', 'public.verificacion_permisos',
                            'TRUNCATE, REFERENCES, TRIGGER')
     OR NOT has_table_privilege('followup_app', 'followup_migrations.verificacion_permisos', 'SELECT')
     OR has_table_privilege('followup_app', 'followup_migrations.verificacion_permisos',
                            'INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'Privilegios por defecto de followup incorrectos';
  END IF;
END
$$;
ROLLBACK;

\connect followup_test
BEGIN;
SET LOCAL ROLE followup_tester;
CREATE TABLE public.verificacion_permisos (x integer);
CREATE SCHEMA verificacion_esquema_temporal;
RESET ROLE;
DO $$
BEGIN
  IF NOT has_database_privilege('followup_tester', 'followup_test', 'CREATE')
     OR NOT has_database_privilege('followup_app', 'followup_test', 'CONNECT')
     OR has_database_privilege('followup_app', 'followup_test', 'CREATE')
     OR has_database_privilege('followup_migrator', 'followup_test', 'CONNECT') THEN
    RAISE EXCEPTION 'Permisos de la base followup_test incorrectos';
  END IF;
  IF NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'SELECT')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'INSERT')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'UPDATE')
     OR NOT has_table_privilege('followup_app', 'public.verificacion_permisos', 'DELETE')
     OR has_table_privilege('followup_app', 'public.verificacion_permisos',
                            'TRUNCATE, REFERENCES, TRIGGER') THEN
    RAISE EXCEPTION 'Privilegios por defecto de followup_test incorrectos';
  END IF;
END
$$;
ROLLBACK;

\echo 'Preparación terminada y verificada: roles followup_migrator, followup_app y followup_tester; bases followup y followup_test.'
