"""写法配方库管理（用户自建 / 覆盖内置 / 停用 / 恢复 / 导入导出）+ 画风兼容跳过表（recipe-aesthetic-compat）。

存储：settings `recipes_user` = {
    "schemaVersion": 1, "revision": n, "updatedAt": iso,
    "entries": { "<kind>:<id>": {"disabled": bool, "override": {...}} | {"disabled": bool, "recipe": {...}, "imported": bool, "updatedAt": iso} }
}
- 内置配方（recipe_engine 打包的 recipe_data/*.json）：用户可覆盖字段或停用（不删除）；
- 用户自建 / 导入的配方：独立存储在 entries 里，可删可停用；
- 每次写入 revision + 1；保存 / 删除 / 启停 / 恢复 / 导入都可带 expected_revision，过期返回 409；
- 画风兼容表：默认读 recipe_data/recipe-aesthetic-compat.json，用户在 settings `recipes_compat` 里覆盖规则启用状态与关键词。
路由时 recipe_engine.library() 会合并这里的启停 / 覆盖 / 自建配方（停用的不参与挑选）。
"""
import json
import os
import re

from . import db

KINDS = ("camera", "acting", "relation", "lighting", "composition")
KIND_LABELS = {"camera": "运镜", "acting": "表演", "relation": "双人关系", "lighting": "光线", "composition": "构图"}
STORE_KEY = "recipes_user"
COMPAT_KEY = "recipes_compat"
COMPAT_FILE = os.path.join(os.path.dirname(__file__), "recipe_data", "recipe-aesthetic-compat.json")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
LEVELS = ("restrained", "medium", "expressive")


class StoreError(Exception):
    def __init__(self, message, status=400, code=""):
        super().__init__(message)
        self.status = status
        self.code = code


# ---------------- 用户配方存储 ----------------
def _clean_text(v, n):
    return str(v or "").strip()[:n]


def _clean_list(v, n, each=40):
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        s = _clean_text(x, each)
        if s and s not in out:
            out.append(s)
    return out[:n]


def _default_store():
    return {"schemaVersion": 1, "revision": 0, "updatedAt": "", "entries": {}}


def load_store():
    raw = db.get_setting(STORE_KEY, {}) or {}
    if not isinstance(raw, dict) or not isinstance(raw.get("entries"), dict):
        return _default_store()
    rev = raw.get("revision")
    return {
        "schemaVersion": 1,
        "revision": rev if isinstance(rev, int) and rev >= 0 else 0,
        "updatedAt": str(raw.get("updatedAt") or ""),
        "entries": {str(k): v for k, v in raw["entries"].items() if isinstance(v, dict)},
    }


def _write_store(entries, expected_revision=None):
    cur = load_store()
    if expected_revision is not None and expected_revision != "" and int(expected_revision) != cur["revision"]:
        raise StoreError("配方库已被其它操作更新（期望版本 %s，当前 %s），请刷新后重试" % (expected_revision, cur["revision"]), 409, "RECIPE_REVISION_CONFLICT")
    nxt = {"schemaVersion": 1, "revision": cur["revision"] + 1, "updatedAt": db.now(), "entries": entries}
    db.set_setting(STORE_KEY, nxt)
    _invalidate()
    return nxt


def revision():
    return load_store()["revision"]


def _invalidate():
    try:
        from . import recipe_engine
        recipe_engine.invalidate()
    except Exception:
        pass


def _builtin_ids(kind):
    try:
        from . import recipe_engine
        lib = recipe_engine.builtin_library()
    except Exception:
        return set()
    pal = "emotions" if kind == "acting" else ("relations" if kind == "relation" else kind)
    return {r["id"] for r in (lib.get(pal) or []) if r.get("id")}


