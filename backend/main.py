"""
ニコ生コメントビュアー - 配信者向けバックエンド
NDGRClient を使用してニコニコ生放送のコメントをリアルタイムで取得し、
WebSocket 経由でフロントエンドに配信します。
"""

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Dict, Optional

from fastapi import Body, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import Response

try:
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
    import httpx
except ImportError:
    httpx = None
from fastapi.middleware.cors import CORSMiddleware
from pathlib import Path

# VOICEVOX エンジン（要: VOICEVOX を起動して localhost:50021 で待機させる）
VOICEVOX_BASE = "http://127.0.0.1:50021"
VOICEVOX_TIMEOUT = 30.0

# NDGRClient のインポート（インストールが必要）
try:
    from ndgr_client import NDGRClient
except ImportError:
    NDGRClient = None


# 接続ごとのストリーム管理（複数放送対応）
_stream_tasks: Dict[str, asyncio.Task] = {}
_stream_events: Dict[str, asyncio.Event] = {}

# ユーザーID → ユーザー名キャッシュ（api.ce.nicovideo.jp 非公式API）
_user_name_cache: Dict[int, str] = {}
_user_name_fetching: set = set()
_user_name_semaphore = asyncio.Semaphore(5)


async def fetch_user_name(user_id: int) -> Optional[str]:
    """ユーザーIDからニックネームを取得（Vita/3DS向けAPI）"""
    if user_id <= 0:
        return None
    if user_id in _user_name_cache:
        return _user_name_cache[user_id]
    if user_id in _user_name_fetching:
        return None
    if httpx is None:
        return None

    _user_name_fetching.add(user_id)
    try:
        async with _user_name_semaphore:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(
                    f"http://api.ce.nicovideo.jp/api/v1/user.info?user_id={user_id}&__format=json"
                )
                if r.status_code != 200:
                    return None
                data = r.json()
                resp = data.get("nicovideo_user_response", {})
                if resp.get("@status") != "ok":
                    return None
                user = resp.get("user", {})
                nickname = user.get("nickname")
                if nickname:
                    _user_name_cache[user_id] = nickname
                    return nickname
    except Exception:
        pass
    finally:
        _user_name_fetching.discard(user_id)
    return None


async def stream_comments_to_websocket(program_id: str, websocket: WebSocket, connection_id: str):
    """NDGRClient からコメントを取得し、WebSocket に送信"""
    global _stream_tasks, _stream_events

    if NDGRClient is None:
        await websocket.send_json({
            "type": "error",
            "message": "NDGRClient がインストールされていません。pip install git+https://github.com/tsukumijima/NDGRClient を実行してください。"
        })
        return

    cancel_event = asyncio.Event()
    _stream_events[connection_id] = cancel_event

    try:
        ndgr_client = NDGRClient(program_id, verbose=False, console_output=False)

        # 放送情報を取得して送信（取得可能な場合）
        try:
            if hasattr(ndgr_client, 'fetchNicoLiveProgramInfo'):
                program_info = await ndgr_client.fetchNicoLiveProgramInfo()
                await websocket.send_json({
                    "type": "program_info",
                    "data": {
                        "title": getattr(program_info, 'title', ''),
                        "status": getattr(program_info, 'status', ''),
                        "program_id": getattr(program_info, 'nicoliveProgramId', program_id),
                        "open_time": getattr(program_info, 'openTime', 0),
                        "end_time": getattr(program_info, 'endTime', 0),
                    }
                })
        except Exception:
            pass

        async for comment in ndgr_client.streamComments():
            # キャンセル要求をチェック
            if cancel_event.is_set():
                break

            # NDGRComment を JSON シリアライズ可能な形式に変換
            color_val = comment.color
            if isinstance(color_val, str):
                color_str = color_val
            elif hasattr(color_val, "r") and hasattr(color_val, "g") and hasattr(color_val, "b"):
                color_str = f"#{color_val.r:02x}{color_val.g:02x}{color_val.b:02x}"
            else:
                color_str = "white"

            user_name = None
            if comment.raw_user_id > 0:
                user_name = _user_name_cache.get(comment.raw_user_id)

            comment_data = {
                "type": "comment",
                "data": {
                    "id": comment.id,
                    "at": comment.at.isoformat(),
                    "no": comment.no,
                    "content": comment.content,
                    "raw_user_id": comment.raw_user_id,
                    "hashed_user_id": comment.hashed_user_id,
                    "user_name": user_name,
                    "account_status": comment.account_status,
                    "position": comment.position,
                    "size": comment.size,
                    "color": color_str,
                    "font": comment.font,
                }
            }
            await websocket.send_json(comment_data)

            # ユーザー名が未取得なら非同期で取得し、取得後に更新を送信
            if comment.raw_user_id > 0 and user_name is None and httpx:
                async def fetch_and_send_user_name(uid: int):
                    name = await fetch_user_name(uid)
                    if name and not cancel_event.is_set():
                        try:
                            await websocket.send_json({
                                "type": "user_name_update",
                                "raw_user_id": uid,
                                "user_name": name,
                            })
                        except Exception:
                            pass

                asyncio.create_task(fetch_and_send_user_name(comment.raw_user_id))

    except ValueError as e:
        if "already ended" in str(e).lower() or "終了" in str(e):
            await websocket.send_json({
                "type": "error",
                "message": "この放送は既に終了しています。"
            })
        else:
            await websocket.send_json({
                "type": "error",
                "message": str(e)
            })
    except Exception as e:
        await websocket.send_json({
            "type": "error",
            "message": f"コメント取得中にエラーが発生しました: {str(e)}"
        })
    finally:
        _stream_tasks.pop(connection_id, None)
        _stream_events.pop(connection_id, None)
        await websocket.send_json({"type": "stream_ended"})


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    # シャットダウン時に全ストリームを停止
    global _stream_events
    for ev in _stream_events.values():
        ev.set()


