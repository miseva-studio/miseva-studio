"""设置与项目路由。"""
import json
import os
import re

from fastapi import APIRouter, HTTPException, Request

from .. import config as cfg, db, kb_sync, llm, plan_store, writing_spec
from ..rules import _rule_catalog, _rules

ASSET_DIR = cfg.ASSET_DIR

router = APIRouter()


# ---------------- settings ----------------
@router.get("/api/settings")
def get_settings():
    return {
        "app": db.get_setting("app", {}),
        "active_llm": db.get_setting("active_llm", {}),
        "active_image": db.get_setting("active_image", {}),
        "active_video": db.get_setting("active_video", {}),
        "comfyui": db.get_setting("comfyui", {}),
        "network": db.get_setting("network", {}),
        "purposes": db.get_setting("purposes", {}),
        "backup_llm": db.get_setting("backup_llm", {}),
        "video": db.get_setting("video", {}),
        "qwen4": db.get_setting("qwen4", {}),
        "active_asr": db.get_setting("active_asr", {}),
        "rules": _rules(),
        "rule_catalog": _rule_catalog(),
        "agent_notice": db.get_setting("agent_notice", {}),
    }


@router.post("/api/settings/{key}")
async def set_settings(key: str, req: Request):
    if key not in ("app", "active_llm", "active_image", "active_video", "comfyui", "network", "purposes", "backup_llm", "rules", "video", "qwen4", "active_asr"):
        raise HTTPException(400, "bad key")
    if key == "app":
        raise HTTPException(403, "应用信息由镜像固定，不允许修改")
    b = await req.json()
    cur = db.get_setting(key, {}) or {}
    cur.update(b)
    if key == "purposes":
        ag = cur.get("agent") if isinstance(cur.get("agent"), dict) else None
        if ag and ag.get("provider_id"):
            p = llm.get_provider(ag.get("provider_id"))
            if not p:
                raise HTTPException(400, "AGENT 模式通用接口指向的服务商不存在，请重新选择 API 服务商")
            if (p.get("kind") or "llm") != "llm":
                raise HTTPException(400, "AGENT 模式通用接口只能选择文本大模型 API 服务商")
            if llm.is_local_url(p.get("base_url")):
                raise HTTPException(400, "AGENT 模式只能使用 API 模型，不能使用本机模型或内网地址，请选择公网 API 服务商")
            if not str(ag.get("model") or "").strip():
                raise HTTPException(400, "请为 AGENT 模式通用接口选择模型")
        if isinstance(b.get("agent"), dict):
            try:
                db.execute("DELETE FROM settings WHERE key=?", ("agent_notice",))
            except Exception:
                pass
    db.set_setting(key, cur)
    return cur


# ---------------- projects ----------------
_SCENE_RE = re.compile(r"(场景\s*\d|^\s*第[一二三四五六七八九十百千0-9]+场|^\s*(?:内景|外景)|^\s*(?:INT\.|EXT\.)|△)", re.M)
_DIALOG_RE = re.compile(r"^[^\n：:]{1,12}(?:（[^）]*）|\([^)]*\))?[:：]", re.M)
_CHAPTER_RE = re.compile(r"第[一二三四五六七八九十百千0-9]+章")


def _detect_project_kind(pid, name=""):
    """识别项目类型：novel（小说） / script（剧本）。优先看剧本内容格式，其次看项目名。"""
    nm = name or ""
    rows = db.query("SELECT title, content FROM scripts WHERE project_id=? ORDER BY id LIMIT 3", (pid,)) or []
    text = "\n".join(((r.get("title") or "") + "\n" + (r.get("content") or "")) for r in rows)
    if len(text.strip()) < 20:
        o = db.get_setting("outline_" + pid, {}) or {}
        if isinstance(o, dict):
            text += "\n" + "\n".join(str(v or "") for v in o.values())
    if "小说" in nm:
        return "novel"
    if "剧本" in nm:
        return "script"
    if len(text.strip()) < 20:
        return "script"
    scene = len(_SCENE_RE.findall(text))
    dialog = len(_DIALOG_RE.findall(text))
    chapter = len(_CHAPTER_RE.findall(text))
    if scene >= 2 or (scene >= 1 and dialog >= 2):
        return "script"
    if chapter >= 1:
        return "novel"
    if scene == 0 and dialog <= 2:
        return "novel"
    return "script"


