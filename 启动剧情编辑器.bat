@echo off
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if not errorlevel 1 goto run_python
where py >nul 2>nul
if not errorlevel 1 goto run_py

echo Python 3 was not found. Install Python 3 and try again.
pause
exit /b 1

:run_python
python "%~dp0server.py" %*
goto done

:run_py
py -3 "%~dp0server.py" %*

:done
if errorlevel 1 pause
