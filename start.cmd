@echo off
rem India Stock Scanner: installs the chart library on first run, starts the server, opens the browser.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install it from https://nodejs.org and run this again. & pause & exit /b 1)
if not exist "node_modules\lightweight-charts" (
  echo Installing the chart library ^(first run only^)...
  call npm install --no-audit --no-fund || (echo npm install failed. & pause & exit /b 1)
)
echo Starting India Stock Scanner on http://localhost:4500  ^(close this window to stop it^)
start "" "http://localhost:4500"
node src\server.js
pause