@router.get("/api/rules/models")
def rules_models():
    """目标模型档案（选模型 → 写法/格式/推荐预设/负面词） + 统一写作规格版本。"""
    from ..preset_engine import model_profiles
    return {"models": model_profiles(), "writing_spec": writing_spec.spec_info()}


@router.get("/api/rules/preview")
def rules_preview(task: str = "prompt", shot_id: str = "", pid: str = "", script_id: str = ""):
    """预览某个生成口将注入的写作规则 / 预设 / 检查 / 写法配方与 SKILL（不调用模型）。"""
    from ..preset_engine import active_presets, apply_overrides, compose_prompt_context, project_model
    shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,)) if shot_id else None
    ov = None
    if shot:
        try:
            ov = json.loads(shot.get("params") or "{}").get("presetOverride")
        except Exception:
            ov = None
    r_eff, m_eff = apply_overrides(_rules(), ov if isinstance(ov, (dict, list)) else None, project_model(shot.get("project_id")) if shot else None)
    _pid = pid or ((shot or {}).get("project_id") or "")
    _sid = script_id or ((shot or {}).get("script_id") or "")
    _script_row = None
    if not shot and _sid:
        try:
            _script_row = db.one("SELECT id, project_id, title, content FROM scripts WHERE id=?", (_sid,))
        except Exception:
            _script_row = None
    ctx = compose_prompt_context(task, rules=r_eff, shot=shot, model=m_eff,
                                 extra={"pid": _pid, "script_id": _sid} if _pid else None, script=_script_row)
    return {
        "task": task,
        "shot_id": shot_id or "",
        "text": ctx.get("text") or "",
        "trace": ctx.get("trace") or {},
        "model": m_eff,
        "override": ov if isinstance(ov, (dict, list)) else None,
        "active_presets": [{"id": p.get("id"), "name": p.get("name"), "cat": p.get("cat")} for p in active_presets(r_eff)],
    }


@router.get("/api/projects")
def list_projects():
    rows = db.query(
        "SELECT p.*, (SELECT COUNT(*) FROM assets a WHERE a.project_id=p.id) assets,"
        " (SELECT COUNT(*) FROM shots s WHERE s.project_id=p.id) shots,"
        " (SELECT COUNT(*) FROM scripts s WHERE s.project_id=p.id) scripts"
        " FROM projects p ORDER BY COALESCE(pinned,0) DESC, updated_at DESC")
    out = []
    for r in rows or []:
        d = dict(r)
        try:
            d["kind"] = _detect_project_kind(d.get("id") or "", d.get("name") or "")
        except Exception:
            d["kind"] = "script"
        out.append(d)
    return out


@router.post("/api/projects")
async def create_project(req: Request):
    b = await req.json()
    pid = db.uid()
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, (b.get("name") or "未命名项目").strip(), b.get("description", ""), b.get("cover", ""), t, t))
    try:
        kb_sync.on_project_created(pid)
    except Exception:
        pass
    return db.one("SELECT * FROM projects WHERE id=?", (pid,))


