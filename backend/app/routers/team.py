"""项目分工（协作 v1）：派单 → 任务包（交回包）→ 成员交回/导入 → 验收台（通过应用 / 返修批注）。

新增独立表 team_tasks（CREATE TABLE IF NOT EXISTS），不改既有表；交回内容只在验收通过后写回 shots/script_segments。
"""
import json
import os
import time

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from .. import config as cfg, db, stale
from .scripts import save_shot_prompt_version

router = APIRouter()

CATEGORIES = [("script", "剧本与分段"), ("assets", "美术与素材"), ("prompt", "提示词与镜头"), ("edit_sound", "剪辑与声音"), ("mix", "综合制作")]
CAT_LABEL = {k: v for k, v in CATEGORIES}
STATUS_LABEL = {"dispatched": "已派单", "submitted": "待验收", "accepted": "已验收", "rework": "需返修", "cancelled": "已取消"}
FILE_KINDS = ("deliver", "rework", "ref")


def _ensure():
    try:
        db.execute(
            "CREATE TABLE IF NOT EXISTS team_tasks(id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, title TEXT DEFAULT '', "
            "category TEXT DEFAULT 'prompt', scope TEXT DEFAULT 'episode', assignee TEXT DEFAULT '', requirement TEXT DEFAULT '', "
            "status TEXT DEFAULT 'dispatched', package TEXT DEFAULT '{}', submission TEXT DEFAULT '{}', review TEXT DEFAULT '{}', "
            "files TEXT DEFAULT '[]', created_at INTEGER, updated_at INTEGER)"
        )
    except Exception:
        pass


def _now():
    return int(time.time() * 1000)


def _jload(v, default):
    if isinstance(v, (dict, list)):
        return v
    try:
        x = json.loads(v or "")
        return x if isinstance(x, type(default)) else default
    except Exception:
        return default


def _task_row(tid):
    _ensure()
    r = db.one("SELECT * FROM team_tasks WHERE id=?", (tid,))
    if not r:
        raise HTTPException(404, "分工任务不存在")
    return r


def _public(r, full=True):
    d = {
        "id": r.get("id"), "project_id": r.get("project_id"), "script_id": r.get("script_id"),
        "title": r.get("title") or "", "category": r.get("category") or "prompt", "category_label": CAT_LABEL.get(r.get("category") or "prompt", ""),
        "scope": r.get("scope") or "episode", "assignee": r.get("assignee") or "", "requirement": r.get("requirement") or "",
        "status": r.get("status") or "dispatched", "status_label": STATUS_LABEL.get(r.get("status") or "dispatched", ""),
        "created_at": r.get("created_at") or 0, "updated_at": r.get("updated_at") or 0,
    }
    pkg = _jload(r.get("package"), {})
    sub = _jload(r.get("submission"), {})
    rev = _jload(r.get("review"), {})
    files = _jload(r.get("files"), [])
    d["item_count"] = len(pkg.get("items") or [])
    d["submitted_count"] = len(sub.get("items") or [])
    d["review_decision"] = rev.get("decision") or ""
    d["review_notes"] = rev.get("notes") or []
    d["file_count"] = len(files)
    if full:
        d["package"] = pkg
        d["submission"] = sub
        d["review"] = rev
        d["files"] = files
    return d


def _build_package(pid, sid, scope, shot_ids):
    sc = db.one("SELECT id,title,content,project_id FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    rows = db.query(
        "SELECT s.*, g.content AS gcontent, g.title AS gtitle, g.idx AS gidx FROM shots s LEFT JOIN script_segments g ON g.id = s.segment_id "
        "WHERE s.project_id=? AND s.script_id=? ORDER BY s.idx ASC, s.rowid ASC", (pid, sid)) or []
    if scope == "shots":
        keep = set(str(x) for x in (shot_ids or []))
        rows = [r for r in rows if r.get("id") in keep]
    items = []
    for r in rows:
        items.append({
            "shot_id": r.get("id"), "idx": r.get("idx") or r.get("gidx") or 0,
            "title": r.get("title") or r.get("gtitle") or "", "duration": r.get("duration") or "",
            "dialogue": r.get("dialogue") or "", "prompt": r.get("prompt") or "",
            "content": r.get("gcontent") or "", "segment_id": r.get("segment_id") or "",
            "prompt_locked": bool(r.get("prompt_locked")),
        })
    return {"script_id": sid, "script_title": sc.get("title") or "", "script_content": str(sc.get("content") or "")[:4000],
            "scope": scope, "items": items}


