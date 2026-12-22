@echo off
REM ============================================================
REM Hesi HTTPS certificate generator (mkcert based)
REM Usage: gen-cert.bat <LAN_IP>
REM   <LAN_IP> = the LAN IP your colleagues use to reach this
REM             server, e.g. gen-cert.bat 192.168.1.10
REM
REM Steps performed:
REM   1) mkcert -install  (install local root CA into THIS machine)
REM   2) generate server.pem + server-key.pem for:
REM        127.0.0.1, localhost, <LAN_IP>
REM   3) print the root CA path to distribute to employee machines
REM ============================================================
setlocal
cd /d "%~dp0"

if not exist "%~dp0mkcert.exe" (
  echo [ERROR] mkcert.exe not found next to this script.
  echo         Download it from https://github.com/FiloSottile/mkcert/releases
  echo         and place mkcert.exe in the hesi-certs\ folder.
  exit /b 1
)

if "%~1"=="" (
  echo [ERROR] Usage: gen-cert.bat ^<LAN_IP^>  e.g. gen-cert.bat 192.168.1.10
  exit /b 1
)

echo [1/3] Installing local root CA into system trust store...
"%~dp0mkcert.exe" -install
if errorlevel 1 (
  echo [ERROR] mkcert -install failed.
  exit /b 1
)

echo [2/3] Generating certificate for 127.0.0.1 localhost %~1 ...
"%~dp0mkcert.exe" -cert-file "%~dp0server.pem" -key-file "%~dp0server-key.pem" 127.0.0.1 localhost %~1
if errorlevel 1 (
  echo [ERROR] certificate generation failed.
  exit /b 1
)

echo [3/3] Done.
echo   Certificate : %~dp0server.pem
echo   Key         : %~dp0server-key.pem
echo   Root CA     : copy from "mkcert -CAROOT" rootCA.pem to every employee
echo                 machine, double-click, install to Trusted Root CA.
echo   .env        : HESI_SSL_CERT=hesi-certs/server.pem
echo                 HESI_SSL_KEY=hesi-certs/server-key.pem
echo   Restart Hesi after changing .env.
endlocal
