@echo off
setlocal
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0"
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -match 'omnilink-pc|windows-app' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
ping 127.0.0.1 -n 2 >nul
start "" "%~dp0node_modules\electron\dist\electron.exe" .
