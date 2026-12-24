"""自动走查联动 · 一键修复（规划 + 执行）。

只处理可以安全自动化的项：
- fix_prompts：缺提示词 / 提示词待更新（未锁稿）→ 后台逐段调用现有提示词生成（同批量生成逻辑）
- fix_assets：缺图片文件的素材 → 调用现有素材出图（走调度闸门）
- fix_segments：有正文但未解析段落的集 → 规则拆段 + 生成分镜
- fix_bible_scan：快速扫描补全故事档案（只补空字段，不覆盖人工）
- fix_locks：锁稿已变更 → 把锁定快照更新为当前提示词
- fix_retry_failed：重试失败的工作流 / 素材出图任务（不重试聊天 / 文本类）
审核通过/退回、剧情改写、连续性冲突等仍需人工判断，不在一键修复范围。
"""
import asyncio
import json

from . import db

_IMG_KINDS = {"character", "scene", "prop", "image", "vfx", "chr", "scn", "prp", "img"}


class _FakeReq:
    """供复用 FastAPI 路由函数时使用的最小 Request 替身。"""

    def __init__(self, body=None):
        self._body = body if isinstance(body, dict) else {}

    async def json(self):
        return self._body


def _params(sh):
    try:
        p = json.loads((sh or {}).get("params") or "{}")
        return p if isinstance(p, dict) else {}
    except Exception:
        return {}


def _todo_prompt_shots(pid):
    rows = db.query("SELECT * FROM shots WHERE project_id=? ORDER BY script_id, idx", (pid,)) or []
    out = []
    for s in rows:
        if s.get("prompt_locked"):
            continue
        if not str(s.get("prompt") or "").strip() or str(s.get("prompt_stale") or "").strip():
            out.append(s)
    return out


def _todo_assets(pid):
    rows = db.query("SELECT * FROM assets WHERE project_id=? ORDER BY created_at", (pid,)) or []
    out = []
    for a in rows:
        if str(a.get("kind") or "").lower() not in _IMG_KINDS:
            continue
        if str(a.get("path") or "").strip():
            continue
        try:
            meta = db.jload(a.get("meta"), {}) or {}
        except Exception:
            meta = {}
        if str(meta.get("status") or "") == "generating" or meta.get("locked"):
            continue
        out.append(a)
    return out


def _todo_no_segments(pid):
    from .routers.scripts import _order_scripts
    scripts = _order_scripts(db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or [])
    segs = db.query("SELECT script_id FROM script_segments WHERE project_id=?", (pid,)) or []
    have = {r.get("script_id") for r in segs}
    return [sc for sc in scripts if str(sc.get("content") or "").strip() and sc["id"] not in have]


def _todo_locks(pid):
    out = []
    for s in (db.query("SELECT * FROM shots WHERE project_id=?", (pid,)) or []):
        if not s.get("prompt_locked"):
            continue
        p = _params(s)
        lp = str(p.get("lockedPrompt") or "")
        if lp and lp != str(s.get("prompt") or ""):
            out.append(s)
    return out


def _todo_retry(pid):
    rows = db.query("SELECT * FROM tasks WHERE project_id=? AND status='failed' ORDER BY created_at DESC LIMIT 60", (pid,)) or []
    out = []
    for t in rows:
        try:
            pl = db.jload(t.get("payload"), {}) or {}
        except Exception:
            pl = {}
        if not isinstance(pl, dict) or pl.get("retried"):
            continue
        if t.get("type") == "workflow" and pl.get("workflow") and (pl.get("prompt") or pl.get("images")):
            out.append({"task": t, "kind": "workflow", "payload": pl})
        elif t.get("type") == "image" and pl.get("asset_id"):
            out.append({"task": t, "kind": "asset", "payload": pl})
    return out


def _bible_scan(pid):
    try:
        from .routers import bible as bm
        existing = bm._load(pid)
        merged, counts = bm._scan_rule(pid, existing)
        return merged, counts
    except Exception:
        return None, {}


