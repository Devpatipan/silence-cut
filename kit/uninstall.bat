@echo off
rem Removes the panel from Premiere only. The kit folder, the Python environment and the
rem downloaded model all stay where they are — delete the folder yourself if you want
rem the disk space back.
chcp 65001 >nul
title Silence Cut Kit - ถอนการติดตั้ง
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
echo.
pause