# ---------------- 校验 ----------------
def validate_recipe(kind, raw):
    """返回 (ok, clean, errors)。clean 为入库格式（raw 风格，便于导出再导入）。"""
    if kind not in KINDS:
        return False, {}, ["未知配方库类型：%s" % kind]
    if not isinstance(raw, dict):
        return False, {}, ["配方对象无效"]
    errors = []
    rid = _clean_text(raw.get("id"), 64).lower()
    if not ID_RE.match(rid):
        errors.append("id 必填，且只允许 2–64 位小写字母、数字、连字符或下划线")
    name = _clean_text(raw.get("name"), 60)
    if not name:
        errors.append("name 必填且不超过 60 字")
    cues = _clean_list(raw.get("cues"), 30)
    if not cues:
        errors.append("cues 至少需要 1 个触发信号词")
    avoid = _clean_list(raw.get("avoid"), 20)

    clean = {"id": rid, "name": name, "cues": cues}
    if avoid:
        clean["avoid"] = avoid

    if kind == "camera":
        en = _clean_text(raw.get("en"), 700)
        zh = _clean_text(raw.get("zh"), 400)
        if not en or len(en) > 600:
            errors.append("camera.en 必填且不超过 600 字符")
        clean.update({
            "family": _clean_text(raw.get("family") or raw.get("group"), 30) or "用户自定义",
            "scale": _clean_text(raw.get("scale"), 20) or "常规",
            "zh": zh, "lens": _clean_text(raw.get("lens"), 200), "en": en,
            "risk": _clean_text(raw.get("risk"), 200),
        })
    elif kind == "acting":
        clean["tone4"] = {}
        for lv in LEVELS:
            txt = _clean_text(raw.get(lv), 500)
            if not txt or len(txt) > 400:
                errors.append("acting.%s 必填且不超过 400 字符" % lv)
            clean[lv] = txt
            t4 = raw.get("tone4") if isinstance(raw.get("tone4"), dict) else {}
            clean["tone4"][lv] = _clean_text(t4.get(lv), 120)
    elif kind == "relation":
        en = _clean_text(raw.get("en"), 700)
        if not en or len(en) > 600:
            errors.append("relation.en 必填且不超过 600 字符")
        clean.update({"en": en, "zh": _clean_text(raw.get("zh"), 400), "family": _clean_text(raw.get("family") or raw.get("group"), 30)})
        if not clean["family"]:
            clean.pop("family")
    elif kind == "lighting" or kind == "composition":
        zh = _clean_text(raw.get("zh"), 400)
        en = _clean_text(raw.get("en"), 700)
        if not zh:
            errors.append("%s.zh 必填且不超过 400 字符" % kind)
        if not en or len(en) > 600:
            errors.append("%s.en 必填且不超过 600 字符" % kind)
        clean.update({"cat": _clean_text(raw.get("cat") or raw.get("group"), 30) or "用户自定义", "zh": zh, "en": en, "risk": _clean_text(raw.get("risk"), 200)})
    return (len(errors) == 0), clean, errors


# ---------------- 合并进配方库 ----------------
def _norm_override(kind, raw):
    """把 raw 风格配方转成 recipe_engine 内部项（用于覆盖内置或追加用户项）。"""
    from . import recipe_engine as re_
    if kind == "acting":
        levels = {lv: _clean_text(raw.get(lv), 500) for lv in LEVELS}
        tone4 = raw.get("tone4") if isinstance(raw.get("tone4"), dict) else {}
        return {
            "id": str(raw.get("id") or "")[:64], "kind": "acting", "name": _clean_text(raw.get("name"), 60) or str(raw.get("id") or ""),
            "group": "情绪", "scale": "", "zh": "", "risk": "",
            "cues": _clean_list(raw.get("cues"), 30), "avoid": _clean_list(raw.get("avoid"), 20),
            "en": levels["medium"] or levels["expressive"] or levels["restrained"],
            "levels": levels,
            "tone4": {lv: _clean_text(tone4.get(lv), 120) for lv in LEVELS if _clean_text(tone4.get(lv), 120)},
        }
    item = re_._norm(raw, kind)
    if not item:
        return None
    if kind == "relation":
        item["zh"] = item["name"]
    return item


def _merge_item(base, ov):
    """用覆盖项的非空字段覆盖内置项（保留原 id / kind）。"""
    out = dict(base)
    for k, v in ov.items():
        if v in ("", None, [], {}):
            continue
        if k == "id":
            continue
        if k == "levels" or k == "tone4":
            merged = dict(base.get(k) or {})
            merged.update(v or {})
            out[k] = merged
        elif k == "group" and not v:
            continue
        else:
            out[k] = v
    out["id"] = base["id"]
    out["kind"] = base["kind"]
    return out


