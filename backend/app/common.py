"""运行时公共组件：任务记录、取消标记、SSE 编码、JSON 提取。"""
import json
import logging
import re
import time

from fastapi import HTTPException

from . import db

LOG = logging.getLogger("aistudio")


def sse(event: str, data) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def create_task(project_id, ttype, payload):
    tid = db.uid()
    t = db.now()
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               (tid, project_id, ttype, "pending", 0, json.dumps(payload, ensure_ascii=False), t, t))
    return tid


def update_task(tid, **kw):
    try:
        if kw.get("status") in ("running", "done", "failed") and tid in _CANCELLED:
            return
    except Exception:
        pass
    sets = ", ".join(f"{k}=?" for k in kw)
    db.execute(f"UPDATE tasks SET {sets}, updated_at=? WHERE id=?", list(kw.values()) + [db.now(), tid])


# 大模型类任务按用途映射到具体任务类型（前端按此显示：提示词 / 剧本 / 资产 / AI 对话 / 润色）
_KIND_TASK_TYPE = {
    "chat": "chat",
    "storyboard": "script", "resplit": "script", "segments": "script", "segments_all": "script", "transitions": "script",
    "shot_prompt": "prompt", "prompt_fix": "prompt", "prompt_translate": "prompt",
    "asset_extract": "asset", "asset_optimize": "asset",
    "polish": "polish",
}


def _llm_task(project_id, kind, title, extra=None):
    try:
        payload = {"kind": kind, "name": title}
        if extra:
            payload.update(extra)
        tid = create_task(project_id or "", _KIND_TASK_TYPE.get(kind, "llm"), payload)
        update_task(tid, status="running", progress=15)
        LOG.info("task start id=%s kind=%s name=%s", tid, kind, str(title)[:40])
        return tid
    except Exception:
        return ""


def _llm_done(tid, result):
    try:
        if tid:
            update_task(tid, status="done", progress=100, result=json.dumps(result, ensure_ascii=False))
    except Exception:
        pass


def _llm_fail(tid, err):
    try:
        if tid and tid not in _CANCELLED:
            LOG.warning("task failed id=%s err=%s", tid, str(err)[:120])
            update_task(tid, status="failed", progress=100, error=str(err)[:500])
    except Exception:
        pass


class _CancelledSet(dict):
    """已取消任务集合：带 1 小时 TTL，避免内存无限增长。"""
    def add(self, k):
        self[k] = time.time()

    def discard(self, k):
        self.pop(k, None)

    def __contains__(self, k):
        t = self.get(k)
        if t is None:
            return False
        if time.time() - t > 3600:
            self.pop(k, None)
            return False
        return True


_CANCELLED = _CancelledSet()


def _is_cancelled(tid):
    return bool(tid) and tid in _CANCELLED


def _chk_cancel(tid):
    if _is_cancelled(tid):
        _CANCELLED.discard(tid)
        raise HTTPException(499, "已手动停止")


def extract_json(text: str):
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if m:
        text = m.group(1)
    s = text.find("{")
    e = text.rfind("}")
    if s >= 0 and e > s:
        text = text[s:e + 1]
    return json.loads(text)


def add_asset(project_id, kind, name, path, prompt="", meta=None):
    aid = db.uid()
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (aid, project_id, kind, name, path, prompt, json.dumps(meta or {}, ensure_ascii=False), db.now()))
    try:
        if project_id:
            from . import kb_sync
            kb_sync.sync_assets(project_id)
    except Exception:
        pass
    return aid


# ---------------- 提示词字段统一格式（无配乐/空字段统一 N/A） ----------------
_SECTION_FIELDS = ("subject_definitions", "summary", "retention_analysis", "detailed_description",
                   "integrated_multimodal_description", "overall_soundscape", "non_diegetic_music")
_PLACEHOLDER_RE = re.compile(r"^\s*(?:n\s*/?\s*a|na|none|null|nil|tbd|todo|n\.?a\.?|-+|—+|无|暂无|没有|不适用|不需要|未提供|待补充|待定|略|空)\s*[.。]?\s*$", re.I)
_NO_MUSIC_RE = re.compile(r"^\s*(?:no\s+(?:non[- ]?diegetic\s+)?music|no\s+background\s+music|no\s+score|silence|silent|无背景音乐?|没有背景音乐?|无配乐|没有配乐|没有非对白音乐|无非对白音乐|无音乐|没有音乐)\s*[.。]?\s*$", re.I)
_SECTION_HEAD_RE = re.compile(r"^(\s*)(%s)(\s*[:：]\s*)(.*)$" % "|".join(_SECTION_FIELDS), re.I)
_NA = "N/A"


def is_placeholder_value(v):
    return bool(_PLACEHOLDER_RE.match(str(v or "").strip()))


def _is_empty_section_val(key, v):
    s = str(v or "").strip()
    if not s:
        return True
    if is_placeholder_value(s):
        return True
    if key == "non_diegetic_music" and _NO_MUSIC_RE.match(s):
        return True
    return False


