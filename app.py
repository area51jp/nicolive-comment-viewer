"""
ニコ生コメントビュアー - デスクトップアプリケーション
PyWebView でネイティブウィンドウとして起動します。
バックエンドの HTTP サーバーは使わず、PyWebView の JS API で Python と直接やり取りします。
"""

__version__ = "1.0"

# GitHub のリポジトリ（Releases で配布・アップデート確認に使用）
GITHUB_REPO = "area51jp/nicolive-comment-viewer"

import asyncio
import base64
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

# プロジェクトパス（PyInstaller 凍結時は _MEIPASS を参照）
if getattr(sys, "frozen", False):
    _base = Path(sys._MEIPASS)
else:
    _base = Path(__file__).resolve().parent
project_root = _base
backend_dir = project_root / "backend"
if backend_dir.exists():
    sys.path.insert(0, str(backend_dir))

frontend_dir = project_root / "frontend"
index_path = frontend_dir / "index.html"

# NDGRClient
try:
    from ndgr_client import NDGRClient
except ImportError:
    NDGRClient = None

try:
    import httpx
except ImportError:
    httpx = None

VOICEVOX_TIMEOUT = 30.0
_config_path = project_root / "config.json"

# VOICEVOX 設定（API で変更可能）
_voicevox_base_url = "http://127.0.0.1:50021"
_voicevox_exe_path = ""
_voicevox_auto_launch = True
_voicevox_lock = threading.Lock()


def _detect_voicevox_candidates():
    """VOICEVOX 実行ファイルの候補パスをリストで返す"""
    candidates = []
    try:
        if sys.platform == "win32":
            local = os.environ.get("LOCALAPPDATA", "")
            prog = os.environ.get("ProgramFiles", "C:\\Program Files")
            prog86 = os.environ.get("ProgramFiles(x86)", "C:\\Program Files (x86)")
            for base in [local, prog, prog86]:
                if not base:
                    continue
                for name in ["VOICEVOX", "VOICEVOX Engine"]:
                    for exe in ["VOICEVOX.exe", "voicevox_engine.exe", "run.exe"]:
                        p = Path(base) / name / exe
                        if p.exists():
                            candidates.append(str(p.resolve()))
            user = os.environ.get("USERPROFILE", "")
            if user:
                for exe in ["VOICEVOX.exe", "voicevox_engine.exe"]:
                    p = Path(user) / "VOICEVOX" / exe
                    if p.exists():
                        candidates.append(str(p.resolve()))
        else:
            for base in [Path.home(), Path("/opt"), Path("/usr/local")]:
                for name in ["VOICEVOX", "voicevox"]:
                    p = base / name / "VOICEVOX"
                    if p.exists():
                        candidates.append(str(p.resolve()))
    except Exception:
        pass
    return list(dict.fromkeys(candidates))


