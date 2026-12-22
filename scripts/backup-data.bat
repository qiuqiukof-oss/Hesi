@echo off
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion
REM ============================================================
REM  Daily backup for Hesi data directory (Windows / robocopy).
REM  Mirrors %HESI_DATA_DIR% into %HESI_BACKUP_DIR%\<yyyyMMdd>
REM  (incremental mirror, .bak files included), then prunes old
REM  date folders keeping only the newest %HESI_BACKUP_KEEP%.
REM
REM  KEEP THIS FILE PURE ASCII + CRLF + NO BOM. Any multi-byte char
REM  after `chcp 65001` desynchronises cmd.exe's byte cursor and runs
REM  garbage mid-line (the "The AT command has been deprecated" bug).
REM  Guarded by test/bat-encoding.test.js.
REM
REM  Usage (register in Windows Task Scheduler, daily):
REM    setx HESI_BACKUP_DIR "D:\backups\hesi"   (required, once)
REM    setx HESI_DATA_DIR  "D:\hesi-data"       (optional; default .\data)
REM    setx HESI_BACKUP_KEEP "14"               (optional; default 14)
REM    scripts\backup-data.bat
REM  Exit codes: 0 = ok, 1 = config/backup failure, 2 = robocopy failure.
REM ============================================================

set "ROOT=%~dp0.."
if "%HESI_DATA_DIR%"=="" set "HESI_DATA_DIR=%ROOT%\data"
if "%HESI_BACKUP_DIR%"=="" (
  echo [backup] ERROR: HESI_BACKUP_DIR is not set. Set it then retry.
  exit /b 1
)
if "%HESI_BACKUP_KEEP%"=="" set "HESI_BACKUP_KEEP=14"

if not exist "%HESI_DATA_DIR%" (
  echo [backup] ERROR: data dir not found: "%HESI_DATA_DIR%"
  exit /b 1
)
if not exist "%HESI_BACKUP_DIR%" mkdir "%HESI_BACKUP_DIR%"

REM Locale-independent date stamp yyyyMMdd
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set "STAMP=%%i"
set "DEST=%HESI_BACKUP_DIR%\%STAMP%"
if not exist "%DEST%" mkdir "%DEST%"

echo [backup] Source : %HESI_DATA_DIR%
echo [backup] Dest   : %DEST%
echo [backup] Keep   : %HESI_BACKUP_KEEP% copies

robocopy "%HESI_DATA_DIR%" "%DEST%" /MIR /R:2 /W:2 /NFL /NDL /NP /NJH >nul
set "RC=%ERRORLEVEL%"
if %RC% GEQ 8 (
  echo [backup] FAILED: robocopy exit code %RC%
  exit /b 2
)
echo [backup] Copied OK (robocopy rc=%RC%)

REM Prune old date folders, keep the newest %HESI_BACKUP_KEEP%
set "SKIP=%HESI_BACKUP_KEEP%"
for /f "skip=%SKIP% delims=" %%d in ('dir "%HESI_BACKUP_DIR%" /b /ad /o-n 2^>nul') do (
  echo [backup] Pruned old backup: %%d
  rmdir /s /q "%HESI_BACKUP_DIR%\%%d" 2>nul
)

echo [backup] Done.
exit /b 0
