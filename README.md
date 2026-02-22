# ニコ生コメントビュアー（配信者向け）

[ニコニコ生放送](https://live.nicovideo.jp/) のコメントをリアルタイムで表示する、配信者向けのデスクトップアプリケーションです。

## 機能

### 基本
- **デスクトップアプリ**: ネイティブウィンドウのみ（サーバーは立てず、ブラウザ表示は廃止）
- **リアルタイムコメント表示**: 放送中のコメントを即座に表示
- **ニコニコ風表示**: コメント色・プレミアム表示に対応
- **放送ID対応**: `lv`（通常放送）と `ch`（チャンネル/ニコニコ実況）の両方に対応
### コメント表示
- **検索・フィルタ**: キーワード検索、ユーザーIDでフィルタ
- **NGワード**: カンマ区切りで指定、該当コメントを自動非表示
- **キーワードハイライト**: 指定ワードをハイライト表示
- **ピン留め**: 重要コメントを上部に固定表示
- **エクスポート**: TXT/CSV形式でコメントを出力

### UI・操作性
- **常に前面表示**: ウィンドウを常に最前面に（デスクトップアプリ時）
- **フォントサイズ**: 小/中/大/特大から選択
- **テーマ**: ダーク/ライト切り替え
- **自動スクロール速度**: 即時/速い/普通/遅い

### 配信者向け
- **放送タイトル・状態**: 接続時に放送情報を表示
- **投稿数ランキング**: コメント投稿数の多いユーザーTOP10を表示
- **TTS（音声読み上げ）**: コメントを音声で読み上げ
  - **ブラウザ**: ブラウザ標準の読み上げ（OS の音声）
  - **VOICEVOX**: [VOICEVOX](https://voicevox.hiroshiba.jp/) を使用。VOICEVOX を起動し、エンジンが localhost:50021 で待機している必要があります。ツールバーで「読み上げ」をオンにし、エンジンで「VOICEVOX」・話者を選んで利用できます。

## 必要な環境

- Python 3.11 以上
- Windows / macOS / Linux
- ニコニコ生放送の放送が開始されていること

## セットアップ

### 1. 依存関係のインストール

```bash
pip install -r backend/requirements.txt
```

> **注意**: NDGRClient は [tsukumijima/NDGRClient](https://github.com/tsukumijima/NDGRClient) からインストールされます（Git がなくても zip からインストール可能）。  
> 2024年6月の「帰ってきたニコニコ」以降の新コメントサーバー（NDGR）に対応しています。

### 2. 起動

**HTTP サーバーは使いません。** デスクトップアプリ（`python app.py`）だけ起動してください。

- **Windows**: `start.bat` をダブルクリック
- **macOS / Linux**: `./start.sh` または `python app.py`

デスクトップウィンドウが開き、その中でコメント取得・読み上げ（VOICEVOX）はすべて PyWebView の JS API 経由で Python と直接やり取りします。

> **Windows の場合**: Microsoft Edge WebView2 が必要です。Windows 10/11 には通常プリインストールされています。

## 使い方

1. 放送IDを入力
   - **通常放送**: `lv` で始まる番組ID（例: `lv345479988`）
   - **ニコニコ実況**: `ch` で始まるチャンネルID（例: `ch2646436` = jk1）
2. 「接続」ボタンをクリック
3. コメントがリアルタイムで表示されます

## 技術仕様

- **デスクトップ**: PyWebView（ネイティブウィンドウ）。サーバーは立てず、JS API で Python（NDGR・TTS）と直接通信
- **コメント取得**: [NDGRClient](https://github.com/tsukumijima/NDGRClient)（NDGR メッセージサーバー対応）
- **フロントエンド**: vanilla HTML/CSS/JavaScript

## 参考リンク

- [帰ってきたニコニコのニコ生コメントサーバーからのコメント取得備忘録](https://qiita.com/DaisukeDaisuke/items/3938f245caec1e99d51e)
- [NDGRClient - Nicolive NDGR Message Server Client Library](https://github.com/tsukumijima/NDGRClient)

## 配布用ビルド（Windows インストーラー）

exe とインストーラー（.exe セットアップ）を作成する手順です。

### 必要なもの

- Python 3.11+ と本プロジェクトの依存関係（`pip install -r backend/requirements.txt` 済み）
- [PyInstaller](https://pyinstaller.org/) … `pip install pyinstaller`
- [Inno Setup](https://jrsoftware.org/isinfo.php)（日本語対応）… インストーラー作成用（無料）

### 手順

1. **exe をビルド**
   ```bash
   pyinstaller build.spec
   ```
   `dist\ニコ生コメントビュアー\` に exe と DLL が出力されます。

2. **インストーラーをビルド**
   - Inno Setup をインストール後、プロジェクトフォルダで:
   ```bash
   "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" installer.iss
   ```
   （インストール先は環境に合わせて変更してください。）
   - できあがり: `dist\ニコ生コメントビュアー_Setup_v1.0.exe`

このセットアップを配布すると、ユーザーはウィザードに従ってインストールし、スタートメニュー・デスクトップから起動できます。

> **注意**: exe 実行時に `ModuleNotFoundError` が出る場合は、`pyinstaller --collect-all ndgr_client --collect-all pywebview build.spec` で再ビルドしてみてください。

## GitHub でリポジトリを作成する

1. **GitHub にログイン**して [github.com/new](https://github.com/new) を開く。

2. **リポジトリ名**を入力（例: `nicolive-comment-viewer`）。  
   - 説明は任意（例: 「ニコ生コメントビュアー - 配信者向け」）。  
   - Public を選択。  
   - 「Add a README file」は**付けない**（既に README があるため）。  
   - **Create repository** をクリック。

3. **ローカルで Git を初期化してプッシュ**（ターミナルでプロジェクトフォルダを開いて実行）:

   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/area51jp/nicolive-comment-viewer.git
   git push -u origin main
   ```

4. **アップデート配布**用に、`app.py` の `GITHUB_REPO` を設定する:
   ```python
   GITHUB_REPO = "area51jp/nicolive-comment-viewer"  # すでに app.py に設定済み
   ```

### GitHub でリリースを作成する

- **手順**: [RELEASE.md](RELEASE.md) を参照。
- **簡単に開く**: プロジェクトフォルダの **`open_release_page.bat`** をダブルクリックすると、GitHub の「新規リリース」ページが開きます。タグ `v1.0` を付けて「Publish release」すれば、アプリ内の「アップデートを確認」で v1.0 が取得されます。

## ライセンス

MIT License
