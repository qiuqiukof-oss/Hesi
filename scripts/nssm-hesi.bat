@echo off
REM ============================================================
REM  Hesi NSSM service manager (pure ASCII - do not add non-ASCII)
REM  Usage:
REM    nssm-hesi.bat install-enterprise   register+start enterprise main+kb
REM    nssm-hesi.bat install-personal     register+start personal main
REM    nssm-hesi.bat stop-enterprise      stop enterprise services
REM    nssm-hesi.bat stop-personal        stop personal services
REM    nssm-hesi.bat remove-enterprise    unregister enterprise services
REM    nssm-hesi.bat remove-personal      unregister personal services
REM    nssm-hesi.bat status               show all Hesi service status
REM  Edit NSSM / ROOTS below to match your machine.
REM  Run from an ADMIN command prompt.
REM ============================================================

set "NSSM=C:\nssm\nssm.exe"
set "ENT_ROOT=H:\Hesi-main"
set "PERS_ROOT=H:\Hesi-Q-0.8.1"
set "ENT_SVC=HesiEnterprise"
set "PERS_SVC=HesiQ081"
set "KB_SVC=HesiKbBridge"

if not exist "%NSSM%" (
  echo [ERROR] nssm.exe not found at %NSSM%
  echo Download from https://nssm.cc/download and edit NSSM var in this script.
  exit /b 1
)

if /i "%~1"=="install-enterprise" goto install_ent
if /i "%~1"=="install-personal" goto install_pers
if /i "%~1"=="stop-enterprise" goto stop_ent
if /i "%~1"=="stop-personal" goto stop_pers
if /i "%~1"=="remove-enterprise" goto remove_ent
if /i "%~1"=="remove-personal" goto remove_pers
if /i "%~1"=="status" goto status
goto usage

:install_ent
echo [1/2] Installing enterprise main service...
"%NSSM%" install %ENT_SVC% "%ENT_ROOT%\node\node.exe" "%ENT_ROOT%\server.js"
"%NSSM%" set %ENT_SVC% AppDirectory "%ENT_ROOT%"
"%NSSM%" set %ENT_SVC% AppStdout "%ENT_ROOT%\nssm-server.out.log"
"%NSSM%" set %ENT_SVC% AppStderr "%ENT_ROOT%\nssm-server.err.log"
"%NSSM%" set %ENT_SVC% AppExit Default Restart
"%NSSM%" set %ENT_SVC% AppRestartDelay 5000
"%NSSM%" set %ENT_SVC% Start SERVICE_AUTO_START
"%NSSM%" set %ENT_SVC% AppRotateFiles 1
"%NSSM%" set %ENT_SVC% AppRotateOnline 1
"%NSSM%" start %ENT_SVC%
echo [2/2] Installing kb-bridge service (8900)...
"%NSSM%" install %KB_SVC% "%ENT_ROOT%\node\node.exe" "%ENT_ROOT%\kb-bridge\bin\kb-server.js"
"%NSSM%" set %KB_SVC% AppDirectory "%ENT_ROOT%\kb-bridge"
"%NSSM%" set %KB_SVC% AppStdout "%ENT_ROOT%\kb-bridge\nssm-kb.out.log"
"%NSSM%" set %KB_SVC% AppStderr "%ENT_ROOT%\kb-bridge\nssm-kb.err.log"
"%NSSM%" set %KB_SVC% AppExit Default Restart
"%NSSM%" set %KB_SVC% AppRestartDelay 5000
"%NSSM%" set %KB_SVC% Start SERVICE_AUTO_START
"%NSSM%" start %KB_SVC%
echo Done. Verify: sc query %ENT_SVC% / sc query %KB_SVC%
exit /b 0

:install_pers
echo Installing personal main service...
"%NSSM%" install %PERS_SVC% "%PERS_ROOT%\node\node.exe" "%PERS_ROOT%\server.js"
"%NSSM%" set %PERS_SVC% AppDirectory "%PERS_ROOT%"
"%NSSM%" set %PERS_SVC% AppStdout "%PERS_ROOT%\nssm-server.out.log"
"%NSSM%" set %PERS_SVC% AppStderr "%PERS_ROOT%\nssm-server.err.log"
"%NSSM%" set %PERS_SVC% AppExit Default Restart
"%NSSM%" set %PERS_SVC% AppRestartDelay 5000
"%NSSM%" set %PERS_SVC% Start SERVICE_AUTO_START
"%NSSM%" start %PERS_SVC%
echo Done. Verify: sc query %PERS_SVC%
exit /b 0

:stop_ent
"%NSSM%" stop %ENT_SVC% 2>nul
"%NSSM%" stop %KB_SVC% 2>nul
echo Enterprise services stopped.
exit /b 0

:stop_pers
"%NSSM%" stop %PERS_SVC% 2>nul
echo Personal service stopped.
exit /b 0

:remove_ent
"%NSSM%" stop %ENT_SVC% 2>nul
"%NSSM%" remove %ENT_SVC% confirm
"%NSSM%" stop %KB_SVC% 2>nul
"%NSSM%" remove %KB_SVC% confirm
echo Enterprise services removed.
exit /b 0

:remove_pers
"%NSSM%" stop %PERS_SVC% 2>nul
"%NSSM%" remove %PERS_SVC% confirm
echo Personal service removed.
exit /b 0

:status
echo === Hesi services ===
sc query %ENT_SVC% | findstr /i "SERVICE_NAME STATE" 2>nul
sc query %KB_SVC% | findstr /i "SERVICE_NAME STATE" 2>nul
sc query %PERS_SVC% | findstr /i "SERVICE_NAME STATE" 2>nul
echo (missing lines = service not registered)
exit /b 0

:usage
echo Usage: nssm-hesi.bat [install-enterprise ^| install-personal ^| stop-enterprise ^| stop-personal ^| remove-enterprise ^| remove-personal ^| status]
exit /b 1
