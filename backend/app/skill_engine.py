"""统一技能引擎：专家说明 + 技能目录 + 附件按需读取（工具循环）+ 降级注入。

- 对话（AI 对话 / 剧本医生）：流式工具循环，模型可调用 read_skill_file 读取 references 等附件
- 工作室流水线（分镜 / 拆集 / 提示词 / 资产）：非流式工具循环，失败自动降级为直接注入附件正文
- 用途自动映射：按任务类型匹配专家（可在项目创作方案 plan_<pid>.expertMap 覆盖）
"""
import json
import re

from . import db, llm

TOOL_NAME = "read_skill_file"
MAX_PICK = 3
SKILL_MD_LIMIT = 12000
TOTAL_MD_BUDGET = 26000
REF_PER_FILE = 5000
REF_PER_SKILL = 12000
REF_TOTAL = 18000
TOOL_MAX_ROUNDS = 3
TOOL_RESULT_LIMIT = 20000
TOOL_TOTAL_LIMIT = 60000
MAX_FILES_INDEX = 40

_STOP_TERMS = {"一个", "一下", "帮我", "我想", "怎么", "这个", "那个", "什么", "可以", "请帮", "给我", "如何", "是否", "进行", "需要", "不要", "你能", "能否"}

PRIORITY_TEXT = """【执行优先级（冲突时按此从高到低）】
1. 用户本轮明确指令；
2. 安全与合规底线；
3. 项目方案硬规格（作品类型、集数/时长、画幅、画风、动作强度、提示词/视频模型）；
4. 专家技能（方法论、流程、输出格式）；
5. 写作规则与预设（内容规格与质量偏好）；
6. 通用习惯。
说明：当写作规则/预设与技能对输出格式（如只输出 JSON、特定剧本格式）的要求不同时，格式听技能，内容规格听项目方案与写作规则。"""

PIPELINE_TEXT = "【流水线模式】本次是自动流水线调用：禁止向用户反问、禁止等待确认、禁止输出与任务无关的说明；信息不足时按合理默认直接产出，并严格遵守任务要求的输出格式。"

# 任务 → 专家角色
TASK_ROLE = {
    "studio_doctor": "script",
    "script": "script",
    "resplit": "script",
    "storyboard": "storyboard",
    "prompt": "prompt",
    "prompt_fix": "prompt",
    "asset_extract": "prompt",
    "asset_optimize": "prompt",
    "review": "video",
}
# 角色 → 专家名关键词（按顺序匹配）
ROLE_KEYWORDS = {
    "script": ["剧本创作"],
    "storyboard": ["分镜导演"],
    "prompt": ["提示词"],
    "video": ["视频与声音"],
    "novel": ["小说写作"],
    "polish": ["写作润色"],
}
ROLE_LABELS = {
    "script": "剧本创作",
    "storyboard": "分镜导演",
    "prompt": "提示词",
    "video": "视频与声音",
}

READ_TOOL = {
    "type": "function",
    "function": {
        "name": TOOL_NAME,
        "description": (
            "读取当前专家某个技能的附件文件（references/、templates/、assets/、scripts/ 等）或完整 SKILL.md 正文。"
            "当技能正文要求你阅读某个 references 文件、或技能正文被截断需要全文时，先调用本工具读取，再作答。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "skill": {"type": "string", "description": "技能 slug，例如 camera-movement"},
                "path": {"type": "string", "description": "文件路径，例如 references/directors.md 或 SKILL.md"},
            },
            "required": ["skill", "path"],
        },
    },
}


# ---------------- 基础工具 ----------------
def query_terms(q):
    q = (q or "").lower()
    terms = set(re.findall(r"[a-z0-9_\-]{2,}", q))
    for seg in re.findall(r"[\u4e00-\u9fff]+", q):
        if len(seg) <= 2:
            terms.add(seg)
        else:
            for i in range(len(seg) - 1):
                terms.add(seg[i:i + 2])
    return [t for t in terms if t not in _STOP_TERMS][:40]


def _skill_title(s):
    return s.get("name_cn") or s.get("name_en") or s.get("slug") or ""


