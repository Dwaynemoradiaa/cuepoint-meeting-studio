@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 goto usepython
py -3 scripts\launch.py
goto finished
:usepython
python scripts\launch.py
:finished
if errorlevel 1 pause

