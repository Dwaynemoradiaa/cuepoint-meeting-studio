@echo off
setlocal
cd /d "%~dp0"
set "STT_PROVIDER=whisper"
if not defined WHISPER_MODEL set "WHISPER_MODEL=tiny.en"
where py >nul 2>nul
if errorlevel 1 goto usepython
py -3 scripts\launch.py --whisper
goto finished
:usepython
python scripts\launch.py --whisper
:finished
if errorlevel 1 pause