def _file_items(row):
    """解析 files_extra → {归一化路径: 内容}"""
    try:
        arr = json.loads(row.get("files_extra") or "[]")
    except Exception:
        arr = []
    out = {}
    if isinstance(arr, list):
        for it in arr:
            if not isinstance(it, dict):
                continue
            name = _norm_path(it.get("name") or "")
            content = it.get("content")
            if name and isinstance(content, str):
                out[name] = content
    return out


def _norm_path(p):
    p = str(p or "").replace("\\", "/").strip()
    while p.startswith("./"):
        p = p[2:]
    p = p.lstrip("/")
    return re.sub(r"/{2,}", "/", p)


def _skill_row(expert_id, slug):
    return db.one("SELECT * FROM skills WHERE expert_id=? AND slug=?", (expert_id, slug))


def _pick_skills(rows, query, limit=MAX_PICK):
    if not rows:
        return []
    terms = query_terms(query)

    def score(s):
        hay = " ".join([
            s.get("slug") or "", s.get("name_cn") or "", s.get("name_en") or "",
            s.get("descr") or "", s.get("brief_cn") or "",
        ]).lower()
        return sum(1 for t in terms if t in hay)

    ranked = sorted(rows, key=score, reverse=True)
    picked = [s for s in ranked if score(s) > 0][:limit]
    if not picked:
        picked = ranked[:1]
    return picked


# ---------------- 专家解析（自动映射 + 项目覆盖） ----------------
def resolve_expert(task, project_id=""):
    """按任务类型解析专家 id；项目 plan_<pid>.expertMap 可覆盖（''=自动，'none'=关闭）。"""
    role = TASK_ROLE.get(str(task or ""))
    if not role:
        return ""
    try:
        plan = db.get_setting("plan_" + str(project_id or ""), {}) if project_id else {}
        if isinstance(plan, dict):
            em = plan.get("expertMap")
            if isinstance(em, dict) and role in em:
                v = str(em.get(role) or "").strip()
                if v == "none":
                    return ""
                if v:
                    return v if db.one("SELECT id FROM experts WHERE id=?", (v,)) else ""
    except Exception:
        pass
    # 全局开关（可选）
    try:
        gm = db.get_setting("skill_automap", {}) or {}
        if isinstance(gm, dict) and gm.get("enabled") is False:
            return ""
    except Exception:
        pass
    kws = ROLE_KEYWORDS.get(role) or []
    if not kws:
        return ""
    try:
        experts = db.query("SELECT id, name FROM experts ORDER BY created_at, rowid") or []
    except Exception:
        experts = []
    for e in experts:
        nm = str(e.get("name") or "")
        if any(k in nm for k in kws):
            return e.get("id") or ""
    return ""


def role_of(task):
    return TASK_ROLE.get(str(task or ""), "")


