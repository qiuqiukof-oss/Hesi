@echo off
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion
REM ============================================================
REM  Build tray/tray.js into a single-file tray.exe (Node Single Executable App).
REM  Pure Node injection via scripts/inject-sea.js - no postject, no network.
REM  Output: tray/tray.exe + tray/traybin/ (must be distributed together).
REM
REM  KEEP THIS FILE PURE ASCII. After `chcp 65001` cmd.exe advances through this
REM  .bat by BYTES while decoding as UTF-8, so any multi-byte character
REM  desynchronises the cursor and cmd executes the middle of a later line -
REM  that is the "The AT command has been deprecated" bug from v0.9.2.
REM  A UTF-8 BOM does NOT fix it. Guarded by test/bat-encoding.test.js.
REM ============================================================
set "ROOT=%~dp0.."
set "NODE=%ROOT%\node\node.exe"
set "SEA_CONFIG=%ROOT%\sea-config.json"
set "BLOB=%ROOT%\tray\sea-prep.blob"
set "OUT=%ROOT%\tray\tray.exe"
set "INJECT=%ROOT%\scripts\inject-sea.js"

if not exist "%NODE%" (
  echo [ERROR] Portable Node not found: %NODE%
  echo [ERROR] Make sure Hesi ships with its bundled portable Node.
  exit /b 1
)

echo [1/4] Generating SEA blob from tray/tray.js ...
"%NODE%" --experimental-sea-config "%SEA_CONFIG%" || exit /b 1

echo [2/4] Copying portable Node as the base executable ...
copy /Y "%NODE%" "%OUT%" >nul || exit /b 1

echo [3/4] Injecting blob with pure Node - no postject ...
"%NODE%" "%INJECT%" "%OUT%" "%BLOB%" || exit /b 1

echo [4/4] Copying systray2 native binaries into traybin next to the exe ...
if not exist "%ROOT%\tray\traybin" mkdir "%ROOT%\tray\traybin"
copy /Y "%ROOT%\tray\node_modules\systray2\traybin\*" "%ROOT%\tray\traybin\" >nul

del /Q "%BLOB%" 2>nul
echo.
echo Done: %OUT% is ready. Double-click it to start Hesi - tray plus background service.
echo Note: when distributing, keep tray/tray.exe together with tray/traybin/ - the systray2 native binaries.
endlocal
