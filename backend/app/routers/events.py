"""SSE 状态广播（任务 / 队列变化实时推送）。"""
import asyncio, json, time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from .. import config as cfg, db

router = APIRouter()


_SSE_CLIENTS = set()


def _state_digest_sync():
    parts = []
    try:
        rows = db.query("SELECT id,status,progress FROM tasks ORDER BY created_at DESC LIMIT 30")
        parts.append("|".join(f"{r['id']}:{r['status']}:{r.get('progress') or 0}" for r in rows))
        cnt = db.one("SELECT COUNT(*) n FROM tasks")["n"]
        parts.append(str(cnt))
    except Exception:
        parts.append("err")
    return "#".join(parts)


async def _comfy_queue_sig():
    cfg_s = db.get_setting("comfyui", {}) or {}
    url = (cfg_s.get("url") or cfg.COMFY_URL).rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=1.2) as client:
            r = await client.get(url + "/queue")
            if r.status_code == 200:
                j = r.json()
                qr = [str(x[1]) for x in (j.get("queue_running") or []) if isinstance(x, list) and len(x) > 1]
                qp = [str(x[1]) for x in (j.get("queue_pending") or []) if isinstance(x, list) and len(x) > 1]
                return "q:" + ",".join(qr) + ";" + ",".join(qp)
    except Exception:
        pass
    return "q:err"


async def _state_signature():
    digest = await asyncio.to_thread(_state_digest_sync)
    q = await _comfy_queue_sig()
    return digest + "||" + q


async def sse_broadcast():
    last = ""
    while True:
        try:
            if _SSE_CLIENTS:
                sig = await _state_signature()
                if sig != last:
                    last = sig
                    for q in list(_SSE_CLIENTS):
                        try:
                            q.put_nowait(sig)
                        except Exception:
                            _SSE_CLIENTS.discard(q)
            else:
                last = ""
            await asyncio.sleep(0.7)
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(1.0)


@router.get("/api/events")
async def sse_events(request: Request):
    async def gen():
        q = asyncio.Queue(maxsize=32)
        _SSE_CLIENTS.add(q)
        try:
            try:
                cur = await _state_signature()
                yield "event: state\ndata: " + json.dumps({"sig": cur, "ts": int(time.time())}) + "\n\n"
            except Exception:
                yield ": connected\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    sig = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield "event: state\ndata: " + json.dumps({"sig": sig, "ts": int(time.time())}) + "\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            _SSE_CLIENTS.discard(q)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no"})





