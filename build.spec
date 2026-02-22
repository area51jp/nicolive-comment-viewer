# PyInstaller spec - ニコ生コメントビュアー 配布用（onedir → インストーラー用）
# 実行: pyinstaller build.spec  （プロジェクトフォルダで実行すること）

import os
from pathlib import Path

block_cipher = None
try:
    _spec_dir = os.path.abspath(os.path.dirname(os.path.abspath(__file__)))
except NameError:
    _spec_dir = os.getcwd()
project_dir = Path(_spec_dir)

# フロントエンドをそのままバンドル
frontend_files = [
    (str(project_dir / 'frontend' / 'index.html'), 'frontend'),
    (str(project_dir / 'frontend' / 'style.css'), 'frontend'),
    (str(project_dir / 'frontend' / 'app.js'), 'frontend'),
]

a = Analysis(
    ['app.py'],
    pathex=[str(project_dir)],
    binaries=[],
    datas=frontend_files,
    hiddenimports=[
        'webview',
        'httpx',
        'ndgr_client',
        'pywebview',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='ニコ生コメントビュアー',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='ニコ生コメントビュアー',
)
