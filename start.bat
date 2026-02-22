@echo off
chcp 65001 > nul
echo ニコ生コメントビュアーを起動しています...
echo.

cd /d "%~dp0"

python -c "import ndgr_client" 2>nul
if errorlevel 1 (
    echo NDGRClient がインストールされていません。
    echo 依存関係をインストールしています...
    pip install -r backend\requirements.txt
    echo.
)

python -c "import webview" 2>nul
if errorlevel 1 (
    echo PyWebView がインストールされていません。
    pip install pywebview
    echo.
)

python app.py

pause
