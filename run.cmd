@echo off
setlocal
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

echo === AIDE dev ===
call npm run tauri dev
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" echo AIDE exited cleanly.
if not "%RC%"=="0" echo AIDE exited with code %RC%.
pause
exit /b %RC%
