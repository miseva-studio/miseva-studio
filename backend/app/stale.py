"""提示词 / 视频「待更新」标记：改稿、改素材、改方案、换格式后提醒重新生成。

字段：shots.prompt_stale / shots.video_stale 存原因文本（空 = 最新）。
"""
from . import db


def _one(sql, args=()):
    try:
        return db.one(sql, args) or {}
    except Exception:
        return {}


def _all(sql, args=()):
    try:
        return db.query(sql, args) or []
    except Exception:
        return []


def has_takes(sid):
    try:
        n = _one("SELECT COUNT(*) c FROM shot_takes WHERE shot_id=?", (sid,))
        if int(n.get("c") or 0) > 0:
            return True
    except Exception:
        pass
    try:
        s = _one("SELECT params FROM shots WHERE id=?", (sid,))
        p = db.jload(s.get("params"), {}) or {}
        return bool(p.get("chosenTakeId"))
    except Exception:
        return False


def mark_prompt_stale(sid, reason="内容已变更，请重新生成提示词"):
    if not sid:
        return
    try:
        db.execute("UPDATE shots SET prompt_stale=? WHERE id=?", (str(reason or "内容已变更，请重新生成提示词")[:120], sid))
    except Exception:
        pass


def mark_video_stale(sid, reason="内容已变更，请重新生成视频"):
    if not sid:
        return
    try:
        db.execute("UPDATE shots SET video_stale=? WHERE id=?", (str(reason or "内容已变更，请重新生成视频")[:120], sid))
    except Exception:
        pass


def clear_prompt_stale(sid, clear_video=False):
    if not sid:
        return
    try:
        if clear_video:
            db.execute("UPDATE shots SET prompt_stale='', video_stale='' WHERE id=?", (sid,))
        else:
            db.execute("UPDATE shots SET prompt_stale='' WHERE id=?", (sid,))
    except Exception:
        pass


def clear_video_stale(sid):
    if not sid:
        return
    try:
        db.execute("UPDATE shots SET video_stale='' WHERE id=?", (sid,))
    except Exception:
        pass


def mark_segment_stale(gid, reason="本段剧本已修改，请重新生成提示词"):
    for r in _all("SELECT id FROM shots WHERE segment_id=?", (gid,)):
        mark_prompt_stale(r.get("id"), reason)
        if has_takes(r.get("id")):
            mark_video_stale(r.get("id"), "本段剧本已修改，现有视频需重新生成")


def mark_script_stale(script_id, reason="剧本已修改，请核对并重新生成提示词"):
    for r in _all("SELECT id FROM shots WHERE script_id=?", (script_id,)):
        mark_prompt_stale(r.get("id"), reason)
        if has_takes(r.get("id")):
            mark_video_stale(r.get("id"), "剧本已修改，现有视频需重新生成")


def mark_asset_stale(aid, reason="资产卡素材已更新，请重新生成提示词"):
    if not aid:
        return
    for r in _all("SELECT id, slots, prompt FROM shots WHERE slots LIKE ?", ("%" + str(aid) + "%",)):
        try:
            sl = db.jload(r.get("slots"), {}) or {}
            ids = [str(x) for k in ("img", "aud", "vid") for x in (sl.get(k) or [])]
        except Exception:
            ids = []
        if str(aid) not in ids:
            continue
        if not str(r.get("prompt") or "").strip():
            continue
        mark_prompt_stale(r.get("id"), reason)
        if has_takes(r.get("id")):
            mark_video_stale(r.get("id"), "资产卡素材已更新，现有视频需重新生成")


def mark_slots_stale(sid, reason="资产卡素材已变更，请重新生成提示词匹配图片和顺序"):
    mark_prompt_stale(sid, reason)
    if has_takes(sid):
        mark_video_stale(sid, "资产卡素材已变更，现有视频需重新生成")


def mark_project_stale(pid, reason="创作方案已更新，请重新生成提示词", video=False):
    for r in _all("SELECT id, prompt FROM shots WHERE project_id=?", (pid,)):
        if str(r.get("prompt") or "").strip():
            mark_prompt_stale(r.get("id"), reason)
        if video and has_takes(r.get("id")):
            mark_video_stale(r.get("id"), "项目设置已更新，现有视频需重新生成")