def apply_overlay(base):
    """recipe_engine.library() 调用：内置库 + 用户停用 / 覆盖 / 自建 → 最终可用库（深拷贝，不改 base）。"""
    import copy
    lib = copy.deepcopy(base)
    store = load_store()
    entries = store.get("entries") or {}
    pal = {"camera": "camera", "acting": "emotions", "relation": "relations", "lighting": "lighting", "composition": "composition"}
    for kind, key in pal.items():
        items = lib.get(key) or []
        by_id = {x["id"]: x for x in items}
        disabled = set()
        for fullkey, ent in entries.items():
            if not fullkey.startswith(kind + ":") or not isinstance(ent, dict):
                continue
            rid = fullkey[len(kind) + 1:]
            if rid in by_id:
                if ent.get("disabled") is True:
                    disabled.add(rid)
                ov = ent.get("override")
                if isinstance(ov, dict) and ov:
                    norm = _norm_override(kind, {**ov, "id": rid})
                    if norm:
                        by_id[rid] = _merge_item(by_id[rid], norm)
        out = []
        for x in items:
            if x["id"] in disabled:
                continue
            out.append(by_id[x["id"]])
        for fullkey, ent in entries.items():
            if not fullkey.startswith(kind + ":") or not isinstance(ent, dict):
                continue
            rid = fullkey[len(kind) + 1:]
            if rid in {x["id"] for x in items}:
                continue
            if ent.get("disabled") is True:
                continue
            raw = ent.get("recipe")
            if not isinstance(raw, dict):
                continue
            norm = _norm_override(kind, {**raw, "id": rid})
            if norm:
                out.append(norm)
        lib[key] = out
    return lib


# ---------------- 管理清单 ----------------
def list_managed():
    from . import recipe_engine
    try:
        base = recipe_engine.builtin_library()
    except Exception:
        base = {}
    store = load_store()
    entries = store.get("entries") or {}
    pal = {"camera": "camera", "acting": "emotions", "relation": "relations", "lighting": "lighting", "composition": "composition"}
    by_kind, counts = {}, {}
    for kind in KINDS:
        builtins = base.get(pal[kind]) or []
        builtin_ids = {x["id"] for x in builtins}
        rows = []
        for x in builtins:
            ent = entries.get(kind + ":" + x["id"]) or {}
            overridden = isinstance(ent.get("override"), dict) and bool(ent.get("override"))
            rows.append({
                "id": x["id"], "kind": kind, "name": x.get("name") or x["id"], "group": x.get("group") or "",
                "zh": x.get("zh") or "", "en": x.get("en") or "", "cues": x.get("cues") or [],
                "builtin": True, "overridden": overridden, "disabled": ent.get("disabled") is True,
                "source": "override" if overridden else "builtin",
            })
        for fullkey, ent in entries.items():
            if not fullkey.startswith(kind + ":") or not isinstance(ent, dict):
                continue
            rid = fullkey[len(kind) + 1:]
            if rid in builtin_ids or not isinstance(ent.get("recipe"), dict):
                continue
            raw = ent["recipe"]
            rows.append({
                "id": rid, "kind": kind, "name": raw.get("name") or rid, "group": raw.get("family") or raw.get("cat") or "用户自定义",
                "zh": raw.get("zh") or "", "en": raw.get("en") or "",
                "cues": raw.get("cues") or [], "builtin": False, "overridden": False,
                "disabled": ent.get("disabled") is True,
                "source": "imported" if ent.get("imported") else "user",
                "updatedAt": ent.get("updatedAt") or "",
            })
        by_kind[kind] = rows
        counts[kind] = {
            "total": len(rows), "active": len([r for r in rows if not r["disabled"]]),
            "builtin": len([r for r in rows if r["builtin"]]), "user": len([r for r in rows if not r["builtin"]]),
            "overridden": len([r for r in rows if r["overridden"]]), "disabled": len([r for r in rows if r["disabled"]]),
        }
    return {
        "revision": store["revision"], "updatedAt": store["updatedAt"],
        "kinds": [{"id": k, "label": KIND_LABELS[k], "count": counts[k]} for k in KINDS],
        "byKind": by_kind, "counts": counts,
    }


