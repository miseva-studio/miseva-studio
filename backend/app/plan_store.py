"""创作方案（plan_<pid>）：项目默认 + 本集覆盖 + 版本历史（只读写 settings，不改表结构）。

向后兼容：原有的扁平字段全部保留；新增字段 visualBrief / promptBrief / episodeGuide / output。
内部字段（不出现在「方案正文」里）：version / versions / epOverrides / skillSettings / epSkillSettings。
"""
import copy

from . import db

MAX_VERSIONS = 12

FLAT_KEYS = (
    "mode", "source", "text", "idea", "promptText", "projectName",
    "workType", "aspect", "language", "region", "videoModel", "promptModel",
    "format", "aesthetic", "styleNote", "action", "seam", "promptStyle", "promptNote",
    "visualBrief", "promptBrief", "episodeGuide", "recipe",
)
STR_LIMITS = {
    "mode": 24, "source": 24, "workType": 32, "aspect": 16, "language": 24, "region": 60,
    "videoModel": 80, "promptModel": 80, "format": 24, "aesthetic": 120, "action": 24,
    "seam": 24, "promptStyle": 24,
    "styleNote": 2000, "promptNote": 2000, "visualBrief": 3000, "promptBrief": 2000, "episodeGuide": 4000,
    "promptText": 2000000, "text": 2000000, "idea": 20000, "projectName": 120,
}
INTERNAL_KEYS = ("version", "versions", "epOverrides", "skillSettings", "epSkillSettings")
# 本集可覆盖的字段（来自项目默认，按集覆盖）
EP_KEYS = (
    "workType", "aspect", "aspects", "language", "region", "videoModel", "promptModel",
    "format", "aesthetic", "styleNote", "visualBrief", "promptBrief", "episodeGuide",
    "action", "seam", "promptStyle", "promptNote", "output", "expertMap", "recipe",
)
# 会进入版本快照的字段（结构化方案）
VERSIONED_KEYS = EP_KEYS

OUTPUT_KEYS = ("workflowId", "resolution", "duration", "steps", "seedMode", "seed", "note")

_RECIPE_DIMS = ("camera", "acting", "relation", "lighting", "composition")
_RECIPE_MODES = ("auto", "fixed", "off")
_RECIPE_LEVELS = ("restrained", "medium", "expressive")


def _clean_recipe(v):
    """写法配方五维：routing(auto/off) + dims{camera,acting,relation,lighting,composition: {mode,id,level?}}。"""
    if not isinstance(v, dict):
        return {}
    out = {"routing": "off" if str(v.get("routing") or "") == "off" else "auto", "dims": {}}
    dims = v.get("dims") if isinstance(v.get("dims"), dict) else {}
    for d in _RECIPE_DIMS:
        x = dims.get(d) if isinstance(dims.get(d), dict) else {}
        mode = str(x.get("mode") or "auto")
        if mode not in _RECIPE_MODES:
            mode = "auto"
        item = {"mode": mode}
        rid = str(x.get("id") or "").strip()
        if rid:
            item["id"] = rid[:64]
        if d == "acting":
            lv = str(x.get("level") or "").strip()
            if lv in _RECIPE_LEVELS:
                item["level"] = lv
        out["dims"][d] = item
    _all_auto = all((not item.get("id")) and item.get("mode") == "auto" for item in out["dims"].values())
    if out["routing"] == "auto" and _all_auto:
        return {}
    return out


def _clean_output(v):
    if not isinstance(v, dict):
        return {}
    out = {}
    for k in OUTPUT_KEYS:
        if k in v and v[k] is not None:
            out[k] = str(v[k])[:120]
    return out


def clean(body, keys=None):
    """校验并裁剪创作方案字段；未知键与内部键一律丢弃。"""
    out = {}
    for k, v in (body or {}).items():
        if keys is not None and k not in keys:
            continue
        if k in INTERNAL_KEYS:
            continue
        if k in STR_LIMITS:
            if v is None:
                out[k] = ""
            elif isinstance(v, str):
                out[k] = v[:STR_LIMITS[k]]
            elif isinstance(v, (int, float, bool)):
                out[k] = str(v)[:STR_LIMITS[k]]
            continue
        if k == "aspects" and isinstance(v, list):
            out[k] = [str(x)[:16] for x in v][:12]
            continue
        if k == "expertMap" and isinstance(v, dict):
            out[k] = {str(kk)[:24]: str(vv)[:64] for kk, vv in v.items() if isinstance(kk, str) and isinstance(vv, (str, int))}
            continue
        if k == "output":
            out[k] = _clean_output(v)
            continue
        if k == "recipe":
            out[k] = _clean_recipe(v)
            continue
    return out