@router.patch("/api/projects/{pid}")
async def update_project(pid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM projects WHERE id=?", (pid,))
    if not old:
        raise HTTPException(404, "项目不存在")
    name = b.get("name", old.get("name")) or old.get("name")
    desc = b.get("description", old.get("description") or "")
    cover = b.get("cover", old.get("cover") or "")
    pinned = int(b.get("pinned", old.get("pinned") or 0) or 0)
    db.execute("UPDATE projects SET name=?, description=?, cover=?, pinned=?, updated_at=? WHERE id=?",
               (name, desc or "", cover or "", 1 if pinned else 0, db.now(), pid))
    try:
        kb_sync.on_project_updated(pid, old.get("name") or "", name or "")
    except Exception:
        pass
    return db.one("SELECT * FROM projects WHERE id=?", (pid,))


@router.get("/api/projects/{pid}/plan")
def get_project_plan(pid: str):
    """创作方案（原始项目级 plan_<pid>，含 version/versions/epOverrides 等内部字段）。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    return db.get_setting("plan_" + pid, {}) or {}


@router.get("/api/projects/{pid}/plan/effective")
def get_project_plan_effective(pid: str, script_id: str = ""):
    """项目默认 + 本集覆盖后的有效方案（结构化方案页 / 生成预览使用）。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    raw = plan_store.load(pid)
    return {
        "plan": plan_store.effective(pid, script_id),
        "base": plan_store._base(raw),
        "epOverride": (plan_store._ep_map(raw).get(str(script_id)) if script_id else {}) or {},
        "episodeOverrides": sorted(plan_store._ep_map(raw).keys()),
        "version": int(raw.get("version") or 0),
        "versionsCount": len(raw.get("versions") or []),
    }


@router.post("/api/projects/{pid}/plan")
async def set_project_plan(pid: str, req: Request):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    scope = str(b.get("__scope") or "project")
    script_id = str(b.get("__script_id") or b.get("script_id") or "")
    note = str(b.get("__note") or "")
    force_version = bool(b.get("__forceVersion"))
    quiet = bool(b.get("__quiet"))
    body = {k: v for k, v in b.items() if not str(k).startswith("__")}
    res = plan_store.save(pid, body, scope=("episode" if scope == "episode" and script_id else "project"), script_id=script_id, note=note, force_version=force_version, make_version=(not quiet))
    cur = db.get_setting("plan_" + pid, {}) or {}
    try:
        from .. import stale
        _PKEYS = ("format", "promptModel", "aesthetic", "styleNote", "action", "seam", "promptStyle", "promptNote", "workType", "language", "region", "visualBrief", "promptBrief", "episodeGuide")
        _VKEYS = ("videoModel", "aspect", "aspects", "format", "output")
        _changed = set(res.get("changed") or [])
        if _changed & set(_PKEYS):
            stale.mark_project_stale(pid, "创作方案已更新，请重新生成提示词并核对现有视频", video=True)
        elif _changed & set(_VKEYS):
            stale.mark_project_stale(pid, "创作方案已更新，请核对出片参数", video=True)
    except Exception:
        pass
    return {"ok": True, "scope": res.get("scope"), "changed": res.get("changed") or [], "version": res.get("version"), **cur}


@router.post("/api/projects/{pid}/plan/episode")
async def set_project_plan_episode(pid: str, req: Request):
    """保存本集覆盖（只写 epOverrides[script_id]，不改项目默认）。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    sid = str(b.get("script_id") or "")
    if not sid:
        raise HTTPException(400, "缺少 script_id")
    values = b.get("values") if isinstance(b.get("values"), dict) else {k: v for k, v in b.items() if k not in ("script_id", "note")}
    res = plan_store.save(pid, values, scope="episode", script_id=sid, note=str(b.get("note") or ""))
    try:
        from .. import stale
        stale.mark_project_stale(pid, "本集创作方案已更新，请重新生成提示词并核对现有视频", video=True)
    except Exception:
        pass
    return res


@router.delete("/api/projects/{pid}/plan/episode/{sid}")
def clear_project_plan_episode(pid: str, sid: str):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    return plan_store.clear_episode(pid, sid)


@router.get("/api/projects/{pid}/plan/versions")
def get_project_plan_versions(pid: str):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    return plan_store.versions(pid)


@router.post("/api/projects/{pid}/plan/restore")
async def restore_project_plan(pid: str, req: Request):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = await req.json()
    r = plan_store.restore(pid, (b or {}).get("version"))
    if not r.get("ok"):
        raise HTTPException(400, r.get("error") or "恢复失败")
    try:
        from .. import stale
        stale.mark_project_stale(pid, "创作方案已恢复历史版本，请重新生成提示词并核对现有视频", video=True)
    except Exception:
        pass
    return r


@router.delete("/api/projects/{pid}")
def delete_project(pid: str, confirm_name: str = ""):
    """彻底删除项目：必须输入完整项目名称确认；联动删除关联项目库、
    项目及项目库的全部会话与消息、剧本/分镜/素材（含文件）、画布、任务。"""
    p = db.one("SELECT * FROM projects WHERE id=?", (pid,))
    if not p:
        raise HTTPException(404, "项目不存在")
    name = (p.get("name") or "").strip()
    if (confirm_name or "").strip() != name:
        raise HTTPException(400, "请输入完整项目名称以确认删除")
    deleted_kbs = kb_sync.cascade_delete_project(pid)
    return {"ok": True, "deleted_kb_ids": deleted_kbs}


