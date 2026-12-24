"""智能调度中心路由：调度状态 / 暂停恢复 / 调度规则 / 队列控制 / 自动走查。"""
import asyncio
import time

import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import autocheck, autofix, config as cfg, db, dispatch
from ..common import _CANCELLED, update_task

router = APIRouter()


async def _comfy_snapshot():
    cs = db.get_setting("comfyui", {}) or {}
    url = (cs.get("url") or cfg.COMFY_URL).rstrip("/")
    out = {"online": False, "running": 0, "pending": 0, "url": url}
    try:
        async with httpx.AsyncClient(timeout=1.5) as c:
            r = await c.get(url + "/queue")
            if r.status_code == 200:
                j = r.json() or {}

                def _mine(x):
                    try:
                        return isinstance(x[3], dict) and x[3].get("client_id") == "aistudio"
                    except Exception:
                        return False

                run = [x for x in (j.get("queue_running") or []) if isinstance(x, list)]
                pend = [x for x in (j.get("queue_pending") or []) if isinstance(x, list)]
                out["online"] = True
                out["running"] = len([x for x in run if not _mine(x)])
                out["pending"] = len([x for x in pend if not _mine(x)])
    except Exception:
        pass
    return out


def _task_rows():
    rows = db.query("SELECT id, project_id, type, status, progress, payload, created_at, updated_at FROM tasks WHERE status IN ('running','pending') ORDER BY created_at") or []
    out = []
    for r in rows:
        p = db.jload(r.get("payload"), {}) or {}
        if not isinstance(p, dict):
            p = {}
        out.append({"id": r["id"], "project_id": r.get("project_id") or "", "type": r.get("type") or "",
                    "status": r.get("status") or "", "progress": r.get("progress") or 0,
                    "name": str(p.get("name") or p.get("workflow") or p.get("prompt") or r.get("type") or "")[:80],
                    "kind": p.get("kind") or "", "created_at": r.get("created_at") or 0})
    return out


async def _state():
    snap = dispatch.snapshot()
    counts = {}
    try:
        for r in (db.query("SELECT status, COUNT(*) n FROM tasks GROUP BY status") or []):
            counts[r["status"]] = r["n"]
    except Exception:
        pass
    return {
        "ok": True,
        "paused": snap["paused"], "pausedAt": snap["pausedAt"], "pauseNote": snap["pauseNote"],
        "maxGpuJobs": snap["maxGpuJobs"], "priority": snap["priority"],
        "active": snap["active"], "waiting": snap["waiting"], "tasks": _task_rows(),
        "counts": {k: counts.get(k, 0) for k in ("running", "pending", "done", "failed", "cancelled")},
        "comfy": await _comfy_snapshot(),
        "rules": dispatch.get_rules(),
        "at": int(time.time() * 1000),
    }


@router.get("/api/dispatch/state")
async def dispatch_state():
    return await _state()


@router.get("/api/dispatch/rules")
def dispatch_rules():
    return {"ok": True, "rules": dispatch.get_rules(), "kinds": dispatch.KINDS, "defaults": dispatch.DEFAULT_RULES,
            "catalog": autocheck.catalog(), "groups": [{"id": g, "name": n} for g, n in autocheck.GROUPS]}


@router.post("/api/dispatch/rules")
async def save_dispatch_rules(req: Request):
    b = await req.json()
    rules = dispatch.save_rules(b if isinstance(b, dict) else {})
    await dispatch.notify_all()
    return {"ok": True, "rules": rules}


@router.post("/api/dispatch/pause")
async def pause_dispatch(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    dispatch.set_paused(bool(b.get("paused")), b.get("note") if "note" in b else None)
    await dispatch.notify_all()
    return await _state()


@router.post("/api/dispatch/queue/cancel")
async def cancel_queue(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    tid = str(b.get("task_id") or "").strip()
    if tid:
        from .tasks import cancel_task
        r = await cancel_task(tid)
        return {"ok": True, "cancelled": 1 if r.get("cancelled") else 0, "result": r}
    if b.get("pending"):
        rows = db.query("SELECT id FROM tasks WHERE status='pending'") or []
        n = 0
        for r in rows:
            _CANCELLED.add(r["id"])
            update_task(r["id"], status="cancelled", progress=100, error="已手动取消（调度中心）")
            n += 1
        await dispatch.notify_all()
        return {"ok": True, "cancelled": n}
    raise HTTPException(400, "请提供 task_id 或 pending=true")


@router.post("/api/dispatch/autocheck")
async def run_autocheck(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    pid = str(b.get("project_id") or "").strip() or None
    if pid and not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    report = await asyncio.to_thread(autocheck.run_all, pid, False)
    return report


@router.get("/api/dispatch/autocheck/last")
def autocheck_last():
    return {"ok": True, **autocheck.last_report()}


# ---------------- 自动走查联动：一键修复（先规划后执行） ----------------
@router.get("/api/dispatch/fix/plan")
def fix_plan(project_id: str = ""):
    pid = (project_id or "").strip()
    if not pid:
        raise HTTPException(400, "缺少 project_id")
    p = autofix.plan(pid)
    if p is None:
        raise HTTPException(404, "项目不存在")
    return {"ok": True, **p}


@router.post("/api/dispatch/fix")
async def fix_run(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    pid = str(b.get("project_id") or "").strip()
    if not pid:
        raise HTTPException(400, "缺少 project_id")
    actions = b.get("actions")
    if isinstance(actions, str):
        actions = [actions]
    if not isinstance(actions, list) or not actions:
        raise HTTPException(400, "请选择至少一个修复项")
    res = await autofix.run_fixes(pid, actions)
    if res is None:
        raise HTTPException(404, "项目不存在")
    return res