# ---------------- 增删改 ----------------
def save_recipe(kind, raw, create_only=False, expected_revision=None):
    if kind not in KINDS:
        raise StoreError("未知配方库类型：%s" % kind, 400)
    if not isinstance(raw, dict):
        raise StoreError("配方对象无效", 400)
    rid_guess = _clean_text(raw.get("id"), 64).lower()
    builtins = _builtin_ids(kind)
    is_builtin = rid_guess in builtins
    candidate = dict(raw)
    if is_builtin:
        # 允许只提交改动字段：先用内置原始 + 已有覆盖打底再校验
        base_raw = raw_recipe(kind, rid_guess) or {}
        candidate = {**base_raw, **raw, "id": rid_guess}
    ok, clean, errors = validate_recipe(kind, candidate)
    if not ok:
        raise StoreError("配方校验未通过：" + "；".join(errors), 400)
    rid = clean["id"]
    store = load_store()
    entries = dict(store["entries"])
    key = kind + ":" + rid
    if create_only and (rid in builtins or key in entries):
        raise StoreError("这个配方编号已存在，请更换编号后再新建。", 409, "RECIPE_EXISTS")
    now = db.now()
    prev = entries.get(key) if isinstance(entries.get(key), dict) else {}
    if rid in builtins:
        entries[key] = {"disabled": prev.get("disabled") is True, "override": clean, "updatedAt": now}
    else:
        entries[key] = {"disabled": prev.get("disabled") is True, "recipe": clean, "imported": bool(prev.get("imported")), "updatedAt": now}
    saved = _write_store(entries, expected_revision)
    return {"kind": kind, "id": rid, "builtinOverridden": rid in builtins, "revision": saved["revision"]}


def delete_recipe(kind, rid, expected_revision=None):
    if kind not in KINDS:
        raise StoreError("未知配方库类型：%s" % kind, 400)
    rid = _clean_text(rid, 64).lower()
    store = load_store()
    entries = dict(store["entries"])
    key = kind + ":" + rid
    is_builtin = rid in _builtin_ids(kind)
    if is_builtin:
        prev = entries.get(key) if isinstance(entries.get(key), dict) else {}
        entries[key] = {**prev, "disabled": True, "updatedAt": db.now()}
    else:
        if key not in entries:
            raise StoreError("找不到用户配方：%s" % key, 404)
        entries.pop(key, None)
    saved = _write_store(entries, expected_revision)
    return {"kind": kind, "id": rid, "builtin": is_builtin, "revision": saved["revision"]}


def set_enabled(kind, rid, enabled, expected_revision=None):
    if kind not in KINDS or not isinstance(enabled, bool):
        raise StoreError("配方类别或启停状态无效", 400)
    rid = _clean_text(rid, 64).lower()
    store = load_store()
    entries = dict(store["entries"])
    key = kind + ":" + rid
    existing = entries.get(key) if isinstance(entries.get(key), dict) else None
    is_builtin = rid in _builtin_ids(kind)
    if not is_builtin and not (existing and isinstance(existing.get("recipe"), dict)):
        raise StoreError("找不到这条配方", 404)
    if enabled and is_builtin and not (existing and existing.get("override")):
        entries.pop(key, None)
    else:
        entries[key] = {**(existing or {}), "disabled": not enabled, "updatedAt": db.now()}
    saved = _write_store(entries, expected_revision)
    return {"kind": kind, "id": rid, "enabled": enabled, "revision": saved["revision"]}


def restore_recipe(kind, rid, expected_revision=None):
    if kind not in KINDS:
        raise StoreError("未知配方库类型：%s" % kind, 400)
    rid = _clean_text(rid, 64).lower()
    if rid not in _builtin_ids(kind):
        raise StoreError("仅内置配方支持恢复出厂", 400)
    store = load_store()
    entries = dict(store["entries"])
    entries.pop(kind + ":" + rid, None)
    saved = _write_store(entries, expected_revision)
    return {"kind": kind, "id": rid, "revision": saved["revision"]}


