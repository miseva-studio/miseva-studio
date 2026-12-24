"""写法 SKILL：按段 / 按镜自动匹配的写作纪律（内置 + 用户自建），可分层开关与注入预览。

与「专家 Skill」（skill_engine，给专家当大脑/工具）不同，写法 SKILL 是直接注入提示词写稿
系统提示的规则条目：base/resident/auto/scene 四类，支持触发器自动匹配、项目→集→段分层覆盖，
生成/修正提示词时注入并在 shots.params.skillReceipt 记录回执。
"""
import json
import re
import time

from . import db, plan_store

SPEC_VERSION = "1.0.0"

KINDS = [
    ("resident", "常驻增强", "启用后每段都注入（可关）"),
    ("auto", "按需自动", "按本段文字/格式命中触发条件才注入"),
    ("scene", "场景写法", "按场景类型（对话/空镜/旁白/转场…）自动匹配"),
]
KIND_LABELS = {k: lb for k, lb, _ in KINDS}
INJECT_AT = [("system_addon", "系统附加（默认）"), ("user_guidance", "用户指令附加"), ("checklist", "检查清单")]
MODES = [("on", "始终开启"), ("auto", "按需自动"), ("off", "关闭")]
TRIGGER_KEYS = ("anyKeywords", "allKeywords", "excludeKeywords", "hasDialogue", "minSpeakers", "formats", "minDuration", "maxDuration")
SKILL_MAX_CHARS = 1000

