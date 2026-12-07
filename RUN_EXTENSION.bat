@echo off
setlocal
title Launch Chrome with Japan VFS Visa Extension
set "EXT_DIR=%~dp0"
if "%EXT_DIR:~-1%"=="\" set "EXT_DIR=%EXT_DIR:~0,-1%"

if exist "%EXT_DIR%\..\ONE_CLICK_START.bat" (
    call "%EXT_DIR%\..\ONE_CLICK_START.bat" --no-browser >nul 2>&1
)

echo ========================================================
echo   Launching Google Chrome with Japan VFS Extension
echo ========================================================
echo Extension Folder: %EXT_DIR%
echo.

set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if "%CHROME_EXE%"=="" if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if "%CHROME_EXE%"=="" if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if "%CHROME_EXE%"=="" (
    start "" chrome.exe --load-extension="%EXT_DIR%" "https://visa.vfsglobal.com/pak/en/jpn/login" "chrome://extensions"
) else (
    start "" "%CHROME_EXE%" --load-extension="%EXT_DIR%" "https://visa.vfsglobal.com/pak/en/jpn/login" "chrome://extensions"
)
exit /b 0
