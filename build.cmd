@echo off
setlocal
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

rem A running AIDE locks aide.exe and breaks the build.
taskkill /IM aide.exe /F >nul 2>&1

if not exist node_modules (
  echo === npm install ===
  call npm install
  if errorlevel 1 goto :fail
)

echo === npm test ===
call npm test
if errorlevel 1 goto :fail

echo.
echo === cargo test ===
cargo test --manifest-path src-tauri\Cargo.toml
if errorlevel 1 goto :fail

echo.
echo === tauri build (NSIS + MSI; first run downloads bundler tooling) ===
call npm run tauri build
if errorlevel 1 goto :fail

echo.
echo Installers:
dir /b /s src-tauri\target\release\bundle\*.exe src-tauri\target\release\bundle\*.msi 2>nul
echo.
echo BUILD PASS
pause
exit /b 0

:fail
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" set "RC=1"
echo.
echo BUILD FAILED (exit %RC%)
pause
exit /b %RC%