def _clean_items(items, package):
    valid = {it["shot_id"]: it for it in (package.get("items") or []) if it.get("shot_id")}
    out = []
    if not isinstance(items, list):
        return out
    for x in items[:200]:
        if not isinstance(x, dict):
            continue
        id2 = str(x.get("shot_id") or x.get("id") or "")
        if id2 not in valid:
            continue
        it = {"shot_id": id2}
        if "prompt" in x and x.get("prompt") is not None:
            it["prompt"] = str(x.get("prompt") or "")[:12000]
        if "content" in x and x.get("content") is not None:
            it["content"] = str(x.get("content") or "")[:20000]
        if "title" in x and x.get("title") is not None:
            it["title"] = str(x.get("title") or "")[:120]
        if len(it) > 1:
            out.append(it)
    return out


# ---------------- 列表 / 创建 ----------------
@router.get("/api/projects/{pid}/team")
def team_list(pid: str, script_id: str = ""):
    _ensure()
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    if script_id:
        rows = db.query("SELECT * FROM team_tasks WHERE project_id=? AND script_id=? ORDER BY updated_at DESC, rowid DESC", (pid, script_id)) or []
    else:
        rows = db.query("SELECT * FROM team_tasks WHERE project_id=? ORDER BY updated_at DESC, rowid DESC", (pid,)) or []
    tasks = [_public(r, full=False) for r in rows]
    stats = {"total": len(tasks), "dispatched": 0, "submitted": 0, "accepted": 0, "rework": 0, "cancelled": 0}
    for t in tasks:
        if t["status"] in stats:
            stats[t["status"]] += 1
    return {"tasks": tasks, "stats": stats, "categories": [{"key": k, "label": v} for k, v in CATEGORIES]}


@router.post("/api/projects/{pid}/team")
async def team_create(pid: str, req: Request):
    _ensure()
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    sid = str(b.get("script_id") or "").strip()
    if not sid:
        raise HTTPException(400, "缺少 script_id（请选择要派单的集）")
    scope = "shots" if str(b.get("scope") or "") == "shots" else "episode"
    category = str(b.get("category") or "prompt")
    if category not in CAT_LABEL:
        category = "prompt"
    package = _build_package(pid, sid, scope, b.get("shot_ids") or [])
    if not package["items"]:
        raise HTTPException(400, "本集还没有分镜/段落可派单：请先在剧本页一键解析剧本生成段落")
    title = str(b.get("title") or "").strip()[:80] or (CAT_LABEL[category] + " · " + (package.get("script_title") or "第1集"))
    tid = db.uid()
    t = _now()
    db.execute(
        "INSERT INTO team_tasks(id,project_id,script_id,title,category,scope,assignee,requirement,status,package,submission,review,files,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, pid, sid, title, category, scope, str(b.get("assignee") or "").strip()[:40], str(b.get("requirement") or "").strip()[:1000],
         "dispatched", json.dumps(package, ensure_ascii=False), "{}", "{}", "[]", t, t))
    return {"ok": True, "task": _public(_task_row(tid))}


@router.get("/api/team/{tid}")
def team_get(tid: str):
    return {"task": _public(_task_row(tid)), "status_label": STATUS_LABEL}


@router.post("/api/team/{tid}/cancel")
async def team_cancel(tid: str):
    r = _task_row(tid)
    if r.get("status") == "accepted":
        raise HTTPException(400, "已验收的任务不能取消")
    db.execute("UPDATE team_tasks SET status='cancelled', updated_at=? WHERE id=?", (_now(), tid))
    return {"ok": True, "task": _public(_task_row(tid))}