# ---------------- 上下文构建 ----------------
def build_context(expert_id, query="", *, pipeline=False, mode="tools", rows=None):
    """返回 {expert_id, expert_name, text, fallback_text, tools, picked, expert}；无专家返回 None。"""
    eid = str(expert_id or "").strip()
    if not eid:
        return None
    try:
        e = db.one("SELECT * FROM experts WHERE id=?", (eid,))
        if not e:
            return None
        if rows is None:
            rows = db.query("SELECT * FROM skills WHERE expert_id=? ORDER BY created_at, rowid", (eid,)) or []
        lines = [f"【专家模式】你现在以专家「{e.get('name') or '专家'}」的身份工作，保持该专家的视角、语气与专业方法。"]
        if (e.get("descr") or "").strip():
            lines.append("专家说明：" + (e.get("descr") or "").strip())
        if not rows:
            lines.append("该专家目前没有挂载技能，请按专家说明与自身专业能力回答。")
            lines.append(PRIORITY_TEXT)
            if pipeline:
                lines.append(PIPELINE_TEXT)
            text = "\n\n".join(lines)
            return {"expert_id": eid, "expert_name": e.get("name") or "", "expert": e, "picked": [],
                    "tools": False, "text": text, "fallback_text": text}
        cat = []
        for s in rows:
            title = _skill_title(s)
            d = " ".join((s.get("descr") or "").split())[:120]
            piece = f"- {s.get('slug')}"
            if title and title != s.get("slug"):
                piece += f"（{title}）"
            if d:
                piece += f"：{d}"
            cat.append(piece)
        lines.append("该专家携带以下技能（SKILL）：\n" + "\n".join(cat))
        picked = _pick_skills(rows, query)
        picked_info = []
        for s in picked:
            picked_info.append({
                "slug": s.get("slug") or "",
                "title": _skill_title(s),
                "files": sorted(_file_items(s).keys()),
                "row": s,
            })

        tool_mode = mode == "tools" and bool(picked_info)
        if tool_mode:
            lines.append(
                "【技能附件读取】你可以调用工具 `read_skill_file(skill, path)` 读取当前专家任一技能的附件全文"
                "（references/、templates/、assets/ 等）或完整 SKILL.md。"
                "如果下方技能说明要求你阅读某个附件、或说明被截断，请先调用工具读取，再开始作答；不需要时不必调用。"
            )
            idx_lines = []
            for pi in picked_info:
                fs = pi["files"]
                if fs:
                    shown = fs[:MAX_FILES_INDEX]
                    more = (f" …等 {len(fs)} 个文件" if len(fs) > len(shown) else "")
                    idx_lines.append(f"- {pi['slug']}（{pi['title']}）：SKILL.md（完整正文）；" + "、".join(shown) + more)
                else:
                    idx_lines.append(f"- {pi['slug']}（{pi['title']}）：SKILL.md（完整正文）；无附件")
            lines.append("【本轮入选技能附件索引】\n" + "\n".join(idx_lines))
        lines.append("请严格参照下列相关技能的说明、流程与输出规范完成任务（技能说明优先于通用习惯）：")

        budget = TOTAL_MD_BUDGET
        injected = 0
        for pi in picked_info:
            s = pi["row"]
            md = (s.get("skill_md") or "").strip()
            if not md:
                continue
            chunk = f"\n===== 技能 {pi['slug']}（{pi['title']}）=====\n{md}\n"
            if len(chunk) > SKILL_MD_LIMIT:
                cut_note = ("\n…（技能说明过长，已截断" + ("；可调用 read_skill_file 读取 SKILL.md 全文" if tool_mode else "") + "）\n")
                chunk = chunk[:SKILL_MD_LIMIT - len(cut_note)] + cut_note
            if len(chunk) > budget:
                break
            lines.append(chunk)
            budget -= len(chunk)
            injected += 1
        if not injected:
            lines.append("（相关技能说明较长，请根据技能目录按需使用。）")
        lines.append(PRIORITY_TEXT)
        if pipeline:
            lines.append(PIPELINE_TEXT)
        text = "\n".join(lines)

        fb_lines = []
        if tool_mode:
            fb_lines.append("【本轮入选技能附件（直接注入）】")
            _fb_budget_total = REF_TOTAL
            for pi in picked_info:
                s = pi["row"]
                md = s.get("skill_md") or ""
                files = _file_items(s)
                if not files:
                    continue
                mentioned = []
                for m in re.finditer(r"(?:references|templates|assets|scripts)/[A-Za-z0-9_\-./]+", md):
                    fp = _norm_path(m.group(0))
                    if fp in files and fp not in mentioned:
                        mentioned.append(fp)
                if not mentioned:
                    continue
                _fb_budget_skill = REF_PER_SKILL
                for fp in mentioned:
                    if _fb_budget_skill <= 0 or _fb_budget_total <= 0:
                        break
                    content = files.get(fp) or ""
                    if not content.strip():
                        continue
                    lim = min(REF_PER_FILE, _fb_budget_skill, _fb_budget_total)
                    chunk = f"\n===== 附件 {pi['slug']} · {fp} =====\n{content}\n"
                    if len(chunk) > lim:
                        chunk = chunk[:max(0, lim - 30)] + "\n…（附件过长，已截断）\n"
                    fb_lines.append(chunk)
                    _fb_budget_skill -= len(chunk)
                    _fb_budget_total -= len(chunk)
        fallback_text = text
        if len(fb_lines) > 1:
            fallback_text = text + "\n\n" + "\n".join(fb_lines)
        return {
            "expert_id": eid, "expert_name": e.get("name") or "", "expert": e,
            "picked": picked_info, "tools": tool_mode,
            "text": text, "fallback_text": fallback_text,
        }
    except Exception:
        return None


