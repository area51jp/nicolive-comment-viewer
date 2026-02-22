@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

set REPO=https://github.com/area51jp/nicolive-comment-viewer.git

echo === Push to GitHub ===
echo Repo: %REPO%
echo.

git --version >nul 2>&1
if errorlevel 1 (
  echo Git がインストールされていないか、PATH に含まれていません。
  echo.
  echo インストール: https://git-scm.com/download/win
  echo インストール後、このバッチを再度実行してください。
  echo.
  set /p OPEN="ダウンロードページを開きますか? (Y/N): "
  if /i "%OPEN%"=="Y" start "" "https://git-scm.com/download/win"
  pause
  exit /b 1
)

if not exist .git (
  echo git init ...
  git init
)

git config --get user.email >nul 2>&1
if errorlevel 1 goto set_git_identity
goto skip_set_git_identity

:set_git_identity
echo Git の作者情報が未設定です。メールアドレスと名前を入力してください。
echo （Enter のみでスキップする場合、後で手動設定が必要です）
echo.
set /p GIT_EMAIL="Email: "
set /p GIT_NAME="Name: "
if "%GIT_EMAIL%"=="" (
  echo.
  echo 未入力のため終了します。コマンドプロンプトで以下を実行してから再度お試しください:
  echo   git config --global user.email "your@email.com"
  echo   git config --global user.name "Your Name"
  echo.
  pause
  exit /b 1
)
if "%GIT_NAME%"=="" (
  echo.
  echo 名前が未入力のため終了します。
  echo.
  pause
  exit /b 1
)
git config --global user.email "%GIT_EMAIL%"
git config --global user.name "%GIT_NAME%"
git config user.email "%GIT_EMAIL%"
git config user.name "%GIT_NAME%"
echo.
echo 設定しました。続行します。
echo.

:skip_set_git_identity

if not exist .git\refs\heads\main (
  git add .
  git status
  git commit -m "Initial commit: nicolive-comment-viewer v1.0"
  if errorlevel 1 (
    echo.
    echo コミットに失敗しました。追加するファイルがありません。
    echo .gitignore で除外しすぎていないか、フォルダ内にソースがあるか確認してください。
    pause
    exit /b 1
  )
  git branch -M main
  git remote add origin %REPO%
  echo.
  echo Pushing. You may be asked to log in to GitHub.
  git push -u origin main
) else (
  echo Existing repo. Commit and push.
  git add .
  git status
  git rev-parse -q --verify main >nul 2>&1
  if errorlevel 1 (
    echo.
    echo Branch main does not exist yet. Creating initial commit.
    git commit -m "Initial commit: nicolive-comment-viewer v1.0"
    if errorlevel 1 (
      echo コミットに失敗しました。追加するファイルがあるか確認してください。
      pause
      exit /b 1
    )
    git branch -M main 2>nul
    git remote add origin %REPO% 2>nul
    git remote set-url origin %REPO% 2>nul
  ) else (
    set /p OK="Commit and push? (Y/N): "
    if /i "%OK%" neq "Y" exit /b 0
    git commit -m "Update: nicolive-comment-viewer" 2>nul || echo No changes or already committed.
    git remote add origin %REPO% 2>nul
    git remote set-url origin %REPO% 2>nul
  )
  echo.
  echo Pushing. You may be asked to log in to GitHub.
  git push -u origin main
)

if errorlevel 1 (
  echo.
  echo --- Push failed. Common causes: ---
  echo 1. Not logged in: open https://github.com/login in browser, then try again.
  echo 2. No write access: repo must be area51jp/nicolive-comment-viewer and you must have push rights.
  echo 3. First time: Windows may open browser or ask for GitHub login.
  echo.
  echo Run in this folder to try again: git push -u origin main
  pause
  exit /b 1
)

echo.
echo === Done ===
echo https://github.com/area51jp/nicolive-comment-viewer
pause