def plan(pid):
    proj = db.one("SELECT id, name FROM projects WHERE id=?", (pid,))
    if not proj:
        return None
    shots = _todo_prompt_shots(pid)
    assets = _todo_assets(pid)
    no_seg = _todo_no_segments(pid)
    locks = _todo_locks(pid)
    retry = _todo_retry(pid)
    _, bcounts = _bible_scan(pid)
    badd = sum(int(v or 0) for v in (bcounts or {}).values())
    actions = []
    if shots:
        actions.append({
            "id": "fix_prompts", "title": "生成缺失 / 待更新提示词", "count": len(shots), "needs": "llm", "async": True,
            "desc": "对未锁稿、缺提示词或提示词待更新的分镜，逐段调用写作模型生成英文提示词（含规则 / 预设 / 写法配方 / 故事档案）；后台任务，耗时随段数增加，可在任务中心查看进度。",
            "targets": [str(s.get("title") or "未命名") + ("（待更新）" if str(s.get("prompt") or "").strip() else "（缺提示词）") for s in shots[:8]],
        })
    if assets:
        actions.append({
            "id": "fix_assets", "title": "生成缺失的素材图", "count": len(assets), "needs": "gpu", "async": True,
            "desc": "对还没有图片文件的角色 / 场景 / 道具素材调用出图（本机 ComfyUI 或已配置的图片接口）；受调度队列与「暂停派发」影响。",
            "targets": [str(a.get("name") or a.get("id")) for a in assets[:8]],
        })
    if no_seg:
        actions.append({
            "id": "fix_segments", "title": "解析缺失的段落与分镜", "count": len(no_seg), "needs": "none", "async": False,
            "desc": "对有正文但还没有段落的集按场景规则拆段，并自动生成对应分镜（不调用模型；之后可在剧本页再「重新解析」让 AI 起标题）。",
            "targets": [str(sc.get("title") or sc["id"]) for sc in no_seg[:8]],
        })
    if badd:
        labels = {"people": "人物", "locations": "地点", "props": "道具", "relations": "关系", "worldRules": "规则", "threads": "伏笔", "knows": "所知", "events": "事件"}
        bits = ["%s +%s" % (labels.get(k, k), v) for k, v in (bcounts or {}).items() if v]
        actions.append({
            "id": "fix_bible_scan", "title": "快速扫描补全故事档案", "count": badd, "needs": "none", "async": False,
            "desc": "从剧本台词角色、场景地点与素材清单补充故事档案（只补空字段，不覆盖人工填写；之后写提示词会自动带上档案）。",
            "targets": ["、".join(bits)],
        })
    if locks:
        actions.append({
            "id": "fix_locks", "title": "更新锁稿快照", "count": len(locks), "needs": "none", "async": False,
            "desc": "把锁稿段的锁定内容更新为当前提示词（消除「锁稿已变更」提醒；不改提示词正文）。",
            "targets": [str(s.get("title") or s["id"]) for s in locks[:8]],
        })
    if retry:
        wf = sum(1 for r in retry if r["kind"] == "workflow")
        im = sum(1 for r in retry if r["kind"] == "asset")
        targets = []
        for r in retry[:8]:
            pl = r["payload"]
            targets.append(str(pl.get("name") or pl.get("workflow") or (pl.get("prompt") or "")[:20] or "任务"))
        actions.append({
            "id": "fix_retry_failed", "title": "重试失败任务", "count": len(retry), "needs": ("gpu" if im else "llm"), "async": True,
            "desc": "重新提交失败的工作流任务（%d 个）与失败的素材出图任务（%d 个）；不会重试聊天 / 文本类失败任务。" % (wf, im),
            "targets": targets,
        })
    return {"project_id": pid, "project_name": proj.get("name") or "", "actions": actions, "total": sum(a["count"] for a in actions)}


# ---------------- 执行 ----------------
def _do_locks(pid):
    todo = _todo_locks(pid)
    n = 0
    for s in todo:
        p = _params(s)
        p["lockedPrompt"] = str(s.get("prompt") or "")
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), s["id"]))
        n += 1
    return {"count": n, "message": ("已更新 %d 段锁稿快照" % n) if n else "没有需要更新的锁稿"}


def _do_bible_scan(pid):
    merged, counts = _bible_scan(pid)
    if merged is None:
        return {"count": 0, "message": "故事档案模块不可用或扫描失败"}
    from .routers import bible as bm
    saved = bm._save(pid, merged)
    n = sum(int(v or 0) for v in (counts or {}).values())
    return {"count": n, "message": ("已补充故事档案 %d 项（人物 / 地点 / 道具等）" % n) if n else "故事档案已是最新，没有新增", "stats": bm._stats(saved)}


def _do_segments(pid):
    todo = _todo_no_segments(pid)
    if not todo:
        return {"count": 0, "message": "没有需要解析段落的集"}
    try:
        from .routers.segments import _seg_build, _seg_ensure, _seg_prune_transitions, _seg_shot_sync
        from .routers.wizard import _save_segments
        from . import kb_sync
        _seg_ensure()
        done_eps, seg_n = 0, 0
        for sc in todo:
            segs = _seg_build(sc.get("content") or "")
            if not segs:
                continue
            _save_segments(pid, sc["id"], segs)
            done_eps += 1
            seg_n += len(segs)
        if seg_n:
            _seg_shot_sync(pid)
            try:
                _seg_prune_transitions(pid, True)
            except Exception:
                pass
            try:
                kb_sync.sync_storyboard(pid)
            except Exception:
                pass
        return {"count": done_eps, "segments": seg_n, "message": ("已为 %d 集解析出 %d 段并生成分镜" % (done_eps, seg_n)) if done_eps else "没有可拆分的段落"}
    except Exception as e:
        return {"count": 0, "error": str(e)[:160], "message": "解析段落失败：" + str(e)[:120]}


