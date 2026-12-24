"""写法 SKILL 路由：目录 CRUD、分层开关、注入预览、导入导出。"""
import json
import re

from fastapi import APIRouter, HTTPException, Request

from .. import db, write_skills as ws

router = APIRouter()


def _jbody(b):
    return b if isinstance(b, dict) else {}


@router.get("/api/write-skills")
def write_skills_catalog():
    return ws.catalog_public()


@router.get("/api/write-skills/effective")
def write_skills_effective(project_id: str = "", script_id: str = "", shot_id: str = ""):
    return ws.effective_settings(project_id, script_id, shot_id)


@router.post("/api/write-skills/preview")
async def write_skills_preview(req: Request):
    b = _jbody(await req.json())
    pid = str(b.get("project_id") or "")
    sid = str(b.get("script_id") or "")
    shot_id = str(b.get("shot_id") or "")
    task = str(b.get("task") or "prompt")
    shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,)) if shot_id else None
    if shot:
        pid = pid or str(shot.get("project_id") or "")
        sid = sid or str(shot.get("script_id") or "")
    seg = {}
    if shot and shot.get("segment_id"):
        seg = db.one("SELECT * FROM script_segments WHERE id=?", (shot.get("segment_id") or "",)) or {}
    script = {}
    if sid:
        script = db.one("SELECT id,title,content,project_id FROM scripts WHERE id=?", (sid,)) or {}
    text = str(b.get("text") or "")
    if not text and shot:
        text = " ".join(str(shot.get(k) or "") for k in ("title", "scene", "description", "dialogue", "camera"))
    if seg.get("content"):
        text = (text + " " + str(seg.get("content"))[:2000]).strip()
    _stage = str(b.get("stage") or "")
    if task == "author" and not _stage:
        _stage = "script"
    res = ws.resolve(pid=pid, script_id=sid, shot_id=shot_id, text=text, task=task,
                     stage=_stage,
                     shot=shot if isinstance(shot, dict) else None, segment=seg, script=script)
    res["effective"] = ws.effective_settings(pid, sid, shot_id)
    return res


@router.post("/api/write-skills/override")
async def write_skills_override(req: Request):
    b = _jbody(await req.json())
    try:
        r = ws.save_override(pid=str(b.get("project_id") or ""), scope=str(b.get("scope") or "project"),
                             script_id=str(b.get("script_id") or ""), shot_id=str(b.get("shot_id") or ""),
                             modes=b.get("modes") if isinstance(b.get("modes"), dict) else {})
    except ValueError as e:
        raise HTTPException(400, str(e))
    return r


@router.post("/api/write-skills")
async def write_skills_save(req: Request):
    b = _jbody(await req.json())
    try:
        sk = ws.save_user_skill(b)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "skill": sk}


@router.delete("/api/write-skills/{sid:path}")
def write_skills_delete(sid: str):
    try:
        return ws.delete_user_skill(sid)
    except ValueError as e:
        raise HTTPException(400, str(e))


def _skill_md(sk):
    fm = ["---", "name: " + str(sk.get("name") or ""), "description: " + str(sk.get("summary") or ""),
          "kind: " + str(sk.get("kind") or "auto"), "mode: " + str(sk.get("mode") or "auto"),
          "trigger: " + json.dumps(sk.get("triggers") or {}, ensure_ascii=False), "---", ""]
    return "\n".join(fm) + str(sk.get("body") or "").strip() + "\n"


@router.get("/api/write-skills/{sid:path}/export")
def write_skills_export(sid: str):
    for sk in ws.all_skills():
        if sk["id"] == sid:
            return {"id": sid, "markdown": _skill_md(sk)}
    raise HTTPException(404, "写法 SKILL 不存在")


@router.post("/api/write-skills/import")
async def write_skills_import(req: Request):
    b = _jbody(await req.json())
    raw = str(b.get("markdown") or "").strip()
    if not raw:
        raise HTTPException(400, "请粘贴 SKILL.md 内容")
    name, descr, kind, mode, trig, body = "", "", "auto", "auto", {}, raw
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) >= 3:
            fm = parts[1]
            body = parts[2].strip()
            for line in fm.splitlines():
                if ":" not in line:
                    continue
                k, v = line.split(":", 1)
                k, v = k.strip().lower(), v.strip().strip('"').strip("'")
                if k == "name":
                    name = v
                elif k in ("description", "summary"):
                    descr = v
                elif k == "kind" and v in ("resident", "auto", "scene"):
                    kind = v
                elif k == "mode" and v in ("on", "off", "auto"):
                    mode = v
                elif k == "trigger":
                    try:
                        trig = ws._clean_triggers(v)
                    except Exception:
                        trig = {}
    if not name:
        m = re.search(r"(?m)^#\s+(.+)$", body or "")
        name = (m.group(1).strip()[:40] if m else "导入的写法 SKILL")
        if m:
            body = (body[:m.start()] + body[m.end():]).strip()
    if not body.strip():
        raise HTTPException(400, "缺少写法正文")
    try:
        sk = ws.save_user_skill({"name": name, "summary": descr[:160], "body": body[:4000], "kind": kind, "mode": mode, "triggers": trig})
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "skill": sk}
