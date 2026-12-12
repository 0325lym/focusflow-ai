@echo off
rem FocusFlow AI: start the server and the public tunnel, then open the QR code page.
chcp 65001 >nul
title FocusFlow AI
cd /d "%~dp0backend"
node --no-warnings=ExperimentalWarning src/scripts/demo.js %*
echo.
pause
