@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo === 1. PyInstaller で exe をビルド ===
python -m PyInstaller build.spec
if errorlevel 1 (
  echo.
  echo PyInstaller でエラーが発生しました。
  echo 未インストールの場合は: pip install pyinstaller
  pause
  exit /b 1
)

echo.
echo === 2. Inno Setup でインストーラーをビルド ===
set ISCC="C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
if not exist %ISCC% set ISCC="C:\Program Files\Inno Setup 6\ISCC.exe"
if not exist %ISCC% (
  echo Inno Setup 6 が見つかりません。installer.iss を手動で開いてビルドしてください。
  pause
  exit /b 0
)
%ISCC% installer.iss
if errorlevel 1 (
  echo Inno Setup でエラーが発生しました。
  pause
  exit /b 1
)

echo.
echo === 完了 ===
echo インストーラー: dist\ニコ生コメントビュアー_Setup_v1.0.exe
pause
