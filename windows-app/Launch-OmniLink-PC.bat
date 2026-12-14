@echo off
setlocal
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0"

if not exist "%~dp0node_modules\electron\dist\electron.exe" (
    echo First run detected: installing OmniLink PC dependencies...
    call npm install
    if not exist "%~dp0node_modules\electron\dist\electron.exe" (
        call node "%~dp0node_modules\electron\install.js"
    )
)

powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -match 'omnilink-pc|windows-app' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
ping 127.0.0.1 -n 2 >nul
start "" "%~dp0node_modules\electron\dist\electron.exe" .
