@echo off
chcp 65001 >nul 2>&1
REM ============================================================
REM  Hesi unified launcher (no tray, plain console).
REM    start.bat          main service + knowledge-base bridge on 8900
REM    start.bat --no-kb  main service only, logs stay in this window
REM  Runs an environment self-check first and auto-installs missing deps.
REM
REM  KEEP THIS FILE PURE ASCII. After `chcp 65001` cmd.exe walks this .bat by
REM  BYTES while decoding as UTF-8, so any multi-byte character desynchronises
REM  the cursor and cmd starts executing the middle of a later line - which is
REM  how "The AT command has been deprecated" appeared in v0.9.2.
REM  A UTF-8 BOM does NOT fix it. Chinese output is printed by Node instead.
REM  Guarded by test/bat-encoding.test.js.
REM ============================================================
set "HESI_ROOT=%~dp0"
if "%HESI_ROOT:~-1%"=="\" set "HESI_ROOT=%HESI_ROOT:~0,-1%"

set "NODE=%HESI_ROOT%\node\node.exe"
if not exist "%NODE%" set "NODE=node"

set "QCLI_PORTABLE=%HESI_ROOT%"
set "PATH=%HESI_ROOT%\node;%PATH%"
if "%PORT%"=="" set "PORT=4264"

cd /d "%HESI_ROOT%"

echo [hesi] Running environment self-check ...
"%NODE%" "%HESI_ROOT%\bin\hesi.js" doctor --fix
if errorlevel 1 (
  echo.
  echo [hesi] Environment check failed, startup aborted. Fix the issues above and retry.
  pause >nul
  exit /b 1
)

echo [hesi] Starting on port %PORT% ...
"%NODE%" "%HESI_ROOT%\bin\hesi.js" up %*

if errorlevel 1 (
  echo.
  echo [hesi] Exited with an error. Press any key to close ...
  pause >nul
)