def prepare(task, project_id="", query="", *, pipeline=True, mode="tools"):
    """按任务类型自动映射专家并构建上下文；无专家返回 None。"""
    eid = resolve_expert(task, project_id)
    if not eid:
        return None
    return build_context(eid, query, pipeline=pipeline, mode=mode)


def with_fallback_text(base_text, ctx):
    """把已拼接的 system 文本中的技能段替换为降级版（注入附件）。"""
    if not ctx:
        return base_text
    if ctx.get("fallback_text") and ctx["fallback_text"] != ctx.get("text"):
        return base_text.replace(ctx["text"], ctx["fallback_text"])
    return base_text


def fallback_messages(messages, ctx):
    if not ctx:
        return messages
    if ctx.get("fallback_text") and ctx["fallback_text"] != ctx.get("text"):
        out = []
        for m in messages:
            if m.get("role") == "system" and isinstance(m.get("content"), str):
                out.append({**m, "content": m["content"].replace(ctx["text"], ctx["fallback_text"])})
            else:
                out.append(dict(m))
        return out
    return messages


# ---------------- 工具执行 ----------------
def make_executor(expert_id):
    st = {"calls": 0, "chars": 0, "reads": []}

    async def execute(args):
        st["calls"] += 1
        if st["calls"] > 12:
            return "错误：本轮工具调用次数过多，请直接基于已有资料作答。"
        args = args if isinstance(args, dict) else {}
        slug = str(args.get("skill") or args.get("slug") or "").strip()
        path = _norm_path(args.get("path") or args.get("file") or "")
        row = _skill_row(expert_id, slug) if slug else None
        if not slug:
            return "错误：缺少参数 skill（技能 slug）。"
        if not row:
            rows = db.query("SELECT slug FROM skills WHERE expert_id=?", (expert_id,)) or []
            return "错误：未找到技能 %s。可用技能：%s" % (slug, ", ".join([r.get("slug") or "" for r in rows if r.get("slug")]))
        md = (row.get("skill_md") or "").strip()
        files = _file_items(row)
        if not path or path.lower() == "skill.md":
            body = md
            label = "SKILL.md"
        else:
            hit = path if path in files else None
            if hit is None:
                low = path.lower()
                for k in files.keys():
                    if k.lower() == low or k.lower().endswith("/" + low):
                        hit = k
                        break
            if hit is None:
                avail = ", ".join(sorted(files.keys())[:60]) or "（该技能没有附件）"
                return "错误：技能 %s 没有文件 %s。可用文件：%s" % (slug, path, avail)
            body = files.get(hit) or ""
            label = hit
        if st["chars"] + len(body) > TOOL_TOTAL_LIMIT:
            room = max(0, TOOL_TOTAL_LIMIT - st["chars"])
            if room < 200:
                return "错误：本次对话附件读取总量已达上限，请基于已读取内容作答。"
            body = body[:room] + "\n…（附件总量达上限，已截断）"
        if len(body) > TOOL_RESULT_LIMIT:
            body = body[:TOOL_RESULT_LIMIT] + "\n…（内容过长，已截断）"
        st["chars"] += len(body)
        st["reads"].append(f"{slug}·{label}")
        return f"【技能 {slug} · {label}】\n{body}"

    return execute, st


def _parse_tool_args(tc):
    fn = (tc or {}).get("function") or {}
    raw = fn.get("arguments")
    if isinstance(raw, dict):
        return raw
    try:
        obj = json.loads(raw or "{}")
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _norm_tool_call(tc):
    fn = (tc or {}).get("function") or {}
    return {
        "id": tc.get("id") or ("call_" + db.uid()),
        "type": tc.get("type") or "function",
        "function": {"name": fn.get("name") or TOOL_NAME, "arguments": fn.get("arguments") or "{}"},
    }


