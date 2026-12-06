@echo off
rem Double-click to restart the India Stock Scanner server with the latest code.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-server.ps1" %*
echo.
pause
