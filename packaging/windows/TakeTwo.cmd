@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\taketwo.ps1"
if errorlevel 1 pause