def raw_recipe(kind, rid):
    """取一条配方的 raw（内置原始 JSON 或用户 recipe），用于编辑表单回填。"""
    from . import recipe_engine
    rid = _clean_text(rid, 64).lower()
    store = load_store()
    ent = store["entries"].get(kind + ":" + rid)
    if isinstance(ent, dict) and isinstance(ent.get("override"), dict):
        return dict(ent["override"])
    if isinstance(ent, dict) and isinstance(ent.get("recipe"), dict):
        return dict(ent["recipe"])
    # 内置原始：从 recipe_data 里找
    try:
        lib = recipe_engine.builtin_library()
    except Exception:
        lib = {}
    pal = {"camera": "camera", "acting": "emotions", "relation": "relations", "lighting": "lighting", "composition": "composition"}
    item = next((x for x in (lib.get(pal.get(kind) or "") or []) if x["id"] == rid), None)
    if not item:
        return None
    if kind == "acting":
        lv = item.get("levels") or {}
        return {"id": rid, "name": item.get("name"), "cues": item.get("cues") or [], "avoid": item.get("avoid") or [],
                "restrained": lv.get("restrained") or "", "medium": lv.get("medium") or "", "expressive": lv.get("expressive") or "",
                "tone4": item.get("tone4") or {}}
    raw = {"id": rid, "name": item.get("name"), "cues": item.get("cues") or [], "avoid": item.get("avoid") or [],
           "zh": item.get("zh") or "", "en": item.get("en") or ""}
    if kind == "camera":
        raw.update({"family": item.get("group") or "", "scale": item.get("scale") or "", "lens": item.get("lens") or "", "risk": item.get("risk") or ""})
    elif kind == "relation":
        raw.pop("zh", None)
        raw["family"] = item.get("group") or ""
    elif kind in ("lighting", "composition"):
        raw.update({"cat": item.get("group") or "", "risk": item.get("risk") or ""})
    return raw


# ---------------- 导入导出 ----------------
def export_recipes(kind=""):
    managed = list_managed()
    kinds = [kind] if kind in KINDS else list(KINDS)
    items = []
    for k in kinds:
        for row in managed["byKind"].get(k) or []:
            if row["builtin"] and not row["overridden"] and not row["disabled"]:
                continue
            raw = raw_recipe(k, row["id"]) or {}
            raw = {**raw, "id": row["id"], "name": raw.get("name") or row["name"]}
            items.append({"kind": k, **raw, "_meta": {"source": row["source"], "disabled": row["disabled"]}})
    return {"schema": "miseva-recipes/v1", "exportedAt": db.now(), "items": items}


