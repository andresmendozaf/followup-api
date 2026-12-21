<#
.SYNOPSIS
  Prepara PostgreSQL para FollowUP en una instalación local: roles followup_migrator,
  followup_app y followup_tester, y bases followup y followup_test.

.DESCRIPTION
  Ejecuta db/setup/001-roles-y-bases.sql con psql como superusuario. Las contraseñas de los
  roles se toman del archivo .env de followup-api (copiado de .env.example, que trae
  credenciales locales de demostración) y se entregan a psql por variables de entorno del
  proceso, nunca por la línea de comandos.

  No es destructivo: si ya existe algún rol o base de FollowUP, el SQL se detiene sin crear ni
  modificar nada. No crea tablas: después ejecute  npm run build  y  npm run db:migrate.

  psql pedirá la contraseña del superusuario (la definida al instalar PostgreSQL).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\preparar-postgres.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\preparar-postgres.ps1 -SuperUser postgres -Psql "C:\Program Files\PostgreSQL\19\bin\psql.exe"
#>
[CmdletBinding()]
param(
  # Superusuario de PostgreSQL con el que se crean roles y bases.
  [string]$SuperUser = 'postgres',
  # Ruta de psql.exe. Por defecto: el de PATH o el de la versión más reciente en Program Files.
  [string]$Psql = '',
  # Archivo de configuración del que se leen servidor, puerto y contraseñas.
  [string]$EnvFile = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($EnvFile -eq '') { $EnvFile = Join-Path $root '.env' }
$sqlFile = Join-Path $root 'db\setup\001-roles-y-bases.sql'

function Stop-Preparacion([string]$mensaje) {
  Write-Host "ERROR: $mensaje" -ForegroundColor Red
  exit 1
}

# 1. Leer .env (formato CLAVE=valor; se ignoran comentarios y líneas vacías).
if (-not (Test-Path -LiteralPath $EnvFile)) {
  Stop-Preparacion "No existe $EnvFile. Créelo primero:  Copy-Item .env.example .env"
}
$config = @{}
foreach ($linea in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
  if ($linea -match '^\s*([A-Z_][A-Z0-9_]*)=(.*)$') {
    $nombre = $Matches[1]
    $valor = $Matches[2]
    if ($valor -match '^"(.*)"$' -or $valor -match "^'(.*)'$") { $valor = $Matches[1] }
    $config[$nombre] = $valor
  }
}

# Los nombres de roles y bases están fijos en el SQL: el .env debe coincidir con ellos.
$esperado = @{
  PGDATABASE = 'followup'; PGUSER = 'followup_app'; MIGRATION_PGUSER = 'followup_migrator'
  TEST_PGDATABASE = 'followup_test'; TEST_PGUSER = 'followup_tester'
}
foreach ($clave in $esperado.Keys) {
  if ($config[$clave] -ne $esperado[$clave]) {
    Stop-Preparacion "$clave debe ser '$($esperado[$clave])' en $EnvFile (roles y bases del script SQL)."
  }
}
foreach ($clave in 'PGPASSWORD', 'MIGRATION_PGPASSWORD', 'TEST_PGPASSWORD') {
  if ([string]::IsNullOrEmpty($config[$clave])) { Stop-Preparacion "Falta $clave en $EnvFile." }
}
$pgHost = if ($config['PGHOST']) { $config['PGHOST'] } else { 'localhost' }
$pgPort = if ($config['PGPORT']) { $config['PGPORT'] } else { '5432' }

# 2. Ubicar psql.exe.
if ($Psql -eq '') {
  $cmd = Get-Command psql.exe -ErrorAction SilentlyContinue
  if ($cmd) {
    $Psql = $cmd.Source
  } else {
    $candidato = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
      Sort-Object { [int]($_.Directory.Parent.Name -replace '\D', '') } -Descending |
      Select-Object -First 1
    if ($candidato) { $Psql = $candidato.FullName }
  }
}
if ($Psql -eq '' -or -not (Test-Path -LiteralPath $Psql)) {
  Stop-Preparacion 'No se encontró psql.exe. Indíquelo con -Psql "C:\Program Files\PostgreSQL\<versión>\bin\psql.exe".'
}

Write-Host "psql:     $Psql"
Write-Host "Servidor: ${pgHost}:$pgPort, superusuario $SuperUser"
Write-Host 'Se crearán los roles followup_migrator, followup_app y followup_tester y las bases followup y followup_test.'
Write-Host ''

# 3. Ejecutar el SQL. Las contraseñas viajan como variables de entorno solo de este proceso.
$env:FOLLOWUP_CLAVE_MIGRATOR = $config['MIGRATION_PGPASSWORD']
$env:FOLLOWUP_CLAVE_APP = $config['PGPASSWORD']
$env:FOLLOWUP_CLAVE_TESTER = $config['TEST_PGPASSWORD']
$env:PGCLIENTENCODING = 'UTF8'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  & $Psql -X -h $pgHost -p $pgPort -U $SuperUser -d postgres -f $sqlFile
  $codigo = $LASTEXITCODE
} finally {
  Remove-Item Env:FOLLOWUP_CLAVE_MIGRATOR, Env:FOLLOWUP_CLAVE_APP, Env:FOLLOWUP_CLAVE_TESTER -ErrorAction SilentlyContinue
}

if ($codigo -ne 0) {
  Stop-Preparacion "psql terminó con código $codigo. Si los roles o las bases ya existían, no se modificó nada."
}
Write-Host ''
Write-Host 'PostgreSQL preparado. Siguiente paso:  npm run build  y luego  npm run db:migrate' -ForegroundColor Green
