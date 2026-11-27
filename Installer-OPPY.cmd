@echo off
rem Double-clic : installation guidee d'OPPY (Node.js, IA, raccourci, lancement).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Installer-OPPY.ps1" %*
if errorlevel 1 pause