def _load_config():
    """config.json を読み込む"""
    out = {"voicevox_path": "", "voicevox_url": "", "voicevox_auto_launch": True}
    try:
        if _config_path.exists():
            with open(_config_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                out.update(data)
    except Exception:
        pass
    return out


def _save_config():
    """現在の VOICEVOX 設定を config.json に保存"""
    try:
        with _voicevox_lock:
            path = _voicevox_exe_path
            url = _voicevox_base_url
        data = {
            "voicevox_path": path,
            "voicevox_url": url,
            "voicevox_auto_launch": _voicevox_auto_launch,
        }
        with open(_config_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def _launch_voicevox_process(exe_path: str):
    """VOICEVOX を subprocess で起動（ブロッキングなし）"""
    try:
        p = Path(exe_path)
        if not p.exists():
            return
        subprocess.Popen(
            [str(p)],
            cwd=str(p.parent),
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
    except Exception:
        pass

# スレッド間: コメント・TTS 用キュー
_comment_queue = queue.Queue()
_tts_job_queue = queue.Queue()
_tts_result_queue = queue.Queue()
_stop_event = threading.Event()
_stream_thread = None

# 生ID → ユーザー名（api.ce.nicovideo.jp 非公式API）
_user_name_cache = {}
_user_name_requested = set()
_user_name_lock = threading.Lock()
_user_name_fetch_queue = queue.Queue()
_user_name_worker_thread = None


def _fetch_user_name_sync(user_id: int):
    """同期でユーザーIDからニックネームを取得"""
    if user_id <= 0 or httpx is None:
        return None
    try:
        with httpx.Client(timeout=5.0) as client:
            r = client.get(
                f"http://api.ce.nicovideo.jp/api/v1/user.info?user_id={user_id}&__format=json"
            )
            if r.status_code != 200:
                return None
            data = r.json()
            resp = data.get("nicovideo_user_response", {})
            if resp.get("@status") != "ok":
                return None
            return (resp.get("user") or {}).get("nickname")
    except Exception:
        return None


def _user_name_worker():
    """キューから user_id を取り出し取得してキャッシュし、user_name_update をコメントキューへ送る"""
    while True:
        try:
            user_id = _user_name_fetch_queue.get()
            if user_id is None:
                break
            with _user_name_lock:
                if user_id in _user_name_cache:
                    continue
            name = _fetch_user_name_sync(user_id)
            with _user_name_lock:
                if name:
                    _user_name_cache[user_id] = name
                _user_name_requested.discard(user_id)
            _comment_queue.put({
                "type": "user_name_update",
                "raw_user_id": user_id,
                "user_name": name,
            })
        except Exception:
            pass


def _ensure_user_name_worker():
    global _user_name_worker_thread
    if _user_name_worker_thread is not None and _user_name_worker_thread.is_alive():
        return
    _user_name_worker_thread = threading.Thread(target=_user_name_worker, daemon=True)
    _user_name_worker_thread.start()


def _fetch_program_stats_sync(program_id: str):
    """視聴ページから来場者数・アクティブ数・コミュニティレベルを取得（取得できない場合は None）"""
    out = {"watch_count": None, "active_count": None, "community_level": None}
    if not program_id or not httpx:
        return out
    try:
        url = f"https://live.nicovideo.jp/watch/{program_id}"
        with httpx.Client(timeout=10.0) as client:
            r = client.get(url)
            if r.status_code != 200:
                return out
            text = r.text or ""
    except Exception:
        return out
    try:
        for key, name in [
            ("watchCount", "watch_count"),
            ("activeCount", "active_count"),
            ("communityLevel", "community_level"),
        ]:
            m = re.search(rf'"{key}"\s*:\s*(\d+)', text)
            if m:
                out[name] = int(m.group(1))
    except Exception:
        pass
    return out


def _comment_to_dict(comment):
    """NDGR コメントをフロント用 dict に変換（生IDの場合はユーザー名を取得して送信）。例外時は None を返さず安全な値で返す。"""
    try:
        color_val = getattr(comment, "color", None)
        if isinstance(color_val, str):
            color_str = color_val
        elif hasattr(color_val, "r") and hasattr(color_val, "g") and hasattr(color_val, "b"):
            color_str = f"#{color_val.r:02x}{color_val.g:02x}{color_val.b:02x}"
        else:
            color_str = "white"

        user_name = None
        raw_uid = getattr(comment, "raw_user_id", 0) or 0
        if raw_uid > 0:
            with _user_name_lock:
                user_name = _user_name_cache.get(raw_uid)
                if user_name is None and raw_uid not in _user_name_requested:
                    _user_name_requested.add(raw_uid)
                    _user_name_fetch_queue.put(raw_uid)
            _ensure_user_name_worker()

        at_val = getattr(comment, "at", None)
        at_str = at_val.isoformat() if at_val is not None else ""

        return {
            "type": "comment",
            "data": {
                "id": getattr(comment, "id", ""),
                "at": at_str,
                "no": getattr(comment, "no", 0),
                "content": getattr(comment, "content", "") or "",
                "raw_user_id": raw_uid,
                "hashed_user_id": getattr(comment, "hashed_user_id", "") or "",
                "user_name": user_name,
                "account_status": getattr(comment, "account_status", ""),
                "position": getattr(comment, "position", ""),
                "size": getattr(comment, "size", ""),
                "color": color_str,
                "font": getattr(comment, "font", ""),
            },
        }
    except Exception:
        return {
            "type": "comment",
            "data": {
                "id": "",
                "at": "",
                "no": 0,
                "content": "(コメントの読み込みに失敗しました)",
                "raw_user_id": 0,
                "hashed_user_id": "",
                "user_name": None,
                "account_status": "",
                "position": "",
                "size": "",
                "color": "white",
                "font": "",
            },
        }


def _run_stream(program_id: str):
    """NDGR ストリームを asyncio で実行（別スレッド）"""
    if NDGRClient is None:
        _comment_queue.put({"type": "error", "message": "NDGRClient がインストールされていません。"})
        return

    async def stream():
        try:
            ndgr_client = NDGRClient(program_id, verbose=False, console_output=False)
            try:
                if hasattr(ndgr_client, 'fetchNicoLiveProgramInfo'):
                    program_info = await ndgr_client.fetchNicoLiveProgramInfo()
                    pid = getattr(program_info, 'nicoliveProgramId', program_id) or program_id
                    stats = _fetch_program_stats_sync(pid)
                    _comment_queue.put({
                        "type": "program_info",
                        "data": {
                            "title": getattr(program_info, 'title', ''),
                            "status": getattr(program_info, 'status', ''),
                            "program_id": pid,
                            "open_time": getattr(program_info, 'openTime', 0),
                            "end_time": getattr(program_info, 'endTime', 0),
                            "watch_count": stats.get("watch_count"),
                            "active_count": stats.get("active_count"),
                            "community_level": stats.get("community_level"),
                        },
                    })
            except Exception:
                pass

            async for comment in ndgr_client.streamComments():
                if _stop_event.is_set():
                    break
                try:
                    _comment_queue.put(_comment_to_dict(comment))
                except Exception:
                    pass
        except ValueError as e:
            if "already ended" in str(e).lower() or "終了" in str(e):
                _comment_queue.put({"type": "error", "message": "この放送は既に終了しています。"})
            else:
                _comment_queue.put({"type": "error", "message": str(e)})
        except Exception as e:
            _comment_queue.put({"type": "error", "message": f"コメント取得中にエラー: {str(e)}"})
        finally:
            _comment_queue.put({"type": "stream_ended"})

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        loop.run_until_complete(stream())
    finally:
        loop.close()


def _tts_worker():
    """TTS ジョブを処理し、結果を base64 でキューに入れる"""
    while True:
        try:
            item = _tts_job_queue.get()
            if item is None:
                break
            if isinstance(item, dict):
                text = item.get("text", "")
                speaker = int(item.get("speaker", 1))
                speed_scale = float(item.get("speed_scale", 1.0))
                pitch_scale = float(item.get("pitch_scale", 0.0))
                volume_scale = float(item.get("volume_scale", 1.0))
                max_chars = int(item.get("max_chars", 200))
            else:
                text, speaker = item
                speed_scale, pitch_scale, volume_scale, max_chars = 1.0, 0.0, 1.0, 200
            text = (text or "").strip()[:max(1, max_chars)]
            if not text or not httpx:
                continue
            with _voicevox_lock:
                base_url = _voicevox_base_url
            try:
                with httpx.Client(timeout=VOICEVOX_TIMEOUT) as client:
                    r = client.post(
                        f"{base_url}/audio_query",
                        params={"text": text, "speaker": speaker},
                    )
                    r.raise_for_status()
                    query = r.json()
                    query["speedScale"] = max(0.5, min(2.0, speed_scale))
                    query["pitchScale"] = max(-0.15, min(0.15, pitch_scale))
                    if "volumeScale" in query:
                        query["volumeScale"] = max(0.0, min(2.0, volume_scale))
                    r2 = client.post(
                        f"{base_url}/synthesis",
                        params={"speaker": speaker},
                        json=query,
                    )
                    r2.raise_for_status()
                    b64 = base64.b64encode(r2.content).decode("ascii")
                    _tts_result_queue.put(b64)
            except Exception:
                pass
        except Exception:
            pass


_tts_thread = None


class Api:
    """PyWebView から呼ばれる API（サーバー不要）"""

    def set_always_on_top(self, value: bool):
        try:
            import webview
            w = webview.active_window()
            if w:
                w.on_top = value
        except Exception:
            pass

    def connect(self, program_id: str):
        """放送に接続し、コメント取得を開始。既存のストリームは停止してから新規開始する。"""
        global _stream_thread
        try:
            _stop_event.set()
            if _stream_thread is not None and _stream_thread.is_alive():
                _stream_thread.join(timeout=3.0)
            _stop_event.clear()
            while not _comment_queue.empty():
                try:
                    _comment_queue.get_nowait()
                except queue.Empty:
                    break
            pid = (program_id or "").strip()
            if not pid:
                return json.dumps({"ok": False, "error": "放送IDを入力してください"})
            _stream_thread = threading.Thread(target=_run_stream, args=(pid,), daemon=True)
            _stream_thread.start()
            return "ok"
        except Exception as e:
            return json.dumps({"ok": False, "error": str(e)})

    def disconnect(self):
        """ストリーム停止"""
        try:
            _stop_event.set()
            return "ok"
        except Exception as e:
            return json.dumps({"ok": False, "error": str(e)})

    def poll_comments(self):
        """溜まったコメント・イベントをまとめて返す（JSON 文字列）。1回あたりの件数上限でUIのフリーズを防ぐ。"""
        out = []
        max_per_poll = 100
        try:
            while len(out) < max_per_poll:
                try:
                    out.append(_comment_queue.get_nowait())
                except queue.Empty:
                    break
        except Exception:
            pass
        try:
            return json.dumps(out)
        except Exception:
            return "[]"

    def set_voicevox_url(self, url: str):
        """VOICEVOX API の URL を設定（例: http://127.0.0.1:50021）"""
        global _voicevox_base_url
        u = (url or "").strip()
        if u and not u.startswith("http"):
            u = "http://" + u
        with _voicevox_lock:
            _voicevox_base_url = u or "http://127.0.0.1:50021"
        _save_config()
        return "ok"

    def get_voicevox_url(self):
        """現在の VOICEVOX API URL を返す"""
        with _voicevox_lock:
            return _voicevox_base_url

    def detect_voicevox_path(self):
        """VOICEVOX 実行ファイルの候補パスを検索して JSON 配列で返す"""
        return json.dumps(_detect_voicevox_candidates())

    def set_voicevox_path(self, path: str):
        """VOICEVOX 実行ファイルのパスを設定（手動指定用）"""
        global _voicevox_exe_path
        _voicevox_exe_path = (path or "").strip()
        _save_config()
        return "ok"

    def set_voicevox_auto_launch(self, value: bool):
        """起動時に VOICEVOX を自動起動するか"""
        global _voicevox_auto_launch
        _voicevox_auto_launch = bool(value)
        _save_config()
        return "ok"

    def get_voicevox_auto_launch(self):
        """起動時自動起動の設定を返す"""
        return json.dumps({"auto_launch": _voicevox_auto_launch})

    def get_voicevox_path(self):
        """設定されている VOICEVOX 実行ファイルのパスを返す"""
        return _voicevox_exe_path

    def launch_voicevox(self):
        """設定されたパスから VOICEVOX を起動する。成功時は ok、失敗時はエラー文字列"""
        path = _voicevox_exe_path
        if not path or not Path(path).exists():
            cands = _detect_voicevox_candidates()
            path = cands[0] if cands else ""
        if not path:
            return json.dumps({"ok": False, "error": "パスが設定されていないか、ファイルがありません"})
        try:
            _launch_voicevox_process(path)
            time.sleep(1)
            return json.dumps({"ok": True})
        except Exception as e:
            return json.dumps({"ok": False, "error": str(e)})

    def get_tts_speakers(self):
        """VOICEVOX 話者一覧を返す（JSON 文字列）"""
        if not httpx:
            return json.dumps({"error": "httpx がありません", "speakers": []})
        with _voicevox_lock:
            base_url = _voicevox_base_url
        try:
            with httpx.Client(timeout=10.0) as client:
                r = client.get(f"{base_url}/speakers")
                r.raise_for_status()
                return r.text
        except Exception as e:
            return json.dumps({"error": str(e), "speakers": [], "hint": "VOICEVOX を起動するか、API URL を確認してください"})

    def tts_speak(self, text: str, speaker: int, speed_scale: float = 1.0, pitch_scale: float = 0.0, volume_scale: float = 1.0, max_chars: int = 200):
        """TTS ジョブをキューに追加（詳細パラメータ対応）"""
        text = (text or "").strip()
        if not text:
            return "ok"
        _tts_job_queue.put({
            "text": text,
            "speaker": int(speaker) if speaker else 1,
            "speed_scale": float(speed_scale) if speed_scale is not None else 1.0,
            "pitch_scale": float(pitch_scale) if pitch_scale is not None else 0.0,
            "volume_scale": float(volume_scale) if volume_scale is not None else 1.0,
            "max_chars": int(max_chars) if max_chars is not None else 200,
        })
        return "ok"

    def poll_tts_result(self):
        """TTS 結果が用意されていれば base64 を返す（なければ空文字）"""
        try:
            return _tts_result_queue.get_nowait()
        except queue.Empty:
            return ""

    def get_version(self):
        """現在のアプリバージョンを返す"""
        return json.dumps({"version": __version__})

    def check_update(self):
        """GitHub Releases で最新版を確認し、更新の有無を JSON で返す"""
        def fail(msg):
            return json.dumps({"ok": False, "error": msg, "current": __version__})

        try:
            if not GITHUB_REPO or not GITHUB_REPO.strip():
                return json.dumps({
                    "ok": True,
                    "update_available": False,
                    "current": __version__,
                    "message": "GitHub リポジトリが設定されていません。",
                })
            if not httpx:
                return fail("httpx がインストールされていません。")
            url = f"https://api.github.com/repos/{GITHUB_REPO.strip()}/releases/latest"
            headers = {
                "Accept": "application/vnd.github.v3+json",
                "User-Agent": "NicoliveCommentViewer/1.0",
            }
            with httpx.Client(timeout=15.0) as client:
                r = client.get(url, headers=headers)
                if r.status_code == 404:
                    return json.dumps({
                        "ok": True,
                        "update_available": False,
                        "current": __version__,
                        "message": "まだリリースがありません。GitHub の Releases で v1.0 を作成すると表示されます。",
                    })
                if r.status_code == 403:
                    return fail("GitHub API の制限に達しました。しばらく経ってからお試しください。")
                if r.status_code != 200:
                    return fail(f"GitHub から {r.status_code} が返りました。ネットワークを確認してください。")
                try:
                    data = r.json()
                except Exception:
                    return fail("GitHub の応答を読み取れませんでした。")
                if not isinstance(data, dict):
                    return fail("応答形式が不正です。")
            latest_tag = (data.get("tag_name") or "").strip().lstrip("v")
            html_url = data.get("html_url") or ""
            body = (data.get("body") or "")[:500]
            current_parts = _version_parts(__version__)
            latest_parts = _version_parts(latest_tag)
            update_available = latest_parts > current_parts
            return json.dumps({
                "ok": True,
                "update_available": update_available,
                "current": __version__,
                "latest": latest_tag or data.get("tag_name", ""),
                "url": html_url,
                "body": body,
                "message": None,
            })
        except Exception as e:
            err = str(e).strip()[:120]
            if "connect" in err.lower() or "network" in err.lower() or "name or service" in err.lower():
                return fail("インターネットに接続できません。ネットワークを確認してください。")
            if "timeout" in err.lower() or "timed out" in err.lower():
                return fail("接続がタイムアウトしました。しばらく経ってからお試しください。")
            return fail("確認に失敗しました。（" + err + "）")


def _version_parts(ver: str):
    """バージョン文字列を比較用のタプルに変換（例: "1.2.3" -> (1, 2, 3)）"""
    ver = (ver or "").strip().lstrip("v")
    parts = []
    for s in ver.split(".")[:4]:
        try:
            parts.append(int(s))
        except ValueError:
            parts.append(0)
    return tuple(parts) if parts else (0, 0, 0)


def _auto_launch_voicevox():
    """起動時に VOICEVOX を自動起動（別スレッドで少し遅延して実行）"""
    time.sleep(2)
    if not _voicevox_auto_launch:
        return
    path = _voicevox_exe_path
    if not path or not Path(path).exists():
        cands = _detect_voicevox_candidates()
        path = cands[0] if cands else ""
    if path:
        _launch_voicevox_process(path)


def main():
    global _tts_thread, _voicevox_exe_path, _voicevox_base_url, _voicevox_auto_launch
    try:
        import webview
    except ImportError:
        print("PyWebView がインストールされていません。")
        print("  pip install pywebview")
        sys.exit(1)

    if not index_path.exists():
        print(f"フロントエンドが見つかりません: {index_path}")
        sys.exit(1)

    config = _load_config()
    _voicevox_exe_path = (config.get("voicevox_path") or "").strip()
    _voicevox_auto_launch = config.get("voicevox_auto_launch", True)
    cfg_url = (config.get("voicevox_url") or "").strip()
    if cfg_url:
        if not cfg_url.startswith("http"):
            cfg_url = "http://" + cfg_url
        _voicevox_base_url = cfg_url
    if not _voicevox_exe_path:
        cands = _detect_voicevox_candidates()
        if cands:
            _voicevox_exe_path = cands[0]

    _tts_thread = threading.Thread(target=_tts_worker, daemon=True)
    _tts_thread.start()

    threading.Thread(target=_auto_launch_voicevox, daemon=True).start()

    api = Api()
    window_url = index_path.as_uri()
    window = webview.create_window(
        title=f"ニコ生コメントビュアー - 配信者向け (v{__version__})",
        url=window_url,
        width=1100,
        height=750,
        min_size=(900, 600),
        resizable=True,
        js_api=api,
    )
    webview.start()


if __name__ == "__main__":
    main()