def import_recipes(payload, conflict_policy="rename", dry_run=False, expected_revision=None):
    if conflict_policy not in ("rename", "skip", "overwrite"):
        raise StoreError("请选择有效的配方冲突处理方式", 400)
    parsed = payload
    if isinstance(payload, str):
        try:
            parsed = json.loads(payload)
        except Exception as e:
            raise StoreError("配方导入 JSON 解析失败：%s" % e, 400)
    if isinstance(parsed, dict) and isinstance(parsed.get("payload"), (dict, list, str)) and not isinstance(parsed.get("items"), list):
        return import_recipes(parsed.get("payload"), conflict_policy, dry_run, expected_revision)
    lst = parsed if isinstance(parsed, list) else (parsed.get("items") if isinstance(parsed, dict) else None)
    if not isinstance(lst, list) or not lst:
        raise StoreError("导入配方清单为空或格式不正确", 400)
    if len(lst) > 200:
        raise StoreError("单次最多导入 200 条配方", 400)
    store = load_store()
    entries = dict(store["entries"])
    builtin_cache = {k: _builtin_ids(k) for k in KINDS}
    done, errors = [], []
    now = db.now()
    for idx, raw in enumerate(lst):
        if not isinstance(raw, dict):
            errors.append("第 %d 条：不是对象" % (idx + 1))
            continue
        k = str(raw.get("kind") or "").strip()
        if k not in KINDS:
            errors.append("第 %d 条：未知 kind「%s」" % (idx + 1, k))
            continue
        clean_raw = {kk: vv for kk, vv in raw.items() if kk not in ("kind", "_meta")}
        rid_guess = _clean_text(clean_raw.get("id"), 64).lower()
        builtins = builtin_cache[k]
        candidate = {**clean_raw, "id": rid_guess}
        ok, clean, errs = validate_recipe(k, candidate)
        if not ok:
            errors.append("第 %d 条（%s）：%s" % (idx + 1, rid_guess or clean_raw.get("name") or "未命名", "；".join(errs)))
            continue

        def taken(i):
            return (k + ":" + i) in entries or i in builtins

        rid = clean["id"]
        conflict = taken(rid)
        if conflict and conflict_policy == "skip":
            errors.append("已跳过已有条目：%s:%s" % (k, rid))
            continue
        if conflict and conflict_policy == "rename":
            n = 1
            base = rid
            while taken(rid):
                suffix = "-" + str(n)
                rid = base[:64 - len(suffix)] + suffix
                n += 1
        elif conflict and conflict_policy == "overwrite" and rid not in builtins:
            pass
        key = k + ":" + rid
        clean_id = {**clean, "id": rid}
        disabled = (raw.get("_meta") or {}).get("disabled") is True if isinstance(raw.get("_meta"), dict) else False
        if rid in builtins:
            entries[key] = {"disabled": disabled, "override": clean_id, "updatedAt": now}
        else:
            entries[key] = {"disabled": disabled, "recipe": clean_id, "imported": True, "updatedAt": now}
        reason = "新增" if not conflict else ("另存副本" if rid != rid_guess else "覆盖已有条目")
        done.append({"kind": k, "id": rid, "name": clean.get("name") or rid, "reason": reason})
    if dry_run:
        return {"items": done, "valid": len(done), "errors": errors, "revision": store["revision"]}
    if not done:
        raise StoreError("；".join(errors) or "没有可导入的有效配方", 400)
    saved = _write_store(entries, expected_revision)
    return {"ok": len(errors) == 0, "imported": done, "errors": errors, "revision": saved["revision"]}


