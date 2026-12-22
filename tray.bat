@echo off
chcp 65001 >nul 2>&1
REM ============================================================
REM  KEEP THIS FILE PURE ASCII.  DO NOT ADD NON-ASCII CHARACTERS.
REM  `chcp 65001` switches the console code page, after which cmd.exe
REM  advances its read cursor through this .bat by BYTES while the text is
REM  decoded as UTF-8. Any multi-byte character desynchronises the cursor,
REM  cmd resumes parsing in the MIDDLE of a later line and executes garbage.
REM  Real symptom seen in v0.9.2: the comment "... bat and JS ..." was parsed
REM  as `at and JS ...`, so Windows printed
REM      "The AT command has been deprecated. Please use schtasks.exe instead."
REM      "Invalid command."
REM  A UTF-8 BOM does NOT fix this (cmd.exe does not honour it and `@echo off`
REM  breaks instead). Pure ASCII is the only reliable fix.
REM  All Chinese user-facing output is printed by Node (bin/hesi.js,
REM  tray/tray.js), where UTF-8 renders correctly under code page 65001.
REM  Guarded by test/bat-encoding.test.js.
REM ============================================================
set "HESI_ROOT=%~dp0"
if "%HESI_ROOT:~-1%"=="\" set "HESI_ROOT=%HESI_ROOT:~0,-1%"

REM === Portable Node: node\node.exe is required; fall back to system node ===
set "NODE=%HESI_ROOT%\node\node.exe"
if not exist "%NODE%" (
  echo [tray] Portable Node not found: %NODE%
  echo [tray] Falling back to system node on PATH - not guaranteed to work.
  set "NODE=node"
)

REM === Environment self-check + self-heal ===
REM Covers portable Node integrity / main deps / tray deps / port / data writability.
REM The checker has zero dependencies and runs before npm install; --fix installs what is missing.
REM Logic lives in lib/doctor.js so the checks are not duplicated in bat and JS - v0.8.8 lesson.
if exist "%HESI_ROOT%\bin\hesi.js" (
  "%NODE%" "%HESI_ROOT%\bin\hesi.js" doctor --fix
  if errorlevel 1 (
    echo.
    echo [tray] Environment check failed, startup aborted. Fix the issues above and retry.
    pause >nul
    exit /b 1
  )
)

REM === Env vars: portable Node into PATH, QCLI_PORTABLE points at the main directory ===
set "QCLI_PORTABLE=%HESI_ROOT%"
set "PATH=%HESI_ROOT%\node;%PATH%"
set "PORT=4264"

cd /d "%HESI_ROOT%"
echo [tray] Starting Hesi tray on port %PORT% ...
"%NODE%" "%HESI_ROOT%\tray\tray.js"

if errorlevel 1 (
  echo.
  echo [tray] Startup failed. See tray\tray_debug.log for details.
  echo [tray] Press any key to close ...
  pause >nul
)
