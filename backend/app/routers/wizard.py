"""新建项目向导：上传原文 / AI 编剧（梗概→大纲→第一场）/ 整曲 MV（原曲→歌词→按乐句排镜）。

建项全部走 POST /api/wizard/create（原子创建 项目 + 方案 + 剧本 + 段落 + 分镜），
不改表结构；MV 的原曲信息存 settings mv_<pid>，音频同时登记为项目音频素材。
"""
import os
import re
import shutil
import subprocess
import time
import uuid

from fastapi import APIRouter, File, HTTPException, Request, UploadFile

from .. import config as cfg, db, kb_sync, llm, plan_store
from ..common import _chk_cancel, _llm_done, _llm_fail, _llm_task, add_asset, extract_json

router = APIRouter()

UPLOAD_DIR = os.path.join(cfg.ASSET_DIR, "uploads")
AUDIO_EXT = (".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac")
MAX_AUDIO = 40 * 1024 * 1024
_MODES = ("import", "ai", "mv")
_PLAN_KEYS = (
    "mode", "source", "text", "idea", "promptText", "projectName", "workType",
    "aspect", "aspects", "language", "region", "videoModel", "promptModel",
    "format", "aesthetic", "styleNote", "visualBrief", "promptBrief",
    "episodeGuide", "action", "seam", "promptStyle", "promptNote", "expertMap",
)