def normalize_prompt_sections(text):
    """统一六段/三栏的空字段写法：字段名单独一行加冒号，下一行写 N/A（无配乐即 non_diegetic_music: 换行 N/A）；有实际内容的字段不动。"""
    src = str(text or "")
    if not src.strip():
        return src
    lines = src.splitlines()
    i = 0
    while i < len(lines):
        m = _SECTION_HEAD_RE.match(lines[i])
        if not m:
            i += 1
            continue
        indent, key, sep, rest = m.group(1), m.group(2), m.group(3), (m.group(4) or "").strip()
        k = key.lower()
        if rest:
            if _is_empty_section_val(k, rest):
                lines[i] = "%s%s:" % (indent, key)
                if i + 1 < len(lines) and _is_empty_section_val(k, lines[i + 1]):
                    lines[i + 1] = _NA
                else:
                    lines.insert(i + 1, _NA)
                i += 2
                continue
            i += 1
            continue
        j = i + 1
        while j < len(lines) and not lines[j].strip():
            j += 1
        if j >= len(lines) or _SECTION_HEAD_RE.match(lines[j]):
            lines.insert(i + 1, _NA)
            i += 2
            continue
        if _is_empty_section_val(k, lines[j]):
            lines[j] = _NA
            i = j + 1
            continue
        i += 1
    return "\n".join(lines)

# ---------------- 提示词中文对照翻译（带在线兜底） ----------------
_PROMPT_CN_SYS = (
    "你是影视提示词翻译。把给定的英文 H3 视频提示词忠实翻译成简体中文：\n"
    "1) 保留原有字段名、字段顺序与英文冒号（subject_definitions / summary / retention_analysis / detailed_description / integrated_multimodal_description / overall_soundscape / non_diegetic_music）；字段名保持英文原样，冒号后的正文译成中文；\n"
    "2) 原样保留所有标签与编号：<Subject N>、<Picture N>、<Audio N>、<Video N>、[Shot N]、At MM:SS.mmm 时间码、(S1)、(S2)、<d>[Chinese] …</d>（<d> 内的对白原文不翻译）、[reference generation]；\n"
    "3) 保留 retention_analysis 里的英文状态值（fully_preserved / partially_preserved / attribute_transfer / weak_reference / fully_copy / partially_copy / reference）；\n"
    "4) 只输出中文译文正文，不要解释、不要 Markdown 代码块、不要增删字段；non_diegetic_music 没有内容（N/A、None、No non-diegetic music.、无背景音乐 等）统一写成两行「non_diegetic_music:」换行「N/A」，不要译成句子；其他字段不要留 N/A、None 等占位符。"
)


def _valid_cn_translation(src, out):
    out = str(out or "").strip()
    if not out or out == str(src or "").strip():
        return False
    en_src = len(re.findall(r"[A-Za-z]{3,}", str(src or "")))
    zh_out = len(re.findall(r"[\u4e00-\u9fff]", out))
    en_out = len(re.findall(r"[A-Za-z]", out))
    if en_src < 5:
        return True
    return zh_out >= 12 and zh_out * 2 >= en_out


def _cn_translate_candidates(provider=None, model=None):
    out = []
    seen = set()

    def add(p, m):
        if not p or not m:
            return
        key = (str(p.get("base_url") or ""), str(p.get("name") or ""), str(m))
        if key in seen:
            return
        seen.add(key)
        out.append((p, m))

    add(provider, model)
    try:
        from . import llm as _llm
        allp = db.get_setting("purposes", {}) or {}
        for k in ("storyboard", "script", "agent"):
            pp = allp.get(k) or {}
            if pp.get("provider_id"):
                p, m = _llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
                add(p, m)
        act = db.get_setting("active_llm", {}) or {}
        if act.get("provider_id"):
            p, m = _llm.resolve_llm(act.get("provider_id"), act.get("model"))
            add(p, m)
    except Exception:
        pass
    return out


async def translate_prompt_cn(text, provider=None, model=None):
    """英文提示词 → 中文对照（保留字段/标签/对白原文）。先用写作模型；没真正翻成中文时改用已配置的在线模型。失败返回空串。"""
    src = str(text or "")
    if not src.strip():
        return ""
    from . import llm as _llm
    for p, m in _cn_translate_candidates(provider, model):
        base = str((p or {}).get("base_url") or "")
        local = ("127.0.0.1" in base) or ("localhost" in base)
        for _ in range(2 if local else 1):
            try:
                out = await _llm.chat_once(p, m, [{"role": "system", "content": _PROMPT_CN_SYS}, {"role": "user", "content": src[:6000]}], temperature=0.2)
                out = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (out or "").strip()).strip()
                out = normalize_prompt_sections(out)
                if _valid_cn_translation(src, out):
                    return out[:8000]
            except Exception:
                pass
    return ""