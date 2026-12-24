@echo off
rem Starts Interview Lab on loopback only. Does not require administrator rights and never stops other programs.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (echo Instale Node.js 22.13+ em https://nodejs.org/ & pause & exit /b 1)
if not exist node_modules (echo Execute: npm ci --ignore-scripts, conforme README.md & pause & exit /b 1)
if not exist .venv\Scripts\python.exe echo Aviso: transcricao de voz desativada. Opcional: configure Python 3.11 e .venv conforme README.md.
if "%PORT%"=="" if exist .env for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b /c:"PORT=" .env`) do set "PORT=%%B"
if "%PORT%"=="" set "PORT=3000"
node scripts\stop-server.mjs --check --port %PORT%
if "%ERRORLEVEL%"=="20" (
  echo Abrindo o navegador. Para reiniciar, use reiniciar-windows.cmd
  start "" http://127.0.0.1:%PORT%
  pause
  exit /b 0
)
if "%ERRORLEVEL%"=="3" (pause & exit /b 1)
start "" http://127.0.0.1:%PORT%
call npm start
pause