# ---------------- helpers ----------------
def _probe_dur(path):
    exe = shutil.which("ffprobe") or "/usr/bin/ffprobe"
    try:
        pr = subprocess.run([exe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8)
        return round(float((pr.stdout or b"0").decode() or 0), 2)
    except Exception:
        return 0.0


def _ep_title(title):
    t = str(title or "").strip()[:70] or "未命名剧本"
    return t if re.match(r"^第\s*\d+\s*集", t) else ("第1集 " + t).strip()


def _strip_fence(text):
    t = str(text or "").strip()
    m = re.match(r"^```[a-zA-Z0-9_-]*\s*([\s\S]*?)```\s*$", t)
    if m:
        t = m.group(1).strip()
    return t


def _llm_pair():
    allp = db.get_setting("purposes", {}) or {}
    for key in ("script", "storyboard", "agent"):
        pp = allp.get(key) or {}
        if pp.get("provider_id"):
            p, m = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
            if p and m:
                return p, m
    return llm.resolve_llm()


async def _ask(msgs, temperature=0.5, max_tokens=4096):
    p, m = _llm_pair()
    if not p or not m:
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置大模型")
    return await llm.chat_once(p, m, msgs, temperature=temperature, max_tokens=max_tokens)


def _clamp_int(v, lo, hi, default):
    try:
        n = int(v)
    except Exception:
        n = default
    return max(lo, min(hi, n))


# ---------------- MV 歌词时间轴（按乐句） ----------------
_LRC_RE = re.compile(r"\[(\d{1,2}):(\d{2}(?:[.:]\d{1,3})?)\]")


def _lrc_sec(mm, ss):
    return int(mm) * 60 + float(str(ss).replace(":", "."))


def mv_lines(lyrics, duration=0.0):
    """把歌词切成乐句时间轴：[{idx,text,start,end,duration}]。

    支持 LRC（[mm:ss.xx]，同一行可多个时间戳）与纯文本（按字数比例分配整曲时长）。
    """
    raw = [l.strip() for l in str(lyrics or "").replace("\r", "").split("\n") if l.strip()]
    if not raw:
        return []
    try:
        dur = float(duration or 0)
    except Exception:
        dur = 0.0
    has_ts = any(_LRC_RE.match(l) for l in raw)
    items = []
    if has_ts:
        entries = []
        for l in raw:
            m = re.match(r"^((?:\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$", l)
            if not m:
                continue
            text = m.group(2).strip()
            for mm, ss in _LRC_RE.findall(m.group(1)):
                entries.append((_lrc_sec(mm, ss), text))
        entries.sort(key=lambda x: x[0])
        for i, (st, text) in enumerate(entries):
            en = entries[i + 1][0] if i + 1 < len(entries) else max(st + 2.0, dur or (st + 4.0))
            if not text:
                continue  # 末尾/间奏的纯时间戳行只作为上一句的结束边界
            items.append({"text": text, "start": st, "end": en})
    else:
        total = dur if dur > 0 else max(15.0, len(raw) * 4.0)
        weights = [max(1, len(re.sub(r"\s+", "", l))) for l in raw]
        s = float(sum(weights)) or 1.0
        acc = 0.0
        for text, w in zip(raw, weights):
            st = acc
            acc += total * w / s
            items.append({"text": text, "start": st, "end": acc})
    out = []
    for i, it in enumerate(items, 1):
        st = max(0.0, float(it["start"]))
        en = max(st + 1.0, float(it["end"]))
        if dur > 0:
            en = min(en, max(dur, st + 1.0))
        out.append({
            "idx": i,
            "text": it["text"],
            "start": round(st, 2),
            "end": round(en, 2),
            "duration": max(2, int(round(en - st))),
        })
    return out


def _mv_title(text, idx=1):
    t = _LRC_RE.sub("", str(text or "")).strip()
    t = re.sub(r"^[（(【\[].*?[）)】\]]", "", t).strip() or t
    t = re.sub(r"\s+", " ", t)
    return (t[:12] or ("乐句 %d" % idx))


# ---------------- 上传原曲 ----------------
@router.post("/api/uploads/audio")
async def upload_audio(file: UploadFile = File(...)):
    name = os.path.basename(file.filename or "song.mp3")
    ext = os.path.splitext(name)[1].lower()
    if ext not in AUDIO_EXT:
        raise HTTPException(400, "仅支持音频文件：" + " / ".join(e[1:].upper() for e in AUDIO_EXT))
    data = await file.read()
    if not data:
        raise HTTPException(400, "上传的音频是空文件")
    if len(data) > MAX_AUDIO:
        raise HTTPException(400, "音频文件不能超过 40 MB")
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    fn = "s_%d_%s%s" % (int(time.time() * 1000), uuid.uuid4().hex[:6], ext)
    fp = os.path.join(UPLOAD_DIR, fn)
    with open(fp, "wb") as f:
        f.write(data)
    dur = _probe_dur(fp)
    return {"url": "/media/uploads/" + fn, "name": name, "file": fn, "size": len(data), "duration": dur}


# ---------------- AI 编剧：大纲 / 剧本 ----------------
OUTLINE_SYS = """你是资深短剧 / 漫剧总编剧与策划。根据用户给的想法，设计一部可连续拍摄的短剧大纲。
严格只输出 JSON（不要解释、不要 markdown 代码块），结构如下：
{"title":"剧名（<=12字，有钩子）","logline":"一句话卖点（<=40字）","synopsis":"故事梗概（150-260字，交代主角、核心冲突、金手指或反转、结局走向）","characters":[{"name":"角色名","role":"主角/反派/配角","desc":"身份、性格、动机、与主角关系（<=40字）"}],"episodes":[{"no":1,"title":"本集标题（<=12字）","summary":"本集剧情（80-150字，含开场钩子、冲突升级、结尾悬念）"}]}
要求：
- 集数与用户要求一致，一集一个清晰钩子，结尾必须留悬念；节奏快，前 3 秒抓人。
- characters 给 3-6 个主要角色。
- 全部用中文（除用户指定语言），不要写分镜、不要写提示词。"""


def _author_skills_text(pid, stage, text):
    """AI 编剧阶段自动挂载 author 类写法 SKILL（大纲 / 写剧本 / 续卷开篇）；失败不影响主流程。"""
    try:
        from .. import write_skills as _wsk
        res = _wsk.resolve_author(pid=pid or "", stage=stage, text=text or "")
        return res.get("text") or ""
    except Exception:
        return ""


@router.post("/api/wizard/outline")
async def wizard_outline(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    idea = str(b.get("idea") or "").strip()
    if len(idea) < 2:
        raise HTTPException(400, "请先写下故事梗概或想法（至少 2 个字）")
    genre = str(b.get("genre") or "").strip()[:24]
    style = str(b.get("style") or "").strip()[:40]
    eps = _clamp_int(b.get("episodes"), 1, 60, 10)
    ep_dur = _clamp_int(b.get("episode_duration"), 30, 300, 90)
    _tid = _llm_task("", "wizard_outline", "AI 编剧：生成大纲", {"episodes": eps})
    user = "【故事想法】%s\n【题材】%s\n【画风】%s\n【目标集数】%d 集\n【每集时长】约 %d 秒\n请输出完整大纲 JSON。" % (
        idea[:4000], genre or "不限", style or "不限", eps, ep_dur)
    _ask_text = _author_skills_text(str(b.get("project_id") or ""), "outline", idea + " " + genre + " " + style)
    _sys_outline = OUTLINE_SYS + (("\n\n" + _ask_text) if _ask_text else "")
    msgs = [{"role": "system", "content": _sys_outline}, {"role": "user", "content": user}]
    try:
        text = await _ask(msgs, temperature=0.7, max_tokens=6000)
    except HTTPException:
        _llm_fail(_tid, "未配置写作模型")
        raise
    except Exception as e:
        _llm_fail(_tid, "生成大纲失败：%s" % str(e)[:160])
        raise HTTPException(500, "生成大纲失败：%s" % str(e)[:160])
    _chk_cancel(_tid)
    try:
        data = extract_json(_strip_fence(text))
        if not isinstance(data, dict):
            raise ValueError("not object")
    except Exception as e:
        _llm_fail(_tid, "大纲解析失败：%s" % str(e)[:100])
        raise HTTPException(500, "模型返回的大纲无法解析，请重试或换一个模型")
    chars = []
    for c in (data.get("characters") or [])[:10]:
        if isinstance(c, dict) and (c.get("name") or c.get("desc")):
            chars.append({"name": str(c.get("name") or "").strip()[:20], "role": str(c.get("role") or "").strip()[:12],
                          "desc": str(c.get("desc") or "").strip()[:120]})
    eps_out = []
    for i, e in enumerate((data.get("episodes") or [])[:60], 1):
        if isinstance(e, dict):
            title = str(e.get("title") or "").strip()[:30]
            summary = str(e.get("summary") or e.get("content") or "").strip()[:600]
            if title or summary:
                eps_out.append({"no": _clamp_int(e.get("no"), 1, 60, i), "title": title, "summary": summary})
        elif isinstance(e, str) and e.strip():
            eps_out.append({"no": i, "title": "", "summary": e.strip()[:600]})
    outline = {
        "title": str(data.get("title") or "").strip()[:24] or "未命名短剧",
        "logline": str(data.get("logline") or "").strip()[:80],
        "synopsis": str(data.get("synopsis") or "").strip()[:800],
        "characters": chars,
        "episodes": eps_out,
    }
    if not outline["synopsis"] and not outline["episodes"]:
        _llm_fail(_tid, "模型没有返回有效大纲")
        raise HTTPException(500, "模型没有返回有效大纲，请重试")
    _llm_done(_tid, {"title": outline["title"], "episodes": len(outline["episodes"]), "characters": len(chars)})
    return {"ok": True, "outline": outline}


SCRIPT_SYS = """你是资深短剧编剧。按给定的项目创意、主要人物和分集大纲，写出可直接拆段分镜的剧本正文。
严格只输出剧本正文（不要解释、不要 JSON、不要 markdown 代码块），格式：
第1集 本集标题
场景1｜地点｜日/夜｜内/外
△画面与动作描述（具体到人物位置、动作、表情、光线、氛围）
角色名：台词（括号写语气或动作提示）
角色名（动作）：台词
要求：
- 每个场景以「场景N｜地点｜日/夜｜内/外」开头；动作行以 △ 开头；台词写成「角色名：台词」。
- 画面感强，动作与台词交替推进，少用旁白；前 3 秒必须出现冲突或钩子。
- 只写中文（除用户指定语言），不要写镜头编号、不要写 AI 提示词、不要出现「以下是剧本」之类的话。
- 目标只写第一场：约 500-900 字、2-4 个动作节拍，结尾停在悬念处。
- 目标写完整第一集：约 1200-2200 字、3-5 场戏，结尾留强钩子。"""


@router.post("/api/wizard/script")
async def wizard_script(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    idea = str(b.get("idea") or "").strip()
    outline = b.get("outline") if isinstance(b.get("outline"), dict) else {}
    if not idea and not outline:
        raise HTTPException(400, "缺少故事想法或大纲")
    scope = "episode" if str(b.get("scope") or "") == "episode" else "scene"
    ep_no = _clamp_int(b.get("episode_index"), 1, 60, 1)
    genre = str(b.get("genre") or "").strip()[:24]
    style = str(b.get("style") or "").strip()[:40]
    title = str(outline.get("title") or "").strip()[:40]
    chars = "\n".join("- %s（%s）：%s" % (c.get("name") or "", c.get("role") or "", c.get("desc") or "")
                      for c in (outline.get("characters") or [])[:8] if isinstance(c, dict))
    eps = outline.get("episodes") or []
    cur_ep = None
    for i, e in enumerate(eps, 1):
        if isinstance(e, dict) and int(e.get("no") or i) == ep_no:
            cur_ep = e
            break
    ep_lines = "\n".join("第%s集 %s：%s" % (e.get("no") or i, e.get("title") or "", e.get("summary") or "")
                         for i, e in enumerate(eps[:20], 1) if isinstance(e, dict))
    task_txt = ("只写第%d集的第一场（约 500-900 字，结尾留悬念），以「场景1｜地点｜日/夜｜内/外」开头，标题行写「第%d集 %s」。"
                % (ep_no, ep_no, (cur_ep or {}).get("title") or ""))
    if scope == "episode":
        task_txt = "写完整的第%d集（约 1200-2200 字，3-5 场戏，结尾留强钩子），标题行写「第%d集 %s」。" % (
            ep_no, ep_no, (cur_ep or {}).get("title") or "")
    _tid = _llm_task("", "wizard_script", "AI 编剧：写%s" % ("第一场" if scope == "scene" else "第一集"), {"scope": scope})
    user = "\n".join([
        "【故事想法】" + (idea[:2000] or "（见大纲）"),
        "【题材】" + (genre or "不限"),
        "【画风】" + (style or "不限"),
        "【剧名】" + (title or "未命名"),
        "【一句话卖点】" + str(outline.get("logline") or "")[:200],
        "【故事梗概】" + str(outline.get("synopsis") or "")[:1200],
        "【主要人物】\n" + (chars or "（未提供）"),
        "【分集大纲】\n" + (ep_lines or "（未提供）"),
        "【本集大纲】" + ("第%d集 %s：%s" % (ep_no, (cur_ep or {}).get("title") or "", (cur_ep or {}).get("summary") or "")),
        "【本次任务】" + task_txt,
    ])
    _ask_text = _author_skills_text(str(b.get("project_id") or ""), "script", (idea + " " + chars + " " + ep_lines)[:2500])
    _sys_script = SCRIPT_SYS + (("\n\n" + _ask_text) if _ask_text else "")
    msgs = [{"role": "system", "content": _sys_script}, {"role": "user", "content": user}]
    try:
        text = await _ask(msgs, temperature=0.75, max_tokens=6000)
    except HTTPException:
        _llm_fail(_tid, "未配置写作模型")
        raise
    except Exception as e:
        _llm_fail(_tid, "写剧本失败：%s" % str(e)[:160])
        raise HTTPException(500, "写剧本失败：%s" % str(e)[:160])
    _chk_cancel(_tid)
    content = _strip_fence(text).strip()
    if not content:
        _llm_fail(_tid, "模型没有返回剧本内容")
        raise HTTPException(500, "模型没有返回剧本内容，请重试")
    _llm_done(_tid, {"scope": scope, "words": len(content)})
    return {"ok": True, "content": content, "scope": scope, "title": (cur_ep or {}).get("title") or title or "第1集", "words": len(content)}


# ---------------- 建项（三入口共用） ----------------
def _save_segments(pid, sid, segs):
    now_i = int(time.time())
    db.execute("DELETE FROM script_segments WHERE script_id=?", (sid,))
    for sg in segs:
        db.execute(
            "INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (db.uid(), pid, sid, sg["idx"], str(sg.get("title") or "")[:20], sg.get("content") or "",
             int(sg.get("duration") or 0), "待制作", now_i))


@router.post("/api/wizard/create")
async def wizard_create(req: Request):
    from .segments import _seg_build, _seg_ensure, _seg_prune_transitions, _seg_shot_sync
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    mode = str(b.get("mode") or "").strip()
    if mode not in _MODES:
        raise HTTPException(400, "未知的建项入口")
    script_in = b.get("script") if isinstance(b.get("script"), dict) else {}
    mv_in = b.get("mv") if isinstance(b.get("mv"), dict) else {}
    content = str(script_in.get("content") or "").strip()
    name = str(b.get("name") or "").strip()[:80]
    if mode == "import":
        if not content:
            raise HTTPException(400, "原文内容为空，无法创建项目")
        name = name or str(script_in.get("title") or "").strip() or "导入原文项目"
    elif mode == "ai":
        if not content:
            raise HTTPException(400, "剧本正文为空，无法创建项目")
        name = name or str((b.get("plan") or {}).get("projectName") or "").strip() or "AI 编剧项目"
    else:
        if not str(mv_in.get("audio_url") or "").strip():
            raise HTTPException(400, "请先选择并上传原曲")
        if not script_in.get("content") and mv_in.get("lyrics"):
            content = str(mv_in.get("lyrics") or "").strip()
        name = name or os.path.splitext(str(mv_in.get("audio_name") or "未命名MV"))[0][:60] or "未命名 MV"
    desc = str(b.get("description") or "").strip()[:500]

    pid = db.uid()
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, name, desc, "", t, t))
    try:
        kb_sync.on_project_created(pid)
    except Exception:
        pass

    plan_in = b.get("plan") if isinstance(b.get("plan"), dict) else {}
    plan_clean = {k: v for k, v in plan_in.items() if k in _PLAN_KEYS}
    if plan_clean:
        try:
            plan_clean.setdefault("projectName", name)
            plan_store.save(pid, plan_clean, note="新建向导", make_version=False)
        except Exception:
            pass

    try:
        _seg_ensure()
    except Exception:
        pass

    script_row, segs, mv_meta = None, [], None
    if mode in ("import", "ai"):
        sid = db.uid()
        raw_title = str(script_in.get("title") or name).strip()
        title = _ep_title(raw_title)
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   (sid, pid, title[:80], content, t, t))
        try:
            kb_sync.sync_script(sid)
        except Exception:
            pass
        script_row = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
        if b.get("parse", True):
            segs = _seg_build(content)
            if segs:
                _save_segments(pid, sid, segs)
                try:
                    _seg_shot_sync(pid)
                    _seg_prune_transitions(pid, True)
                    kb_sync.sync_storyboard(pid)
                except Exception:
                    pass
    else:
        duration = float(mv_in.get("duration") or 0) or 0.0
        audio_url = str(mv_in.get("audio_url") or "").strip()
        audio_name = str(mv_in.get("audio_name") or "").strip() or "原曲"
        lyrics = str(mv_in.get("lyrics") or script_in.get("content") or "").strip()
        lines = mv_lines(lyrics, duration)
        if not lines:
            total = duration if duration > 0 else 15.0
            lines = [{"idx": 1, "text": name, "start": 0.0, "end": round(total, 2), "duration": max(2, int(round(total)))}]
        if not duration:
            duration = float(lines[-1]["end"] or 0)
        sid = db.uid()
        title = name[:80]
        script_content = lyrics or ("（器乐 · 无歌词）%s" % name)
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   (sid, pid, title, script_content, t, t))
        try:
            kb_sync.sync_script(sid)
        except Exception:
            pass
        script_row = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
        segs = [{"idx": ln["idx"], "title": _mv_title(ln["text"], ln["idx"]), "content": ln["text"], "duration": ln["duration"]} for ln in lines]
        _save_segments(pid, sid, segs)
        try:
            _seg_shot_sync(pid)
            _seg_prune_transitions(pid, True)
            kb_sync.sync_storyboard(pid)
        except Exception:
            pass
        mv_meta = {"audio": audio_url, "audioName": audio_name, "duration": round(duration, 2), "lyrics": lyrics,
                   "lines": lines, "createdAt": db.now()}
        try:
            db.set_setting("mv_" + pid, mv_meta)
        except Exception:
            pass
        try:
            if audio_url.startswith("/media/uploads/"):
                fn = audio_url.split("/media/uploads/", 1)[1]
                fp = os.path.join(UPLOAD_DIR, fn)
                size = os.path.getsize(fp) if os.path.isfile(fp) else 0
                add_asset(pid, "audio", audio_name, "uploads/" + fn, "", {
                    "category": "audio", "source": "mv", "size": size, "duration": round(duration, 2)})
        except Exception:
            pass

    db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
    shot_n = 0
    try:
        shot_n = (db.one("SELECT COUNT(*) n FROM shots WHERE project_id=?", (pid,)) or {}).get("n") or 0
    except Exception:
        shot_n = 0
    try:
        kb_sync.sync_storyboard(pid)
    except Exception:
        pass
    return {"ok": True, "mode": mode, "project": db.one("SELECT * FROM projects WHERE id=?", (pid,)),
            "script": script_row, "segments": len(segs), "shots": shot_n, "mv": mv_meta}


