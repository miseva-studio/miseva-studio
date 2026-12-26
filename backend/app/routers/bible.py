"""故事档案 / 连续性台账 / 续卷交接 + 剧本版本差异对比。

存储：settings `bible_<pid>`（JSON，可编辑）、`handoff_<pid>`（续卷交接单）。
原则：不改表结构、不写素材库/项目库/画布；`/api/scripts/{sid}/diff` 只读 script_history 与当前正文。
"""
import difflib
import json
import re
import time

from fastapi import APIRouter, HTTPException, Query, Request

from .. import config as cfg, db, llm  # noqa: F401
from ..common import _chk_cancel, _llm_done, _llm_fail, _llm_task, extract_json

router = APIRouter()


# ---------------- 基础工具 ----------------
def _s(v, n):
    return str(v or "").strip()[:n]


def _norm(v):
    return re.sub(r"[\s\u3000·•,，、;；:：'\"“”‘’()（）【】\[\]\-—_/|｜]+", "", str(v or "")).lower()


def _int(v, lo=0, hi=999):
    try:
        n = int(float(v))
    except Exception:
        return 0
    return max(lo, min(hi, n))


def _project(pid):
    p = db.one("SELECT id, name, description FROM projects WHERE id=?", (pid,))
    if not p:
        raise HTTPException(404, "项目不存在")
    return p


EMPTY_SECTIONS = ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events")


def _clean_bible(raw):
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    people = []
    for p in (raw.get("people") if isinstance(raw.get("people"), list) else [])[:150]:
        if not isinstance(p, dict):
            continue
        name = _s(p.get("name"), 30)
        if not name:
            continue
        people.append({"id": _s(p.get("id"), 40) or db.uid(), "name": name, "role": _s(p.get("role"), 20),
                       "aliases": _s(p.get("aliases"), 120), "identity": _s(p.get("identity"), 200),
                       "state": _s(p.get("state"), 160), "note": _s(p.get("note"), 400)})
    out["people"] = people
    rels = []
    for r in (raw.get("relations") if isinstance(raw.get("relations"), list) else [])[:200]:
        if not isinstance(r, dict):
            continue
        a, b = _s(r.get("a"), 30), _s(r.get("b"), 30)
        if not a or not b:
            continue
        rels.append({"id": _s(r.get("id"), 40) or db.uid(), "a": a, "b": b, "type": _s(r.get("type"), 30), "note": _s(r.get("note"), 200)})
    out["relations"] = rels
    rules = []
    for r in (raw.get("worldRules") if isinstance(raw.get("worldRules"), list) else [])[:100]:
        if isinstance(r, str):
            r = {"text": r}
        if not isinstance(r, dict):
            continue
        text = _s(r.get("text"), 300)
        if not text:
            continue
        rules.append({"id": _s(r.get("id"), 40) or db.uid(), "text": text, "pinned": bool(r.get("pinned", True))})
    out["worldRules"] = rules
    for key, limit in (("locations", 120), ("props", 120)):
        items = []
        for x in (raw.get(key) if isinstance(raw.get(key), list) else [])[:limit]:
            if isinstance(x, str):
                x = {"name": x}
            if not isinstance(x, dict):
                continue
            nm = _s(x.get("name"), 40)
            if not nm:
                continue
            items.append({"id": _s(x.get("id"), 40) or db.uid(), "name": nm, "note": _s(x.get("note"), 200)})
        out[key] = items
    threads = []
    for t in (raw.get("threads") if isinstance(raw.get("threads"), list) else [])[:150]:
        if not isinstance(t, dict):
            continue
        title = _s(t.get("title"), 80)
        if not title:
            continue
        threads.append({"id": _s(t.get("id"), 40) or db.uid(), "title": title,
                        "state": "closed" if str(t.get("state") or "").lower() in ("closed", "已回收", "回收") else "open",
                        "episode": _int(t.get("episode"), 0, 999), "note": _s(t.get("note"), 300)})
    out["threads"] = threads
    knows = []
    for k in (raw.get("knows") if isinstance(raw.get("knows"), list) else [])[:200]:
        if not isinstance(k, dict):
            continue
        topic = _s(k.get("topic"), 120)
        who = _s(k.get("who"), 30)
        if not topic:
            continue
        knows.append({"id": _s(k.get("id"), 40) or db.uid(), "who": who or ("观众" if str(k.get("kind") or "") == "audience" else "未标明"),
                      "kind": "audience" if str(k.get("kind") or "").lower() in ("audience", "观众") else "character",
                      "topic": topic, "episode": _int(k.get("episode"), 0, 999)})
    out["knows"] = knows
    events = []
    for e in (raw.get("events") if isinstance(raw.get("events"), list) else [])[:200]:
        if not isinstance(e, dict):
            continue
        text = _s(e.get("text"), 300)
        if not text:
            continue
        events.append({"id": _s(e.get("id"), 40) or db.uid(), "episode": _int(e.get("episode"), 0, 999),
                       "text": text, "major": bool(e.get("major", False))})
    out["events"] = events
    return out


def _stats(b):
    b = b if isinstance(b, dict) else {}
    threads = b.get("threads") or []
    return {
        "people": len(b.get("people") or []), "relations": len(b.get("relations") or []),
        "worldRules": len(b.get("worldRules") or []), "locations": len(b.get("locations") or []),
        "props": len(b.get("props") or []), "threads": len(threads),
        "openThreads": sum(1 for t in threads if t.get("state") != "closed"),
        "knows": len(b.get("knows") or []), "events": len(b.get("events") or []),
    }


def _load(pid):
    return _clean_bible(db.get_setting("bible_" + pid, {}) or {})


def _save(pid, bible):
    bible = _clean_bible(bible)
    db.set_setting("bible_" + pid, bible)
    return bible


# ---------------- 档案变更差异 / 影响范围（改动后提示哪些段提示词需复核） ----------------
BIBLE_KINDS = ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events")
BIBLE_KIND_LABEL = {"people": "人物", "relations": "关系", "worldRules": "世界规则", "locations": "地点", "props": "道具", "threads": "伏笔", "knows": "知情", "events": "事件"}
_DIFF_FIELDS = {
    "people": ("name", "role", "aliases", "identity", "state", "note"),
    "relations": ("a", "b", "type", "note"),
    "worldRules": ("text", "pinned"),
    "locations": ("name", "note"),
    "props": ("name", "note"),
    "threads": ("title", "state", "episode", "note"),
    "knows": ("who", "kind", "topic", "episode"),
    "events": ("episode", "text", "major"),
}
_FIELD_LABEL = {
    "name": "名称", "role": "定位", "aliases": "别名", "identity": "身份", "state": "当前状态", "note": "备注",
    "a": "一方", "b": "另一方", "type": "关系类型", "text": "内容", "pinned": "置顶", "title": "标题",
    "episode": "集数", "who": "人物", "kind": "知情类型", "topic": "知情内容", "major": "关键",
}
HIST_KEY = "bible_hist_"
IMPACT_KEY = "bible_impact_"


def _now_ms():
    return int(time.time() * 1000)


def _short(v, n=80):
    return str(v or "").strip().replace("\n", " ")[:n]


def _item_label(kind, item):
    item = item if isinstance(item, dict) else {}
    if kind == "people":
        return "人物「%s」" % (_short(item.get("name") or "未命名", 16))
    if kind == "relations":
        return "关系「%s × %s」" % (_short(item.get("a") or "?", 12), _short(item.get("b") or "?", 12))
    if kind == "worldRules":
        return "世界规则「%s」" % _short(item.get("text") or "未命名", 16)
    if kind in ("locations", "props"):
        return "%s「%s」" % (BIBLE_KIND_LABEL[kind], _short(item.get("name") or "未命名", 16))
    if kind == "threads":
        return "伏笔「%s」" % _short(item.get("title") or "未命名", 16)
    if kind == "knows":
        return "知情「%s → %s」" % (_short(item.get("who") or "?", 10), _short(item.get("topic") or "未命名", 14))
    if kind == "events":
        ep = _int(item.get("episode"), 0, 999)
        return "事件「%s%s」" % (("第%d集·" % ep) if ep else "", _short(item.get("text") or "未命名", 16))
    return BIBLE_KIND_LABEL.get(kind, kind)


def _item_text(kind, item):
    item = item if isinstance(item, dict) else {}
    if kind == "people":
        bits = [x for x in (item.get("role"), item.get("state"), item.get("identity")) if x]
        return _short(" · ".join(bits) or item.get("name") or "", 90)
    if kind == "relations":
        return _short(" · ".join([x for x in (item.get("type"), item.get("note")) if x]) or "", 90)
    if kind == "worldRules":
        return _short(item.get("text") or "", 90)
    if kind in ("locations", "props"):
        return _short(item.get("note") or item.get("name") or "", 90)
    if kind == "threads":
        st = "已回收" if item.get("state") == "closed" else "未回收"
        return _short(st + (" · " + str(item.get("note")) if item.get("note") else ""), 90)
    if kind == "knows":
        return _short("%s 知道：%s" % (item.get("who") or "?", item.get("topic") or ""), 90)
    if kind == "events":
        ep = _int(item.get("episode"), 0, 999)
        return _short(("第%d集 · " % ep if ep else "") + str(item.get("text") or ""), 90)
    return ""


