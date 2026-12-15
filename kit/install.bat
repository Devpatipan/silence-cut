@echo off
rem Double-click this. chcp 65001 switches the console to UTF-8 so the Thai text below
rem is readable instead of question marks; -ExecutionPolicy Bypass applies to this one
rem process only and changes no machine setting.
chcp 65001 >nul
title Silence Cut Kit - ติดตั้ง
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