# ---------------- 续卷交接：交接单列表 + 用交接单新建续卷项目 ----------------
_HANDOFF_ASPECTS = ("16:9", "9:16", "1:1", "4:3", "3:4", "21:9")
_BIBLE_KEYS = ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events")


@router.get("/api/handoffs")
def list_handoffs():
    """所有已生成续卷交接单的项目（供新建项目向导的「续卷交接」入口选择）。"""
    ps = db.query("SELECT id, name FROM projects ORDER BY COALESCE(pinned,0) DESC, updated_at DESC") or []
    out = []
    for p in ps:
        h = db.get_setting("handoff_" + p["id"], None)
        if not isinstance(h, dict) or not str(h.get("text") or "").strip():
            continue
        src = h.get("source") if isinstance(h.get("source"), dict) else {}
        story = h.get("story") if isinstance(h.get("story"), dict) else {}
        b = db.get_setting("bible_" + p["id"], {}) or {}
        bc = {k: len(b.get(k) or []) for k in _BIBLE_KEYS} if isinstance(b, dict) else {}
        out.append({
            "project_id": p["id"], "project_name": p.get("name") or src.get("title") or "未命名项目",
            "at": src.get("at") or 0, "episode": src.get("episode") or 0, "episodeTitle": src.get("episodeTitle") or "",
            "totalEpisodes": src.get("totalEpisodes") or 0, "engine": h.get("engine") or "", "edited": bool(h.get("edited")),
            "chars": len(str(h.get("text") or "")),
            "summary": re.sub(r"\s+", " ", str(h.get("text") or "").strip())[:180],
            "note": str(story.get("note") or ""),
            "has_bible": bool(bc and any(bc.values())),
            "bible_counts": {"people": bc.get("people", 0), "threads": bc.get("threads", 0), "rules": bc.get("worldRules", 0),
                             "locations": bc.get("locations", 0), "events": bc.get("events", 0)},
        })
    return {"ok": True, "handoffs": out}