# ---------------- 内置写法 SKILL（原创简短条目） ----------------
BUILTIN_SKILLS = [
    # ===== 常驻增强 =====
    {"id": "builtin:continuity", "kind": "resident", "mode": "on", "priority": 90, "name": "镜头连续性自检",
     "summary": "跨镜保持服装、发型、道具、站位、光线与动作承接",
     "body": "同一场戏内，人物服装、发型、妆造、道具、站位与左右朝向必须承接上一镜；上一镜结束时的动作、手里拿的东西、伤势与光线方向，下一镜开头要能对上。需要变化时写清变化过程。",
     "triggers": {}},
    {"id": "builtin:visible-action", "kind": "resident", "mode": "on", "priority": 88, "name": "可拍叙事与动作链",
     "summary": "只写拍得到的东西：起始状态→行动→可见结果→反应",
     "body": "按「起始状态 → 行动 → 可见结果 → 反应」写每个镜头，只写摄影机拍得到的东西；心理活动转成表情、动作或声音；区分画内对白、画外音与旁白，不虚构剧本里没有的道具或人物。",
     "triggers": {}},
    {"id": "builtin:dialogue-craft", "kind": "resident", "mode": "on", "priority": 86, "name": "文戏与对白微动作",
     "summary": "说话时看向谁、停顿吸气、听者反应",
     "body": "写对白时补上说话时看向谁、停顿、吸气、攥手等微动作，以及听者的反应；台词保持原句与原说话人，不新增旁白，不改写剧情。",
     "triggers": {}},
    {"id": "builtin:speech-pace", "kind": "resident", "mode": "on", "priority": 84, "name": "对白与旁白语速",
     "summary": "按说话人与语言安排时长，不挤掉台词",
     "body": "按说话人和语言安排时长：常规对白约每秒 4~5 个字，语速快时不超过 6 个字；旁白比本人说话略慢；已有配音或参考音频按实际长度排，不因画面挤掉台词。",
     "triggers": {}},
    {"id": "builtin:compliance", "kind": "resident", "mode": "on", "priority": 82, "name": "过审与高危画面转译",
     "summary": "高危内容用影子、声音、道具、反应镜头交代",
     "body": "遇到血腥、暴力、危险特写等不适合直接呈现的画面，用影子、声音、道具、旁观者反应或镜外留白来交代结果，不写具体伤口、喷血、凶器特写等细节。",
     "triggers": {}},
    {"id": "builtin:audio-layers", "kind": "resident", "mode": "on", "priority": 80, "name": "声音分层纪律",
     "summary": "对白入 <d>，环境声与配乐分开写，画外音给依据",
     "body": "对白只写在 <d>…</d> 内并保留原语言；overall_soundscape 写环境声、动作音效与对白声场；non_diegetic_music 写配乐，不复述台词。画外音或旁白要给出闭口、背对或不在画面内的依据。",
     "triggers": {}},
    # ===== 按需自动 =====
    {"id": "builtin:auto:combat", "kind": "auto", "mode": "auto", "priority": 70, "name": "打戏交锋动作导演",
     "summary": "写清攻防顺序、受力反应与环境联动",
     "body": "打斗镜头写清攻防顺序：谁先出手、如何格挡或闪避、击中后的受力与反应、环境道具被带动的结果；动作短促连贯，招式不重复，不用大段抽象形容。",
     "triggers": {"anyKeywords": ["打斗", "搏斗", "交手", "挥拳", "出拳", "厮杀", "格斗", "战斗", "拳脚", "刀光", "剑气", "对打"]}},
    {"id": "builtin:auto:spatial-scale", "kind": "auto", "mode": "auto", "priority": 68, "name": "体型差与站位锁",
     "summary": "固定高低左右与视线，用构图衬出尺度",
     "body": "体型或位置悬殊时固定相对关系：谁高谁低、谁在画面左/右、视线朝哪里；用低角度或前景小物衬托尺度，切换镜头后保持同一站位与朝向。",
     "triggers": {"anyKeywords": ["身高差", "体型差", "对峙", "俯视", "仰视", "巨人", "巨兽", "巨舰", "高楼", "庞然大物", "居高临下"]}},
    {"id": "builtin:auto:projectile", "kind": "auto", "mode": "auto", "priority": 66, "name": "高速抛射与飞溅轨迹",
     "summary": "写清起点、方向、落点与撞击结果",
     "body": "写清高速物体从哪来、朝哪飞、经过哪里、落在哪里：起点、方向、弧线或直线、落点与撞击结果按时间顺序写，碎片与烟尘随后出现，不凭空改变方向。",
     "triggers": {"anyKeywords": ["飞溅", "碎片", "抛", "扔", "掷", "踢飞", "箭", "子弹", "火星", "砸", "爆裂", "飞出"]}},
    {"id": "builtin:auto:vfx-lock", "kind": "auto", "mode": "auto", "priority": 64, "name": "视觉特效位置与持续态",
     "summary": "锁定特效位置、形态、持续时间与消失方式",
     "body": "特效要写明出现位置（贴在哪个人物/物品上）、颜色形态、持续时间与消失方式；跨镜保持同一位置与形态，特效不遮挡人物关键表情与台词口型。",
     "triggers": {"anyKeywords": ["特效", "光效", "法术", "能量", "火焰", "烟雾", "闪电", "粒子", "冲击波", "光柱", "幻象", "灵光"]}},
    {"id": "builtin:auto:flf", "kind": "auto", "mode": "auto", "priority": 72, "name": "首尾帧过渡运镜",
     "summary": "从首帧状态连续过渡到尾帧状态",
     "body": "首尾帧模式：开头从首帧画面状态出发，结尾落到尾帧画面状态，中间用连续动作链过渡；人物姿势、视线与镜头方向从第一张图自然过渡到最后一张，不突然跳变。",
     "triggers": {"formats": ["fl2va"]}},
    {"id": "builtin:auto:chase", "kind": "auto", "mode": "auto", "priority": 62, "name": "追逐与空间调度",
     "summary": "交代谁追谁、距离变化与路线",
     "body": "追逐段落交代清楚谁追谁、距离变化与路线：用跟拍或侧向移动镜头表现速度，定期给出追赶双方相对位置，环境障碍成为动作的一部分，保持同一空间方向。",
     "triggers": {"anyKeywords": ["追逐", "逃跑", "追赶", "狂奔", "追捕", "追逃", "逃窜", "躲藏"]}},
    {"id": "builtin:auto:closeup", "kind": "auto", "mode": "auto", "priority": 60, "name": "单人特写与情绪表演",
     "summary": "眼神、呼吸、细微动作，镜头稳定或慢推",
     "body": "特写镜头把注意力放在表情与细微动作：眼神看向哪里、呼吸与嘴唇的细小变化、泪光或手部动作；镜头稳定或缓慢推近，背景虚化，不堆叠多余动作。",
     "triggers": {"anyKeywords": ["特写", "近景", "眼泪", "泪光", "凝视", "颤抖", "低语", "哽咽", "崩溃", "眼眶"]}},
    # ===== 场景写法 =====
    {"id": "builtin:scene:two-person-dialogue", "kind": "scene", "mode": "auto", "priority": 56, "name": "双人对白正反打",
     "summary": "过肩正反打、守轴线、带听者反应",
     "body": "两人对话按过肩正反打或中近景交替：保持 180° 轴线和视线方向，说话人开口时给近景或反应镜头，听者反应不可省；每句台词标明说话人。",
     "triggers": {"hasDialogue": True, "anyKeywords": ["对话", "对白", "说", "问", "回答", "告诉", "争吵", "质问", "开口", "低声"]}},
    {"id": "builtin:scene:empty-shot", "kind": "scene", "mode": "auto", "priority": 54, "name": "空镜叙事",
     "summary": "光线、天气、环境细节与镜头运动",
     "body": "空镜先交代空间与气氛：写清光线、天气、环境细节与镜头运动，用静物或环境变化表达情绪，不出现人物；用于铺垫、转场或收尾时说清它承接的情绪。",
     "triggers": {"anyKeywords": ["空镜", "空无一人", "寂静", "无人", "环境", "天空", "雨夜", "清晨", "黄昏"]}},
    {"id": "builtin:scene:voiceover", "kind": "scene", "mode": "auto", "priority": 52, "name": "旁白画面",
     "summary": "旁白/内心独白要交代是否在画面内",
     "body": "旁白/内心独白段落要写清说话人是否在画面内：画外音写明闭口、背对或不在画面内；画面内容与旁白信息互相补充，不逐字复述台词。",
     "triggers": {"anyKeywords": ["旁白", "画外音", "内心独白", "解说", "心声"]}},
    {"id": "builtin:scene:ending-hold", "kind": "scene", "mode": "auto", "priority": 50, "name": "收尾定格",
     "summary": "写清定格姿态、表情、视线与构图",
     "body": "收尾镜头给出明确的结束姿态或定格瞬间：写清人物被定格时的表情、视线与构图，镜头保持稳定或缓慢停住，不再引入新动作。",
     "triggers": {"anyKeywords": ["定格", "停格", "收尾", "最后一镜", "定格画面", "画面定格"]}},
    {"id": "builtin:scene:transition", "kind": "scene", "mode": "auto", "priority": 48, "name": "转场衔接",
     "summary": "动作/视线/光影衔接，闪回标明色差",
     "body": "转场写清承接方式：同场景用动作或视线衔接；时间跳跃用光线、服装或环境变化暗示；闪回/回忆写明与现实场景的色差或画质区分；不凭空新增场景。",
     "triggers": {"anyKeywords": ["转场", "闪回", "回忆", "时间流逝", "淡入", "淡出", "叠化", "切换"]}},
    {"id": "builtin:scene:ensemble", "kind": "scene", "mode": "auto", "priority": 46, "name": "群像与多人物调度",
     "summary": "先整体站位，再逐个点关键反应",
     "body": "多人场景先交代整体站位与人物关系（谁在前、谁在后、看向谁），再用中景到近景逐个点出关键人物反应，避免所有人同时做同一个动作。",
     "triggers": {"anyKeywords": ["群像", "众人", "人群", "围观", "一众人", "队伍", "士兵", "观众"]}},
]

