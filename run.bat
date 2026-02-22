@echo off
chcp 65001 >nul
cd /d "%~dp0"
python app.py
if errorlevel 1 (
  echo.
  echo 起動に失敗しました。Python と pywebview がインストールされているか確認してください。
  echo   pip install pywebview httpx
  echo   pip install git+https://github.com/tsukumijima/NDGRClient
  pause
)