HANDOFF_SCRIPT_SYS = """你是资深短剧编剧。这是一部剧集的新一卷（续卷）。根据上卷交接单，写出新卷第 1 集的第一场（约 500-900 字）。
严格只输出剧本正文（不要解释、不要 JSON、不要 markdown 代码块），格式：
第1集 标题
场景1｜地点｜日/夜｜内/外
△画面与动作描述（具体到人物位置、动作、表情、光线、氛围）
角色名：台词
要求：
- 开头前 3 秒承接上卷结尾留下的悬念，并尽快抛出新的冲突或新目标。
- 不要重复上卷已经发生的剧情，不要把交接单改写成剧本。
- 尽量沿用交接单中的主要人物与设定，不新增与设定冲突的人物。
- 只写第一场（约 500-900 字，2-4 个动作节拍），结尾停在新的悬念处。
- 只写中文（专有名词除外）。"""


@router.post("/api/wizard/from-handoff")
async def wizard_from_handoff(req: Request):
    from .segments import _seg_build, _seg_ensure, _seg_prune_transitions, _seg_shot_sync
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    src_pid = str(b.get("source_pid") or "").strip()
    handoff = b.get("handoff") if isinstance(b.get("handoff"), dict) else None
    src_proj = db.one("SELECT id, name FROM projects WHERE id=?", (src_pid,)) if src_pid else None
    if src_pid:
        if not src_proj:
            raise HTTPException(404, "上卷项目不存在")
        handoff = db.get_setting("handoff_" + src_pid, None)
    if not isinstance(handoff, dict) or not str(handoff.get("text") or "").strip():
        raise HTTPException(400, "还没有续卷交接单：请先在上卷项目的「故事档案 → 续卷交接」里生成交接单")
    if handoff.get("format") not in (None, "miseva-series-handoff"):
        raise HTTPException(400, "交接单格式不正确（需要 miseva-series-handoff）")
    src_meta = handoff.get("source") if isinstance(handoff.get("source"), dict) else {}
    src_title = str((src_proj or {}).get("name") or src_meta.get("title") or "上卷").strip()[:60]
    ep_no = int(src_meta.get("episode") or 0)
    ep_title = str(src_meta.get("episodeTitle") or "").strip()
    text = str(handoff.get("text") or "").strip()
    name = str(b.get("name") or "").strip()[:80] or ("《%s》· 续卷" % src_title)[:80]
    import_bible = b.get("import_bible", True) is not False
    import_plan = b.get("import_plan", True) is not False
    write_scene = b.get("write_scene", True) is not False

    pid = db.uid()
    t = db.now()
    desc = ("续卷 · 接《%s》" % src_title) + (("第%d集 %s" % (ep_no, ep_title)).strip() if ep_no else "")
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, name, desc[:500], "", t, t))
    try:
        kb_sync.on_project_created(pid)
    except Exception:
        pass

    # 1) 带入故事档案（从源项目 bible_<src_pid> 复制：人物 / 关系 / 规则 / 地点 / 道具 / 伏笔 / 所知 / 事件）
    bible_result = {"imported": False, "stats": {}}
    if import_bible and src_pid:
        try:
            from .bible import _clean_bible, _stats
            raw = db.get_setting("bible_" + src_pid, {}) or {}
            cleaned = _clean_bible(raw)
            if any(cleaned.get(k) for k in _BIBLE_KEYS):
                db.set_setting("bible_" + pid, cleaned)
                bible_result = {"imported": True, "stats": _stats(cleaned)}
        except Exception as e:
            bible_result = {"imported": False, "stats": {}, "error": str(e)[:100]}

    # 2) 带入制作约定 + 前情到创作方案（episodeGuide / visualBrief / styleNote / aspect / output）
    plan_result = {}
    if import_plan:
        prod = handoff.get("production") if isinstance(handoff.get("production"), dict) else {}
        plan_body = {"source": "handoff", "projectName": name}
        asp = str(prod.get("aspect") or "")
        if asp in _HANDOFF_ASPECTS:
            plan_body["aspect"] = asp
            plan_body["aspects"] = [asp]
        for k in ("visualBrief", "styleNote", "workType"):
            if str(prod.get(k) or "").strip():
                plan_body[k] = str(prod.get(k)).strip()
        if isinstance(prod.get("output"), dict) and prod.get("output"):
            plan_body["output"] = prod.get("output")
        plan_body["episodeGuide"] = (("【续卷交接】来自《%s》第%s集\n" % (src_title, ep_no or "?")) + text)[:3900]
        try:
            plan_store.save(pid, plan_body, note="续卷交接建项", make_version=False)
            plan_result = {"imported": True, "aspect": plan_body.get("aspect") or "", "source": "handoff"}
        except Exception as e:
            plan_result = {"imported": False, "error": str(e)[:100]}

    # 3) 第 1 集：优先让 AI 按交接单写第一场，失败/未勾选则用开篇占位稿
    people_txt = ""
    if src_pid:
        try:
            sb = db.get_setting("bible_" + src_pid, {}) or {}
            people_txt = "\n".join("- %s%s%s" % (p.get("name") or "", ("（%s）" % p.get("role")) if p.get("role") else "",
                                                   ("：" + (p.get("state") or p.get("identity") or "")) if (p.get("state") or p.get("identity")) else "")
                                   for p in (sb.get("people") or [])[:16] if isinstance(p, dict))
        except Exception:
            people_txt = ""
    engine, content, note = "stub", "", ""
    if write_scene:
        try:
            user = "【上卷交接单】\n%s\n\n%s\n\n请写新卷第 1 集的第一场。" % (text[:6500], ("【上卷主要人物】\n" + people_txt) if people_txt else "")
            _ask_text = _author_skills_text("", "script", text[:1800])
            _sys_handoff = HANDOFF_SCRIPT_SYS + (("\n\n" + _ask_text) if _ask_text else "")
            out = await _ask([{"role": "system", "content": _sys_handoff}, {"role": "user", "content": user}], temperature=0.75, max_tokens=5000)
            c = _strip_fence(out).strip()
            if len(c) >= 60:
                content, engine = c, "ai"
            else:
                note = "模型返回内容过短，已改用开篇占位稿，可到剧本页继续写"
        except HTTPException as e:
            note = "未写开场（%s），已放入开篇占位稿" % str(e.detail)[:80]
        except Exception as e:
            note = "写开场失败（%s），已放入开篇占位稿" % str(e)[:80]
    if not content:
        content = ("第1集 续卷开篇\n场景1｜待定地点｜日｜内\n"
                   "△续卷开篇：承接上卷结尾，请在此处续写新卷第 1 集第一场。\n")

    sid = db.uid()
    stitle = "第1集 续卷开篇"
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (sid, pid, stitle, content, t, t))
    try:
        kb_sync.sync_script(sid)
    except Exception:
        pass
    script_row = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    segs = []
    try:
        _seg_ensure()
        segs = _seg_build(content)
        if segs:
            _save_segments(pid, sid, segs)
            _seg_shot_sync(pid)
            _seg_prune_transitions(pid, True)
            kb_sync.sync_storyboard(pid)
    except Exception:
        pass
    shot_n = 0
    try:
        shot_n = (db.one("SELECT COUNT(*) n FROM shots WHERE project_id=?", (pid,)) or {}).get("n") or 0
    except Exception:
        shot_n = 0
    try:
        db.set_setting("handoff_in_" + pid, {"source_pid": src_pid, "source_title": src_title, "episode": ep_no,
                                             "episodeTitle": ep_title, "at": db.now(), "engine": engine})
    except Exception:
        pass
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
    return {"ok": True, "mode": "handoff", "engine": engine, "note": note,
            "project": db.one("SELECT * FROM projects WHERE id=?", (pid,)), "script": script_row,
            "segments": len(segs), "shots": shot_n, "bible": bible_result, "plan": plan_result,
            "source": {"project_id": src_pid, "name": src_title, "episode": ep_no}}