_TRIGGER_STR_LIST = ("anyKeywords", "allKeywords", "excludeKeywords", "formats")
FORMATS = ("t2va", "i2va", "fl2va", "ref2va")


def _ensure():
    try:
        db.execute(
            "CREATE TABLE IF NOT EXISTS write_skills(id TEXT PRIMARY KEY, kind TEXT DEFAULT 'auto', name TEXT DEFAULT '', "
            "summary TEXT DEFAULT '', body TEXT DEFAULT '', triggers TEXT DEFAULT '{}', inject_at TEXT DEFAULT 'system_addon', "
            "mode TEXT DEFAULT 'auto', applies_to TEXT DEFAULT 'all', priority INTEGER DEFAULT 50, builtin INTEGER DEFAULT 0, "
            "enabled INTEGER DEFAULT 1, created_at INTEGER, updated_at INTEGER)"
        )
    except Exception:
        pass


def _now():
    try:
        return int(time.time())
    except Exception:
        return 0


def _clean_triggers(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except Exception:
            raw = {}
    if not isinstance(raw, dict):
        return {}
    out = {}
    for k in TRIGGER_KEYS:
        if k not in raw:
            continue
        v = raw[k]
        if k in _TRIGGER_STR_LIST:
            if isinstance(v, str):
                v = [x.strip() for x in re.split(r"[,，、\n]", v) if x.strip()]
            if isinstance(v, list):
                arr = [str(x).strip()[:40] for x in v if str(x).strip()][:40]
                if arr:
                    out[k] = arr
        elif k == "hasDialogue":
            if isinstance(v, bool):
                out[k] = v
            elif isinstance(v, str) and v in ("true", "1", "yes", "是"):
                out[k] = True
            elif isinstance(v, str) and v in ("false", "0", "no", "否"):
                out[k] = False
        elif k == "minSpeakers":
            try:
                n = int(v)
                if n > 0:
                    out[k] = n
            except Exception:
                pass
        elif k in ("minDuration", "maxDuration"):
            try:
                n = float(v)
                if n > 0:
                    out[k] = n
            except Exception:
                pass
    return out


def _public(d):
    t = d.get("triggers")
    if isinstance(t, str):
        try:
            t = json.loads(t or "{}")
        except Exception:
            t = {}
    return {
        "id": d.get("id"), "kind": d.get("kind") or "auto", "kind_label": KIND_LABELS.get(d.get("kind") or "auto", ""),
        "name": d.get("name") or "", "summary": d.get("summary") or "", "body": d.get("body") or "",
        "triggers": t if isinstance(t, dict) else {},
        "inject_at": d.get("inject_at") or "system_addon", "mode": d.get("mode") or "auto",
        "applies_to": d.get("applies_to") or "all", "priority": int(d.get("priority") or 50),
        "builtin": bool(d.get("builtin")), "enabled": bool(d.get("enabled", 1)),
        "created_at": d.get("created_at"), "updated_at": d.get("updated_at"),
    }


def all_skills():
    """内置 + 用户自建（按优先级降序）。"""
    _ensure()
    out = []
    builtin_ids = set()
    for s in BUILTIN_SKILLS:
        d = dict(s)
        d["builtin"] = True
        d["enabled"] = 1
        d["inject_at"] = d.get("inject_at") or "system_addon"
        d["applies_to"] = d.get("applies_to") or "all"
        out.append(_public(d))
        builtin_ids.add(d["id"])
    try:
        rows = db.query("SELECT * FROM write_skills ORDER BY created_at ASC") or []
    except Exception:
        rows = []
    for r in rows:
        d = dict(r)
        if d.get("id") in builtin_ids:
            continue
        out.append(_public(d))
    out.sort(key=lambda x: (-int(x.get("priority") or 50), 0 if x.get("builtin") else 1, x.get("id") or ""))
    return out


def catalog_public():
    return {"spec_version": SPEC_VERSION, "kinds": [{"key": k, "label": lb, "desc": ds} for k, lb, ds in KINDS],
            "inject_at": [{"key": k, "label": lb} for k, lb in INJECT_AT],
            "modes": [{"key": k, "label": lb} for k, lb in MODES],
            "trigger_keys": list(TRIGGER_KEYS), "skills": all_skills()}


def save_user_skill(body):
    _ensure()
    b = body if isinstance(body, dict) else {}
    sid = str(b.get("id") or "").strip()
    if sid and not sid.startswith("u:"):
        raise ValueError("内置写法 SKILL 不可改写，请另建一条用户写法")
    if not sid:
        sid = "u:" + db.uid()
    kind = str(b.get("kind") or "auto").strip()
    if kind not in [k for k, _, _ in KINDS]:
        kind = "auto"
    name = str(b.get("name") or "").strip()[:40]
    if not name:
        raise ValueError("请填写名称")
    summary = str(b.get("summary") or "").strip()[:160]
    body_txt = str(b.get("body") or "").strip()[:4000]
    if not body_txt:
        raise ValueError("请填写写法正文")
    triggers = _clean_triggers(b.get("triggers"))
    inject_at = str(b.get("inject_at") or "system_addon")
    if inject_at not in [k for k, _ in INJECT_AT]:
        inject_at = "system_addon"
    mode = str(b.get("mode") or "auto")
    if mode not in [k for k, _ in MODES]:
        mode = "auto"
    applies_to = str(b.get("applies_to") or "all").strip()[:40] or "all"
    try:
        priority = max(0, min(100, int(b.get("priority") or 50)))
    except Exception:
        priority = 50
    enabled = 0 if b.get("enabled") is False else 1
    ts = _now()
    exists = db.one("SELECT id, created_at FROM write_skills WHERE id=?", (sid,))
    if exists:
        db.execute("UPDATE write_skills SET kind=?, name=?, summary=?, body=?, triggers=?, inject_at=?, mode=?, applies_to=?, priority=?, enabled=?, updated_at=? WHERE id=?",
                   (kind, name, summary, body_txt, json.dumps(triggers, ensure_ascii=False), inject_at, mode, applies_to, priority, enabled, ts, sid))
    else:
        db.execute("INSERT INTO write_skills(id,kind,name,summary,body,triggers,inject_at,mode,applies_to,priority,builtin,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (sid, kind, name, summary, body_txt, json.dumps(triggers, ensure_ascii=False), inject_at, mode, applies_to, priority, 0, enabled, ts, ts))
    return _public(db.one("SELECT * FROM write_skills WHERE id=?", (sid,)) or {})


def delete_user_skill(sid):
    _ensure()
    sid = str(sid or "")
    if not sid.startswith("u:"):
        raise ValueError("内置写法 SKILL 不可删除（可关闭或改为按需）")
    db.execute("DELETE FROM write_skills WHERE id=?", (sid,))
    return {"ok": True}


# ---------------- 分层设置（项目 → 本集 → 本段） ----------------
def _clean_modes(modes, valid_ids=None):
    out = {}
    if not isinstance(modes, dict):
        return out
    for k, v in modes.items():
        k = str(k)[:80]
        v = str(v)
        if v not in ("on", "off", "auto", "inherit"):
            continue
        if valid_ids is not None and k not in valid_ids:
            continue
        out[k] = v
    return out


def get_layers(pid="", script_id="", shot_id=""):
    raw = plan_store.load(pid) if pid else {}
    proj = raw.get("skillSettings") if isinstance(raw.get("skillSettings"), dict) else {}
    eps = raw.get("epSkillSettings") if isinstance(raw.get("epSkillSettings"), dict) else {}
    ep = eps.get(str(script_id)) if script_id and isinstance(eps.get(str(script_id)), dict) else {}
    seg = {}
    if shot_id:
        try:
            shot = db.one("SELECT params FROM shots WHERE id=?", (shot_id,))
            p = json.loads((shot or {}).get("params") or "{}")
            seg = p.get("skillOverride") if isinstance(p.get("skillOverride"), dict) else {}
        except Exception:
            seg = {}
    return {"project": proj if isinstance(proj, dict) else {}, "episode": ep if isinstance(ep, dict) else {}, "segment": seg if isinstance(seg, dict) else {}}


def save_override(pid="", scope="project", script_id="", shot_id="", modes=None):
    """把本层开关写入：project/episode → plan_<pid>；segment → shots.params.skillOverride。"""
    _ensure()
    valid = {s["id"] for s in all_skills()}
    modes = _clean_modes(modes, valid)
    if scope == "segment":
        if not shot_id:
            raise ValueError("缺少 shot_id")
        shot = db.one("SELECT params FROM shots WHERE id=?", (shot_id,))
        if not shot:
            raise ValueError("镜头不存在")
        try:
            p = json.loads(shot.get("params") or "{}")
        except Exception:
            p = {}
        if not isinstance(p, dict):
            p = {}
        cur = p.get("skillOverride") if isinstance(p.get("skillOverride"), dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v == "inherit":
                continue
            cur[k] = v
        p["skillOverride"] = cur
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), shot_id))
        return {"ok": True, "scope": "segment", "layers": get_layers(pid, script_id, shot_id)}
    raw = plan_store.load(pid)
    if scope == "episode":
        if not script_id:
            raise ValueError("缺少 script_id")
        eps = raw.get("epSkillSettings") if isinstance(raw.get("epSkillSettings"), dict) else {}
        eps = dict(eps)
        cur = eps.get(script_id) if isinstance(eps.get(script_id), dict) else {}
        cur = cur if isinstance(cur, dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v != "inherit":
                cur[k] = v
        eps[script_id] = cur
        raw["epSkillSettings"] = eps
    else:
        cur = raw.get("skillSettings") if isinstance(raw.get("skillSettings"), dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v != "inherit":
                cur[k] = v
        raw["skillSettings"] = cur
    db.set_setting("plan_" + str(pid or ""), raw)
    return {"ok": True, "scope": scope, "layers": get_layers(pid, script_id, shot_id)}


def merged_modes(layers, skills):
    out = {}
    p, e, s = layers.get("project") or {}, layers.get("episode") or {}, layers.get("segment") or {}
    for sk in skills:
        sid = sk["id"]
        m = s.get(sid) or e.get(sid) or p.get(sid) or sk.get("mode") or "auto"
        out[sid] = m if m in ("on", "off", "auto") else "auto"
    return out


def effective_settings(pid="", script_id="", shot_id=""):
    layers = get_layers(pid, script_id, shot_id)
    skills = all_skills()
    return {"modes": merged_modes(layers, skills), "layers": layers, "skills": [{"id": s["id"], "mode": merged_modes(layers, [s])[s["id"]], "default_mode": s["mode"]} for s in skills]}


# ---------------- 触发匹配 ----------------
_DIALOGUE_LINE = re.compile(r"^\s*[^\n：:]{1,12}(?:（[^）]*）|\([^)]*\))?[:：]", re.M)
_SPEAKER_TAG = re.compile(r"\((S\d+)\)")
_DUR_RE = re.compile(r"(\d+(?:\.\d+)?)")


def _dur(text):
    m = _DUR_RE.search(str(text or ""))
    try:
        return float(m.group(1)) if m else 0.0
    except Exception:
        return 0.0


def build_facts(text="", shot=None, segment=None, script=None, plan=None):
    shot = shot if isinstance(shot, dict) else {}
    segment = segment if isinstance(segment, dict) else {}
    parts = [str(text or "")]
    for k in ("title", "scene", "description", "dialogue", "camera", "prompt"):
        if shot.get(k):
            parts.append(str(shot.get(k)))
    if segment.get("content"):
        parts.append(str(segment.get("content"))[:4000])
    full = " ".join(parts)
    dialogue = str(shot.get("dialogue") or "")
    if not dialogue and segment.get("content"):
        # 粗判：剧本里出现对白行
        dialogue = "\n".join(_DIALOGUE_LINE.findall(segment.get("content") or "")[:6]) if _DIALOGUE_LINE.search(segment.get("content") or "") else ""
    tags = set(_SPEAKER_TAG.findall(full))
    speakers = len(tags)
    if not speakers:
        lines = [x for x in _DIALOGUE_LINE.findall(dialogue or "") if x]
        speakers = len(set(lines))
    has_dialogue = bool(dialogue.strip()) or bool(tags) or ("<d>" in full)
    fmt = str((plan or {}).get("format") or "").strip().lower()
    dur = _dur(shot.get("duration")) or _dur(segment.get("duration"))
    return {"text": full, "text_l": full.lower(), "hasDialogue": has_dialogue, "speakers": speakers,
            "format": fmt, "duration": dur}


def trigger_match(skill, facts):
    trig = skill.get("triggers") or {}
    if not isinstance(trig, dict) or not trig:
        return True, ["无触发条件（启用即生效）"]
    hits = []
    low = facts.get("text_l") or ""
    if trig.get("anyKeywords"):
        h = [k for k in trig["anyKeywords"] if str(k).lower() in low]
        if not h:
            return False, []
        hits.append("命中关键词：" + "、".join(h[:4]))
    if trig.get("allKeywords"):
        miss = [k for k in trig["allKeywords"] if str(k).lower() not in low]
        if miss:
            return False, []
        hits.append("全部关键词命中")
    if trig.get("excludeKeywords"):
        bad = [k for k in trig["excludeKeywords"] if str(k).lower() in low]
        if bad:
            return False, []
    if "hasDialogue" in trig and bool(trig.get("hasDialogue")) != bool(facts.get("hasDialogue")):
        return False, []
    if trig.get("hasDialogue") is True:
        hits.append("本段有对白")
    if trig.get("minSpeakers"):
        try:
            if int(facts.get("speakers") or 0) < int(trig["minSpeakers"]):
                return False, []
            hits.append("说话人≥%d" % int(trig["minSpeakers"]))
        except Exception:
            pass
    if trig.get("formats"):
        if str(facts.get("format") or "") not in [str(x).lower() for x in trig["formats"]]:
            return False, []
        hits.append("格式=" + str(facts.get("format")))
    if trig.get("minDuration"):
        if float(facts.get("duration") or 0) < float(trig["minDuration"]):
            return False, []
    if trig.get("maxDuration"):
        d = float(facts.get("duration") or 0)
        if d and d > float(trig["maxDuration"]):
            return False, []
    return True, (hits or ["触发条件满足"])


def describe_triggers(trig):
    if not isinstance(trig, dict) or not trig:
        return "无触发条件（启用即生效）"
    parts = []
    if trig.get("anyKeywords"):
        parts.append("任一关键词：" + "、".join(trig["anyKeywords"][:10]))
    if trig.get("allKeywords"):
        parts.append("全部关键词：" + "、".join(trig["allKeywords"][:10]))
    if trig.get("excludeKeywords"):
        parts.append("排除：" + "、".join(trig["excludeKeywords"][:10]))
    if "hasDialogue" in trig:
        parts.append("有对白" if trig.get("hasDialogue") else "无对白")
    if trig.get("minSpeakers"):
        parts.append("说话人≥%s" % trig["minSpeakers"])
    if trig.get("formats"):
        parts.append("格式：" + "/".join(str(x) for x in trig["formats"]))
    if trig.get("minDuration"):
        parts.append("时长≥%ss" % trig["minDuration"])
    if trig.get("maxDuration"):
        parts.append("时长≤%ss" % trig["maxDuration"])
    return "；".join(parts) or "无触发条件"


def resolve(pid="", script_id="", shot_id="", text="", task="prompt", shot=None, segment=None, script=None, plan=None, use_layers=True):
    """计算当前段生效的写法 SKILL：返回 sent/skipped/渲染文本/trace。"""
    try:
        skills = all_skills()
    except Exception:
        skills = []
    layers = get_layers(pid, script_id, shot_id) if use_layers else {}
    modes = merged_modes(layers, skills)
    if plan is None and pid:
        try:
            plan = plan_store.effective(pid, script_id)
        except Exception:
            plan = {}
    facts = build_facts(text=text, shot=shot, segment=segment, script=script, plan=plan)
    sent, skipped = [], []
    for sk in skills:
        sid = sk["id"]
        if not sk.get("enabled", True):
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": "已停用"})
            continue
        mode = modes.get(sid) or sk.get("mode") or "auto"
        if mode == "off":
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": "已关闭"})
            continue
        if mode == "on":
            sent.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "mode": "on", "reason": "手动开启", "priority": sk.get("priority", 50), "body": sk.get("body") or "", "inject_at": sk.get("inject_at") or "system_addon"})
            continue
        ok, hits = trigger_match(sk, facts)
        if ok:
            sent.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "mode": "auto", "reason": "；".join(hits), "priority": sk.get("priority", 50), "body": sk.get("body") or "", "inject_at": sk.get("inject_at") or "system_addon"})
        else:
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": trigger_fail_reason(sk, facts)})
    # 排序：手动开启优先，其次按优先级
    sent.sort(key=lambda x: (0 if x.get("mode") == "on" else 1, -int(x.get("priority") or 50)))
    sys_lines, user_lines, check_lines = [], [], []
    total = 0
    kept = []
    for x in sent:
        line = "- %s：%s" % (x["name"], x["body"])
        if kept and total + len(line) > SKILL_MAX_CHARS:
            skipped.append({"id": x["id"], "name": x["name"], "kind": x["kind"], "reason": "超出本次注入预算，未发送"})
            continue
        total += len(line)
        kept.append(x)
        if x.get("inject_at") == "user_guidance":
            user_lines.append(line)
        elif x.get("inject_at") == "checklist":
            check_lines.append("- [写作 SKILL · %s] %s" % (x["name"], x["body"][:120]))
        else:
            sys_lines.append(line)
    text_out = ""
    if sys_lines:
        text_out = "【写法 SKILL（本段已启用/触发，必须遵守）】\n" + "\n".join(sys_lines)
    return {
        "task": task,
        "facts": {"hasDialogue": facts["hasDialogue"], "speakers": facts["speakers"], "format": facts["format"], "duration": facts["duration"]},
        "sent": [{k: v for k, v in x.items() if k not in ("body",)} for x in sent],
        "skipped": skipped,
        "text": text_out,
        "user_text": ("\n".join(user_lines)) if user_lines else "",
        "checklist": check_lines,
        "chars": len(text_out),
        "modes": modes,
        "layers": layers,
    }


def trigger_fail_reason(skill, facts):
    trig = skill.get("triggers") or {}
    if not isinstance(trig, dict) or not trig:
        return "未触发"
    if trig.get("anyKeywords"):
        return "未命中关键词"
    if "hasDialogue" in trig:
        return "需要%s" % ("对白" if trig.get("hasDialogue") else "无对白")
    if trig.get("formats"):
        return "仅适用格式：" + "/".join(str(x) for x in trig["formats"])
    if trig.get("minSpeakers"):
        return "说话人数不足"
    return "触发条件未满足"


def receipt(result):
    return {
        "at": _now(),
        "version": SPEC_VERSION,
        "sent": [{"id": x.get("id"), "name": x.get("name"), "kind": x.get("kind"), "mode": x.get("mode")} for x in (result.get("sent") or [])],
        "skipped": len(result.get("skipped") or []),
    }
