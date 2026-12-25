"""旧段落存档：破坏性段落操作（重新解析/删除/拆分/合并/重新分集）前自动快照，可预览、恢复与删除。"""
import json
import time

from . import db, kb_sync

MAX_KEEP = 20
_TABLES = ("script_segments", "shots", "shot_takes")
_col_cache = {}


def ensure():
    db.execute(
        "CREATE TABLE IF NOT EXISTS segment_archives (id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, "
        "script_title TEXT, action TEXT, title TEXT, note TEXT, seg_count INTEGER, shot_count INTEGER, "
        "take_count INTEGER, data TEXT, created_at INTEGER)"
    )


def _cols(table):
    if table not in _col_cache:
        try:
            _col_cache[table] = [r["name"] for r in (db.query("PRAGMA table_info(%s)" % table) or [])]
        except Exception:
            _col_cache[table] = []
    return _col_cache[table]


def _insert(table, row):
    cols = [c for c in _cols(table) if c in row]
    if not cols:
        return
    q = ",".join("?" * len(cols))
    db.execute("INSERT OR REPLACE INTO %s(%s) VALUES(%s)" % (table, ",".join(cols), q), tuple(row.get(c) for c in cols))


def dump(script_id):
    """导出本集当前的段落、分镜与成片版本（takes）。"""
    segs = db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    shots = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    takes = []
    ids = [s["id"] for s in shots]
    if ids and _cols("shot_takes"):
        try:
            q = ",".join("?" * len(ids))
            takes = db.query("SELECT * FROM shot_takes WHERE shot_id IN (%s) ORDER BY number" % q, tuple(ids)) or []
        except Exception:
            takes = []
    return {"segments": segs, "shots": shots, "takes": takes}


def snapshot(script_id, action, note="", title="", pid=""):
    """在破坏性操作前保存当前段落/分镜快照；空集不存档。返回存档 id（失败返回空串，不阻断主流程）。"""
    try:
        ensure()
        sc = db.one("SELECT * FROM scripts WHERE id=?", (script_id,)) or {}
        data = dump(script_id)
        segs = data.get("segments") or []
        if not segs and not (data.get("shots") or []):
            return ""
        t = title or ((segs[0].get("title") if segs else "") or "未命名")
        aid = db.uid()
        db.execute(
            "INSERT INTO segment_archives(id,project_id,script_id,script_title,action,title,note,seg_count,shot_count,take_count,data,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (aid, sc.get("project_id") or pid or "", script_id, sc.get("title") or "", action, str(t)[:40], note or "",
             len(segs), len(data.get("shots") or []), len(data.get("takes") or []), json.dumps(data, ensure_ascii=False), int(time.time())),
        )
        rows = db.query("SELECT id FROM segment_archives WHERE script_id=? ORDER BY created_at DESC, rowid DESC", (script_id,)) or []
        for r in rows[MAX_KEEP:]:
            db.execute("DELETE FROM segment_archives WHERE id=?", (r["id"],))
        return aid
    except Exception:
        return ""


def list_archives(pid, script_id=""):
    ensure()
    if script_id:
        rows = db.query("SELECT * FROM segment_archives WHERE script_id=? ORDER BY created_at DESC, rowid DESC", (script_id,)) or []
    else:
        rows = db.query("SELECT * FROM segment_archives WHERE project_id=? ORDER BY created_at DESC, rowid DESC", (pid,)) or []
    out = []
    for r in rows:
        try:
            data = json.loads(r.get("data") or "{}")
        except Exception:
            data = {}
        segs = data.get("segments") or []
        shots = data.get("shots") or []
        takes = data.get("takes") or []
        out.append({
            "id": r["id"], "script_id": r.get("script_id") or "", "script_title": r.get("script_title") or "",
            "action": r.get("action") or "存档", "title": r.get("title") or "", "note": r.get("note") or "",
            "seg_count": r.get("seg_count") if r.get("seg_count") is not None else len(segs),
            "shot_count": r.get("shot_count") if r.get("shot_count") is not None else len(shots),
            "take_count": r.get("take_count") if r.get("take_count") is not None else len(takes),
            "created_at": r.get("created_at") or 0,
            "has_prompt": any(str(s.get("prompt") or "").strip() for s in shots),
            "has_video": any((s.get("file") or s.get("url")) for s in takes),
            "preview": [{"idx": s.get("idx"), "title": s.get("title") or "", "content": str(s.get("content") or "")[:400]} for s in segs[:12]],
        })
    return out


def restore(aid):
    """恢复存档：当前段落先自动另存一份新存档，再用历史快照覆盖。返回 (result, err)。"""
    ensure()
    r = db.one("SELECT * FROM segment_archives WHERE id=?", (aid,))
    if not r:
        return None, "存档不存在"
    sid = r.get("script_id") or ""
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        return None, "原剧本已删除，无法恢复段落"
    try:
        data = json.loads(r.get("data") or "{}")
    except Exception:
        data = {}
    segs = data.get("segments") or []
    shots = data.get("shots") or []
    takes = data.get("takes") or []
    pid = sc.get("project_id") or ""
    # 先保存当前活段，避免恢复误操作丢失
    snapshot(sid, "恢复前自动备份", "恢复旧段存档「%s」前自动保留当前段落" % (r.get("title") or "存档"), pid=pid)
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (sid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_takes WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (sid,))
    except Exception:
        pass
    db.execute("DELETE FROM shots WHERE script_id=?", (sid,))
    if _cols("script_segments"):
        db.execute("DELETE FROM script_segments WHERE script_id=?", (sid,))
    for row in segs:
        _insert("script_segments", row)
    for row in shots:
        _insert("shots", row)
    for row in takes:
        if not db.one("SELECT id FROM shot_takes WHERE id=?", (row.get("id"),)):
            _insert("shot_takes", row)
    try:
        # 只清理已不存在的段落衔接，不整表清空（避免影响项目里其它集的衔接记录）；
        # 按集确认：只重置被恢复这一集的确认，不影响其它集
        from .routers.segments import _trans_load, _trans_persist
        d = _trans_load(pid)
        ids = {r["id"] for r in (db.query("SELECT id FROM script_segments WHERE project_id=?", (pid,)) or [])}
        old_links = d.get("links") or {}
        links = {k: v for k, v in old_links.items() if k in ids}
        d["links"] = links
        cs = d.setdefault("confirmed_by_script", {})
        cs.pop(sid, None)
        _trans_persist(pid, d)
    except Exception:
        pass
    try:
        kb_sync.sync_storyboard(pid)
    except Exception:
        pass
    return {"ok": True, "segments": len(segs), "shots": len(shots), "takes": len(takes), "script_id": sid}, ""


def delete(aid):
    ensure()
    db.execute("DELETE FROM segment_archives WHERE id=?", (aid,))
    return True