def _natural_key(kind, item):
    item = item if isinstance(item, dict) else {}
    if kind == "people":
        return _norm(item.get("name"))
    if kind == "relations":
        return _norm(item.get("a")) + "|" + _norm(item.get("b")) + "|" + _norm(item.get("type"))
    if kind == "worldRules":
        return _norm(item.get("text"))
    if kind in ("locations", "props"):
        return _norm(item.get("name"))
    if kind == "threads":
        return _norm(item.get("title"))
    if kind == "knows":
        return _norm(item.get("who")) + "|" + _norm(item.get("topic")) + "|" + str(item.get("episode") or "")
    if kind == "events":
        return str(item.get("episode") or "") + "|" + _norm(item.get("text"))
    return ""


def _vis_val(field, v):
    if isinstance(v, bool):
        return "是" if v else "否"
    if field == "episode":
        n = _int(v, 0, 999)
        return ("第%d集" % n) if n else "未标"
    s = str(v if v is not None else "").strip()
    return s if s else "（空）"


def _diff_pair(kind, o, n, changes):
    fl = []
    for f in _DIFF_FIELDS.get(kind, ()):
        ov, nv = o.get(f), n.get(f)
        if isinstance(ov, bool) or isinstance(nv, bool):
            if bool(ov) != bool(nv):
                fl.append({"field": f, "label": _FIELD_LABEL.get(f, f), "old": _vis_val(f, ov), "new": _vis_val(f, nv)})
        elif str(ov if ov is not None else "").strip() != str(nv if nv is not None else "").strip():
            fl.append({"field": f, "label": _FIELD_LABEL.get(f, f), "old": _short(_vis_val(f, ov), 160), "new": _short(_vis_val(f, nv), 160)})
    if fl:
        changes.append({
            "kind": kind, "op": "changed", "id": n.get("id") or o.get("id") or "",
            "label": _item_label(kind, n), "text": _short("；".join("%s：%s → %s" % (x["label"], x["old"], x["new"]) for x in fl), 200),
            "fields": fl, "_old": o, "_new": n,
        })


def diff_bibles(old, new):
    """逐项对比两份故事档案（先按 id、再按自然键配对），返回 added/removed/changed 列表。"""
    old = old if isinstance(old, dict) else {}
    new = new if isinstance(new, dict) else {}
    changes = []
    for kind in BIBLE_KINDS:
        olist = old.get(kind) if isinstance(old.get(kind), list) else []
        nlist = new.get(kind) if isinstance(new.get(kind), list) else []
        used_o, used_n = set(), set()
        n_by_id = {str(x.get("id")): j for j, x in enumerate(nlist) if isinstance(x, dict) and x.get("id")}
        for i, o in enumerate(olist):
            if not isinstance(o, dict) or not o.get("id"):
                continue
            j = n_by_id.get(str(o.get("id")))
            if j is not None and j not in used_n:
                used_o.add(i); used_n.add(j)
                _diff_pair(kind, o, nlist[j], changes)
        n_by_key = {}
        for j, x in enumerate(nlist):
            if j in used_n or not isinstance(x, dict):
                continue
            k = _natural_key(kind, x)
            if k:
                n_by_key.setdefault(k, []).append(j)
        for i, o in enumerate(olist):
            if i in used_o or not isinstance(o, dict):
                continue
            k = _natural_key(kind, o)
            if k and n_by_key.get(k):
                j = n_by_key[k].pop(0)
                used_o.add(i); used_n.add(j)
                _diff_pair(kind, o, nlist[j], changes)
        for i, o in enumerate(olist):
            if i in used_o or not isinstance(o, dict):
                continue
            changes.append({"kind": kind, "op": "removed", "id": o.get("id") or "", "label": _item_label(kind, o), "text": _item_text(kind, o), "fields": [], "_old": o})
        for j, x in enumerate(nlist):
            if j in used_n or not isinstance(x, dict):
                continue
            changes.append({"kind": kind, "op": "added", "id": x.get("id") or "", "label": _item_label(kind, x), "text": _item_text(kind, x), "fields": [], "_new": x})
    return changes


def _strip_changes(changes):
    return [{k: v for k, v in (c or {}).items() if not str(k).startswith("_")} for c in (changes or [])]


_TOK_SPLIT = re.compile(r"[\s,，、;；。.!！?？:：/／|｜()（）【】\[\]「」“”\"'·•\-—]+")


def _tokens(text, maxn=4):
    out = []
    for t in _TOK_SPLIT.split(str(text or "")):
        t = t.strip()
        if len(t) >= 2 and t not in out:
            out.append(t)
        if len(out) >= maxn:
            break
    return out


def _alias_list(aliases):
    return [x.strip() for x in re.split(r"[,，、/;；|\s]+", str(aliases or "")) if len(x.strip()) >= 2]


def _change_match(ch):
    """把一条变更换成（简短原因, 匹配关键词, 是否全剧生效, 限定集数）。"""
    ch = ch if isinstance(ch, dict) else {}
    kind, op = ch.get("kind"), ch.get("op")
    o = ch.get("_old") if isinstance(ch.get("_old"), dict) else {}
    n = ch.get("_new") if isinstance(ch.get("_new"), dict) else {}
    label = ch.get("label") or BIBLE_KIND_LABEL.get(kind, kind or "")
    op_txt = {"added": "已新增", "removed": "已移除", "changed": "已变更"}.get(op, "已变更")
    if kind == "worldRules":
        return ("世界规则%s（全剧生效）" % op_txt, [], True, 0)
    if kind == "people":
        kws = []
        for nm in (o.get("name"), n.get("name")):
            nm = str(nm or "").strip()
            if len(nm) >= 2 and nm not in kws:
                kws.append(nm)
        for a in _alias_list(o.get("aliases")) + _alias_list(n.get("aliases")):
            if a.lower() not in [k.lower() for k in kws]:
                kws.append(a)
        extra = ""
        if op == "changed":
            fl = "、".join(x.get("label") or "" for x in (ch.get("fields") or [])[:3])
            extra = "（%s）" % fl if fl else ""
        return (label + op_txt + extra, kws, False, 0)
    if kind == "relations":
        kws = []
        for v in (o.get("a"), o.get("b"), n.get("a"), n.get("b")):
            v = str(v or "").strip()
            if len(v) >= 2 and v not in kws:
                kws.append(v)
        return (label + op_txt, kws, False, 0)
    if kind in ("locations", "props"):
        kws = []
        for v in (o.get("name"), n.get("name")):
            v = str(v or "").strip()
            if len(v) >= 2 and v not in kws:
                kws.append(v)
        return (label + op_txt, kws, False, 0)
    if kind == "threads":
        kws = _tokens(o.get("title"), 4) + _tokens(n.get("title"), 4)
        ep = _int(n.get("episode") or o.get("episode"), 0, 999)
        st_chg = any(x.get("field") == "state" for x in (ch.get("fields") or []))
        reason = label + op_txt + ("（状态变更）" if st_chg else "")
        return (reason, kws, False, ep if st_chg else 0)
    if kind == "knows":
        kws = []
        for v in (o.get("who"), n.get("who")):
            v = str(v or "").strip()
            if len(v) >= 2 and v not in kws:
                kws.append(v)
        for v in _tokens(o.get("topic"), 2) + _tokens(n.get("topic"), 2):
            if v not in kws:
                kws.append(v)
        return (label + op_txt, kws, False, 0)
    if kind == "events":
        ep = _int(n.get("episode") or o.get("episode"), 0, 999)
        kws = [] if ep else (_tokens(n.get("text"), 2) + _tokens(o.get("text"), 2))
        return (("第%d集事件%s" % (ep, op_txt)) if ep else ("事件" + op_txt), kws, False, ep) if ep else ("事件" + op_txt, kws, False, 0)
    return (label + op_txt, [], False, 0)


def _shot_text(sh):
    return " ".join(str(sh.get(k) or "") for k in ("title", "scene", "description", "dialogue", "prompt", "prompt_cn")).lower()


