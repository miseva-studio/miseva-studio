"""故事档案 → 提示词上下文注入（连续性台账）。

按固定预算把 bible_<pid> 拼成一块「故事档案」参考：全剧铁律 → 本集相关伏笔 → 上一集结尾 → 人物状态 → 人物关系 →
知情边界 → 物件与地点 → 已回收伏笔 → 其他未收伏笔 → 重要事件。只读，不改任何数据；没有档案时返回空串（与无此功能时一致）。
"""
import re

from . import db

DEFAULT_BUDGET = 1800
_KEYS = ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events")
_HEADER = "【故事档案 · 连续性台账（来自项目档案，写提示词时保持设定一致；与剧本冲突时以剧本为准）】"


def _bible(pid):
    b = db.get_setting("bible_" + str(pid or ""), None)
    return b if isinstance(b, dict) else {}


def _episodes(pid):
    try:
        from .routers.scripts import _order_scripts
        rows = db.query("SELECT id, title, content FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
        rows = _order_scripts(rows)
    except Exception:
        rows = []
    return [{"n": i + 1, "id": r.get("id") or "", "title": r.get("title") or ("第%d集" % (i + 1)), "content": r.get("content") or ""}
            for i, r in enumerate(rows)]


def _clip(s, n):
    s = str(s or "").strip()
    n = int(n)
    if n <= 0:
        return ""
    if len(s) <= n:
        return s
    return (s[:n - 1].rstrip() + "…") if n > 1 else s[:1]


def _thread_keys(title):
    t = str(title or "").strip()
    parts = [x.strip() for x in re.split(r"[的与和、，,。：:；;（）()《》\s—\-/]+", t) if len(x.strip()) >= 2]
    out = []
    for p in parts:
        if p not in out:
            out.append(p)
    return out or ([t] if len(t) >= 2 else [])


def _match_threads(open_threads, text):
    tl = str(text or "")
    hits = []
    for th in open_threads:
        keys = _thread_keys(th.get("title"))
        if any(k and k in tl for k in keys):
            title = str(th.get("title") or "")
            if title and title not in hits:
                hits.append(title)
    return hits


def format_for_prompt(pid, script_id="", shot=None, text="", budget=DEFAULT_BUDGET):
    """返回 (block_text, trace)。trace: {chars,budget,sections:[{key,title,lines}],targetThreads:[...],counts:{...}}。"""
    try:
        bd = max(120, int(budget or DEFAULT_BUDGET))
    except Exception:
        bd = DEFAULT_BUDGET
    trace = {"chars": 0, "budget": bd, "sections": [], "targetThreads": [], "counts": {}}
    if not pid:
        return "", trace
    b = _bible(pid)
    if not b:
        return "", trace
    shot = shot if isinstance(shot, dict) else {}

    def arr(k):
        v = b.get(k)
        return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []

    rules = [r for r in arr("worldRules") if str(r.get("text") or "").strip()]
    people = [p for p in arr("people") if str(p.get("name") or "").strip()]
    rels = [r for r in arr("relations") if str(r.get("a") or "").strip() and str(r.get("b") or "").strip()]
    locs = [x for x in arr("locations") if str(x.get("name") or "").strip()]
    props = [x for x in arr("props") if str(x.get("name") or "").strip()]
    threads = [t for t in arr("threads") if str(t.get("title") or "").strip()]
    knows = [k for k in arr("knows") if str(k.get("topic") or "").strip()]
    events = [e for e in arr("events") if str(e.get("text") or "").strip()]
    open_th = [t for t in threads if t.get("state") != "closed"]
    closed_th = [t for t in threads if t.get("state") == "closed"]
    if not any((rules, people, rels, locs, props, threads, knows, events)):
        return "", trace

    eps = _episodes(pid)
    cur_n = 0
    if script_id:
        cur_n = next((e["n"] for e in eps if e["id"] == script_id), 0)
    if not cur_n and shot.get("script_id"):
        cur_n = next((e["n"] for e in eps if e["id"] == shot.get("script_id")), 0)
    cur_ep = next((e for e in eps if e["n"] == cur_n), None)
    prev_ep = next((e for e in eps if e["n"] == cur_n - 1), None) if cur_n > 1 else None
    summaries = {}
    try:
        for r in db.query("SELECT script_id, summary FROM bible_episodes WHERE project_id=? AND ok=1", (pid,)) or []:
            if str(r.get("summary") or "").strip():
                summaries[str(r.get("script_id"))] = str(r.get("summary")).strip()
    except Exception:
        summaries = {}
    ctx_text = "\n".join(x for x in [
        str(shot.get("title") or ""), str(shot.get("scene") or ""), str(shot.get("description") or ""),
        str(shot.get("dialogue") or ""), str(text or ""),
        (cur_ep or {}).get("content") or "",
    ] if x)
    ctx_low = ctx_text[:12000].lower()

    def _hit(*names):
        for n in names:
            s = str(n or "").strip()
            if len(s) >= 2 and s.lower() in ctx_low:
                return True
        return False

    def _alias_hit(obj):
        if _hit(obj.get("name")):
            return True
        for a in re.split(r"[,，、/;；\s]+", str(obj.get("aliases") or "")):
            if len(a.strip()) >= 2 and a.strip().lower() in ctx_low:
                return True
        return False

    def _ep_ok(x):
        # 只引用当前集及之前的内容（几百集全量抽取后，回写前集也不会泄漏后续剧情）
        if cur_n <= 0:
            return True
        try:
            ep = int(x.get("episode") or 0)
        except Exception:
            ep = 0
        return (ep <= 0) or (ep <= cur_n)

    events = [e for e in events if _ep_ok(e)]
    knows = [k for k in knows if _ep_ok(k)]
    threads = [t for t in threads if _ep_ok(t)]
    open_th = [t for t in threads if t.get("state") != "closed"]
    closed_th = [t for t in threads if t.get("state") == "closed"]
    targets = _match_threads(open_th, ctx_text[:5000])

    sections = []

    def sec(key, title, lines):
        lines = [str(x).strip() for x in (lines or []) if str(x or "").strip()]
        if lines:
            sections.append({"key": key, "title": title, "lines": lines})

    if rules:
        sec("rules", "全剧铁律（不可违背）", ["• " + _clip(r.get("text"), 180) for r in rules[:20]])
    if targets:
        lines = []
        for t in open_th:
            if str(t.get("title")) in targets:
                ep = int(t.get("episode") or 0)
                lines.append("• %s%s%s" % (t["title"], ("（第%d集埋设）" % ep) if ep else "",
                                            ("：" + _clip(t.get("note"), 90)) if t.get("note") else ""))
        sec("threads", "本集建议推动或回收的伏笔", lines)
    recap = []
    if cur_n > 0:
        for e in eps:
            if e["n"] >= cur_n or cur_n - e["n"] > 3:
                continue
            sm = summaries.get(str(e.get("id") or "")) or ""
            if sm:
                recap.append("• 第%d集：%s" % (e["n"], _clip(sm, 140)))
    if recap:
        sec("recap", "前情提要（最近几集摘要）", recap)
    if prev_ep and str(prev_ep.get("content") or "").strip():
        c = re.sub(r"\s+", " ", str(prev_ep.get("content") or "").strip())
        sec("prev", "上一集结尾（第%d集《%s》，只作衔接参考）" % (prev_ep["n"], prev_ep["title"]), ["…" + c[-240:]])
    if people:
        lines = []
        people_ranked = sorted(people, key=lambda p: (0 if _alias_hit(p) else 1,
                                                      0 if any(w in str(p.get("role") or "") for w in ("主角", "反派", "男主", "女主", "主要")) else 1))
        for p in people_ranked[:30]:
            bits = []
            if str(p.get("role") or "").strip():
                bits.append(str(p.get("role")).strip())
            if str(p.get("identity") or "").strip():
                bits.append(_clip(p.get("identity"), 60))
            if str(p.get("state") or "").strip():
                bits.append("状态：" + _clip(p.get("state"), 80))
            if str(p.get("aliases") or "").strip():
                bits.append("别名：" + _clip(p.get("aliases"), 40))
            lines.append("• %s%s%s" % (p["name"], ("｜" + "；".join(bits)) if bits else "", ("｜" + _clip(p.get("note"), 70)) if p.get("note") else ""))
        sec("people", "人物状态（截至第%s集）" % (cur_n or (eps[-1]["n"] if eps else "?")), lines)
    if rels:
        rels_ranked = sorted(rels, key=lambda r: 0 if (_hit(r.get("a")) or _hit(r.get("b"))) else 1)
        sec("relations", "人物关系", ["• %s ↔ %s：%s%s" % (r.get("a"), r.get("b"), str(r.get("type") or "关系")[:30],
                                                       ("（" + _clip(r.get("note"), 60) + "）") if r.get("note") else "") for r in rels_ranked[:30]])
    if knows:
        lines = []
        knows_ranked = sorted(knows, key=lambda k: (0 if (_hit(k.get("topic")) or _hit(k.get("who"))) else 1, -int(k.get("episode") or 0)))
        for k in knows_ranked[:30]:
            is_aud = str(k.get("kind") or "") == "audience"
            who = "观众" if is_aud else str(k.get("who") or "未标明")
            ep = int(k.get("episode") or 0)
            lines.append("• %s%s%s%s" % (who, "知道：" if is_aud else "已知：", _clip(k.get("topic"), 100), ("（第%d集）" % ep) if ep else ""))
        sec("knows", "知情边界（角色所知 / 观众所知）", lines)
    if props or locs:
        lines = []
        props_r = sorted(props, key=lambda x: 0 if _hit(x.get("name")) else 1)
        locs_r = sorted(locs, key=lambda x: 0 if _hit(x.get("name")) else 1)
        if props_r:
            lines.append("• 关键道具：" + "；".join((str(x["name"]) + (("（" + _clip(x.get("note"), 40) + "）") if x.get("note") else "")) for x in props_r[:24]))
        if locs_r:
            lines.append("• 地点：" + "；".join((str(x["name"]) + (("（" + _clip(x.get("note"), 40) + "）") if x.get("note") else "")) for x in locs_r[:24]))
        sec("props", "物件与地点", lines)
    if closed_th:
        closed_r = sorted(closed_th, key=lambda t: 0 if _hit(t.get("title")) else 1)
        sec("closed", "已回收伏笔（请勿重复埋设）", ["• %s%s" % (t["title"], ("（第%d集）" % int(t.get("episode") or 0)) if t.get("episode") else "") for t in closed_r[:20]])
    other_open = [t for t in open_th if str(t.get("title")) not in targets]
    if other_open:
        other_open_r = sorted(other_open, key=lambda t: (0 if _hit(t.get("title")) else 1, -int(t.get("episode") or 0)))
        sec("open", "其他未回收伏笔", ["• %s%s" % (t["title"], ("（第%d集埋设）" % int(t.get("episode") or 0)) if t.get("episode") else "") for t in other_open_r[:20]])
    if events:
        lines = []
        events_r = sorted(events, key=lambda e: (0 if _hit(e.get("text")) else 1, -int(e.get("episode") or 0)))
        for e in events_r[:16]:
            ep = int(e.get("episode") or 0)
            lines.append("• %s%s%s" % (("第%d集 " % ep) if ep else "", _clip(e.get("text"), 100), "（关键）" if e.get("major") else ""))
        sec("events", "已确认的重要事件", lines)

    if not sections:
        trace["counts"] = {"people": len(people), "relations": len(rels), "rules": len(rules), "threadsOpen": len(open_th),
                           "threadsClosed": len(closed_th), "knows": len(knows), "events": len(events)}
        return "", trace

    remaining = bd - len(_HEADER) - 1
    parts = []
    used = []
    for s in sections:
        title = "▍" + s["title"]
        if remaining <= len(title) + 4:
            continue
        left = remaining - len(title) - 1
        rows = []
        for ln in s["lines"]:
            if left <= 6:
                break
            line = _clip(ln, left)
            if not line:
                break
            rows.append(line)
            left -= len(line) + 1
        if not rows:
            continue
        chunk = title + "\n" + "\n".join(rows)
        parts.append(chunk)
        used.append({"key": s["key"], "title": s["title"], "lines": len(rows)})
        remaining -= len(chunk) + 1
    if not parts:
        return "", trace
    text_out = _HEADER + "\n" + "\n".join(parts)
    trace.update({
        "chars": len(text_out), "sections": used, "targetThreads": targets,
        "counts": {"people": len(people), "relations": len(rels), "rules": len(rules), "threadsOpen": len(open_th),
                   "threadsClosed": len(closed_th), "knows": len(knows), "events": len(events)},
    })
    return text_out, trace
