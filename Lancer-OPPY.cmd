@echo off
rem Double-clic : demarre OPPY au besoin et l'ouvre dans sa fenetre.
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0Lancer-OPPY.ps1"
if errorlevel 1 pause