def _impact_of(pid, changes):
    eps = _episodes(pid)
    ep_order = {e["id"]: e["n"] for e in eps}
    titles = {e["id"]: e["title"] for e in eps}
    rows = db.query("SELECT * FROM shots WHERE project_id=?", (pid,)) or []
    rows.sort(key=lambda r: (ep_order.get(r.get("script_id"), 999), int(r.get("idx") or 0), str(r.get("id"))))
    specs = []
    for ch in changes or []:
        reason, kws, is_global, ep_only = _change_match(ch)
        specs.append((reason, [str(k).lower() for k in kws if len(str(k)) >= 2], bool(is_global), int(ep_only or 0)))
    affected = []
    global_flag = False
    for r in rows:
        sepid = ep_order.get(r.get("script_id"), 0)
        text = _shot_text(r)
        reasons, matched = [], []
        for i, (reason, kws, is_global, ep_only) in enumerate(specs):
            hit = False
            if is_global:
                hit = True
                global_flag = True
            elif ep_only and sepid == ep_only:
                hit = True
            elif kws:
                for kw in kws:
                    if kw in text:
                        hit = True
                        break
            if hit:
                if reason not in reasons:
                    reasons.append(reason)
                matched.append(i)
        if not reasons:
            continue
        prompt = str(r.get("prompt") or "")
        affected.append({
            "shot_id": r.get("id"), "segment_id": r.get("segment_id") or "", "script_id": r.get("script_id") or "",
            "episode": sepid, "script_title": titles.get(r.get("script_id"), ""),
            "idx": int(r.get("idx") or 0), "title": r.get("title") or "",
            "reasons": reasons[:8], "matched": matched[:12],
            "has_prompt": bool(prompt.strip()), "prompt_chars": len(prompt.strip()),
            "locked": bool(r.get("prompt_locked")),
            "prompt_stale": str(r.get("prompt_stale") or ""),
            "video_stale": str(r.get("video_stale") or ""),
        })
        if len(affected) >= 500:
            break
    return {"affected": affected, "total_shots": len(rows), "affected_count": len(affected),
            "with_prompt": len([x for x in affected if x["has_prompt"]]),
            "locked": len([x for x in affected if x["locked"]]), "global": global_flag}


def _hist(pid):
    h = db.get_setting(HIST_KEY + pid, [])
    return h if isinstance(h, list) else []


def _ensure_baseline(pid):
    hist = _hist(pid)
    if hist:
        return hist
    cur = _load(pid)
    if any(cur.get(k) for k in BIBLE_KINDS):
        item = {"rev": 0, "at": _now_ms(), "by": "baseline", "note": "基线快照", "summary": _stats(cur), "changes": [], "bible": cur}
        db.set_setting(HIST_KEY + pid, [item])
        return [item]
    return hist


def _light_hist(hist):
    out = []
    for it in hist or []:
        chs = it.get("changes") or []
        out.append({"rev": it.get("rev") if it.get("rev") is not None else 0, "at": it.get("at") or 0,
                    "by": it.get("by") or "", "note": it.get("note") or "",
                    "summary": it.get("summary") or _stats(it.get("bible") or {}),
                    "changes_count": len(chs),
                    "changes": [{"kind": c.get("kind"), "op": c.get("op"), "label": c.get("label"), "text": c.get("text")} for c in chs][:40]})
    return out


def _store_impact(pid, changes, imp, by="save"):
    stored = {"at": _now_ms(), "rev": (_hist(pid)[-1].get("rev") if _hist(pid) else None), "by": by,
              "changes": _strip_changes(changes), "affected": imp.get("affected") or [],
              "total_shots": imp.get("total_shots") or 0, "global": bool(imp.get("global")),
              "applied_at": 0, "applied": []}
    db.set_setting(IMPACT_KEY + pid, stored)
    return stored


def _record_change(pid, old, new, by="save", note=""):
    changes = diff_bibles(old, new)
    if not changes:
        return {"changes": [], "impact": None, "rev": None}
    hist = _hist(pid)
    if not hist and any(old.get(k) for k in BIBLE_KINDS):
        hist = [{"rev": 0, "at": 0, "by": "baseline", "note": "修改前基线", "summary": _stats(old), "changes": [], "bible": old}]
    prev_rev = int(hist[-1].get("rev") or 0) if hist else 0
    rev = prev_rev + 1
    hist.append({"rev": rev, "at": _now_ms(), "by": by, "note": _short(note, 60), "summary": _stats(new), "changes": _strip_changes(changes), "bible": new})
    hist = hist[-10:]
    db.set_setting(HIST_KEY + pid, hist)
    imp = _impact_of(pid, changes)
    stored = _store_impact(pid, changes, imp, by=by)
    stored["rev"] = rev
    db.set_setting(IMPACT_KEY + pid, stored)
    return {"changes": _strip_changes(changes), "impact": stored, "rev": rev}


def _enrich_impact(pid, stored):
    if not isinstance(stored, dict) or not stored:
        return None
    ids = [x.get("shot_id") for x in (stored.get("affected") or []) if x.get("shot_id")]
    rows = {}
    if ids:
        try:
            q = "SELECT id, prompt, prompt_locked, prompt_stale, video_stale, params FROM shots WHERE id IN (%s)" % ",".join("?" * len(ids))
            for r in db.query(q, tuple(ids)) or []:
                rows[r["id"]] = r
        except Exception:
            rows = {}
    aff = []
    for x in stored.get("affected") or []:
        y = dict(x)
        r = rows.get(x.get("shot_id"))
        if r is None:
            y["exists"] = False
        else:
            y["exists"] = True
            prompt = str(r.get("prompt") or "")
            y["has_prompt"] = bool(prompt.strip())
            y["prompt_chars"] = len(prompt.strip())
            y["locked"] = bool(r.get("prompt_locked"))
            y["prompt_stale"] = str(r.get("prompt_stale") or "")
            y["video_stale"] = str(r.get("video_stale") or "")
            y["stale_by_bible"] = "故事档案" in y["prompt_stale"]
            y["chosen"] = bool((db.jload(r.get("params"), {}) or {}).get("chosenTakeId"))
        aff.append(y)
    out = {k: stored.get(k) for k in ("at", "rev", "by", "changes", "total_shots", "global", "applied_at", "applied")}
    out["affected"] = aff
    out["affected_count"] = len(aff)
    out["with_prompt"] = len([x for x in aff if x.get("has_prompt")])
    out["locked"] = len([x for x in aff if x.get("locked")])
    out["unmarked"] = len([x for x in aff if x.get("has_prompt") and not x.get("stale_by_bible")])
    return out