# ---------------- 导出 / 交回 ----------------
@router.get("/api/team/{tid}/export")
def team_export(tid: str, type: str = "dispatch"):
    r = _task_row(tid)
    pub = _public(r, full=True)
    pkg = pub["package"] or {}
    base = {
        "kind": "miseva-team-package/v1", "task_id": tid, "title": pub["title"], "category": pub["category"],
        "project_id": pub["project_id"], "script_id": pub["script_id"], "assignee": pub["assignee"],
        "requirement": pub["requirement"], "script_title": pkg.get("script_title") or "",
        "items": pkg.get("items") or [],
        "ref_files": [f for f in (pub["files"] or []) if f.get("kind") == "ref"],
    }
    if type == "rework":
        rev = pub.get("review") or {}
        base["rework_notes"] = rev.get("notes") or []
        base["rework_at"] = rev.get("at") or 0
        # 附带成员上一次交回内容，便于对照修改
        base["last_submission"] = (pub.get("submission") or {}).get("items") or []
        fn = (pub["title"] or "任务") + "-返修包.json"
    else:
        fn = (pub["title"] or "任务") + "-交回包.json"
    return {"ok": True, "filename": fn, "payload": base}


@router.post("/api/team/{tid}/submit")
async def team_submit(tid: str, req: Request):
    r = _task_row(tid)
    status = r.get("status") or "dispatched"
    if status not in ("dispatched", "rework"):
        raise HTTPException(400, "当前状态（%s）不能交回：已验收/已取消或已提交待验收" % STATUS_LABEL.get(status, status))
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    package = _jload(r.get("package"), {})
    items = _clean_items(b.get("items") or [], package)
    if not items:
        raise HTTPException(400, "交回内容为空：请至少修改/填写一段的提示词或剧本正文")
    sub = {"at": _now(), "note": str(b.get("note") or "").strip()[:1000], "items": items,
           "round": int((_jload(r.get("submission"), {}) or {}).get("round") or 0) + 1}
    db.execute("UPDATE team_tasks SET status='submitted', submission=?, updated_at=? WHERE id=?",
               (json.dumps(sub, ensure_ascii=False), _now(), tid))
    return {"ok": True, "task": _public(_task_row(tid))}


@router.post("/api/team/{tid}/import")
async def team_import(tid: str, req: Request):
    """导入交回包（下载的 JSON 在本地改完后再上传回来）。"""
    r = _task_row(tid)
    status = r.get("status") or "dispatched"
    if status not in ("dispatched", "rework"):
        raise HTTPException(400, "当前状态（%s）不能导入交回包" % STATUS_LABEL.get(status, status))
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    payload = b.get("payload") if isinstance(b.get("payload"), dict) else b
    package = _jload(r.get("package"), {})
    items = _clean_items(payload.get("items") or [], package)
    if not items:
        raise HTTPException(400, "交回包里没有可用的修改（需要 items 里带 shot_id 与 prompt 或 content）")
    sub = {"at": _now(), "note": str(payload.get("note") or b.get("note") or "").strip()[:1000], "items": items, "imported": True,
           "round": int((_jload(r.get("submission"), {}) or {}).get("round") or 0) + 1}
    db.execute("UPDATE team_tasks SET status='submitted', submission=?, updated_at=? WHERE id=?",
               (json.dumps(sub, ensure_ascii=False), _now(), tid))
    return {"ok": True, "task": _public(_task_row(tid))}


