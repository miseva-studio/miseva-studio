"""智能调度中心路由：调度状态 / 暂停恢复 / 调度规则 / 队列控制 / 自动走查。"""
import asyncio
import time

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from .. import autocheck, autofix, config as cfg, db, dispatch, plan_store, write_skills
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
async def dispatch_state(response: Response):
    # 实时状态：禁止任何中间层（含 AutoDL 公网映射）缓存，否则实例关机后前端仍读到旧的「在线」
    response.headers["Cache-Control"] = "no-store"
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


# ---------------- 自动走查 → 写法 SKILL 联动建议（只读；开关由 /api/write-skills/override 应用） ----------------
@router.get("/api/dispatch/skill-suggestions")
def skill_suggestions(project_id: str = ""):
    """根据最近一次走查报告，把命中规则映射成可开启的写法 SKILL（过滤已开启项，另列 already_on）。"""
    rep = db.get_setting("autocheck_last", {}) or {}
    if not isinstance(rep, dict) or not rep.get("projects"):
        return {"ok": True, "generated": False, "items": [], "total": 0, "note": "还没有走查报告；先点「立即走查」"}
    pid = str(project_id or "").strip()
    projects = list(rep.get("projects") or [])
    if pid:
        projects = [p for p in projects if p.get("id") == pid]
        if not projects:
            return {"ok": True, "generated": False, "items": [], "total": 0,
                    "note": "最近一次走查不包含该项目；请在顶部范围选当前项目后重新走查"}
    try:
        skills_meta = {s["id"]: s for s in write_skills.all_skills()}
    except Exception:
        skills_meta = {}
    items, total = [], 0
    for pr in projects:
        p_id = str(pr.get("id") or "")
        pname = str(pr.get("name") or "")
        rule_hits = {}
        for it in (pr.get("issues") or []):
            rid = str(it.get("rule") or "")
            if rid and rid in autocheck.RULE_SKILLS:
                rule_hits[rid] = rule_hits.get(rid, 0) + 1
        # 一键修复计划（只读规划，不执行）：与写法 SKILL 建议合并到同一操作区
        fix_actions = []
        try:
            fp = autofix.plan(p_id) or {}
            for a in (fp.get("actions") or []):
                fix_actions.append({"id": a.get("id") or "", "title": a.get("title") or a.get("id") or "",
                                    "count": int(a.get("count") or 0), "needs": a.get("needs") or "none",
                                    "async": bool(a.get("async")), "targets": (a.get("targets") or [])[:4]})
        except Exception:
            fix_actions = []
        if not rule_hits and not fix_actions:
            continue
        try:
            fmt = str((plan_store.effective(p_id, "") or {}).get("format") or "").strip().lower()
        except Exception:
            fmt = ""
        try:
            modes = (write_skills.effective_settings(p_id) or {}).get("modes") or {}
        except Exception:
            modes = {}
        want = {}

        def _add(sid_sk, rname, cnt):
            ex = want.setdefault(sid_sk, {"rules": [], "count": 0})
            if rname and rname not in ex["rules"]:
                ex["rules"].append(rname)
            ex["count"] += cnt

        for rid, cnt in sorted(rule_hits.items(), key=lambda kv: -kv[1]):
            rname = (autocheck._RMAP.get(rid) or {}).get("name") or rid
            for sid_sk in (autocheck.RULE_SKILLS.get(rid) or []):
                _add(sid_sk, rname, cnt)
            if rid in autocheck.FORMAT_BASE_RULES and fmt in ("t2va", "i2va", "fl2va", "ref2va"):
                _add("builtin:base:" + fmt, rname, cnt)
        skills, already = [], []
        for sid_sk, info in want.items():
            meta = skills_meta.get(sid_sk) or {}
            if not meta:
                continue
            cur = str(modes.get(sid_sk) or meta.get("mode") or "auto")
            row = {"id": sid_sk, "name": meta.get("name") or sid_sk, "kind": meta.get("kind") or "",
                   "summary": meta.get("summary") or "", "current": cur,
                   "from_rules": info["rules"][:4], "count": info["count"]}
            (already if cur == "on" else skills).append(row)
        if skills or already or fix_actions:
            skills.sort(key=lambda x: (-int(x.get("count") or 0), str(x.get("id") or "")))
            already.sort(key=lambda x: (-int(x.get("count") or 0), str(x.get("id") or "")))
            items.append({
                "project_id": p_id, "project_name": pname, "format": fmt,
                "rules": [{"rule": r, "ruleName": (autocheck._RMAP.get(r) or {}).get("name") or r, "count": c}
                          for r, c in sorted(rule_hits.items(), key=lambda kv: -kv[1])],
                "skills": skills, "already_on": already,
                "fix": {"actions": fix_actions, "total": sum(a["count"] for a in fix_actions)},
            })
            total += len(skills)
    return {"ok": True, "generated": True, "at": rep.get("at") or 0, "scope": rep.get("scope") or "",
            "items": items, "total": total,
            "note": ("" if items else "走查没有命中可联动写法 SKILL 的规则")}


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