def load(pid):
    v = db.get_setting("plan_" + str(pid or ""), {}) or {}
    return v if isinstance(v, dict) else {}


def _base(raw):
    return {k: v for k, v in raw.items() if k not in INTERNAL_KEYS}


def _ep_map(raw):
    m = raw.get("epOverrides")
    return m if isinstance(m, dict) else {}


def effective(pid, script_id=""):
    """项目默认 + 指定集覆盖后的有效方案（供生成接口 / 预览 / 页面使用）。"""
    raw = load(pid)
    out = _base(raw)
    if script_id:
        ep = _ep_map(raw).get(str(script_id))
        if isinstance(ep, dict):
            out.update(ep)
    return out


def snapshot(raw):
    return {k: copy.deepcopy(raw.get(k)) for k in VERSIONED_KEYS if k in raw}


def save(pid, body, scope="project", script_id="", note="", force_version=False, make_version=True):
    raw = load(pid)
    pid = str(pid or "")
    if scope == "episode" and script_id:
        cleaned = clean(body, EP_KEYS)
        eps = dict(_ep_map(raw))
        cur = eps.get(script_id) if isinstance(eps.get(script_id), dict) else {}
        new = dict(cur)
        for k, v in cleaned.items():
            if k == "aesthetic":
                new[k] = v
                continue
            # 空值 = 取消本集覆盖，回到项目默认
            if v is None or v == "" or v == [] or v == {}:
                new.pop(k, None)
            else:
                new[k] = v
        changed = sorted(set(list(new.keys()) + list(cur.keys())))
        changed = [k for k in changed if str(new.get(k)) != str(cur.get(k))]
        if new:
            eps[script_id] = new
        else:
            eps.pop(script_id, None)
        raw["epOverrides"] = eps
        db.set_setting("plan_" + pid, raw)
        return {"ok": True, "scope": "episode", "script_id": script_id, "changed": changed,
                "plan": effective(pid, script_id), "base": _base(raw), "epOverride": new}
    cleaned = clean(body)
    diff = [k for k in cleaned if str(raw.get(k)) != str(cleaned.get(k))]
    structural = [k for k in diff if k in VERSIONED_KEYS]
    raw.update(cleaned)
    version = int(raw.get("version") or 0)
    if (structural and make_version) or force_version:
        version += 1
        vers = raw.get("versions") if isinstance(raw.get("versions"), list) else []
        vers.insert(0, {"version": version, "at": db.now(), "note": str(note or "")[:80],
                        "changed": structural, "state": snapshot(raw)})
        raw["versions"] = vers[:MAX_VERSIONS]
        raw["version"] = version
    db.set_setting("plan_" + pid, raw)
    return {"ok": True, "scope": "project", "changed": diff, "version": version, "plan": raw}


def clear_episode(pid, script_id):
    raw = load(pid)
    eps = dict(_ep_map(raw))
    had = eps.pop(str(script_id), None)
    raw["epOverrides"] = eps
    db.set_setting("plan_" + str(pid or ""), raw)
    return {"ok": True, "cleared": bool(had), "plan": effective(pid, script_id), "base": _base(raw)}


def versions(pid):
    raw = load(pid)
    out = []
    for v in (raw.get("versions") or []):
        if not isinstance(v, dict):
            continue
        out.append({"version": v.get("version"), "at": v.get("at"), "note": v.get("note") or "",
                    "changed": v.get("changed") or []})
    return {"current": int(raw.get("version") or 0), "versions": out, "max": MAX_VERSIONS}


def restore(pid, version):
    raw = load(pid)
    rec = None
    for v in (raw.get("versions") or []):
        if isinstance(v, dict) and str(v.get("version")) == str(version):
            rec = v
            break
    if not rec:
        return {"ok": False, "error": "版本不存在"}
    state = rec.get("state") if isinstance(rec.get("state"), dict) else {}
    for k in VERSIONED_KEYS:
        raw.pop(k, None)
    raw.update(copy.deepcopy(state))
    version_now = int(raw.get("version") or 0) + 1
    vers = raw.get("versions") if isinstance(raw.get("versions"), list) else []
    vers.insert(0, {"version": version_now, "at": db.now(), "note": "恢复自第 %s 版" % version,
                    "changed": list(VERSIONED_KEYS), "state": snapshot(raw)})
    raw["versions"] = vers[:MAX_VERSIONS]
    raw["version"] = version_now
    db.set_setting("plan_" + str(pid or ""), raw)
    return {"ok": True, "version": version_now, "plan": raw}