# ---------------- 非流式工具循环 ----------------
async def run_once(provider, model, messages, ctx, *, temperature=0.4, max_tokens=4096, thinking=None, max_rounds=TOOL_MAX_ROUNDS):
    """执行一次带技能的补全：优先工具循环，接口不支持 tools 时自动降级为附件注入。"""
    if not ctx:
        return await llm.chat_once(provider, model, messages, temperature=temperature, max_tokens=max_tokens, thinking=thinking)
    msgs = [dict(m) for m in messages]
    if not ctx.get("tools") or not ctx.get("picked"):
        return await llm.chat_once(provider, model, msgs, temperature=temperature, max_tokens=max_tokens, thinking=thinking)
    execute, st = make_executor(ctx["expert_id"])
    try:
        for rnd in range(max_rounds + 1):
            tools = [READ_TOOL] if rnd < max_rounds else None
            msg = await llm.chat_once_raw(provider, model, msgs, temperature=temperature, max_tokens=max_tokens,
                                          thinking=thinking, tools=tools, tool_choice="auto" if tools else None)
            tcs = msg.get("tool_calls") or []
            if tcs and rnd < max_rounds:
                normed = [_norm_tool_call(t) for t in tcs]
                msgs.append({"role": "assistant", "content": msg.get("content") or None, "tool_calls": normed})
                for tc in normed:
                    args = _parse_tool_args(tc)
                    result = await execute(args)
                    msgs.append({"role": "tool", "tool_call_id": tc["id"], "content": result})
                continue
            return msg.get("content") or ""
        return ""
    except llm.ToolUnsupported:
        fb = fallback_messages(messages, ctx)
        return await llm.chat_once(provider, model, fb, temperature=temperature, max_tokens=max_tokens, thinking=thinking)


# ---------------- 流式工具循环 ----------------
async def stream_chat(provider, model, messages, ctx, *, temperature=0.7, thinking=None, max_rounds=TOOL_MAX_ROUNDS):
    """流式带技能对话：yield ('reasoning'|'content'|'info', payload)。"""
    msgs = [dict(m) for m in messages]
    if not ctx or not ctx.get("tools") or not ctx.get("picked"):
        use = fallback_messages(messages, ctx) if ctx else messages
        async for kind, delta in llm.chat_stream_events(provider, model, use, temperature=temperature, thinking=thinking):
            yield (kind, delta)
        return
    execute, st = make_executor(ctx["expert_id"])
    emitted = False
    try:
        for rnd in range(max_rounds + 1):
            tools = [READ_TOOL] if rnd < max_rounds else None
            state = {}
            async for kind, delta in llm.chat_stream_events(provider, model, msgs, temperature=temperature,
                                                             thinking=thinking, tools=tools,
                                                             tool_choice="auto" if tools else None, state=state):
                emitted = True
                yield (kind, delta)
            tcs = state.get("tool_calls") or []
            if not tcs or rnd >= max_rounds:
                return
            normed = [_norm_tool_call(t) for t in tcs]
            msgs.append({"role": "assistant", "content": state.get("content") or None, "tool_calls": normed})
            for tc in normed:
                args = _parse_tool_args(tc)
                result = await execute(args)
                label = ((args.get("skill") or "") + " / " + _norm_path(args.get("path") or "SKILL.md")).strip(" /")
                try:
                    read_len = len(result)
                except Exception:
                    read_len = 0
                yield ("info", {"message": "已读取技能附件：" + label + ("（%d 字）" % read_len if read_len else ""), "skill": args.get("skill") or "", "path": _norm_path(args.get("path") or "SKILL.md"), "chars": read_len})
                msgs.append({"role": "tool", "tool_call_id": tc["id"], "content": result})
        return
    except llm.ToolUnsupported:
        if emitted:
            return
    fb = fallback_messages(messages, ctx)
    async for kind, delta in llm.chat_stream_events(provider, model, fb, temperature=temperature, thinking=thinking):
        yield (kind, delta)
