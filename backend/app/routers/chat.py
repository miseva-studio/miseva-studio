"""对话路由：会话列表 / 消息 / SSE 对话。"""
import json
import re
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from .. import db, llm, skill_engine
from ..common import _CANCELLED, _is_cancelled, _llm_done, _llm_fail, _llm_task, sse

router = APIRouter()


def _enc_conv_cursor(c):
    return "%d:%d:%s" % (int(c.get("pinned") or 0), int(c.get("last_active") or c.get("last_at") or 0), c.get("id") or "")


@router.get("/api/projects/{pid}/conversations")
def list_convs(pid: str, kb_id: str | None = None, limit: int | None = None, cursor: str | None = None):
    kb = (kb_id or "").strip()
    # 短剧工作室「剧本医生」会话（origin='studio'）不进入 AI 对话列表
    kb_where = " AND COALESCE(c.origin,'')<>'studio'" if not kb else ""
    base = "SELECT c.*, COALESCE(c.last_at, c.created_at*1000) AS last_active FROM conversations c WHERE COALESCE(c.kb_id,'')=?" + kb_where
    order = " ORDER BY COALESCE(pinned,0) DESC, last_active DESC, id DESC"
    args = [kb]
    if limit is None:
        # 兼容旧调用：不分页返回全部
        return db.query(base + order, tuple(args)) or []
    try:
        lim = max(1, min(int(limit or 30), 200))
    except Exception:
        lim = 30
    total_sql = "SELECT COUNT(*) AS c FROM conversations WHERE COALESCE(kb_id,'')=?" + (" AND COALESCE(origin,'')<>'studio'" if not kb else "")
    total = (db.one(total_sql, (kb,)) or {}).get("c") or 0
    cur_where = ""
    cur_args = []
    if cursor:
        try:
            cp, cl, ci = cursor.split(":", 2)
            cur_args = [int(cp), int(cp), int(cl), int(cl), ci]
            cur_where = " WHERE (COALESCE(pinned,0) < ? OR (COALESCE(pinned,0) = ? AND (last_active < ? OR (last_active = ? AND id < ?))))"
        except Exception:
            cur_args = []
            cur_where = ""
    rows = db.query("SELECT * FROM (" + base + ") t" + cur_where + order + " LIMIT ?", tuple(args + cur_args + [lim + 1])) or []
    has_more = len(rows) > lim
    items = rows[:lim]
    next_cursor = _enc_conv_cursor(items[-1]) if (has_more and items) else None
    return {"items": items, "has_more": has_more, "next_cursor": next_cursor, "total": total}


