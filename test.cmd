@echo off
setlocal
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

echo === npm test ===
call npm test
if errorlevel 1 goto :fail

echo.
echo === cargo test ===
cargo test --manifest-path src-tauri\Cargo.toml
if errorlevel 1 goto :fail

echo.
echo === npm run build ===
call npm run build
if errorlevel 1 goto :fail

echo.
echo ALL TESTS PASS
pause
exit /b 0

:fail
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" set "RC=1"
echo.
echo TESTS FAILED (exit %RC%)
pause
exit /b %RC%
