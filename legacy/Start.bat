@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (py vasudev_queue.py) else (python vasudev_queue.py)
pause