@router.patch("/api/conversations/{cid}")
async def update_conv(cid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM conversations WHERE id=?", (cid,))
    if not old:
        raise HTTPException(404, "会话不存在")
    if "title" in b:
        t = (b.get("title") or "").strip()[:80]
        if t:
            db.execute("UPDATE conversations SET title=? WHERE id=?", (t, cid))
    if "pinned" in b:
        db.execute("UPDATE conversations SET pinned=? WHERE id=?", (1 if int(b.get("pinned") or 0) else 0, cid))
    return db.one("SELECT * FROM conversations WHERE id=?", (cid,))


@router.post("/api/projects/{pid}/conversations")
async def create_conv(pid: str, req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    cid = db.uid()
    kb_id = (b.get("kb_id") or "").strip()
    db.execute("INSERT INTO conversations(id,project_id,title,created_at,kb_id,last_at) VALUES(?,?,?,?,?,?)",
               (cid, pid, b.get("title") or "新对话", db.now(), kb_id, int(time.time() * 1000)))
    return {"id": cid, "kb_id": kb_id}


@router.delete("/api/conversations/{cid}")
def delete_conv(cid: str):
    db.execute("DELETE FROM messages WHERE conversation_id=?", (cid,))
    db.execute("DELETE FROM conversations WHERE id=?", (cid,))
    return {"ok": True}


@router.delete("/api/messages/{mid}")
def delete_msg(mid: str):
    row = db.one("SELECT conversation_id FROM messages WHERE id=?", (mid,))
    db.execute("DELETE FROM messages WHERE id=?", (mid,))
    if row and row.get("conversation_id"):
        cid = row.get("conversation_id")
        mx = (db.one("SELECT MAX(created_at) AS mx FROM messages WHERE conversation_id=?", (cid,)) or {}).get("mx")
        if not mx:
            cv = db.one("SELECT created_at FROM conversations WHERE id=?", (cid,)) or {}
            mx = (cv.get("created_at") or 0) * 1000
        db.execute("UPDATE conversations SET last_at=? WHERE id=?", (int(mx or 0), cid))
    return {"ok": True}


@router.post("/api/chat/suggest")
async def chat_suggest(req: Request):
    """根据当前对话上下文，生成 3 条后续推荐指令（缓存在助手消息 meta.suggestions）。"""
    b = await req.json()
    cid = b.get("conversation_id")
    if not cid:
        return {"suggestions": []}
    rows = db.query("SELECT rowid AS rid, id, role, content, meta FROM messages WHERE conversation_id=? AND role IN ('user','assistant') ORDER BY created_at DESC, rowid DESC LIMIT 6", (cid,)) or []
    if not rows:
        return {"suggestions": []}
    target = None
    mid = b.get("message_id")
    if mid:
        target = next((r for r in rows if r.get("id") == mid), None)
    if not target:
        target = next((r for r in rows if r.get("role") == "assistant"), None)
    if not target:
        return {"suggestions": []}
    meta = db.jload(target.get("meta"), {}) or {}
    cached = meta.get("suggestions") if isinstance(meta, dict) else None
    if isinstance(cached, list) and cached and not b.get("force"):
        return {"message_id": target.get("id"), "suggestions": cached[:3]}
    provider, model = _agent_llm()
    _ov_pid, _ov_model = (b.get("provider_id") or ""), (b.get("model") or "")
    if _ov_pid and _ov_model:
        try:
            _p2, _m2 = llm.resolve_agent_llm(_ov_pid, _ov_model)
            if _p2 and _m2:
                provider, model = _p2, _m2
        except Exception:
            pass
    if not provider or not model:
        return {"message_id": target.get("id"), "suggestions": []}
    # 取目标助手消息之前的最近对话（按时间正序）
    hist = [r for r in reversed(rows) if r.get("rid", 0) <= target.get("rid", 0)][-3:]
    ctx = "\n".join(("用户：" if r.get("role") == "user" else "助手：") + (r.get("content") or "")[:700] for r in hist)
    prompt = (
        "根据以下对话，给出用户接下来最可能发出的 3 条后续指令（会被用户一键发送）。"
        "要求：每条不超过 16 个汉字，贴合当前话题与助手回答，动词开头；"
        "只输出 3 行纯文本，每行一条，不要编号、不要引号、不要解释。\n\n" + ctx
    )
    suggestions = []
    try:
        out = await llm.chat_once(provider, model, [
            {"role": "system", "content": "你是影视创作助手，只负责输出简短的后续问题建议。"},
            {"role": "user", "content": prompt},
        ], temperature=0.5, max_tokens=160)
        text = (out or "").strip()
        try:
            if text.startswith("["):
                arr = json.loads(text)
                if isinstance(arr, list):
                    suggestions = [str(x).strip() for x in arr if str(x).strip()]
        except Exception:
            suggestions = []
        if not suggestions:
            for ln in text.split("\n"):
                t = ln.strip()
                t = re.sub(r"^[\-*•\d]+[.、)\]\s]*", "", t).strip().strip('"“”\'「」')
                if t:
                    suggestions.append(t)
        suggestions = [s[:30] for s in suggestions if s][:3]
    except Exception:
        suggestions = []
    if suggestions:
        try:
            meta = meta if isinstance(meta, dict) else {}
            meta["suggestions"] = suggestions
            db.execute("UPDATE messages SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), target.get("id")))
        except Exception:
            pass
    return {"message_id": target.get("id"), "suggestions": suggestions}


@router.post("/api/chat/task")
async def save_task_msg(req: Request):
    """在对话里保存一条生成任务卡片消息（role=task，不计入 LLM 历史）。"""
    b = await req.json()
    pid = b.get("project_id")
    cid = b.get("conversation_id")
    prompt = (b.get("prompt") or "").strip()
    kb_id = (b.get("kb_id") or "").strip()
    _ts = int(time.time() * 1000)
    if not cid:
        cid = db.uid()
        title = (prompt or b.get("kind") or "生成")[:20]
        db.execute("INSERT INTO conversations(id,project_id,title,created_at,kb_id,last_at) VALUES(?,?,?,?,?,?)",
                   (cid, pid, title, db.now(), kb_id, _ts))
    elif kb_id:
        _cv = db.one("SELECT kb_id FROM conversations WHERE id=?", (cid,)) or {}
        if not (_cv.get("kb_id") or "").strip():
            db.execute("UPDATE conversations SET kb_id=? WHERE id=?", (kb_id, cid))
    meta = {"task_id": b.get("task_id") or "", "kind": b.get("kind") or "image"}
    for k in ("aspect", "seconds", "mp", "model", "mode"):
        if b.get(k) is not None:
            meta[k] = b.get(k)
    mid = db.uid()
    db.execute("INSERT INTO messages(id,conversation_id,role,content,meta,created_at) VALUES(?,?,?,?,?,?)",
               (mid, cid, "task", prompt, json.dumps(meta, ensure_ascii=False), _ts))
    db.execute("UPDATE conversations SET last_at=? WHERE id=?", (_ts, cid))
    return {"conversation_id": cid, "id": mid}


@router.get("/api/conversations/{cid}/messages")
def list_msgs(cid: str, limit: int | None = None, before: int | None = None):
    if limit is not None:
        try:
            lim = max(1, min(int(limit or 50), 200))
        except Exception:
            lim = 50
        if before:
            rows = db.query("SELECT rowid AS _rid, * FROM messages WHERE conversation_id=? AND rowid < ? ORDER BY created_at DESC, rowid DESC LIMIT ?", (cid, int(before), lim + 1)) or []
        else:
            rows = db.query("SELECT rowid AS _rid, * FROM messages WHERE conversation_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?", (cid, lim + 1)) or []
        has_more = len(rows) > lim
        rows = rows[:lim]
        rows.reverse()
        for r in rows:
            r["meta"] = db.jload(r.get("meta"), {})
        return {"items": rows, "has_more": has_more}
    rows = db.query("SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at, rowid", (cid,)) or []
    for r in rows:
        r["meta"] = db.jload(r.get("meta"), {})
    return rows


def _agent_llm():
    pp = (db.get_setting("purposes", {}) or {}).get("agent") or {}
    if not pp.get("provider_id"):
        return None, None
    return llm.resolve_agent_llm(pp.get("provider_id"), pp.get("model"))


def _agent_missing_msg():
    pp = (db.get_setting("purposes", {}) or {}).get("agent") or {}
    pid = pp.get("provider_id") or ""
    if pid:
        p = llm.get_provider(pid)
        if p and llm.is_local_url(p.get("base_url")):
            return "AGENT 模式只能使用 API 模型，不能使用本机模型或内网地址：请到「接口配置 → AGENT 模式通用接口」改选公网 API 服务商。"
    return "还没有设置 AGENT 模式通用接口：请到「接口配置 → AGENT 模式通用接口」选择并保存 API 服务商，所有 Agent / 助手统一且只能调用 API 模型。"


_STOP_TERMS = {"一个", "一下", "帮我", "我想", "怎么", "这个", "那个", "什么", "可以", "请帮", "给我", "如何", "是否", "进行", "需要", "不要", "你能", "能否"}


def _query_terms(q):
    q = (q or "").lower()
    terms = set(re.findall(r"[a-z0-9_\-]{2,}", q))
    for seg in re.findall(r"[\u4e00-\u9fff]+", q):
        if len(seg) <= 2:
            terms.add(seg)
        else:
            for i in range(len(seg) - 1):
                terms.add(seg[i:i + 2])
    return [t for t in terms if t not in _STOP_TERMS][:40]


def _expert_prompt(eid, query=""):
    """专家模式：专家说明 + 技能目录 + 与当前问题最相关的技能全文（SKILL.md）。"""
    if not eid:
        return ""
    try:
        e = db.one("SELECT * FROM experts WHERE id=?", (eid,))
        if not e:
            return ""
        rows = db.query("SELECT * FROM skills WHERE expert_id=? ORDER BY created_at, rowid", (eid,)) or []
        lines = [f"【专家模式】你现在以专家「{e.get('name') or '专家'}」的身份与用户对话，保持该专家的视角、语气与专业方法。"]
        if (e.get("descr") or "").strip():
            lines.append("专家说明：" + (e.get("descr") or "").strip())
        if not rows:
            lines.append("该专家目前没有挂载技能，请按专家说明与自身专业能力回答。")
            return "\n".join(lines)
        cat = []
        for s in rows:
            title = s.get("name_cn") or s.get("name_en") or s.get("slug")
            d = " ".join((s.get("descr") or "").split())[:120]
            piece = f"- {s.get('slug')}"
            if title and title != s.get("slug"):
                piece += f"（{title}）"
            if d:
                piece += f"：{d}"
            cat.append(piece)
        lines.append("该专家携带以下技能（SKILL）：\n" + "\n".join(cat))
        terms = _query_terms(query)

        def score(s):
            hay = " ".join([s.get("slug") or "", s.get("name_cn") or "", s.get("name_en") or "", s.get("descr") or "", s.get("brief_cn") or ""]).lower()
            return sum(1 for t in terms if t in hay)

        ranked = sorted(rows, key=score, reverse=True)
        picked = [s for s in ranked if score(s) > 0][:3]
        if not picked:
            picked = ranked[:1]
        lines.append("请严格参照下列相关技能的说明、流程与输出规范完成任务（技能说明优先于通用习惯）：")
        budget = 26000
        injected = 0
        for s in picked:
            md = (s.get("skill_md") or "").strip()
            if not md:
                continue
            ttl = s.get("name_cn") or s.get("name_en") or s.get("slug")
            chunk = f"\n===== 技能 {s.get('slug')}（{ttl}）=====\n{md}\n"
            if len(chunk) > 12000:
                chunk = chunk[:12000] + "\n…（技能说明过长，已截断）\n"
            if len(chunk) > budget:
                break
            lines.append(chunk)
            budget -= len(chunk)
            injected += 1
        if not injected:
            lines.append("（相关技能说明较长，请根据技能目录按需使用。）")
        return "\n".join(lines)
    except Exception:
        return ""


_CN_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


def _norm_cn_ep(txt):
    """把「第一集 / 第十二集 / 第三章」等中文集数统一成「第1集 / 第12集 / 第3章」，便于匹配。"""
    def conv(m):
        s, unit = m.group(1), m.group(2)
        if s.isdigit():
            return f"第{s}{unit}"
        if not s or any(ch not in "零〇一二两三四五六七八九十" for ch in s):
            return m.group(0)
        if "十" in s:
            a, b = s.split("十", 1)
            tens = _CN_DIGIT.get(a, 1) if a else 1
            ones = _CN_DIGIT.get(b, 0) if b else 0
            n = tens * 10 + ones
        else:
            n = 0
            for ch in s:
                n = n * 10 + _CN_DIGIT.get(ch, 0)
        return f"第{n}{unit}"

    return re.sub(r"第([零〇一二两三四五六七八九十\d]{1,4})([集话回章])", conv, txt or "")


def _extract_eps(txt):
    """从提问中提取集/章数：支持「第一集/第1集/第三章」「第1、2集」「第1-3集」「ep1/E01」。"""
    t = _norm_cn_ep(txt or "")
    eps = []
    for m in re.finditer(r"第?\s*(\d{1,3}(?:\s*[、,，和及~～\-—至到]\s*第?\s*\d{1,3})*)\s*[集话回章]", t):
        span = m.group(1)
        rm = re.search(r"(\d{1,3})\s*[~～\-—至到]\s*(\d{1,3})", span)
        if rm:
            a, b = int(rm.group(1)), int(rm.group(2))
            if 0 < a <= b <= a + 10:
                eps.extend(range(a, b + 1))
            else:
                eps.extend([a, b])
        else:
            eps.extend(int(x) for x in re.findall(r"\d{1,3}", span))
    for m in re.finditer(r"(?i)\bep?\s*\.?\s*(\d{1,3})\b", txt or ""):
        eps.append(int(m.group(1)))
    out = []
    for e in eps:
        if e > 0 and e not in out:
            out.append(e)
    return out


_CN_EP_DIGITS = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


def _ep_str_to_int(s):
    s = (s or "").strip()
    if s.isdigit():
        return int(s)
    n, cur = 0, 0
    for ch in s:
        if ch == "十":
            n += (cur or 1) * 10
            cur = 0
        elif ch == "百":
            n += (cur or 1) * 100
            cur = 0
        elif ch in _CN_EP_DIGITS:
            cur = _CN_EP_DIGITS[ch]
    return n + cur


def _doc_covers_eps(name, epset):
    """文档名（含卷文档「第1-50集」范围）是否覆盖所问集数。"""
    nm = name or ""
    found = set()
    m = re.search(r"第\s*(\d{1,3})\s*[-~—至到]\s*(\d{1,3})\s*[集话回章]", nm)
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        if 0 < a <= b <= a + 500:
            found |= set(range(a, b + 1))
    for x in _extract_eps(nm):
        found.add(x)
    return bool(found & epset)


def _episode_sections(content):
    """解析卷文档里的「## 第N集」段落，返回 {集号: 段落文本}。"""
    sections, cur, buf = {}, None, []
    for ln in (content or "").replace("\r", "").split("\n"):
        m = re.match(r"^##\s*第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]", ln.strip())
        if m:
            if cur is not None:
                sections[cur] = "\n".join(buf).strip()
            cur = _ep_str_to_int(m.group(1))
            buf = [ln]
        elif cur is not None:
            buf.append(ln)
    if cur is not None:
        sections[cur] = "\n".join(buf).strip()
    return sections


def _kb_prompt(kid, query=""):
    """项目库模式：先给出文档目录；命中指定集数时整篇注入剧本/分镜，否则按关键词分块检索。"""
    if not kid:
        return ""
    try:
        kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
        if not kb:
            return ""
        rows = db.query("SELECT id, name, content, kind, folder_id FROM kb_docs WHERE kb_id=? ORDER BY created_at", (kid,)) or []
        docs = [d for d in rows if (d.get("content") or "").strip()]
        kb_name = kb.get("name") or "项目库"
        if not docs:
            return (f"【项目库】用户选择了项目库「{kb_name}」，目前其中还没有文档。"
                    f"项目库名称「{kb_name}」就是用户给这个项目/题材起的名字，必须作为创作依据：\n"
                    f"1. 如果用户让你设计/创作（写剧本、分镜、大纲、人物等）：先紧扣项目库名「{kb_name}」理解题材方向，"
                    f"在回复开头明确引用这个名字，并先给出基于名字的初步理解与设想，然后询问用户「是否按《{kb_name}》这个方向来写」"
                    "（或确认题材/类型/主角等关键点），得到确认后再展开完整内容；不要写成与这个名字无关的故事；\n"
                    "2. 如果用户是要查询或引用项目库里的资料：如实说明该项目库目前为空（可上传文档或从项目同步）；\n"
                    "3. 无论哪种情况，都不要拿此前对话历史里其他项目库的内容当作本项目库资料，也不要未经说明沿用旧设定。")

        folders = {}
        for f in (db.query("SELECT id, name FROM kb_folders WHERE kb_id=?", (kid,)) or []):
            folders[f.get("id")] = f.get("name") or ""
        q = query or ""
        qn = _norm_cn_ep(q)
        terms = _query_terms(qn + " " + q)
        eps = _extract_eps(q)
        labels = {}
        for d in docs:
            d["_name"] = _norm_cn_ep(d.get("name") or "文档")
            labels[d.get("id")] = d["_name"]

        # 文档目录（按文件夹分组，让模型知道项目库里到底有哪些文档）
        groups = {}
        for d in docs:
            fo = folders.get(d.get("folder_id") or "", "") or "其他"
            groups.setdefault(fo, []).append(d["_name"])
        dir_lines = [f"【项目库文档目录】「{kb_name}」共 {len(docs)} 篇："]
        for fo, names in groups.items():
            shown = "、".join(names[:80])
            if len(names) > 80:
                shown += f" 等 {len(names)} 篇"
            dir_lines.append(f"- {fo}（{len(names)}）：{shown}")
        directory = "\n".join(dir_lines)

        # 1) 命中指定集数：单集文档整篇注入；卷文档只抽对应集段落（剧本优先于分镜/其他）
        targeted, rest = [], []
        if eps:
            epset = set(eps)
            for d in docs:
                (targeted if _doc_covers_eps(d["_name"], epset) else rest).append(d)
        else:
            rest = docs

        def kind_rank(d):
            k = (d.get("kind") or "").lower()
            return 0 if k == "script" else (1 if k == "storyboard" else 2)

        targeted.sort(key=kind_rank)
        parts, budget = [], 16000
        for d in targeted:
            body = d.get("content") or ""
            secs = _episode_sections(body) if eps else None
            if secs:
                _unit = "章" if "章" in (d["_name"] or "") else "集"
                for e in eps:
                    sec = secs.get(e)
                    if not sec:
                        continue
                    piece = f"[来源：{d['_name']} · 第{e}{_unit}]\n{sec}"
                    if len(piece) > 8000:
                        piece = piece[:8000] + "\n…（文档过长，已截断）"
                    if len(piece) > budget:
                        continue
                    parts.append(piece)
                    budget -= len(piece)
                continue
            piece = f"[来源：{d['_name']}]\n{body}"
            if len(piece) > 8000:
                piece = piece[:8000] + "\n…（文档过长，已截断）"
            if len(piece) > budget:
                continue
            parts.append(piece)
            budget -= len(piece)

        # 2) 未命中集数时：按关键词分块检索（文档名、标题、正文都参与打分）
        if not targeted:
            chunks = []
            scanned = 0
            for d in rest:
                text = d.get("content") or ""
                if scanned > 800000:
                    break
                scanned += len(text)
                name = d["_name"]
                cur, cur_len, head = [], 0, ""
                for ln in text.splitlines():
                    s = ln.strip()
                    if not s:
                        continue
                    if s.startswith("#"):
                        head = s.lstrip("#").strip()[:60] or head
                    cur.append(ln)
                    cur_len += len(ln)
                    if cur_len >= 500:
                        chunks.append((name, head, "\n".join(cur)))
                        cur, cur_len = [], 0
                if cur:
                    chunks.append((name, head, "\n".join(cur)))

            def score(c):
                name, head, body = c
                hay = (head + " " + body).lower()
                sc = sum((2 if len(t) > 1 else 1) for t in terms if t in hay)
                sc += sum(8 for t in terms if len(t) > 1 and t in name.lower())
                return sc

            ranked = sorted([(score(c), c) for c in chunks], key=lambda x: x[0], reverse=True)
            picked = [c for sc, c in ranked if sc > 0][:8]
            if not picked:
                picked = [c for _, c in ranked[:2]]
            budget = 8000
            for (name, head, body) in picked:
                piece = f"[来源：{name}{(' · ' + head) if head else ''}]\n{body}"
                if len(piece) > 1500:
                    piece = piece[:1500] + "…"
                if len(piece) > budget:
                    break
                parts.append(piece)
                budget -= len(piece)

        head_txt = (
            f"【项目库】用户选择了项目库「{kb_name}」。下面先给出该项目库的文档目录（按文件夹分组），"
            "再给出检索到的相关文档/片段。"
            f"项目库名称「{kb_name}」代表用户的项目/题材方向：如果用户让你设计/创作（剧本、分镜、人物等），"
            "主题、命名与设定要与项目库名称及库内文档保持一致，不要偏题成无关故事。"
            "若目录或注入文档中已包含用户需要的内容（例如用户指定了某一集，且该集的剧本/分镜已在下方给出），"
            "请直接依据这些原文完成任务，不要再向用户索要原文；只有确实不包含时才说明缺失，不要编造。"
            "引用时请注明来源文档名。"
        )
        out = head_txt + "\n\n" + directory
        if parts:
            out += "\n\n===== 项目库检索内容 =====\n\n" + "\n\n".join(parts)
        return out
    except Exception:
        return ""


def _slice_history_by_kb(raw_hist, kb_id):
    """只保留最近一次项目库切换之后的对话，切换前的会话数据完全不进入模型上下文。
    依据每条 user 消息 meta 里记录的 kb_id 识别边界；旧消息没有记录时按「不同库」处理。
    返回 (截断后的消息列表, 是否发生了切换截断)。"""
    rows = list(raw_hist or [])
    last_u = -1
    for i in range(len(rows) - 1, -1, -1):
        if rows[i].get("role") == "user":
            last_u = i
            break
    if last_u < 0:
        return rows, False
    meta = db.jload(rows[last_u].get("meta"), {}) or {}
    cur_in_meta = (meta.get("kb_id") if isinstance(meta, dict) else "") or ""
    turn_kb = cur_in_meta or (kb_id or "")
    start = last_u
    for i in range(last_u - 1, -1, -1):
        if rows[i].get("role") != "user":
            continue
        mm = db.jload(rows[i].get("meta"), {}) or {}
        mk = (mm.get("kb_id") if isinstance(mm, dict) else "") or ""
        if mk != turn_kb:
            break
        start = i
    return rows[start:], bool(start == last_u and last_u > 0)


def _kb_switch_note(switched, kb_id):
    """项目库切换后告知模型：切换前的历史已剔除，只依据当前消息与当前项目库回答。"""
    if not switched:
        return ""
    name = ""
    if kb_id:
        kb = db.one("SELECT name FROM kb_bases WHERE id=?", (kb_id,)) or {}
        name = kb.get("name") or "项目库"
    cur = f"「{name}」" if name else "（当前未选择项目库）"
    return (
        f"【项目库切换】用户在本次提问前切换了项目库，当前为{cur}。"
        "切换之前的对话记录已全部剔除，不会提供给你；请只依据本次用户消息和当前项目库回答，"
        "不要引用、猜测或延续切换前的任何设定与内容；若用户要求参考之前的内容，请让用户重新粘贴。"
    )


_OPTIONS_GUIDE = (
    "【可点击选项规范】当用户意图不明确（例如题材、方向、人物、结局等有多种可能），或你有多个可行建议/方案时，"
    "不要替用户直接拍板，也不要在正文里用文字追问让用户打字；请在回复末尾附带一个选项块供用户点选，格式严格如下：\n"
    "<!--options-->\n1. 选项一（完整、可独立理解的描述）\n2. 选项二（完整、可独立理解的描述）\n<!--/options-->\n"
    "要求：2-4 个选项，每行一个、用「1. 」开头；每个选项要写成用户点击后可直接作为下一条指令发送的完整句子"
    "（例如「按《长安夜行》方向写：唐代长安，落魄捕快……，先出简要剧本」）；"
    "正文里不要重复罗列同一批选项；不需要选择时不要输出选项块。用户点击某个选项后，按该选项继续完整完成。"
)


def _project_brief(pid):
    """当前项目概况（剧本列表、分镜/素材统计），让对话在未挂载项目库时也了解项目。"""
    if not pid:
        return ""
    try:
        p = db.one("SELECT id, name FROM projects WHERE id=?", (pid,)) or {}
        if not p:
            return ""
        scripts = db.query("SELECT id, title, length(content) AS n FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
        shots_n = (db.one("SELECT COUNT(*) AS n FROM shots WHERE project_id=?", (pid,)) or {}).get("n") or 0
        assets_n = (db.one("SELECT COUNT(*) AS n FROM assets WHERE project_id=?", (pid,)) or {}).get("n") or 0
        kb = db.one("SELECT id, name FROM kb_bases WHERE project_id=?", (pid,)) or {}
        lines = [f"【当前项目】「{p.get('name') or '未命名项目'}」"]
        if scripts:
            titles = [f"{s.get('title') or '未命名'}({s.get('n') or 0}字)" for s in scripts[:30]]
            lines.append(f"项目剧本（{len(scripts)} 篇）：" + "、".join(titles) + ("…" if len(scripts) > 30 else ""))
        else:
            lines.append("项目剧本：暂无")
        lines.append(f"分镜镜头：{shots_n} 个；素材：{assets_n} 个")
        if kb.get("id"):
            lines.append(f"项目联动项目库：「{kb.get('name') or ''}」——如需引用项目剧本/分镜原文，请提示用户挂载该项目库（或直接询问用户要写的内容）。")
        return "\n".join(lines)
    except Exception:
        return ""


_STUDIO_GUIDE = (
    "【短剧工作室 · 剧本医生】\n"
    "1. 你可以自由参考【项目全部剧本】【项目分镜概况】【项目素材】中整个项目的内容（包括其他集的剧情、人物、伏笔、设定与分镜），不要只局限于当前选中集，这样才能把握整体剧情走向、知道这是一部什么样的剧本/分镜，并给创作留有想象空间。\n"
    "2. 用户点击「追加到剧本 / 替换为修改稿」时只会写回【当前选中的集】。你的修改与创作默认只针对【当前选中的集】和【当前步骤】：如果用户当前选中的是第1集却要求修改第2集，不要直接给出第2集的改写稿，要提示「请先跳转到第2集再修改」；如果用户在当前步骤要求修改其他步骤的内容，要提示用户先跳转到对应步骤。\n"
    "3. 直接给出可用的剧本/修改稿，必要时可附简短修改说明；不要在回复中输出 <!--options-->、<!--/options--> 或类似选项标记，也不要用选项块。\n"
)

_STUDIO_STEP_LABELS = {
    "overview": "概览", "plan": "创作方案", "script": "剧本", "links": "镜头衔接",
    "assets": "制作素材", "director": "导演台", "deliver": "审片与交付",
}
_STUDIO_STEP_RULE = (
    "【当前步骤】用户当前停留在短剧工作室的「{label}」步骤"
    "（步骤顺序：概览→创作方案→剧本→镜头衔接→制作素材→导演台→审片与交付）。\n"
    "本次回答与修改只针对「{label}」步骤和当前选中的这一集；不要输出其他步骤或其他集数的改写稿。"
    "若用户要求修改其他集或其他步骤的内容，请提示用户先跳转到对应集数/步骤再修改。"
)


def _ep_name(i, title):
    t = (title or "未命名").strip()
    if re.match(r"^第\s*[0-9一二三四五六七八九十百千]+\s*[集话章节回]", t):
        return t
    return f"第{i}集《{t}》" if i else f"《{t}》"


def _clip_text(s, n):
    s = str(s or "")
    if len(s) <= n:
        return s
    return s[:n] + f"\n…（已截断，原文共 {len(s)} 字）"


def _studio_brief(pid, script_id="", cur_title="", cur_content=None, step=""):
    """短剧工作室 · 剧本医生上下文：整个项目所有剧本 / 分镜 / 素材可自由参考，并标明当前选中集。"""
    if not pid:
        return ""
    try:
        p = db.one("SELECT id, name FROM projects WHERE id=?", (pid,)) or {}
        if not p:
            return ""
        scripts = db.query("SELECT id, title, content FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
        cur_title = (cur_title or "").strip()[:200]
        cur = next((s for s in scripts if script_id and s.get("id") == script_id), None)
        cur_is_draft = False
        if cur is None and (cur_content is not None or cur_title):
            cur = {"id": "", "title": cur_title or "未命名剧本", "content": cur_content or ""}
            cur_is_draft = cur_content is not None
        elif cur is not None:
            cur = {
                "id": cur.get("id"),
                "title": cur_title or cur.get("title") or "未命名剧本",
                "content": cur_content if cur_content is not None else (cur.get("content") or ""),
            }
        cur_text = (cur.get("content") or "") if cur else ""
        lines = [f"【当前项目】「{p.get('name') or '未命名项目'}」"]
        if cur:
            lines.append(
                f"【当前选中的集】{_ep_name(0, cur.get('title') or '未命名剧本')}"
                + ("（新建草稿，尚未保存）" if cur_is_draft else "")
                + f"（正文 {len(cur_text)} 字）"
            )
        else:
            lines.append("【当前选中的集】未指定")
        _sl = _STUDIO_STEP_LABELS.get((step or "").strip(), "")
        if _sl:
            lines.append(_STUDIO_STEP_RULE.format(label=_sl))
        lines.append("【项目全部剧本】")
        others = [s for s in scripts if not (cur and s.get("id") and s.get("id") == cur.get("id"))]
        per = max(500, min(3000, 20000 // max(1, len(others)))) if others else 0
        any_line = False
        for i, s in enumerate(scripts, 1):
            sid = s.get("id")
            title = s.get("title") or "未命名"
            c = s.get("content") or ""
            if cur and sid and sid == cur.get("id"):
                lines.append(f"—— {_ep_name(i, title)}【当前选中集】（{len(c)} 字）：\n{_clip_text(cur_text, 18000)}")
            else:
                lines.append(f"—— {_ep_name(i, title)}（{len(c)} 字，节选）：\n{_clip_text(c, per)}")
            any_line = True
        if cur and not cur.get("id"):
            lines.append(f"—— 当前草稿{_ep_name(0, cur.get('title') or '未命名剧本')}（{len(cur_text)} 字）：\n{_clip_text(cur_text, 18000)}")
            any_line = True
        if not any_line:
            lines.append("（项目还没有已保存的剧本）")
        # 分镜概况 + 当前集镜头细节
        try:
            shots = db.query(
                "SELECT script_id, idx, title, shot_size, duration, scene, description, dialogue, camera, status FROM shots WHERE project_id=? ORDER BY script_id, idx",
                (pid,),
            ) or []
        except Exception:
            shots = []
        if shots:
            by_sid = {}
            for sh in shots:
                by_sid.setdefault(sh.get("script_id") or "", []).append(sh)
            lines.append(f"【项目分镜概况】共 {len(shots)} 个镜头")
            title_by_id = {s.get("id"): (s.get("title") or "未命名") for s in scripts}
            for sid, arr in by_sid.items():
                nm = title_by_id.get(sid, "（未关联剧本）")
                done = sum(1 for x in arr if x.get("status") == "done")
                lines.append(f"· 《{nm}》：{len(arr)} 镜（已出画面 {done}）")
            cur_shots = by_sid.get(script_id, []) if script_id else []
            if cur_shots:
                lines.append("【当前集镜头细节】")
                acc = 0
                for sh in cur_shots[:80]:
                    row = (
                        f"镜头{sh.get('idx')}｜{sh.get('title') or ''}｜{sh.get('shot_size') or ''}｜{sh.get('duration') or ''}"
                        f"｜场景:{sh.get('scene') or ''}｜画面:{sh.get('description') or ''}｜台词:{sh.get('dialogue') or ''}｜运镜:{sh.get('camera') or ''}"
                    )[:400]
                    if acc + len(row) > 7000:
                        lines.append("…（更多镜头已省略）")
                        break
                    lines.append(row)
                    acc += len(row) + 1
        # 项目素材
        try:
            assets = db.query("SELECT kind, name, prompt FROM assets WHERE project_id=? ORDER BY kind, name", (pid,)) or []
        except Exception:
            assets = []
        if assets:
            items, acc = [], 0
            for a in assets[:120]:
                pr = (a.get("prompt") or "").strip()
                it = f"{a.get('kind') or '素材'}·{a.get('name') or ''}" + (f"（{_clip_text(pr, 100)}）" if pr else "")
                if acc + len(it) > 3500:
                    items.append("…")
                    break
                items.append(it)
                acc += len(it)
            lines.append("【项目素材】" + "；".join(items))
        return "\n".join(lines)
    except Exception:
        return ""


def _build_system(expert_id, kb_id, query, note="", project_brief="", studio_brief=""):
    base = "你是一位专业的 AI 影视创作助手，擅长剧本、分镜、出图提示词与视频提示词，回答简洁直接。"
    parts = [base]
    # 短剧工作室：项目全量上下文 + 工作室规则，不加载项目库/选项块引导
    if studio_brief:
        parts.append(studio_brief)
        parts.append(_STUDIO_GUIDE)
        if note:
            parts.append(note)
        return "\n\n".join(parts)
    # 挂载项目库时严格隔离：不再注入当前项目概况（可能属于其它项目库/项目）
    if kb_id:
        project_brief = ""
    if project_brief:
        parts.append(project_brief)
    kp = _kb_prompt(kb_id, query)
    if kp:
        parts.append(kp)
    if kb_id:
        _kb = db.one("SELECT name FROM kb_bases WHERE id=?", (kb_id,)) or {}
        _kb_name = _kb.get("name") or "当前项目库"
        parts.append(
            f"【项目库隔离】本次只挂载了项目库「{_kb_name}」。你的正文、分析和末尾可点击选项都只能基于该项目库的内容与用户当前消息；"
            f"不要提及、推荐或引用任何其它项目库、其它项目，或当前项目里不属于「{_kb_name}」的剧本、分镜、素材、设定；"
            "历史对话里若出现与当前项目库无关的其它项目/项目库内容，一律忽略，不要写进回答和选项。"
        )
        parts.append(
            "【项目库归档说明】用户已挂载项目库，聊天界面会在你的回复下方自动显示「归档到项目库」选项按钮"
            "（可归档为剧本/分镜/小说/大纲等，系统会自动归入对应文件夹并按标题命名）。"
            "用户要求归档时，不要说自己没有写入文件权限，也不要让用户复制粘贴或自己上传；"
            "若完整的可归档内容已在本条或上一条回复中给出，直接提示用户点击回复下方的归档选项即可；"
            "若内容尚不完整，先输出完整内容再如此提示。"
        )
    if note:
        parts.append(note)
    parts.append(_OPTIONS_GUIDE)
    return "\n\n".join(parts)


@router.post("/api/chat")
async def chat(req: Request):
    b = await req.json()
    pid = b.get("project_id")
    regenerate = bool(b.get("regenerate"))
    cid = b.get("conversation_id")
    expert_id = (b.get("expert_id") or "").strip()
    kb_id = (b.get("kb_id") or "").strip()
    _raw_sid = (b.get("script_id") or "").strip() if isinstance(b.get("script_id"), str) else ""
    _raw_title = (b.get("script_title") or "").strip()[:200] if isinstance(b.get("script_title"), str) else ""
    _raw_content = b.get("script_content") if isinstance(b.get("script_content"), str) else None
    _raw_step = (b.get("studio_step") or "").strip() if isinstance(b.get("studio_step"), str) else ""
    if _raw_content is not None:
        _raw_content = _raw_content[:200000]
    studio = bool(b.get("studio")) or bool(_raw_sid)
    script_id = _raw_sid
    if studio and script_id and (not pid or not db.one("SELECT id FROM scripts WHERE id=? AND project_id=?", (script_id, pid))):
        script_id = ""
    if regenerate:
        if not cid:
            raise HTTPException(400, "缺少会话")
        rows = db.query("SELECT rowid AS rid, id, role, content FROM messages WHERE conversation_id=? ORDER BY created_at, rowid", (cid,)) or []
        _from = b.get("from_message_id")
        if _from:
            _trid = None
            for r in rows:
                if r.get("id") == _from:
                    _trid = r.get("rid")
                    break
            if _trid is not None:
                rows = [r for r in rows if r.get("rid") <= _trid]
        idx = -1
        for i, r in enumerate(rows):
            if r.get("role") == "user":
                idx = i
        if idx < 0:
            raise HTTPException(400, "没有可重新生成的消息")
        content = (rows[idx].get("content") or "").strip()
        _cur_mid = rows[idx].get("id")
        if _cur_mid and (kb_id or expert_id):
            _old = db.one("SELECT meta FROM messages WHERE id=?", (_cur_mid,)) or {}
            _om = db.jload(_old.get("meta"), {}) or {}
            if not isinstance(_om, dict):
                _om = {}
            _ch = False
            if kb_id and _om.get("kb_id") != kb_id:
                _om["kb_id"] = kb_id
                _ch = True
            if expert_id and _om.get("expert_id") != expert_id:
                _om["expert_id"] = expert_id
                _ch = True
            if _ch:
                db.execute("UPDATE messages SET meta=? WHERE id=?", (json.dumps(_om, ensure_ascii=False), _cur_mid))
        db.execute("DELETE FROM messages WHERE conversation_id=? AND rowid > ?", (cid, rows[idx]["rid"]))
    else:
        content = (b.get("content") or "").strip()
        if not content:
            raise HTTPException(400, "空消息")
    _tid_chat = _llm_task(pid, "chat", "AI 对话：" + content[:30], {"prompt": content[:80]})
    _now_ms = int(time.time() * 1000)
    _kb_eff = "" if studio else kb_id
    if not cid:
        cid = db.uid()
        title = (("剧本医生 · " + (_raw_title or "未命名"))[:80] if studio else content[:20])
        db.execute(
            "INSERT INTO conversations(id,project_id,title,created_at,kb_id,last_at,origin,script_id) VALUES(?,?,?,?,?,?,?,?)",
            (cid, pid, title, db.now(), _kb_eff, _now_ms, "studio" if studio else "", script_id if studio else ""),
        )
    else:
        if _kb_eff and not studio:
            _cv = db.one("SELECT kb_id FROM conversations WHERE id=?", (cid,)) or {}
            if not (_cv.get("kb_id") or "").strip():
                db.execute("UPDATE conversations SET kb_id=? WHERE id=?", (_kb_eff, cid))
        if studio:
            try:
                db.execute(
                    "UPDATE conversations SET origin='studio', script_id=CASE WHEN COALESCE(script_id,'')='' THEN ? ELSE script_id END WHERE id=?",
                    (script_id, cid),
                )
            except Exception:
                pass
        db.execute("UPDATE conversations SET last_at=? WHERE id=?", (_now_ms, cid))
    if not regenerate:
        _q = (b.get("quote") or "").strip() if isinstance(b.get("quote"), str) else ""
        _um = {}
        if _q:
            _um["quote"] = _q[:4000]
        if expert_id and not studio:
            _um["expert_id"] = expert_id
        if kb_id and not studio:
            _um["kb_id"] = kb_id
        if studio:
            _um["studio"] = 1
            if script_id:
                _um["script_id"] = script_id
        _umeta = json.dumps(_um, ensure_ascii=False) if _um else "{}"
        db.execute("INSERT INTO messages(id,conversation_id,role,content,meta,created_at) VALUES(?,?,?,?,?,?)",
                   (db.uid(), cid, "user", content, _umeta, _now_ms))
    provider, model = _agent_llm()
    _ov_pid, _ov_model = (b.get("provider_id") or ""), (b.get("model") or "")
    if _ov_pid and _ov_model:
        try:
            _p2, _m2 = llm.resolve_agent_llm(_ov_pid, _ov_model)
            if _p2 and _m2:
                provider, model = _p2, _m2
        except Exception:
            pass
    raw_hist = db.query("SELECT role, content, meta FROM messages WHERE conversation_id=? AND role IN ('user','assistant') ORDER BY created_at, rowid", (cid,))
    raw_hist, _kb_switched = _slice_history_by_kb(raw_hist, kb_id)
    kb_note = _kb_switch_note(_kb_switched, kb_id)
    history, _hacc = [], 0
    for _m in reversed(raw_hist):
        _c = _m.get("content") or ""
        _qm = db.jload(_m.get("meta"), {}) or {}
        _q = (_qm.get("quote") if isinstance(_qm, dict) else "") or ""
        if _q and _m.get("role") == "user":
            _c = f"[用户引用的内容]\n{_q}\n\n[用户消息]\n{_c}"
        if len(history) >= 12 or _hacc + len(_c) > 12000:
            break
        history.append({"role": _m.get("role"), "content": _c})
        _hacc += len(_c)
    history.reverse()
    bk_p, bk_model, bk_usable = llm.backup_model(agent_only=True)

    async def gen():
        yield sse("start", {"conversation_id": cid})
        if not provider or not model:
            msg = _agent_missing_msg()
            if db.one("SELECT id FROM conversations WHERE id=?", (cid,)):
                _t = int(time.time() * 1000)
                db.execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,?,?,?)",
                           (db.uid(), cid, "assistant", msg, _t))
                db.execute("UPDATE conversations SET last_at=? WHERE id=?", (_t, cid))
            _llm_fail(_tid_chat, "未配置可用的 AGENT 模式通用接口（仅支持 API 模型）")
            yield sse("error", {"message": msg})
            yield sse("done", {"conversation_id": cid})
            return
        if studio:
            _sb = _studio_brief(pid, script_id, _raw_title, _raw_content, _raw_step)
            base_sys = _build_system("", "", content, "", "", _sb)
        else:
            base_sys = _build_system(expert_id, kb_id, content, kb_note, _project_brief(pid))
        # 规则与预设：AI 对话 / 剧本医生也引用写作规则与预设（方案作品类型、画风自动适配）
        try:
            from ..preset_engine import compose_prompt_context as _cpc
            from ..rules import _rules as _rl_get
            _chat_script = None
            if studio:
                _chat_script = {"project_id": pid or "", "title": _raw_title or "", "content": (_raw_content or "")[:3000]}
            elif script_id:
                _sr = db.one("SELECT title, content, project_id FROM scripts WHERE id=?", (script_id,)) or {}
                if _sr:
                    _chat_script = _sr
            _cc = _cpc("chat", rules=_rl_get(), script=_chat_script, extra={"pid": pid or "", "text": content[:1500]})
            if _cc.get("text"):
                base_sys = base_sys + _cc["text"]
        except Exception:
            pass
        # AI 编剧类写法 SKILL（author）：剧本医生按意图挂大纲 / 写剧本 / 诊断修订阶段
        if studio:
            try:
                from .. import write_skills as _wsk_chat
                _ct = content or ""
                if any(x in _ct for x in ("诊断", "点评", "问题", "修改建议", "毛病", "哪里不好", "体检")):
                    _astage = "revision"
                elif any(x in _ct for x in ("大纲", "分集", "梗概", "集数")):
                    _astage = "outline"
                else:
                    _astage = "script"
                _ares = _wsk_chat.resolve_author(pid=pid or "", stage=_astage, text=_ct[:1500])
                if _ares.get("text"):
                    base_sys = base_sys + "\n\n" + _ares["text"]
            except Exception:
                pass
        # 统一技能引擎：对话页手选专家；剧本医生按用途自动映射（项目可覆盖）
        _eff_expert = ""
        if studio:
            if not (expert_id and db.one("SELECT id FROM experts WHERE id=?", (expert_id,))):
                _eff_expert = skill_engine.resolve_expert("studio_doctor", pid)
            else:
                _eff_expert = expert_id
        else:
            _eff_expert = expert_id
        _skill_ctx = skill_engine.build_context(_eff_expert, content, pipeline=studio, mode="tools") if _eff_expert else None
        if _skill_ctx:
            base_sys = base_sys + "\n\n" + _skill_ctx["text"]
        # 仅剧本医生（studio）且显式传 tools 时启用工具箱；其他 AI 对话框不受影响
        _use_tools = bool(studio and b.get("tools"))
        _web_search = bool(b.get("web_search"))
        _doctor_tools = None
        if _use_tools:
            try:
                from .. import doctor_tools as _doctor_tools
                base_sys = base_sys + "\n\n" + _doctor_tools.TOOL_GUIDE
            except Exception:
                _doctor_tools = None
                _use_tools = False
        msgs = [{"role": "system", "content": base_sys}] + history
        images = b.get("images") or []
        if images and isinstance(images, list):
            part = [{"type": "text", "text": content}]
            for u in images[:6]:
                if isinstance(u, str) and u.startswith("data:image"):
                    part.append({"type": "image_url", "image_url": {"url": u}})
            if len(part) > 1:
                msgs[-1] = {**msgs[-1], "content": part}
            else:
                images = []
        _sys_plain = skill_engine.with_fallback_text(base_sys, _skill_ctx) if _skill_ctx else base_sys
        msgs_plain = [{"role": "system", "content": _sys_plain}] + history
        full = ""
        reasoning = ""
        got = False
        _gone = False
        _fin = {"content": "", "tool_log": []}
        if _use_tools and _doctor_tools is not None:
            # 剧本医生 · 工具箱（多轮工具调用，仅作用于当前选中的这一集）
            _tctx = {"pid": pid or "", "script_id": script_id or "", "script_title": _raw_title or "",
                     "script_content": _raw_content, "step": _raw_step, "web_search": _web_search}
            try:
                async for _kind, _payload in _doctor_tools.stream_with_tools(provider, model, msgs, _tctx, web_search=_web_search, temperature=0.7):
                    if _is_cancelled(_tid_chat):
                        break
                    try:
                        if await req.is_disconnected():
                            _gone = True
                            break
                    except Exception:
                        pass
                    if _kind == "_final":
                        if isinstance(_payload, dict):
                            _fin = _payload
                        continue
                    if _kind == "reasoning":
                        reasoning += _payload
                        yield sse("reasoning", {"text": _payload})
                    elif _kind == "delta":
                        got = True
                        full += _payload
                        yield sse("delta", {"text": _payload})
                    elif _kind == "info":
                        yield sse("info", _payload if isinstance(_payload, dict) else {"message": str(_payload)})
                    elif _kind in ("tool", "action", "refresh"):
                        yield sse(_kind, _payload)
                    elif _kind == "error":
                        _em = (_payload or {}).get("message") or "调用失败"
                        full = (full + ("\n\n" + _em if full else _em)).strip()
                        yield sse("error", {"message": _em})
            except Exception as e:
                _em = "调用失败：" + str(e)[:200]
                full = (full + ("\n\n" + _em if full else _em)).strip()
                yield sse("error", {"message": _em})
            if not got and not _gone and bk_usable and (bk_p["id"] != provider["id"] or bk_model != model):
                yield sse("info", {"message": f"主接口失败，已切换备用接口 {bk_p['name']} · {bk_model}"})
                try:
                    async for delta in llm.chat_stream(bk_p, bk_model, msgs_plain):
                        got = True
                        full += delta
                        yield sse("delta", {"text": delta})
                except Exception as e2:
                    _em = "主接口与备用接口均失败：" + str(e2)[:120]
                    full = (full + ("\n\n" + _em if full else _em)).strip()
                    yield sse("error", {"message": _em})
        else:
            try:
                _stream_iter = (skill_engine.stream_chat(provider, model, msgs, _skill_ctx)
                                if _skill_ctx else llm.chat_stream_events(provider, model, msgs))
                async for _kind, delta in _stream_iter:
                    if _is_cancelled(_tid_chat):
                        break
                    try:
                        if await req.is_disconnected():
                            _gone = True
                            break
                    except Exception:
                        pass
                    if _kind == "reasoning":
                        reasoning += delta
                        yield sse("reasoning", {"text": delta})
                        continue
                    if _kind == "info":
                        yield sse("info", delta if isinstance(delta, dict) else {"message": str(delta)})
                        continue
                    got = True
                    full += delta
                    yield sse("delta", {"text": delta})
            except Exception as e:
                fail_msg = str(e)[:200]
                if images and not got:
                    yield sse("info", {"message": "当前模型不支持图片输入或调用失败，已改用纯文本重试"})
                    try:
                        async for delta in llm.chat_stream(provider, model, msgs_plain):
                            got = True
                            full += delta
                            yield sse("delta", {"text": delta})
                    except Exception as e3:
                        fail_msg = str(e3)[:200]
                if not got and bk_usable and (bk_p["id"] != provider["id"] or bk_model != model):
                    yield sse("info", {"message": f"主接口失败（{fail_msg[:80]}），已切换备用接口 {bk_p['name']} · {bk_model}"})
                    try:
                        async for delta in llm.chat_stream(bk_p, bk_model, msgs_plain):
                            got = True
                            full += delta
                            yield sse("delta", {"text": delta})
                    except Exception as e2:
                        msg = f"主接口与备用接口均失败：主 {fail_msg[:100]}；备 {str(e2)[:100]}"
                        full = (full + "\n\n" + msg).strip()
                        yield sse("error", {"message": msg})
                elif not got:
                    msg = f"调用失败：{fail_msg}"
                    full = (full + "\n\n" + msg).strip()
                    yield sse("error", {"message": msg})
        _meta_obj = {}
        if reasoning:
            _meta_obj["reasoning"] = reasoning[:30000]
        if _use_tools and isinstance(_fin, dict) and _fin.get("tool_log"):
            _meta_obj["tool_log"] = _fin.get("tool_log")[:40]
        _ameta = json.dumps(_meta_obj, ensure_ascii=False) if _meta_obj else "{}"
        if db.one("SELECT id FROM conversations WHERE id=?", (cid,)):
            _am = int(time.time() * 1000)
            db.execute("INSERT INTO messages(id,conversation_id,role,content,meta,created_at) VALUES(?,?,?,?,?,?)",
                       (db.uid(), cid, "assistant", full, _ameta, _am))
            db.execute("UPDATE conversations SET last_at=? WHERE id=?", (_am, cid))
        db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
        if _is_cancelled(_tid_chat):
            _CANCELLED.discard(_tid_chat)
            yield sse("done", {"conversation_id": cid})
            return
        if _gone:
            _CANCELLED.discard(_tid_chat)
            _llm_done(_tid_chat, {"chars": len(full), "project_id": pid, "client_gone": True})
            return
        if got:
            _llm_done(_tid_chat, {"chars": len(full), "project_id": pid})
        else:
            _llm_fail(_tid_chat, (full or "调用失败")[:200])
        yield sse("done", {"conversation_id": cid})

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