async def _do_prompts(pid):
    shots = _todo_prompt_shots(pid)
    if not shots:
        return {"count": 0, "task_ids": [], "message": "没有需要生成提示词的段"}
    from .common import _llm_task, _llm_done, _llm_fail, _is_cancelled, update_task
    tid = _llm_task(pid, "shot_prompt", "一键修复：生成提示词 · %d 段" % len(shots), {"fix": True, "count": len(shots)})

    async def runner():
        from .routers.segments import _BatchReq, shot_prompt_generate
        from fastapi import HTTPException
        ok = fail = 0
        errs = []
        total = len(shots)
        for i, sh in enumerate(shots, 1):
            if _is_cancelled(tid):
                break
            try:
                await shot_prompt_generate(sh["id"], _BatchReq({}))
                ok += 1
            except HTTPException as e:
                if e.status_code == 499:
                    break
                fail += 1
                errs.append(str(e.detail)[:100])
            except Exception as e:
                fail += 1
                errs.append(str(e)[:100])
            try:
                update_task(tid, progress=min(99, int(i * 100 / total)))
            except Exception:
                pass
        if _is_cancelled(tid):
            _llm_fail(tid, "已手动停止")
        else:
            _llm_done(tid, {"ok": ok, "fail": fail, "count": total, "errors": errs[:5]})

    asyncio.get_running_loop().create_task(runner())
    return {"count": len(shots), "task_ids": [tid], "message": "已提交后台生成提示词：%d 段（任务中心可看进度，完成后重新走查核对）" % len(shots)}


async def _do_assets(pid):
    assets = _todo_assets(pid)
    if not assets:
        return {"count": 0, "task_ids": [], "message": "没有缺失文件的素材"}
    from .routers import asset_studio as ast
    tids, failed = [], 0
    last_err = ""
    for a in assets:
        try:
            r = await ast.generate_asset_image(pid, a["id"], _FakeReq())
            if r.get("task_id"):
                tids.append(r["task_id"])
        except Exception as e:
            failed += 1
            last_err = str(e)[:100]
    msg = "已提交素材出图：%d 个（受调度队列 / 暂停派发影响）" % len(tids)
    if failed:
        msg += "；%d 个未能提交%s" % (failed, ("：" + last_err) if last_err else "")
    return {"count": len(tids), "failed": failed, "task_ids": tids, "message": msg}


async def _do_retry(pid):
    todo = _todo_retry(pid)
    if not todo:
        return {"count": 0, "task_ids": [], "message": "没有可重试的失败任务"}
    from . import workflows
    from .common import create_task
    from .routers import asset_studio as ast
    loop = asyncio.get_running_loop()
    tids, failed = [], 0
    for r in todo:
        t = r["task"]
        pl = dict(r["payload"])
        try:
            if r["kind"] == "workflow":
                wid = str(pl.get("workflow") or "")
                params = {k: v for k, v in pl.items() if k not in ("workflow", "retried", "retry_of")}
                ntid = create_task(pid, "workflow", {**params, "workflow": wid, "retry_of": t["id"]})
                loop.create_task(workflows.run_workflow(ntid, wid, pid, params))
                tids.append(ntid)
            elif r["kind"] == "asset":
                res = await ast.generate_asset_image(pid, str(pl.get("asset_id") or ""), _FakeReq())
                if res.get("task_id"):
                    tids.append(res["task_id"])
            pl["retried"] = True
            pl["retry_task"] = tids[-1] if tids else ""
            db.execute("UPDATE tasks SET payload=? WHERE id=?", (json.dumps(pl, ensure_ascii=False), t["id"]))
        except Exception:
            failed += 1
    msg = "已重新提交 %d 个失败任务" % len(tids)
    if failed:
        msg += "；%d 个仍无法提交（可能依赖已删除的素材 / 工作流）" % failed
    return {"count": len(tids), "failed": failed, "task_ids": tids, "message": msg}


async def run_fixes(pid, action_ids):
    proj = db.one("SELECT id, name FROM projects WHERE id=?", (pid,))
    if not proj:
        return None
    wanted = [str(x) for x in (action_ids or []) if isinstance(x, (str, int))]
    out = []
    changed = False
    for aid in wanted:
        try:
            if aid == "fix_locks":
                r = _do_locks(pid)
                changed = changed or r["count"] > 0
                out.append({"id": aid, "ok": True, **r})
            elif aid == "fix_bible_scan":
                r = _do_bible_scan(pid)
                changed = changed or r["count"] > 0
                out.append({"id": aid, "ok": True, **r})
            elif aid == "fix_segments":
                r = _do_segments(pid)
                ok = "error" not in r
                changed = changed or r["count"] > 0
                out.append({"id": aid, "ok": ok, **r})
            elif aid == "fix_prompts":
                r = await _do_prompts(pid)
                changed = changed or bool(r.get("task_ids"))
                out.append({"id": aid, "ok": True, **r})
            elif aid == "fix_assets":
                r = await _do_assets(pid)
                out.append({"id": aid, "ok": True, **r})
            elif aid == "fix_retry_failed":
                r = await _do_retry(pid)
                changed = changed or r["count"] > 0
                out.append({"id": aid, "ok": True, **r})
            else:
                out.append({"id": aid, "ok": False, "count": 0, "message": "未知的修复项"})
        except Exception as e:
            out.append({"id": aid, "ok": False, "count": 0, "error": str(e)[:160], "message": "修复失败：" + str(e)[:120]})
    return {"ok": True, "project_id": pid, "project_name": proj.get("name") or "", "results": out, "changed": changed}
