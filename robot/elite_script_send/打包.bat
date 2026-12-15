@echo off
chcp 936 >nul
cd /d "%~dp0"
rem onedir build: WebView2 shell + local daemon, same page as the ai-usage plugin.
python -m PyInstaller --noconfirm --clean --onedir --windowed --noupx ^
  --name "Elite脚本下发" ^
  --distpath "build\dist" --workpath "build\work" --specpath "build" ^
  --add-data "%~dp0plugin\ui;ui" ^
  --hidden-import elite_daemon --hidden-import sender --hidden-import state_listener --hidden-import trajectory ^
  --collect-all webview --collect-all pythonnet --collect-all clr_loader ^
  --exclude-module PySide6 --exclude-module tkinter --exclude-module _tkinter ^
  elite_script_send_web.py
if errorlevel 1 (
  echo Build failed.
  pause
  exit /b 1
)
echo Built build\dist\Elite脚本下发\Elite脚本下发.exe
exit /b 0
