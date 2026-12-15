@echo off
rem 把插件后台打成 plugin\bin\EliteScriptSend.exe（由 ai-usage 挂件的 daemon 拉起）
setlocal
cd /d "%~dp0"
python -m PyInstaller --noconfirm --clean --onefile ^
  --name EliteScriptSend ^
  --distpath "plugin\bin" ^
  --workpath "build\daemon" ^
  --specpath "build\daemon" ^
  elite_daemon.py
if errorlevel 1 (
  echo Build failed.
  exit /b 1
)
echo.
echo Built plugin\bin\EliteScriptSend.exe
echo Pack: ai-usage-widget\scripts\pack-plugin.bat "%~dp0plugin"
exit /b 0