# ---------------- 验收台 ----------------
def _apply_submission(pid, items):
    applied = []
    for it in items:
        sid = str(it.get("shot_id") or "")
        shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
        if not shot:
            continue
        did = []
        new_prompt = it.get("prompt")
        if new_prompt is not None and str(new_prompt) != str(shot.get("prompt") or ""):
            old = str(shot.get("prompt") or "")
            if old.strip():
                try:
                    save_shot_prompt_version(sid, old, "before-team")
                except Exception:
                    pass
            p = str(new_prompt)[:12000]
            db.execute("UPDATE shots SET prompt=?, prompt_cn=? WHERE id=?", (p, "", sid))
            try:
                stale.clear_prompt_stale(sid)
                if stale.has_takes(sid):
                    stale.mark_video_stale(sid, "项目分工交回的提示词已更新，现有视频需重新生成")
            except Exception:
                pass
            did.append("prompt")
        new_content = it.get("content")
        if new_content is not None and shot.get("segment_id"):
            seg = db.one("SELECT id,content FROM script_segments WHERE id=?", (shot.get("segment_id"),))
            if seg and str(new_content) != str(seg.get("content") or ""):
                db.execute("UPDATE script_segments SET content=? WHERE id=?", (str(new_content)[:20000], seg.get("id")))
                try:
                    stale.mark_prompt_stale(sid, "本段剧本已由项目分工交回更新，请更新提示词")
                except Exception:
                    pass
                did.append("content")
        if did:
            applied.append({"shot_id": sid, "fields": did})
    try:
        if applied and pid:
            from .. import kb_sync
            kb_sync.on_project_updated(pid, "", "")
    except Exception:
        pass
    return applied


@router.post("/api/team/{tid}/review")
async def team_review(tid: str, req: Request):
    r = _task_row(tid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    decision = str(b.get("decision") or "").strip().lower()
    if decision not in ("accepted", "rework"):
        raise HTTPException(400, "decision 必须是 accepted / rework")
    if r.get("status") != "submitted":
        raise HTTPException(400, "只有「待验收」的任务才能验收")
    raw_notes = b.get("notes")
    if isinstance(raw_notes, str):
        raw_notes = [raw_notes]
    notes = []
    if isinstance(raw_notes, list):
        notes = [str(x).strip()[:300] for x in raw_notes if str(x or "").strip()][:30]
    if decision == "rework" and not notes:
        raise HTTPException(400, "退回返修需要至少一条返修批注")
    sub = _jload(r.get("submission"), {})
    now = _now()
    if decision == "accepted":
        applied = _apply_submission(r.get("project_id") or "", sub.get("items") or [])
        rev = {"decision": "accepted", "notes": notes, "at": now, "applied": applied, "round": sub.get("round") or 0}
        db.execute("UPDATE team_tasks SET status='accepted', review=?, updated_at=? WHERE id=?",
                   (json.dumps(rev, ensure_ascii=False), now, tid))
    else:
        rev = {"decision": "rework", "notes": notes, "at": now, "round": sub.get("round") or 0}
        db.execute("UPDATE team_tasks SET status='rework', review=?, updated_at=? WHERE id=?",
                   (json.dumps(rev, ensure_ascii=False), now, tid))
    return {"ok": True, "task": _public(_task_row(tid))}


# ---------------- 附件 ----------------
@router.post("/api/team/{tid}/files")
async def team_files_upload(tid: str, file: UploadFile = File(...), kind: str = Form("deliver")):
    r = _task_row(tid)
    orig = os.path.basename(str(file.filename or "file.bin"))
    ext = os.path.splitext(orig)[1].lower()[:12]
    data = await file.read()
    if not data:
        raise HTTPException(400, "上传的文件是空的")
    if len(data) > 80 * 1024 * 1024:
        raise HTTPException(400, "附件不能超过 80 MB")
    k = kind if kind in FILE_KINDS else "deliver"
    d = os.path.join(cfg.ASSET_DIR, "team", tid)
    os.makedirs(d, exist_ok=True)
    fn = db.uid()[:10] + ext
    with open(os.path.join(d, fn), "wb") as f:
        f.write(data)
    rel = "team/%s/%s" % (tid, fn)
    item = {"id": db.uid()[:10], "name": orig[:160], "path": rel, "url": "/media/" + rel, "size": len(data), "kind": k, "at": _now()}
    files = _jload(r.get("files"), [])
    files = ([x for x in files if isinstance(x, dict)] + [item])[-40:]
    db.execute("UPDATE team_tasks SET files=?, updated_at=? WHERE id=?", (json.dumps(files, ensure_ascii=False), _now(), tid))
    return {"ok": True, "file": item, "task": _public(_task_row(tid))}