# ---------------- 画风兼容跳过表 ----------------
def _load_compat_default():
    try:
        with open(COMPAT_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _effective_compat():
    base = _load_compat_default()
    tags = base.get("tags") if isinstance(base.get("tags"), dict) else {}
    rules = []
    for i, r in enumerate(base.get("rules") or []):
        if not isinstance(r, dict):
            continue
        rules.append({
            "id": str(r.get("id") or ("rule%d" % (i + 1)))[:40],
            "label": str(r.get("label") or r.get("id") or "")[:60],
            "keywords": _clean_list(r.get("keywords"), 40, 40),
            "skipTags": _clean_list(r.get("skipTags"), 8, 40),
            "enabled": r.get("enabled") is not False,
            "builtin": True,
        })
    user = db.get_setting(COMPAT_KEY, {}) or {}
    u_map = user.get("rules") if isinstance(user, dict) and isinstance(user.get("rules"), dict) else {}
    out = []
    seen = set()
    for r in rules:
        ov = u_map.get(r["id"]) if isinstance(u_map.get(r["id"]), dict) else None
        if ov:
            if "enabled" in ov:
                r["enabled"] = ov["enabled"] is True
            if "keywords" in ov:
                r["keywords"] = _clean_list(ov.get("keywords"), 40, 40)
            r["overridden"] = True
        seen.add(r["id"])
        out.append(r)
    for rid, ov in u_map.items():
        if rid in seen or not isinstance(ov, dict):
            continue
        out.append({
            "id": str(rid)[:40], "label": _clean_text(ov.get("label"), 60) or str(rid)[:40],
            "keywords": _clean_list(ov.get("keywords"), 40, 40), "skipTags": _clean_list(ov.get("skipTags"), 8, 40),
            "enabled": ov.get("enabled") is not False, "builtin": False,
        })
    by_aes = base.get("byAesthetic") if isinstance(base.get("byAesthetic"), dict) else {}
    return {"tags": tags, "rules": out, "byAesthetic": by_aes, "note": str(base.get("note") or "")}


def compat_view():
    eff = _effective_compat()
    return {
        "tags": [{"id": k, "label": (v or {}).get("label") or k, "recipeIds": (v or {}).get("recipeIds") or []} for k, v in eff["tags"].items() if isinstance(v, dict)],
        "rules": eff["rules"], "note": eff["note"],
        "byAesthetic": [{"id": k, "skipTags": (v or {}).get("skipTags") or []} for k, v in eff["byAesthetic"].items() if isinstance(v, dict)],
    }


def save_compat(body):
    body = body if isinstance(body, dict) else {}
    if body.get("reset") is True:
        db.set_setting(COMPAT_KEY, {})
        return compat_view()
    rules = body.get("rules") if isinstance(body.get("rules"), list) else None
    if rules is None:
        raise StoreError("缺少 rules 列表", 400)
    base = _load_compat_default()
    base_rules = [r for r in (base.get("rules") or []) if isinstance(r, dict)]
    ids_known = {str(r.get("id") or "") for r in base_rules}
    u_map = {}
    for r in rules[:30]:
        if not isinstance(r, dict):
            continue
        rid = _clean_text(r.get("id"), 40)
        if not rid or not re.match(r"^[a-z0-9][a-z0-9_-]{1,39}$", rid):
            raise StoreError("规则 id 无效：「%s」" % rid, 400)
        entry = {"enabled": r.get("enabled") is not False}
        kws = _clean_list(r.get("keywords"), 40, 40)
        if rid in ids_known:
            default_kws = _clean_list(next(x.get("keywords") for x in base_rules if str(x.get("id")) == rid), 40, 40)
            if kws != default_kws:
                entry["keywords"] = kws
            d_en = next(x.get("enabled") is not False for x in base_rules if str(x.get("id")) == rid)
            if entry["enabled"] == d_en:
                entry.pop("enabled")
            if not entry:
                continue
        else:
            entry["label"] = _clean_text(r.get("label"), 60) or rid
            entry["keywords"] = kws
            entry["skipTags"] = _clean_list(r.get("skipTags"), 8, 40) or ["photo-optics"]
            if not kws:
                raise StoreError("自定义规则「%s」至少需要 1 个关键词" % rid, 400)
        u_map[rid] = entry
    db.set_setting(COMPAT_KEY, {"rules": u_map})
    return compat_view()


def aesthetic_skip(aesthetic="", style_note=""):
    """按画风名 / 统一画面要求关键词 → 应跳过的配方 id 与说明。返回 {ids, labels, rules}。"""
    text = ("%s %s" % (aesthetic or "", style_note or "")).strip().lower()
    if not text:
        return {"ids": [], "labels": [], "rules": []}
    eff = _effective_compat()
    tags = eff["tags"]
    skip, tag_hits, hit_rules = set(), [], []
    for rule in eff["rules"]:
        if not rule.get("enabled"):
            continue
        hits = [kw for kw in (rule.get("keywords") or []) if kw and kw.lower() in text]
        if not hits:
            continue
        hit_rules.append({"id": rule["id"], "label": rule["label"], "hits": hits[:6]})
        for tag in rule.get("skipTags") or []:
            tag_hits.append(tag)
            for rid in ((tags.get(tag) or {}).get("recipeIds") or []):
                skip.add(rid)
    for aid, cfg in eff["byAesthetic"].items():
        if not aid or not isinstance(cfg, dict):
            continue
        if aid.lower() in text:
            for tag in cfg.get("skipTags") or []:
                tag_hits.append(tag)
                for rid in ((tags.get(tag) or {}).get("recipeIds") or []):
                    skip.add(rid)
    labels = []
    for tag in tag_hits:
        lb = (tags.get(tag) or {}).get("label") or tag
        if lb not in labels:
            labels.append(lb)
    return {"ids": sorted(skip), "labels": labels, "rules": hit_rules}
