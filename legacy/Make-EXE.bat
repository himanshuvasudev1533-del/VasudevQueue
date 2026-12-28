@echo off
cd /d "%~dp0"
py -m pip install pyinstaller
py -m PyInstaller --onefile --name VasudevQueue vasudev_queue.py
echo EXE yahan banegi: dist\VasudevQueue.exe
pause
