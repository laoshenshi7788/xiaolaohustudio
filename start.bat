@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist node_modules (
  echo Installing dependencies...
  call npm install --omit=dev
)

echo.
echo Starting nai studio on http://127.0.0.1:7788
echo Close this window to stop the server.
echo.

node server.js
pause
