"""任务中心路由（列表 / 停止 / 删除 / 清理 + ComfyUI 实时任务）。"""
import asyncio
import json
import time
from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import comfy, config as cfg, db
from ..common import _CANCELLED, _chk_cancel, create_task, update_task

router = APIRouter()


def _comfy_text_type(graph):
    text, ttype = "", "image"
    if not isinstance(graph, dict):
        return text, ttype
    for _, node in graph.items():
        if not isinstance(node, dict):
            continue
        ct = str(node.get("class_type") or "")
        ins = node.get("inputs") or {}
        if not text:
            for key in ("prompt", "text", "positive", "positive_prompt"):
                v = ins.get(key)
                if isinstance(v, str) and v.strip():
                    text = v.strip()
                    break
        lc = ct.lower()
        if ("video" in lc) or ("vhs" in lc):
            ttype = "video"
        if ("audio" in lc) or ("tts" in lc) or ("mp3" in lc):
            ttype = "audio"
    return text[:80], ttype


async def _comfy_live_tasks():
    """把 ComfyUI 实时队列与近 20 条历史转成虚拟任务（排除应用自身提交的 aistudio 客户端，避免重复计数）。"""
    cfg_s = db.get_setting("comfyui", {}) or {}
    url = (cfg_s.get("url") or cfg.COMFY_URL).rstrip("/")
    out = []
    now_t = int(time.time())
    try:
        async with httpx.AsyncClient(timeout=1.6) as client:
            r = await client.get(url + "/queue")
            if r.status_code == 200:
                j = r.json()
                for state, key in (("running", "queue_running"), ("pending", "queue_pending")):
                    for it in (j.get(key) or []):
                        try:
                            pid = it[1]
                            graph = it[2] if len(it) > 2 else {}
                            extra = it[3] if len(it) > 3 else {}
                        except Exception:
                            continue
                        cid = (extra or {}).get("client_id") if isinstance(extra, dict) else ""
                        if cid == "aistudio":
                            continue
                        text, tt = _comfy_text_type(graph)
                        out.append({"id": "comfy:" + str(pid), "project_id": None, "type": tt, "status": state,
                                    "progress": 0, "payload": {"prompt": text or ("ComfyUI " + state), "source": "本机"},
                                    "result": {}, "error": "", "created_at": now_t, "updated_at": now_t, "virtual": True})
            r2 = await client.get(url + "/history", params={"max_items": 20})
            if r2.status_code == 200:
                h = r2.json() or {}
                done_n = 0
                for pid, item in reversed(list(h.items())):
                    if done_n >= 20:
                        break
                    if not isinstance(item, dict):
                        continue
                    pr = item.get("prompt") or []
                    graph = pr[2] if len(pr) > 2 else {}
                    extra = pr[3] if len(pr) > 3 else {}
                    cid = (extra or {}).get("client_id") if isinstance(extra, dict) else ""
                    if cid == "aistudio":
                        continue
                    text, tt = _comfy_text_type(graph)
                    stt = (item.get("status") or {}).get("status_str") or "success"
                    ok = stt == "success"
                    out.append({"id": "comfy:" + str(pid), "project_id": None, "type": tt,
                                "status": "done" if ok else "failed", "progress": 100 if ok else 0,
                                "payload": {"prompt": text or "ComfyUI 任务", "source": "本机"},
                                "result": {}, "error": "" if ok else "ComfyUI 执行失败",
                                "created_at": now_t - done_n, "updated_at": now_t - done_n, "virtual": True})
                    done_n += 1
    except Exception:
        pass
    return out


@router.get("/api/tasks")
async def list_tasks(project_id: Optional[str] = None):
    if project_id:
        rows = db.query("SELECT * FROM tasks WHERE project_id=? ORDER BY created_at DESC LIMIT 100", (project_id,))
        live = []
    else:
        rows = db.query("SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100")
        live = await _comfy_live_tasks()
    for r in rows:
        r["payload"] = db.jload(r.get("payload"), {})
        r["result"] = db.jload(r.get("result"), {})
    if live:
        seen, merged = set(), []
        for it in live + rows:
            iid = it.get("id")
            if iid in seen:
                continue
            seen.add(iid)
            merged.append(it)
        merged.sort(key=lambda x: x.get("created_at") or 0, reverse=True)
        rows = merged[:150]
    return rows


@router.delete("/api/tasks/{tid}")
def delete_task(tid: str):
    db.execute("DELETE FROM tasks WHERE id=?", (tid,))
    return {"ok": True}


@router.post("/api/tasks/{tid}/cancel")
async def cancel_task(tid: str):
    if tid.startswith("comfy:"):
        cfg_s = db.get_setting("comfyui", {}) or {}
        url = (cfg_s.get("url") or cfg.COMFY_URL).rstrip("/")
        prompt_id = tid.split("comfy:", 1)[1]
        try:
            async with httpx.AsyncClient(timeout=5) as client:
                q = (await client.get(url + "/queue")).json()
                running = q.get("queue_running") or []
                pending = q.get("queue_pending") or []
                is_run = any((isinstance(x, list) and len(x) > 1 and str(x[1]) == prompt_id) for x in running)
                is_pend = any((isinstance(x, list) and len(x) > 1 and str(x[1]) == prompt_id) for x in pending)
                if is_pend:
                    try:
                        await client.post(url + "/queue", json={"delete": [prompt_id]})
                    except Exception:
                        pass
                if is_run:
                    try:
                        await client.post(url + "/interrupt")
                    except Exception:
                        pass
            return {"ok": True, "cancelled": True, "virtual": True, "was": "running" if is_run else ("pending" if is_pend else "unknown")}
        except Exception as e:
            raise HTTPException(500, "停止 ComfyUI 任务失败：" + str(e)[:120])
    row = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
    if not row:
        raise HTTPException(404, "任务不存在")
    if row.get("status") in ("done", "failed", "cancelled"):
        return {"ok": True, "already": row.get("status")}
    _CANCELLED.add(tid)
    update_task(tid, status="cancelled", progress=100, error="已手动停止")
    return {"ok": True, "cancelled": True}


@router.post("/api/tasks/clear")
async def clear_tasks(req: Request):
    b = await req.json()
    st = (b.get("status") or "").strip()
    if st == "finished":
        db.execute("DELETE FROM tasks WHERE status IN ('done','failed','cancelled')")
    elif st in ("done", "failed", "cancelled"):
        db.execute("DELETE FROM tasks WHERE status=?", (st,))
    else:
        raise HTTPException(400, "只能清理已完成或失败的任务")
    return {"ok": True}


