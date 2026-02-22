#!/bin/bash
cd "$(dirname "$0")"

# NDGRClient のインストール確認
python -c "import ndgr_client" 2>/dev/null || {
    echo "NDGRClient がインストールされていません。"
    echo "依存関係をインストールしています..."
    pip install -r backend/requirements.txt
}

# PyWebView のインストール確認
python -c "import webview" 2>/dev/null || {
    echo "PyWebView がインストールされていません。"
    pip install pywebview
}

echo "ニコ生コメントビュアーを起動しています..."
python app.py
