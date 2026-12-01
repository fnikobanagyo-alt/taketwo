@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\get-models.ps1" %*
pause
