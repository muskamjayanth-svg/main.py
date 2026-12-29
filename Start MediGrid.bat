@echo off
cd /d "%~dp0"
title MediGrid local server
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or is not on PATH.
  echo Install Node.js 20 or newer, then run this file again.
  pause
  exit /b 1
)
echo Starting MediGrid at http://localhost:3000
echo Keep this window open while using MediGrid.
echo Press Ctrl+C to stop the server.
node server.js
pause