app = FastAPI(
    title="ニコ生コメントビュアー",
    description="配信者向けニコニコ生放送コメントビュアー",
    lifespan=lifespan
)

# CORS を有効化（開発時用）
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
async def root():
    """API ルート（ブラウザ表示は廃止。デスクトップアプリから利用してください）"""
    return {"message": "ニコ生コメントビュアー API", "docs": "/docs"}


@app.websocket("/ws/{program_id}")
async def websocket_endpoint(websocket: WebSocket, program_id: str):
    """コメントストリーミング用 WebSocket エンドポイント（複数接続対応）"""
    global _stream_tasks, _stream_events

    await websocket.accept()

    if not (program_id.startswith("lv") or program_id.startswith("ch")):
        await websocket.send_json({
            "type": "error",
            "message": "無効なプログラムIDです。lv または ch で始まるIDを指定してください。"
        })
        await websocket.close()
        return

    connection_id = f"{program_id}_{id(websocket)}"

    # この接続の既存ストリームがあれば停止
    if connection_id in _stream_events:
        _stream_events[connection_id].set()
    if connection_id in _stream_tasks and not _stream_tasks[connection_id].done():
        _stream_tasks[connection_id].cancel()
        try:
            await _stream_tasks[connection_id]
        except asyncio.CancelledError:
            pass

    # 新しいストリームを開始
    _stream_tasks[connection_id] = asyncio.create_task(
        stream_comments_to_websocket(program_id, websocket, connection_id)
    )

    try:
        while True:
            data = await websocket.receive_text()
            msg = json.loads(data)
            if msg.get("type") == "stop" and connection_id in _stream_events:
                _stream_events[connection_id].set()
                break
    except WebSocketDisconnect:
        if connection_id in _stream_events:
            _stream_events[connection_id].set()
    except Exception:
        if connection_id in _stream_events:
            _stream_events[connection_id].set()


@app.get("/api/health")
async def health():
    """ヘルスチェック"""
    return {"status": "ok", "ndgr_available": NDGRClient is not None}


# --- VOICEVOX TTS ---
@app.get("/api/tts/speakers")
async def tts_speakers():
    """VOICEVOX の話者一覧を取得（VOICEVOX が起動している必要あり）"""
    if httpx is None:
        return {"error": "httpx がインストールされていません", "speakers": []}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get(f"{VOICEVOX_BASE}/speakers")
            r.raise_for_status()
            return r.json()
    except Exception as e:
        return {"error": str(e), "speakers": [], "hint": "VOICEVOX を起動して localhost:50021 で待機させてください"}


@app.post("/api/tts")
async def tts_synthesize(
    text: str = Body(..., embed=True),
    speaker: int = Body(1, embed=True),
):
    """
    テキストを VOICEVOX で音声合成し WAV を返す。
    body: { "text": "読み上げるテキスト", "speaker": 1 }  (speaker は話者ID)
    """
    if httpx is None:
        return Response(content=b"", status_code=503, media_type="audio/wav")
    text = (text or "").strip()
    if not text:
        return Response(content=b"", status_code=400, media_type="application/json")
    if len(text) > 200:
        text = text[:200]
    try:
        async with httpx.AsyncClient(timeout=VOICEVOX_TIMEOUT) as client:
            # 1) audio_query
            r = await client.post(
                f"{VOICEVOX_BASE}/audio_query",
                params={"text": text, "speaker": speaker},
            )
            r.raise_for_status()
            query = r.json()
            # 2) synthesis
            r2 = await client.post(
                f"{VOICEVOX_BASE}/synthesis",
                params={"speaker": speaker},
                json=query,
            )
            r2.raise_for_status()
            return Response(content=r2.content, media_type="audio/wav")
    except httpx.ConnectError:
        return Response(content=b"", status_code=503, media_type="audio/wav")
    except Exception as e:
        return Response(content=b"", status_code=502, media_type="audio/wav")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8766)
