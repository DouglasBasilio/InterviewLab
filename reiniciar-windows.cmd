@echo off
rem Restarts ONLY this Interview Lab server. Ownership is verified through the server's own fingerprint
rem (scripts\stop-server.mjs); any other process, including other Node programs, is never stopped.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (echo Instale Node.js 22.13+ em https://nodejs.org/ & pause & exit /b 1)
if "%PORT%"=="" if exist .env for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b /c:"PORT=" .env`) do set "PORT=%%B"
if "%PORT%"=="" set "PORT=3000"
node scripts\stop-server.mjs --port %PORT%
if errorlevel 1 (pause & exit /b 1)
call "%~dp0iniciar-windows.cmd"