def _episodes(pid):
    from .scripts import _order_scripts
    rows = db.query("SELECT id, title, content, created_at, updated_at FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
    rows = _order_scripts(rows)
    out = []
    for i, r in enumerate(rows, 1):
        out.append({"n": i, "id": r["id"], "title": r.get("title") or ("第%d集" % i), "content": r.get("content") or ""})
    return out


def _aliases(s):
    return [x for x in re.split(r"[,，、/;；|\s]+", str(s or "")) if x.strip()]


def _known_names(bible):
    out = {}
    for p in bible.get("people") or []:
        out[_norm(p["name"])] = p["name"]
        for a in _aliases(p.get("aliases")):
            out[_norm(a)] = p["name"]
    return out


def _find_person(people, name):
    k = _norm(name)
    if not k:
        return None
    for p in people:
        if _norm(p["name"]) == k:
            return p
        if any(_norm(a) == k for a in _aliases(p.get("aliases"))):
            return p
    return None


def _scenes(text):
    """解析剧本里的场景头（场景N｜地点｜日/夜｜内/外）。"""
    out = []
    pos = 0
    for ln in str(text or "").replace("\r", "").split("\n"):
        s = ln.strip()
        m = re.match(r"^(?:场景\s*\d+|第\s*[0-9一二三四五六七八九十百]+\s*场)(?:\s*[｜|]\s*|\s+)(.*)$", s)
        if m:
            parts = [x.strip() for x in re.split(r"[｜|]", m.group(1)) if x.strip()]
            loc = parts[0] if parts else ""
            tm, io = "", ""
            for x in parts[1:4]:
                if re.fullmatch(r"(?:内景|外景|[内外])", x):
                    io = x
                elif re.fullmatch(r"[日夜晨昏傍晚清晨午后凌晨黄昏白天晚上]+", x):
                    tm = x
            out.append({"line": s, "loc": loc, "time": tm, "inout": io, "pos": pos})
        pos += len(ln) + 1
    return out


_IGNORE_SPEAKERS = {"旁白", "画外音", "画外", "内心", "心声", "字幕", "场景", "时间", "地点", "注", "提示", "备注", "说明", "镜头", "运镜", "音效", "配乐", "主持人", "电话", "标题", "剧名", "人物"}
_SPEAKER_RE = re.compile(r"^([^\s：:（(｜|#△▲]{1,12})(?:[（(]([^）)]{0,24})[）)])?\s*[：:]\s*(.+)$")


def _speakers(text):
    out = []
    for ln in str(text or "").replace("\r", "").split("\n"):
        s = ln.strip()
        if not s or s.startswith(("△", "▲", "#", "场景", "第", "【", "（", "(")):
            continue
        m = _SPEAKER_RE.match(s)
        if not m:
            continue
        name = s.split("：")[0].split(":")[0].strip()
        if "（" in name:
            name = name.split("（")[0].strip()
        if "(" in name:
            name = name.split("(")[0].strip()
        if not name or name in _IGNORE_SPEAKERS or len(name) > 8 or len(name) < 1:
            continue
        if re.search(r"[：:，。！？\s｜|]", name):
            continue
        if name not in out:
            out.append(name)
    return out


# ---------------- 故事档案 CRUD ----------------
@router.get("/api/projects/{pid}/bible")
def get_bible(pid: str):
    _project(pid)
    b = _load(pid)
    return {"ok": True, "bible": b, "stats": _stats(b), "episodes": [{"id": e["id"], "n": e["n"], "title": e["title"], "chars": len(e["content"])} for e in _episodes(pid)],
            "handoff": db.get_setting("handoff_" + pid, None)}


@router.post("/api/projects/{pid}/bible")
async def save_bible(pid: str, req: Request):
    _project(pid)
    body = await req.json()
    body = body if isinstance(body, dict) else {}
    old = _load(pid)
    b = _save(pid, body)
    rec = _record_change(pid, old, b, by="save", note=str(body.get("_note") or ""))
    return {"ok": True, "bible": b, "stats": _stats(b), "rev": rec.get("rev"), "changes": rec.get("changes") or [],
            "impact": _enrich_impact(pid, rec.get("impact")) if rec.get("impact") else None}


# ---------------- 变更历史 / 差异 / 影响范围 / 一键标记待更新 ----------------
@router.get("/api/projects/{pid}/bible/history")
def bible_history(pid: str):
    _project(pid)
    hist = _ensure_baseline(pid)
    return {"ok": True, "items": _light_hist(hist), "current_rev": hist[-1].get("rev") if hist else 0, "stats": _stats(_load(pid))}


@router.get("/api/projects/{pid}/bible/diff")
def bible_diff(pid: str, from_: str = Query("", alias="from"), to: str = Query("current")):
    _project(pid)
    hist = _ensure_baseline(pid)
    cur = _load(pid)

    def _by_rev(ref):
        try:
            rv = int(ref)
        except Exception:
            raise HTTPException(400, "版本号无效")
        it = next((x for x in hist if int(x.get("rev") or 0) == rv), None)
        if not it:
            raise HTTPException(404, "找不到这个历史版本")
        return it.get("bible") or {}, {"rev": it.get("rev") or 0, "at": it.get("at") or 0, "label": "第 %s 版" % it.get("rev")}

    if str(to or "") in ("", "current", "now"):
        to_b = cur
        to_meta = {"rev": "current", "at": _now_ms(), "label": "当前"}
    else:
        to_b, to_meta = _by_rev(to)
    if str(from_ or "") in ("", "prev", "previous"):
        if len(hist) >= 2:
            it = hist[-2]
            from_b, from_meta = it.get("bible") or {}, {"rev": it.get("rev") or 0, "at": it.get("at") or 0, "label": "第 %s 版" % it.get("rev")}
        else:
            return {"ok": True, "from": None, "to": to_meta, "changes": [], "total": 0,
                    "counts": {"added": 0, "removed": 0, "changed": 0}, "note": "还没有上一版快照；保存一次修改后即可对比", "history": _light_hist(hist)}
    else:
        from_b, from_meta = _by_rev(from_)
    changes = diff_bibles(from_b, to_b)
    counts = {"added": 0, "removed": 0, "changed": 0}
    for c in changes:
        counts[c["op"]] = counts.get(c["op"], 0) + 1
    return {"ok": True, "from": from_meta, "to": to_meta, "changes": _strip_changes(changes), "total": len(changes),
            "counts": counts, "history": _light_hist(hist)}


@router.get("/api/projects/{pid}/bible/impact")
def bible_impact_get(pid: str):
    _project(pid)
    hist = _ensure_baseline(pid)
    stored = db.get_setting(IMPACT_KEY + pid, None)
    return {"ok": True, "impact": _enrich_impact(pid, stored), "history": _light_hist(hist)}


@router.post("/api/projects/{pid}/bible/impact")
async def bible_impact_recompute(pid: str, req: Request):
    """按当前档案与上一版快照重新计算变更影响（不改档案本身）。"""
    _project(pid)
    hist = _ensure_baseline(pid)
    cur = _load(pid)
    if len(hist) >= 2:
        prev = hist[-2].get("bible") or {}
    elif hist and hist[-1].get("rev") == 0 and hist[-1].get("by") == "baseline":
        prev = {k: [] for k in BIBLE_KINDS}
    else:
        prev = {k: [] for k in BIBLE_KINDS}
    changes = diff_bibles(prev, cur)
    if not changes:
        return {"ok": True, "changes": [], "impact": None, "note": "当前档案与上一版一致，没有新的变更"}
    imp = _impact_of(pid, changes)
    stored = _store_impact(pid, changes, imp, by="manual")
    return {"ok": True, "changes": _strip_changes(changes), "impact": _enrich_impact(pid, stored)}


@router.post("/api/projects/{pid}/bible/impact/apply")
async def bible_impact_apply(pid: str, req: Request):
    """把受影响的段落标记为「提示词待更新」（走既有 prompt_stale / video_stale 字段与提醒）。"""
    from .. import stale
    _project(pid)
    try:
        body = await req.json()
    except Exception:
        body = {}
    body = body if isinstance(body, dict) else {}
    stored = db.get_setting(IMPACT_KEY + pid, None)
    if not isinstance(stored, dict) or not stored.get("affected"):
        raise HTTPException(400, "还没有可应用的档案变更影响，请先在故事档案里保存修改或点「重新分析」")
    ids = body.get("shot_ids") if isinstance(body.get("shot_ids"), list) else None
    id_set = {str(x) for x in ids} if ids is not None else None
    skip_locked = bool(body.get("skip_locked"))
    marked, skipped_locked, skipped_no_prompt, missing = [], 0, 0, 0
    for x in stored.get("affected") or []:
        sid = str(x.get("shot_id") or "")
        if not sid:
            continue
        if id_set is not None and sid not in id_set:
            continue
        sh = db.one("SELECT id, prompt, prompt_locked FROM shots WHERE id=?", (sid,))
        if not sh:
            missing += 1
            continue
        if skip_locked and sh.get("prompt_locked"):
            skipped_locked += 1
            continue
        if not str(sh.get("prompt") or "").strip():
            skipped_no_prompt += 1
            continue
        reasons = x.get("reasons") or []
        reason = ("故事档案已变更（%s），请复核提示词" % "；".join(reasons[:2]))[:118]
        stale.mark_prompt_stale(sid, reason)
        try:
            if stale.has_takes(sid):
                stale.mark_video_stale(sid, "故事档案已变更，现有视频需复核")
        except Exception:
            pass
        marked.append(sid)
    applied = list(stored.get("applied") or [])
    for sid in marked:
        if sid not in applied:
            applied.append(sid)
    stored["applied"] = applied[:500]
    stored["applied_at"] = _now_ms()
    stored["last_marked"] = marked
    db.set_setting(IMPACT_KEY + pid, stored)
    return {"ok": True, "marked": len(marked), "marked_ids": marked, "skipped_locked": skipped_locked,
            "skipped_no_prompt": skipped_no_prompt, "missing": missing, "impact": _enrich_impact(pid, stored)}


@router.post("/api/projects/{pid}/bible/impact/dismiss")
async def bible_impact_dismiss(pid: str, req: Request):
    _project(pid)
    db.execute("DELETE FROM settings WHERE key=?", (IMPACT_KEY + pid,))
    return {"ok": True}


# ---------------- 扫描 / AI 抽取 ----------------
def _asset_kind_category(kind):
    k = str(kind or "").strip().lower()
    if k in ("character", "chr", "person", "role", "角色"):
        return "people"
    if k in ("scene", "scn", "location", "场景"):
        return "locations"
    if k in ("prop", "prp", "道具"):
        return "props"
    return ""


def _merge_bible(base, inc):
    """把新抽取的结果合并进现有档案：只补充空字段，不覆盖人工填写；新增条目追加。"""
    b = _clean_bible(base)
    inc = inc if isinstance(inc, dict) else {}
    counts = {"people": 0, "relations": 0, "worldRules": 0, "locations": 0, "props": 0, "threads": 0, "knows": 0, "events": 0}
    # people
    for p in inc.get("people") or []:
        if isinstance(p, str):
            p = {"name": p}
        if not isinstance(p, dict):
            continue
        name = _s(p.get("name"), 30)
        if not name:
            continue
        cur = _find_person(b["people"], name)
        if cur is None:
            b["people"].append({"id": db.uid(), "name": name, "role": _s(p.get("role"), 20), "aliases": _s(p.get("aliases"), 120),
                                "identity": _s(p.get("identity"), 200), "state": _s(p.get("state"), 160), "note": _s(p.get("note"), 400)})
            counts["people"] += 1
        else:
            changed = False
            for k, lim in (("role", 20), ("identity", 200), ("state", 160), ("note", 400)):
                v = _s(p.get(k), lim)
                if v and not cur.get(k):
                    cur[k] = v
                    changed = True
            al = _s(p.get("aliases"), 120)
            if al:
                have = [_norm(x) for x in _aliases(cur.get("aliases"))]
                add = [x for x in _aliases(al) if _norm(x) not in have and _norm(x) != _norm(cur["name"])]
                if add:
                    cur["aliases"] = _s((", ".join(_aliases(cur.get("aliases")) + add)), 120)
                    changed = True
            if changed:
                counts["people"] += 1
    # relations
    seen = {(_norm(r["a"]), _norm(r["b"]), _norm(r["type"])) for r in b["relations"]}
    seen |= {(_norm(r["b"]), _norm(r["a"]), _norm(r["type"])) for r in b["relations"]}
    for r in inc.get("relations") or []:
        if not isinstance(r, dict):
            continue
        a, bb, tp = _s(r.get("a"), 30), _s(r.get("b"), 30), _s(r.get("type"), 30)
        if not a or not bb:
            continue
        key = (_norm(a), _norm(bb), _norm(tp))
        if key in seen:
            continue
        b["relations"].append({"id": db.uid(), "a": a, "b": bb, "type": tp, "note": _s(r.get("note"), 200)})
        seen.add(key)
        counts["relations"] += 1
    # world rules
    seen = {_norm(r["text"]) for r in b["worldRules"]}
    for r in inc.get("worldRules") or []:
        if isinstance(r, str):
            txt = _s(r, 300)
        elif isinstance(r, dict):
            txt = _s(r.get("text"), 300)
        else:
            continue
        if not txt or _norm(txt) in seen:
            continue
        b["worldRules"].append({"id": db.uid(), "text": txt, "pinned": True})
        seen.add(_norm(txt))
        counts["worldRules"] += 1
    # locations / props
    for key in ("locations", "props"):
        for x in inc.get(key) or []:
            if isinstance(x, str):
                x = {"name": x}
            if not isinstance(x, dict):
                continue
            nm = _s(x.get("name"), 40)
            if not nm:
                continue
            cur = next((i for i in b[key] if _norm(i["name"]) == _norm(nm)), None)
            if cur is None:
                b[key].append({"id": db.uid(), "name": nm, "note": _s(x.get("note"), 200)})
                counts[key] += 1
            elif not cur.get("note") and _s(x.get("note"), 200):
                cur["note"] = _s(x.get("note"), 200)
                counts[key] += 1
    # threads
    for t in inc.get("threads") or []:
        if not isinstance(t, dict):
            continue
        title = _s(t.get("title"), 80)
        if not title:
            continue
        st = "closed" if str(t.get("state") or "").lower() in ("closed", "已回收", "回收") else "open"
        ep = _int(t.get("episode"), 0, 999)
        cur = next((x for x in b["threads"] if _norm(x["title"]) == _norm(title)), None)
        if cur is None:
            b["threads"].append({"id": db.uid(), "title": title, "state": st, "episode": ep, "note": _s(t.get("note"), 300)})
            counts["threads"] += 1
        else:
            changed = False
            if st == "closed" and cur.get("state") != "closed":
                cur["state"] = "closed"
                changed = True
            if ep and not cur.get("episode"):
                cur["episode"] = ep
                changed = True
            if not cur.get("note") and _s(t.get("note"), 300):
                cur["note"] = _s(t.get("note"), 300)
                changed = True
            if changed:
                counts["threads"] += 1
    # knows
    seen = {(k["kind"], _norm(k["who"]), _norm(k["topic"])) for k in b["knows"]}
    for k in inc.get("knows") or []:
        if not isinstance(k, dict):
            continue
        topic = _s(k.get("topic"), 120)
        if not topic:
            continue
        kind = "audience" if str(k.get("kind") or "").lower() in ("audience", "观众") else "character"
        who = _s(k.get("who"), 30) or ("观众" if kind == "audience" else "未标明")
        key = (kind, _norm(who), _norm(topic))
        if key in seen:
            continue
        b["knows"].append({"id": db.uid(), "who": who, "kind": kind, "topic": topic, "episode": _int(k.get("episode"), 0, 999)})
        seen.add(key)
        counts["knows"] += 1
    # events
    seen = {(e["episode"], _norm(e["text"])[:24]) for e in b["events"]}
    for e in inc.get("events") or []:
        if not isinstance(e, dict):
            continue
        txt = _s(e.get("text"), 300)
        if not txt:
            continue
        ep = _int(e.get("episode"), 0, 999)
        key = (ep, _norm(txt)[:24])
        if key in seen:
            continue
        b["events"].append({"id": db.uid(), "episode": ep, "text": txt, "major": bool(e.get("major", False))})
        seen.add(key)
        counts["events"] += 1
    return b, counts


def _scan_rule(pid, bible):
    b = _clean_bible(bible)
    counts = {"people": 0, "relations": 0, "worldRules": 0, "locations": 0, "props": 0, "threads": 0, "knows": 0, "events": 0}
    eps = _episodes(pid)
    for e in eps:
        for sp in _speakers(e["content"]):
            if _find_person(b["people"], sp) is None:
                b["people"].append({"id": db.uid(), "name": sp, "role": "", "aliases": "", "identity": "", "state": "", "note": "剧本扫描：第%d集出现" % e["n"]})
                counts["people"] += 1
        for sc in _scenes(e["content"]):
            loc = sc.get("loc") or ""
            if loc and not any(_norm(x["name"]) == _norm(loc) for x in b["locations"]):
                b["locations"].append({"id": db.uid(), "name": _s(loc, 40), "note": "剧本扫描：第%d集场景" % e["n"]})
                counts["locations"] += 1
    try:
        assets = db.query("SELECT kind, name, prompt FROM assets WHERE project_id=?", (pid,)) or []
    except Exception:
        assets = []
    for a in assets:
        cat = _asset_kind_category(a.get("kind"))
        nm = _s(a.get("name"), 40)
        if not cat or not nm:
            continue
        if cat == "people":
            cur = _find_person(b["people"], nm)
            if cur is None:
                b["people"].append({"id": db.uid(), "name": nm, "role": "", "aliases": "", "identity": _s(a.get("prompt"), 200),
                                    "state": "", "note": "素材清单"})
                counts["people"] += 1
            elif not cur.get("identity") and a.get("prompt"):
                cur["identity"] = _s(a.get("prompt"), 200)
                counts["people"] += 1
        else:
            cur = next((x for x in b[cat] if _norm(x["name"]) == _norm(nm)), None)
            if cur is None:
                b[cat].append({"id": db.uid(), "name": nm, "note": "素材清单"})
                counts[cat] += 1
    return b, counts


def _llm_pair():
    try:
        from .. import bible_extract as _be
        p, m, _src = _be.extract_model_pair()
        if p and m:
            return p, m
    except Exception:
        pass
    allp = db.get_setting("purposes", {}) or {}
    for key in ("script", "storyboard", "agent"):
        pp = allp.get(key) or {}
        if pp.get("provider_id"):
            p, m = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
            if p and m:
                return p, m
    return llm.resolve_llm()


def _strip_fence(text):
    t = str(text or "").strip()
    m = re.match(r"^```[a-zA-Z0-9_-]*\s*([\s\S]*?)```\s*$", t)
    if m:
        t = m.group(1).strip()
    return t


BIBLE_SYS = """你是影视项目的剧本统筹与连续性编辑。阅读各集剧本与素材，整理这个项目的「故事档案」。
严格只输出 JSON（不要解释、不要 markdown 代码块），结构如下：
{"people":[{"name":"角色名","role":"主角/反派/配角/其他","aliases":"别名或称呼，没有留空","identity":"身份与性格（<=50字）","state":"截至最新一集的状态：在世/受伤/死亡/去向/当前目标（<=60字）","note":"补充（<=60字）"}],
"relations":[{"a":"角色A","b":"角色B","type":"关系（如：宿敌/父女/同盟）","note":"变化或张力（<=40字）"}],
"worldRules":[{"text":"世界设定或铁律（<=60字）"}],
"locations":[{"name":"地点","note":"特征或用途（<=40字）"}],
"props":[{"name":"关键道具","note":"作用（<=40字）"}],
"threads":[{"title":"未解决的悬念或伏笔（<=40字）","state":"open 或 closed","episode":埋设或回收的集数数字,"note":"说明（<=60字）"}],
"knows":[{"who":"角色名或观众","topic":"知道了什么事（<=40字）","kind":"character 或 audience","episode":集数数字}],
"events":[{"episode":集数数字,"text":"关键事件（<=60字）","major":true 或 false}]}
要求：
- 只基于剧本与提供的信息，不要编造；没有的字段用空数组。次要龙套可省略。
- 如果给了「现有档案」，要把现有条目保留并合并进输出，不要丢弃人工已填内容；人物状态以最新一集为准。
- threads：尚未揭晓/未解决的悬念与伏笔放 open，已经回收或揭晓的放 closed；episode 填埋设（或回收）所在集数。
- knows：重要秘密谁已经知道、谁还不知道；观众知道但角色不知道的也记录（kind=audience，who 填「观众」）。
- 全部用中文（专有名词除外）。"""


async def _bible_llm(pid, bible):
    eps = _episodes(pid)
    if not eps:
        raise HTTPException(400, "项目还没有剧本，无法抽取故事档案")
    per = max(1200, min(4000, 20000 // max(1, len(eps))))
    lines = []
    for e in eps:
        c = e["content"]
        if len(c) > per:
            c = c[:per] + "\n…（节选，原文共 %d 字）" % len(e["content"])
        lines.append("【第%d集 %s】\n%s" % (e["n"], e["title"], c))
    try:
        assets = db.query("SELECT kind, name FROM assets WHERE project_id=?", (pid,)) or []
    except Exception:
        assets = []
    asset_txt = "；".join("%s·%s" % (a.get("kind") or "素材", a.get("name") or "") for a in assets[:80]) or "（无）"
    existing = json.dumps(bible, ensure_ascii=False, default=str)[:7000]
    user = "【项目】%s\n【各集剧本】\n%s\n\n【项目素材】%s\n\n【现有档案（请保留并合并）】\n%s\n\n请输出合并后的完整故事档案 JSON。" % (
        _project(pid).get("name") or "", "\n\n".join(lines)[:22000], asset_txt, existing)
    provider, model = _llm_pair()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置大模型，或使用「快速扫描」")
    tid = _llm_task(pid, "bible_extract", "故事档案：AI 抽取", {"episodes": len(eps)})
    try:
        text = await llm.chat_once(provider, model, [{"role": "system", "content": BIBLE_SYS}, {"role": "user", "content": user}],
                                   temperature=0.4, max_tokens=6000)
    except Exception as e:
        _llm_fail(tid, "抽取失败：%s" % str(e)[:140])
        raise HTTPException(500, "AI 抽取失败：%s" % str(e)[:140])
    _chk_cancel(tid)
    try:
        data = extract_json(_strip_fence(text))
        if not isinstance(data, dict):
            raise ValueError("not object")
    except Exception:
        _llm_fail(tid, "返回无法解析")
        raise HTTPException(500, "模型返回的故事档案无法解析，请重试")
    _llm_done(tid, {"ok": True})
    return data


@router.post("/api/projects/{pid}/bible/scan")
async def scan_bible(pid: str, req: Request):
    _project(pid)
    try:
        b = await req.json()
    except Exception:
        b = {}
    b = b if isinstance(b, dict) else {}
    use_llm = bool(b.get("use_llm"))
    existing = _load(pid)
    if use_llm:
        inc = await _bible_llm(pid, existing)
        merged, counts = _merge_bible(existing, inc)
        engine = "llm"
    else:
        merged, counts = _scan_rule(pid, existing)
        engine = "rule"
    old = existing
    saved = _save(pid, merged)
    rec = _record_change(pid, old, saved, by=engine, note="扫描补充" if engine == "rule" else "AI 抽取合并")
    return {"ok": True, "engine": engine, "bible": saved, "stats": _stats(saved), "added": counts,
            "rev": rec.get("rev"), "changes": rec.get("changes") or [],
            "impact": _enrich_impact(pid, rec.get("impact")) if rec.get("impact") else None}


# ---------------- 连续性体检（规则，本地） ----------------
_TIME_SKIP_RE = re.compile(r"次日|第二天|翌日|隔天|几天后|数日后|数天|多日后|翌晨|当晚|同一晚|稍后|片刻后|半小时后|一小时后|之后|随后|天亮|入夜|回忆|闪回|梦境|多年前|同一时间")
_RETIRED_RE = re.compile(r"死亡|已死|去世|身亡|遇害|阵亡|下线|退场|出局|死了|自尽")


def _check_bible(pid, bible, stale=3):
    issues = []
    eps = _episodes(pid)
    latest_n = eps[-1]["n"] if eps else 0
    people = bible.get("people") or []
    known = _known_names(bible)
    # 1) 未登记角色
    if not people:
        issues.append({"level": "info", "kind": "people", "episode": 0, "script_id": "", "message": "故事档案还没有人物：可以点「快速扫描」或「AI 抽取」自动登记", "hint": ""})
    else:
        unknown = {}
        for e in eps:
            for sp in _speakers(e["content"]):
                if _norm(sp) not in known:
                    unknown.setdefault(sp, set()).add(e["n"])
        for sp, ns in list(unknown.items())[:15]:
            issues.append({"level": "info", "kind": "people", "episode": sorted(ns)[0], "script_id": "",
                           "message": "第%s集出现未登记角色「%s」" % ("、".join(str(x) for x in sorted(ns)), sp),
                           "hint": "在「人物」里补登记，或点「快速扫描」自动加入"})
    # 2) 已退场角色后续集仍出现（仅当状态/事件里写明集数时）
    for p in people:
        if not _RETIRED_RE.search(p.get("state") or ""):
            continue
        m = re.search(r"第\s*(\d+)\s*集", p.get("state") or "")
        ep_dead = int(m.group(1)) if m else 0
        if not ep_dead:
            for ev in bible.get("events") or []:
                if ev.get("episode") and _RETIRED_RE.search(ev.get("text") or ""):
                    if p["name"] in (ev.get("text") or "") or any(a in (ev.get("text") or "") for a in _aliases(p.get("aliases"))):
                        ep_dead = ev["episode"]
                        break
        if not ep_dead:
            continue
        names = [p["name"]] + _aliases(p.get("aliases"))
        for e in eps:
            if e["n"] <= ep_dead:
                continue
            if any(nm and nm in e["content"] for nm in names):
                issues.append({"level": "warn", "kind": "people", "episode": e["n"], "script_id": e["id"],
                               "message": "人物「%s」状态为已退场（第%d集），但第%d集文本仍出现" % (p["name"], ep_dead, e["n"]),
                               "hint": "若非回忆/闪回，请核对剧情或更新人物状态"})
                break
    # 3) 场次时间跳变未标注
    loc_keys = {_norm(x["name"]) for x in (bible.get("locations") or [])}
    unknown_loc = {}
    for e in eps:
        sc = _scenes(e["content"])
        for i in range(len(sc) - 1):
            a, b = sc[i], sc[i + 1]
            if a.get("time") and b.get("time") and a["time"] != b["time"]:
                seg = e["content"][a["pos"]: b["pos"]]
                if not _TIME_SKIP_RE.search(seg):
                    issues.append({"level": "warn", "kind": "scene", "episode": e["n"], "script_id": e["id"],
                                   "message": "第%d集 第%d场（%s）→ 第%d场（%s）时间跳变，未标注过渡" % (e["n"], i + 1, a["time"], i + 2, b["time"]),
                                   "hint": "确认是否补「次日/当晚/稍后」等衔接说明"})
        for i, s in enumerate(sc, 1):
            loc = (s.get("loc") or "").strip()
            if loc and loc_keys and _norm(loc) not in loc_keys:
                unknown_loc.setdefault(loc, set()).add(e["n"])
    for loc, ns in list(unknown_loc.items())[:12]:
        issues.append({"level": "info", "kind": "scene", "episode": sorted(ns)[0], "script_id": "",
                       "message": "场景地点「%s」未登记（第%s集）" % (loc, "、".join(str(x) for x in sorted(ns))),
                       "hint": "在「地点·道具」里登记，或点「快速扫描」自动加入"})
    # 4) 伏笔超期未回收
    for t in bible.get("threads") or []:
        if t.get("state") == "closed":
            continue
        ep = t.get("episode") or 0
        if ep and latest_n and latest_n - ep >= stale:
            issues.append({"level": "warn", "kind": "thread", "episode": ep, "script_id": "",
                           "message": "伏笔「%s」自第%d集埋设，已过 %d 集仍未回收" % (t["title"], ep, latest_n - ep),
                           "hint": "安排回收或在「伏笔」里标为已回收"})
        elif not ep:
            issues.append({"level": "info", "kind": "thread", "episode": 0, "script_id": "",
                           "message": "伏笔「%s」没有填写埋设集数" % t["title"], "hint": "在「伏笔」里补充集数，便于超期提醒"})
    # 5) 规则/事件缺项提示
    if people and not (bible.get("worldRules") or []):
        issues.append({"level": "info", "kind": "rule", "episode": 0, "script_id": "", "message": "尚未登记世界规则 / 铁律（可选）", "hint": "在「世界规则」里补充，写提示词时也会参考创作方案"})
    try:
        pr = db.get_setting("plan_" + pid, {}) or {}
        if not (pr.get("visualBrief") or "").strip() and not (pr.get("styleNote") or "").strip():
            issues.append({"level": "info", "kind": "rule", "episode": 0, "script_id": "", "message": "创作方案还没有「统一画面要求 / 画风」", "hint": "去「创作方案」补充，会作为全片画面纪律"})
    except Exception:
        pass
    order = {"error": 0, "warn": 1, "info": 2}
    issues.sort(key=lambda x: (order.get(x["level"], 9), x.get("episode") or 999))
    return {"issues": issues[:80], "stats": {"total": len(issues[:80]), "error": sum(1 for x in issues if x["level"] == "error"),
                                             "warn": sum(1 for x in issues if x["level"] == "warn"), "info": sum(1 for x in issues if x["level"] == "info")},
            "latestEpisode": latest_n, "checkedAt": int(time.time() * 1000)}


@router.post("/api/projects/{pid}/bible/check")
async def check_bible(pid: str, req: Request):
    _project(pid)
    try:
        body = await req.json()
    except Exception:
        body = {}
    body = body if isinstance(body, dict) else {}
    stale = _int(body.get("stale_episodes"), 1, 30) or 3
    return {"ok": True, **_check_bible(pid, _load(pid), stale)}


# ---------------- 续卷交接 ----------------
def _plan_brief(pid):
    try:
        from .. import plan_store
        eff = plan_store.effective(pid, "")
    except Exception:
        eff = {}
    keys = ("workType", "aspect", "aspects", "format", "aesthetic", "styleNote", "visualBrief", "promptBrief", "language", "region", "output")
    return {k: eff.get(k) for k in keys if eff.get(k) not in (None, "", [], {})}


def _ledger_text(bible):
    lines = []
    if bible.get("people"):
        lines.append("人物现状：")
        for p in bible["people"]:
            extra = "；".join(x for x in [p.get("role"), p.get("identity"), ("别名：" + p["aliases"]) if p.get("aliases") else ""] if x)
            lines.append("- %s%s｜状态：%s%s" % (p["name"], ("（%s）" % extra) if extra else "", p.get("state") or "未注明",
                                                ("｜" + p["note"]) if p.get("note") else ""))
    if bible.get("relations"):
        lines.append("人物关系：")
        for r in bible["relations"]:
            lines.append("- %s ↔ %s：%s%s" % (r["a"], r["b"], r.get("type") or "关系", ("（" + r["note"] + "）") if r.get("note") else ""))
    if bible.get("worldRules"):
        lines.append("世界规则：")
        for r in bible["worldRules"]:
            lines.append("- " + r["text"])
    op = [t for t in (bible.get("threads") or []) if t.get("state") != "closed"]
    cl = [t for t in (bible.get("threads") or []) if t.get("state") == "closed"]
    if op:
        lines.append("未回收伏笔：")
        for t in op:
            lines.append("- %s%s%s" % (t["title"], ("（第%d集埋设）" % t["episode"]) if t.get("episode") else "", ("：" + t["note"]) if t.get("note") else ""))
    if cl:
        lines.append("已回收伏笔（勿重复埋设）：")
        for t in cl:
            lines.append("- %s%s" % (t["title"], ("（第%d集）" % t["episode"]) if t.get("episode") else ""))
    if bible.get("locations") or bible.get("props"):
        if bible.get("locations"):
            lines.append("地点：" + "；".join((x["name"] + (("（" + x["note"] + "）") if x.get("note") else "")) for x in bible["locations"][:30]))
        if bible.get("props"):
            lines.append("关键道具：" + "；".join((x["name"] + (("（" + x["note"] + "）") if x.get("note") else "")) for x in bible["props"][:30]))
    if bible.get("knows"):
        lines.append("知情边界：")
        for k in bible["knows"][:40]:
            lines.append("- %s %s%s" % ("观众" if k.get("kind") == "audience" else k.get("who") or "未标明", ("已知：" if k.get("kind") != "audience" else "知道：") + k["topic"],
                                        ("（第%d集）" % k["episode"]) if k.get("episode") else ""))
    return "\n".join(lines)


def _local_handoff_text(project, bible, eps, note, actual_ending, plan, refs, continuity):
    last = eps[-1] if eps else None
    lines = ["# 《%s》续卷交接单" % (project.get("name") or "未命名项目"), ""]
    if last:
        lines.append("> 截至第%d集《%s》 · 共 %d 集剧本 · 生成于 %s" % (last["n"], last["title"], len(eps), time.strftime("%Y-%m-%d %H:%M")))
    lines += ["", "## 一、上卷结尾（前情衔接）", ""]
    if actual_ending:
        lines.append("**该集实际结尾（交接人指定）：**\n\n" + actual_ending)
    lines.append("**最后一段正文（第%s集结尾节选）：**\n\n%s" % (last["n"] if last else "?", continuity or "（无剧本正文）"))
    lines += ["", "## 二、人物现状与关系", "", _ledger_text(bible) or "（尚未登记故事档案）"]
    if refs:
        lines += ["", "## 三、可复用设定参考", ""]
        for kind, names in refs:
            if names:
                lines.append("- %s：%s" % (kind, "、".join(names[:40])))
    if plan:
        lines += ["", "## 四、制作约定（沿用可保持一致）", ""]
        for k, label in (("workType", "作品类型"), ("aspect", "画幅"), ("visualBrief", "统一画面要求"), ("styleNote", "画风说明"), ("promptBrief", "镜头补充要求")):
            v = plan.get(k)
            if isinstance(v, list):
                v = " / ".join(str(x) for x in v)
            if isinstance(v, dict):
                v = "；".join("%s=%s" % (a, b) for a, b in v.items() if str(b).strip())
            if v:
                lines.append("- **%s**：%s" % (label, v))
    lines += ["", "## 五、下一卷开篇建议", ""]
    op = [t for t in (bible.get("threads") or []) if t.get("state") != "closed"]
    if op:
        lines.append("- 优先接住未回收伏笔：" + "；".join(t["title"] for t in op[:5]))
    if last:
        lines.append("- 开篇第 1 集前 3 秒承接第%d集结尾的悬念，再抛出新冲突。" % last["n"])
    if note:
        lines.append("- 交接人补充说明：" + note)
    if not op and not last and not note:
        lines.append("- （暂无足够信息，建议先补充故事档案与剧本）")
    return "\n".join(lines).strip() + "\n"


HANDOFF_SYS = """你是影视项目的总编剧 / 剧本统筹，正在为「下一卷」写交接单。根据提供的项目资料，输出一份 Markdown 格式的续卷交接单。
要求：
- 只输出 Markdown 正文（不要解释、不要代码块围栏），标题用 #。
- 必须包含这些二级标题：## 一、前情摘要 / ## 二、人物现状与关系 / ## 三、世界规则与设定 / ## 四、未回收伏笔 / ## 五、已回收伏笔 / ## 六、制作约定 / ## 七、下一卷开篇建议
- 前情摘要 200-350 字，交代主线进展与上卷结尾停在哪个悬念。
- 人物现状只写资料里的人，写清当前状态、立场与目标；不要编造不存在的人物或剧情。
- 未回收伏笔逐条列出并给出建议回收方向；已回收的简短列出避免重复。
- 下一卷开篇建议给 2-4 条可执行建议（承接哪个悬念、前 3 秒钩子、新冲突）。
- 语言精炼，不要空话。"""


async def _llm_handoff(material):
    provider, model = _llm_pair()
    if not provider or not model:
        return None
    try:
        text = await llm.chat_once(provider, model, [{"role": "system", "content": HANDOFF_SYS}, {"role": "user", "content": material[:22000]}],
                                   temperature=0.5, max_tokens=4000)
        t = _strip_fence(text).strip()
        return t if len(t) > 80 else None
    except Exception:
        return None


@router.get("/api/projects/{pid}/bible/handoff")
def get_handoff(pid: str):
    _project(pid)
    return {"ok": True, "handoff": db.get_setting("handoff_" + pid, None)}


@router.post("/api/projects/{pid}/bible/handoff")
async def make_handoff(pid: str, req: Request):
    proj = _project(pid)
    try:
        body = await req.json()
    except Exception:
        body = {}
    body = body if isinstance(body, dict) else {}
    note = _s(body.get("note"), 800)
    actual_ending = _s(body.get("actual_ending"), 900)
    use_llm = body.get("use_llm", True) is not False
    bible = _load(pid)
    eps = _episodes(pid)
    last = eps[-1] if eps else None
    if not eps and not (bible.get("people") or []):
        raise HTTPException(400, "项目还没有剧本或故事档案，无法生成交接单")
    continuity = ""
    if last:
        c = re.sub(r"[ \t]+\n", "\n", (last.get("content") or "").strip())
        continuity = c[-700:] if len(c) > 700 else c
    plan = _plan_brief(pid)
    try:
        assets = db.query("SELECT kind, name FROM assets WHERE project_id=? ORDER BY kind, name", (pid,)) or []
    except Exception:
        assets = []
    buckets = {}
    for a in assets:
        cat = _asset_kind_category(a.get("kind")) or "other"
        label = {"people": "角色素材", "locations": "场景素材", "props": "道具素材", "other": "其他素材"}[cat]
        nm = _s(a.get("name"), 40)
        if nm and nm not in buckets.setdefault(label, []):
            buckets[label].append(nm)
    refs = [(k, v) for k, v in buckets.items() if v]
    local_text = _local_handoff_text(proj, bible, eps, note, actual_ending, plan, refs, continuity)
    text = local_text
    engine = "local"
    if use_llm and _llm_pair()[0]:
        material = "\n\n".join([
            "【项目】" + (proj.get("name") or ""),
            "【总集数】%d 集" % len(eps),
            "【上卷结尾（第%s集《%s》）】\n%s" % (last["n"] if last else "?", last["title"] if last else "", actual_ending or continuity),
            "【故事档案】\n" + (_ledger_text(bible) or "（未登记）"),
            "【制作约定】\n" + json.dumps(plan, ensure_ascii=False),
            "【交接人补充】" + (note or "（无）"),
            "【参考底稿（可改写优化）】\n" + local_text,
        ])
        llm_text = await _llm_handoff(material)
        if llm_text:
            text = llm_text.rstrip() + "\n"
            if note and note not in text:
                text += "\n> 交接人补充说明：" + note + "\n"
            engine = "llm"
    handoff = {
        "format": "miseva-series-handoff", "version": 1,
        "source": {"title": proj.get("name") or "", "episode": last["n"] if last else 0, "episodeTitle": last["title"] if last else "",
                   "totalEpisodes": len(eps), "at": db.now()},
        "story": {"continuity": continuity, "actualEnding": actual_ending, "note": note, "ledger": _ledger_text(bible)[:6000]},
        "production": {"aspect": plan.get("aspect") or "", "visualBrief": plan.get("visualBrief") or "", "styleNote": plan.get("styleNote") or "",
                       "workType": plan.get("workType") or "", "output": plan.get("output") or {}},
        "references": [{"kind": k, "names": v} for k, v in refs],
        "text": text, "engine": engine,
    }
    db.set_setting("handoff_" + pid, handoff)
    return {"ok": True, "handoff": handoff, "text": text, "engine": engine}


@router.put("/api/projects/{pid}/bible/handoff")
async def save_handoff(pid: str, req: Request):
    _project(pid)
    old = db.get_setting("handoff_" + pid, None)
    if not isinstance(old, dict):
        raise HTTPException(404, "还没有生成续卷交接单")
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    if isinstance(b.get("text"), str):
        old["text"] = b["text"][:60000]
        old["edited"] = True
    if isinstance(b.get("note"), str):
        old.setdefault("story", {})["note"] = _s(b.get("note"), 800)
    db.set_setting("handoff_" + pid, old)
    return {"ok": True, "handoff": old}


# ---------------- 剧本版本差异对比 ----------------
def _history_rows(sid):
    try:
        db.execute("CREATE TABLE IF NOT EXISTS script_history(id TEXT PRIMARY KEY, script_id TEXT, project_id TEXT, title TEXT, content TEXT, created_at INTEGER)")
        return db.query("SELECT * FROM script_history WHERE script_id=? ORDER BY created_at DESC, rowid DESC", (sid,)) or []
    except Exception:
        return []


def _resolve_ver(script, sid, ref):
    ref = str(ref or "current").strip()
    if ref in ("", "current", "now"):
        return {"id": "current", "title": script.get("title") or "", "content": script.get("content") or "",
                "at": int(script.get("updated_at") or 0), "label": "当前正文"}
    row = db.one("SELECT * FROM script_history WHERE id=? AND script_id=?", (ref, sid))
    if not row:
        raise HTTPException(404, "找不到指定的历史版本")
    ts = int(row.get("created_at") or 0)
    return {"id": row["id"], "title": row.get("title") or "", "content": row.get("content") or "", "at": ts,
            "label": "历史版本 · " + (time.strftime("%Y-%m-%d %H:%M", time.localtime(ts)) if ts else "未知时间")}


def _diff_blocks(old, new, max_lines=1500):
    a = str(old or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    b = str(new or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    blocks = []
    added = removed = 0
    total = 0
    truncated = False
    ops = sm.get_opcodes()
    for idx, (tag, i1, i2, j1, j2) in enumerate(ops):
        if tag == "equal":
            n = i2 - i1
            if n <= 0:
                continue
            if not blocks or idx == len(ops) - 1:
                if n > 2:
                    lines = a[i1:i1 + 2]
                    omitted = n - 2
                else:
                    lines, omitted = a[i1:i2], 0
            elif n <= 6:
                lines, omitted = a[i1:i2], 0
            else:
                lines = None
                omitted = n - 4
            if lines is None:
                head = {"tag": "equal", "old_no": i1 + 1, "new_no": j1 + 1, "old_lines": a[i1:i1 + 2], "new_lines": [], "omitted": 0}
                tail = {"tag": "equal", "old_no": i2 - 1, "new_no": j2 - 1, "old_lines": a[i2 - 2:i2], "new_lines": [], "omitted": 0}
                blocks.extend([head, {"tag": "gap", "omitted": omitted}, tail])
                total += 5
            else:
                blocks.append({"tag": "equal", "old_no": i1 + 1, "new_no": j1 + 1, "old_lines": lines, "new_lines": [], "omitted": omitted})
                total += len(lines) + (1 if omitted else 0)
            if total > max_lines:
                truncated = True
                break
            continue
        if tag == "replace":
            ol, nl = a[i1:i2], b[j1:j2]
            removed += len(ol)
            added += len(nl)
            blocks.append({"tag": "replace", "old_no": i1 + 1, "new_no": j1 + 1, "old_lines": ol, "new_lines": nl, "omitted": 0})
            total += len(ol) + len(nl)
        elif tag == "delete":
            ol = a[i1:i2]
            removed += len(ol)
            blocks.append({"tag": "delete", "old_no": i1 + 1, "new_no": j1 + 1, "old_lines": ol, "new_lines": [], "omitted": 0})
            total += len(ol)
        elif tag == "insert":
            nl = b[j1:j2]
            added += len(nl)
            blocks.append({"tag": "insert", "old_no": i1 + 1, "new_no": j1 + 1, "old_lines": [], "new_lines": nl, "omitted": 0})
            total += len(nl)
        if total > max_lines:
            truncated = True
            break
    return blocks, added, removed, truncated, len(a), len(b)


@router.get("/api/scripts/{sid}/diff")
def script_diff(sid: str, from_: str = Query("", alias="from"), to: str = Query("current")):
    script = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not script:
        raise HTTPException(404, "剧本不存在")
    hist = _history_rows(sid)
    frm = (from_ or "").strip() or (hist[0]["id"] if hist else "")
    if not frm:
        raise HTTPException(400, "暂无历史版本：修改并保存剧本后会自动存档旧稿，再来对比")
    if not to or not str(to).strip():
        to = "current"
    v_from = _resolve_ver(script, sid, frm)
    v_to = _resolve_ver(script, sid, to)
    same = (v_from["content"] == v_to["content"])
    blocks, added, removed, truncated, old_n, new_n = ([], 0, 0, False, len(v_from["content"].split("\n")), len(v_to["content"].split("\n"))) if same else _diff_blocks(v_from["content"], v_to["content"])
    return {
        "ok": True, "same": same,
        "from": {k: v_from[k] for k in ("id", "label", "title", "at")} | {"chars": len(v_from["content"]), "lines": old_n},
        "to": {k: v_to[k] for k in ("id", "label", "title", "at")} | {"chars": len(v_to["content"]), "lines": new_n},
        "stat": {"added": added, "removed": removed}, "blocks": blocks, "truncated": truncated,
        "versions": [{"id": h["id"], "label": "历史版本 · " + (time.strftime("%Y-%m-%d %H:%M", time.localtime(int(h.get("created_at") or 0))) if h.get("created_at") else "未知"),
                      "title": h.get("title") or "", "at": int(h.get("created_at") or 0), "chars": len(h.get("content") or "")} for h in hist[:40]] + [
            {"id": "current", "label": "当前正文", "title": script.get("title") or "", "at": int(script.get("updated_at") or 0), "chars": len(script.get("content") or "")}],
    }
