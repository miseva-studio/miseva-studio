"""规则与预设引擎：把「写作规则 / 预设库 / 检查规则」统一注入各生成接口。

一个入口 compose_prompt_context(task) 供分段、分镜、提示词生成/修正、资产提取/优化共用；
check_text() 执行已启用的内置检查与自定义检查；negative_prompt()/asset_preset_hint() 供资产出图。
"""
import re
import time

from . import db
from .rules import (
    BUILTIN_CHECKS,
    BUILTIN_PRESETS,
    BUILTIN_WRITING_RULES,
    _rules,
)

try:
    from .preset_pack import MODEL_PROFILES
except Exception:
    MODEL_PROFILES = []
_MODEL_BY_ID = {m.get("id"): m for m in MODEL_PROFILES if isinstance(m, dict)}


def get_model_profile(model=None):
    mid = str(model or "h3")
    return _MODEL_BY_ID.get(mid) or _MODEL_BY_ID.get("h3")


def project_model(pid):
    """项目级默认模型：读取创作方案页保存的 plan_<pid>.promptModel，未设置/无效返回空串。"""
    try:
        p = db.get_setting("plan_" + str(pid or ""), {}) or {}
        m = str((p or {}).get("promptModel") or "").strip()
        if m and (not _MODEL_BY_ID or m in _MODEL_BY_ID):
            return m
    except Exception:
        pass
    return ""


def model_profiles():
    out = []
    for m in MODEL_PROFILES:
        if not isinstance(m, dict):
            continue
        out.append({k: m.get(k) for k in ("id", "name", "short", "kind", "lang", "desc", "format", "negative", "rec_presets")})
    return out


def apply_overrides(rules, override=None, model=None):
    """把「本段覆盖 / A-B 指定」应用到设置副本：override 可为 id 列表或 {enabled:[...], model:'...'}。"""
    r = dict(rules or {})
    m = str(model or r.get("prompt_model") or "h3")
    if isinstance(override, list):
        r["enabled_presets"] = [str(x) for x in override if x]
        r["default_preset"] = ""
    elif isinstance(override, dict):
        if isinstance(override.get("enabled"), list):
            r["enabled_presets"] = [str(x) for x in override["enabled"] if x]
            r["default_preset"] = ""
        if override.get("model"):
            m = str(override["model"])
    if _MODEL_BY_ID and m not in _MODEL_BY_ID:
        m = "h3" if "h3" in _MODEL_BY_ID else next(iter(_MODEL_BY_ID))
    return r, m

# 每个生成口吃哪些类别的预设（避免把不相关的预设乱塞进提示词）
TASK_PRESET_CATS = {
    "segments": ["内容模式", "默认写作纪律", "自定义"],
    "storyboard": ["内容模式", "默认写作纪律", "镜头与连续性", "镜头编排", "提示词预设", "动作强度", "武学流派", "写法配方", "自定义"],
    "prompt": ["美学风格", "局部色调", "内容模式", "提示词预设", "模型专用", "默认写作纪律", "镜头编排", "镜头与连续性", "动作强度", "武学流派", "镜头衔接", "写法配方", "自定义"],
    "prompt_fix": ["美学风格", "局部色调", "提示词预设", "模型专用", "默认写作纪律", "镜头编排", "镜头与连续性", "动作强度", "武学流派", "镜头衔接", "写法配方", "自定义"],
    "asset_extract": ["美学风格", "局部色调", "资产卡模板", "资产卡负面词", "资产细节优化", "自定义"],
    "asset_optimize": ["美学风格", "局部色调", "资产卡模板", "资产卡负面词", "资产细节优化", "自定义"],
    "resplit": ["内容模式", "默认写作纪律", "镜头与连续性", "自定义"],
    "chat": ["默认写作纪律", "自定义"],
}

# 每个生成口吃哪些内置写作规则（对应 BUILTIN_WRITING_RULES 的 item id）
TASK_RULE_IDS = {
    "segments": ["conflict", "genre_cn", "genre_overseas", "genre_narration", "genre_other", "dialogue_natural", "vfx_script"],
    "storyboard": ["conflict", "genre_cn", "genre_overseas", "genre_narration", "genre_other", "dialogue_natural", "write_episode", "idea_to_ep", "vfx_script", "h3_t2v", "h3_ref", "shot_continuity"],
    "prompt": ["conflict", "h3_t2v", "h3_ref", "vfx_continuity", "shot_continuity", "optimize"],
    "prompt_fix": ["conflict", "h3_t2v", "h3_ref", "vfx_continuity", "shot_continuity", "optimize"],
    "asset_extract": ["conflict", "ref_extract", "char_desc", "scene_desc", "prop_desc"],
    "asset_optimize": ["conflict", "ref_extract", "char_desc", "scene_desc", "prop_desc", "asset_fill", "asset_rebuild", "asset_design"],
    "resplit": ["conflict", "genre_cn", "genre_overseas", "genre_narration", "genre_other", "dialogue_natural"],
    "chat": ["conflict", "dialogue_natural", "idea_story", "full_outline", "episode_plan", "find_issue", "risk_check", "two_eps"],
}

# 作品类型（创作方案 plan_<pid>.workType）→ 对应作品类型规则；未选时一条也不引用
GENRE_RULE_MAP = {"domestic": "genre_cn", "overseas": "genre_overseas", "narration": "genre_narration", "other": "genre_other"}
GENRE_RULE_IDS = set(GENRE_RULE_MAP.values())
# 创作方案里的动作强度选项 → 对应“动作强度”预设名
ACTION_PRESET_NAME = {"R1": "克制写实", "R2": "强动作打斗", "R3": "玄幻大招"}

BUDGET_CHARS = 7600
_RISK_WORDS = ["自杀", "自残", "血腥", "砍头", "枪杀", "毒品", "色情", "裸体"]
_CHECK_BY_ID = {str(c.get("id")): c for c in BUILTIN_CHECKS}


def _all_presets(rules):
    builtin = [dict(p, builtin=True) for p in BUILTIN_PRESETS if isinstance(p, dict)]
    custom = [dict(p) for p in (rules.get("presets") or []) if isinstance(p, dict)]
    return builtin + custom


def active_presets(rules=None):
    r = rules if rules is not None else _rules()
    ids = []
    dp = r.get("default_preset") or ""
    if dp:
        ids.append(dp)
    for x in (r.get("enabled_presets") or []):
        if x and x not in ids:
            ids.append(x)
    if not ids:
        return []
    byid = {p.get("id"): p for p in _all_presets(r)}
    return [byid[i] for i in ids if i in byid]


def _preset_models(p):
    """预设适用模型：兼容内置的 models 数组与自定义预设的 model 字符串。"""
    m = p.get("models")
    if isinstance(m, list) and m:
        return [str(x).strip().lower() for x in m if str(x).strip()]
    mm = str(p.get("model") or "").strip()
    if mm and mm.lower() != "all":
        return [mm.lower()]
    return []


_PRESET_MATCH_STOP = {"通用", "场景", "城市", "画面", "镜头", "动作", "人物", "时间", "故事", "现场", "现代", "真实"}


def _preset_hay_match(p, hay_l):
    """自动挑预设的关键词命中分：只认 ≥2 字的实词标签；忽略单字标签（暗/接/慢…）、泛词与“通用”兑底。"""
    sc = 0
    for tg in (p.get("tags") or []):
        t = str(tg).strip().lower()
        if len(t) < 2 or t in _PRESET_MATCH_STOP:
            continue
        if t in hay_l:
            sc += 2
    nm = str(p.get("name") or "").lower()
    if len(nm) >= 2 and nm in hay_l:
        sc += 3
    return sc


def _pick_presets(rules, cat, hay_l, limit=1, exclude_ids=None):
    """按剧本/镜头文本关键词自动挑最贴的预设（自由画风、动作 auto、其他类别方案适配）。"""
    scored = []
    for idx, p in enumerate(_all_presets(rules)):
        if (p.get("cat") or "") != cat:
            continue
        if exclude_ids and p.get("id") in exclude_ids:
            continue
        sc = _preset_hay_match(p, hay_l)
        if sc > 0:
            if not p.get("builtin"):
                sc += 1  # 同分时优先用户自定义/启用的预设
            scored.append((sc, idx, p))
    scored.sort(key=lambda x: (-x[0], x[1]))
    return [p for _, _, p in scored[:limit]]


def _rule_items():
    out = {}
    for g in BUILTIN_WRITING_RULES:
        for it in (g.get("items") or []):
            if isinstance(it, dict) and it.get("id"):
                out[it["id"]] = it
    return out


def _effective_rule_text(rules, item):
    texts = rules.get("writing_texts") or {}
    t = texts.get(item.get("id"))
    if t is not None and str(t).strip():
        return str(t).strip()
    return str(item.get("text") or "").strip()


def _prompt_section(text, name, all_names=("subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music", "integrated_multimodal_description")):
    nxt = [n for n in all_names if n != name]
    pat = r"(?ims)^\s*%s\s*:\s*(.*?)(?=^\s*(?:%s)\s*:|\Z)" % (re.escape(name), "|".join(re.escape(x) for x in nxt))
    m = re.search(pat, text)
    return (m.group(1) or "").strip() if m else ""


def _check_state(rules, cid):
    cat = _CHECK_BY_ID.get(str(cid))
    if not cat:
        return None
    ov = (rules.get("check_overrides") or {}).get(cid) or {}
    if ov.get("deleted"):
        return None
    enabled = ov.get("enabled", cat.get("enabled", True))
    if enabled is False:
        return None
    raw = str(ov.get("level") or cat.get("level") or "WARN").upper()
    lv = "error" if raw in ("FAIL", "ERROR") else ("warn" if raw == "WARN" else "info")
    return {"catalog": cat, "level": lv, "raw": raw}


def check_instructions(rules, scope="prompt"):
    lines, ids = [], []
    cats = {
        "script": ("剧本与内容",),
        "prompt": ("视频提示词", "声音分层", "镜头衔接", "剧集与素材一致性", "任务与交付"),
    }.get(scope, ())
    for cid, c in _CHECK_BY_ID.items():
        if (c.get("cat") or "") not in cats:
            continue
        st = _check_state(rules, cid)
        if not st:
            continue
        _ov = (rules.get("check_overrides") or {}).get(cid) or {}
        _ttl = str((_ov.get("title") if isinstance(_ov, dict) else "") or c.get("title") or "")
        lines.append("- %s %s" % (c.get("code") or cid, _ttl))
        ids.append(cid)
    for cu in (rules.get("custom_checks") or []):
        if not isinstance(cu, dict) or cu.get("deleted"):
            continue
        ov = (rules.get("check_overrides") or {}).get(cu.get("id")) or {}
        if ov.get("deleted") or ov.get("enabled") is False or cu.get("enabled") is False:
            continue
        sc = cu.get("scope") or "prompt"
        if sc not in ("any", scope):
            continue
        title = str(cu.get("title") or cu.get("code") or "").strip()
        if not title:
            continue
        terms = [str(x).strip() for x in (cu.get("terms") or []) if str(x).strip()]
        cond = "不得出现" if cu.get("condition") == "missing" else "必须出现"
        extra = ("（%s：%s）" % (cond, "、".join(terms[:8]))) if terms else ""
        lines.append("- %s %s%s" % (cu.get("code") or "U", title, extra))
        ids.append(cu.get("id"))
    return {"lines": lines, "ids": ids}


def compose_prompt_context(task, rules=None, shot=None, extra=None, include_checks=True, script=None, roster=None, model=None, **kwargs):
    """返回 {'text': 追加到 system prompt 的文本, 'trace': 注入记录}。"""
    r = rules if rules is not None else (_rules() or {})
    task = str(task or "prompt")
    trace = {"task": task, "rules": [], "presets": [], "checks": [], "chars": 0}
    blocks = []
    _use_model = task in ("prompt", "prompt_fix")
    _model = str(model or r.get("prompt_model") or "h3")
    if _MODEL_BY_ID and _model not in _MODEL_BY_ID:
        _model = "h3" if "h3" in _MODEL_BY_ID else next(iter(_MODEL_BY_ID))
    prof = _MODEL_BY_ID.get(_model) if _use_model else None

    # 创作方案（plan_<pid>，含本集覆盖）：作品类型 / 画风 / 动作 / 衔接 / 提示词写法 → 规则与预设引用
    _plan = {}
    _pid = ""
    _script_id = ""
    try:
        if isinstance(extra, dict):
            _pid = str(extra.get("pid") or extra.get("project_id") or "")
            _script_id = str(extra.get("script_id") or "")
        if not _pid and isinstance(script, dict):
            _pid = str(script.get("project_id") or "")
        if not _script_id and isinstance(script, dict):
            _script_id = str(script.get("id") or "")
        if not _pid and isinstance(shot, dict):
            _pid = str(shot.get("project_id") or "")
        if not _script_id and isinstance(shot, dict):
            _script_id = str(shot.get("script_id") or "")
        if _pid:
            try:
                from . import plan_store as _ps
                _plan = _ps.effective(_pid, _script_id)
            except Exception:
                _plan = db.get_setting("plan_" + _pid, {}) or {}
            if not isinstance(_plan, dict):
                _plan = {}
    except Exception:
        _plan = {}

    # 1) 写作规则（用户可在 规则与预设 中修改正文）
    rmap = _rule_items()
    rlines = []
    custom_texts = r.get("writing_texts") or {}
    _choices = r.get("writing_choices") or {}
    _genre_want = GENRE_RULE_MAP.get(str(_plan.get("workType") or "").strip(), "")
    for rid in TASK_RULE_IDS.get(task, []):
        # 作品类型：方案未选（workType 为空）不引用任何作品类型规则；选了只引用对应那一条
        if rid in GENRE_RULE_IDS and rid != _genre_want:
            continue
        if prof and prof.get("id") != "h3" and rid in ("h3_t2v", "h3_ref"):
            continue
        it = rmap.get(rid)
        if not it:
            continue
        txt = _effective_rule_text(r, it)
        if not txt:
            continue
        _ch = _choices.get(rid)
        if _ch:
            txt = txt + "（写法档位：%s，请按该档位调整详略与篇幅）" % _ch
        rlines.append("- %s：%s" % (it.get("title") or rid, txt))
        trace["rules"].append({"id": rid, "title": it.get("title") or rid, "custom": bool(str(custom_texts.get(rid) or "").strip()), "choice": _ch or ""})
    if task in ("asset_optimize", "asset_extract") and isinstance(extra, dict) and extra.get("kind"):
        rlines.append("- 本次资产类型：%s（按该类型模板写提示词/描述）" % extra.get("kind"))
    if rlines:
        blocks.append("【写作规则（当前设置，必须遵守；输出格式类要求以技能/调用方的格式为准）】\n" + "\n".join(rlines))

    # 2) 预设库（已启用/默认预设 + 方案指定 + 按剧本/镜头文本自动适配）
    cats = TASK_PRESET_CATS.get(task, [])
    dp = r.get("default_preset") or ""
    plines = []
    snips = []
    # 本段/本镜文本关键词（预设自动挑选与写法配方共用）
    hay = ""
    if isinstance(shot, dict):
        hay += " ".join(str(shot.get(k) or "") for k in ("title", "scene", "description", "dialogue", "camera"))
    if isinstance(script, dict):
        hay += " " + str(script.get("title") or "") + " " + str(script.get("content") or "")[:3000]
    if isinstance(extra, dict):
        hay += " " + str(extra.get("text") or "")
    hay_l = hay.lower()

    _allp = _all_presets(r)
    _cand = list(active_presets(r))
    _cand_ids = {p.get("id") for p in _cand}

    def _add_cand(p):
        if p and p.get("id") not in _cand_ids:
            _cand.append(p)
            _cand_ids.add(p.get("id"))

    _aes = str(_plan.get("aesthetic") or "").strip()
    _aes_forced = None
    if _aes and _aes.lower() not in ("free", "custom"):
        # 方案里选定画风预设 → 必引（即使是未启用的内置/自定义预设）
        for _p in _allp:
            if (_p.get("cat") or "") == "美学风格" and (_p.get("name") or "") == _aes:
                _aes_forced = _p
                _add_cand(_p)
                break
    _plan_action = str(_plan.get("action") or "").strip()
    _plan_seam = str(_plan.get("seam") or "").strip()
    _plan_pstyle = str(_plan.get("promptStyle") or "").strip()
    if _plan_action in ACTION_PRESET_NAME:
        _want = ACTION_PRESET_NAME[_plan_action]
        for _p in _allp:
            if (_p.get("cat") or "") == "动作强度" and (_p.get("name") or "") == _want:
                _add_cand(_p)
                break
    # 方案适配：某类别没有显式选定时，按剧本 + 当前镜头/分镜文本自动挑最贴的预设
    _skip_auto = set()
    if _plan_action == "none":
        _skip_auto.add("动作强度")
    if _plan_seam == "hard":
        _skip_auto.add("镜头衔接")
    if _plan_pstyle and _plan_pstyle not in ("auto", ""):
        _skip_auto.add("提示词预设")
    if _aes == "custom":
        _skip_auto.add("美学风格")
    for _c in cats:
        if _c in ("自定义", "写法配方") or _c in _skip_auto:
            continue
        if any((p.get("cat") or "") == _c for p in _cand):
            continue
        for _pp in _pick_presets(r, _c, hay_l, limit=1):
            _add_cand(_pp)
            trace.setdefault("auto_presets", []).append({"id": _pp.get("id"), "name": _pp.get("name"), "cat": _c})

    for p in _cand:
        cat = p.get("cat") or "自定义"
        if cat == "写法配方":
            continue
        _pmodels = _preset_models(p)
        if _pmodels and _use_model and _model.lower() not in _pmodels:
            continue
        if cat not in cats and p.get("id") != dp:
            continue
        txt = str(p.get("prompt") or p.get("desc") or "").strip()
        if not txt:
            continue
        line = "- %s（%s）：%s" % (p.get("name") or p.get("id"), cat, txt)
        try:
            ps = int(p.get("per_sec") or 0)
        except Exception:
            ps = 0
        if ps and task in ("prompt", "prompt_fix", "storyboard"):
            dur = 0.0
            if isinstance(shot, dict):
                try:
                    dur = float(str(shot.get("duration") or "").replace("s", "").strip() or 0)
                except Exception:
                    dur = 0.0
            if dur > 0:
                line += "（英文词数建议：约 %d 词/秒，本段 %.0fs 目标约 %d 个英文词）" % (ps, dur, int(round(ps * dur)))
            else:
                line += "（英文词数建议：约 %d 词/秒）" % ps
        plines.append(line)
        trace["presets"].append({"id": p.get("id"), "name": p.get("name"), "cat": cat, "builtin": bool(p.get("builtin"))})
    if plines:
        blocks.append("【预设库（已启用，必须体现在写法/画面里）】\n" + "\n".join(plines))

    # 写法配方：按本镜/本段文本关键词自动挑最贴的 3 条（只借写法，不新增剧情；含自定义/未单独启用的配方）
    scored = []
    for _idx, _p in enumerate(_allp):
        if (_p.get("cat") or "") != "写法配方":
            continue
        _pmodels = _preset_models(_p)
        if _pmodels and _use_model and _model.lower() not in _pmodels:
            continue
        _sc = _preset_hay_match(_p, hay_l)
        if _sc > 0:
            scored.append((_sc, _idx, _p))
    scored.sort(key=lambda x: (-x[0], x[1]))
    for _sc, _idx, _p in scored[:3]:
        _txt = str(_p.get("prompt") or "").strip()
        if not _txt:
            continue
        snips.append("- %s：%s" % (_p.get("name") or _p.get("id"), _txt))
        trace.setdefault("snippets", []).append({"id": _p.get("id"), "name": _p.get("name")})
    if snips:
        blocks.append("【写法配方参考（按本段剧情自动挑选，只借写法、不新增剧情；标签编号按实际素材替换）】\n" + "\n".join(snips))

    # 2.4) 写法配方五维（运镜/表演/关系/光线/构图；auto/fixed/off；追加参考，不覆盖剧本与写法 SKILL）
    if task in ("prompt", "prompt_fix") and (_pid or isinstance(shot, dict)):
        try:
            from . import recipe_engine as _re
            _rr = _re.route_for_plan(_pid, _script_id, shot=shot if isinstance(shot, dict) else None,
                                     extra=extra if isinstance(extra, dict) else None, plan=_plan,
                                     script=script if isinstance(script, dict) else None)
            _rt = _rr["route"]
            trace["recipe"] = {
                "routing": _rt.get("routing") or "auto",
                "dims": _rr.get("dims_used") or {},
                "picked": _rt.get("trace") or [],
                "skipped": (_rt.get("skipped") or [])[:14],
                "fight": bool(_rr.get("fight")),
                "chars": len(_rr.get("tail") or ""),
            }
            if _rt.get("conflict"):
                trace["recipe"]["conflict"] = _rt.get("conflict")
            _compat = _rr.get("compat") or {}
            if _compat.get("labels"):
                trace["recipe"]["compat"] = {"labels": _compat.get("labels") or [], "rules": _compat.get("rules") or [], "count": len(_compat.get("ids") or [])}
            if _rr.get("tail"):
                blocks.append(_rr["tail"].strip())
        except Exception as _re_err:
            trace["recipe"] = {"routing": "auto", "picked": [], "skipped": [], "error": str(_re_err)[:140]}

    # 2.5) 写法 SKILL（按段/按镜自动匹配；项目→集→段分层开关，失败不影响主流程）
    _skill_user_text = ""
    if task in ("prompt", "prompt_fix", "storyboard"):
        try:
            from . import write_skills as _wsk
            _stext = ""
            if isinstance(shot, dict):
                _stext += " ".join(str(shot.get(k) or "") for k in ("title", "scene", "description", "dialogue", "camera"))
            if isinstance(script, dict):
                _stext += " " + str(script.get("content") or "")[:1500]
            if isinstance(extra, dict):
                _stext += " " + str(extra.get("text") or "") + " " + str(extra.get("instruction") or "")
            _skill_res = _wsk.resolve(
                pid=_pid, script_id=_script_id,
                shot_id=str((shot or {}).get("id") or "") if isinstance(shot, dict) else "",
                text=_stext, task=task,
                shot=shot if isinstance(shot, dict) else None,
                script=script if isinstance(script, dict) else None,
                plan=_plan,
            )
            if _skill_res.get("text"):
                blocks.append(_skill_res["text"])
            _skill_user_text = _skill_res.get("user_text") or ""
            trace["skills"] = {
                "sent": _skill_res.get("sent") or [],
                "skipped": _skill_res.get("skipped") or [],
                "chars": _skill_res.get("chars") or 0,
                "version": _wsk.SPEC_VERSION,
            }
        except Exception:
            trace["skills"] = {"sent": [], "skipped": [], "chars": 0}

    # 2.6) 故事档案（连续性台账）：全剧铁律 / 本集相关伏笔 / 上一集结尾 / 人物状态与关系 / 知情边界 / 物件地点 / 事件
    if _pid and task in ("prompt", "prompt_fix", "storyboard"):
        try:
            from . import story_bible as _sb
            _sbtext = ""
            if isinstance(shot, dict):
                _sbtext = " ".join(str(shot.get(k) or "") for k in ("title", "scene", "description", "dialogue", "camera"))
            if isinstance(extra, dict):
                _sbtext += " " + str(extra.get("text") or "") + " " + str(extra.get("instruction") or "")
            _sbres, _sbtrace = _sb.format_for_prompt(_pid, _script_id, shot=shot if isinstance(shot, dict) else None,
                                                      text=_sbtext, budget=1800)
            trace["bible"] = _sbtrace or {"chars": 0, "sections": []}
            if _sbres:
                blocks.append(_sbres)
        except Exception as _sb_err:
            trace["bible"] = {"chars": 0, "sections": [], "error": str(_sb_err)[:140]}

    # 3) 检查要求前置
    if include_checks and task in ("segments", "storyboard", "resplit", "prompt", "prompt_fix"):
        scope = "script" if task in ("segments", "storyboard", "resplit") else "prompt"
        ci = check_instructions(r, scope)
        if ci["lines"]:
            blocks.append("【检查要求（生成后会自动检查这些项）】\n" + "\n".join(ci["lines"]))
            trace["checks"] = ci["ids"]

    if prof:
        mlines = [
            "目标模型：%s（%s）" % (prof.get("name") or prof.get("id"), "视频模型" if prof.get("kind") == "video" else "图像模型"),
            "本模型写法与格式（最高优先级；若与上方 H3 专用写法/其他规则冲突，以本节为准）：",
            str(prof.get("format") or "").strip(),
        ]
        if prof.get("negative"):
            mlines.append("建议负面词：" + str(prof.get("negative")))
        blocks.append("【目标模型适配】\n" + "\n".join([x for x in mlines if x]))
        trace["model"] = {
            "id": prof.get("id"), "name": prof.get("name"), "short": prof.get("short") or prof.get("id"),
            "kind": prof.get("kind"), "lang": prof.get("lang"),
        }

    text = ""
    if blocks:
        body = "\n\n".join(blocks)
        if len(body) > BUDGET_CHARS:
            body = body[:BUDGET_CHARS] + "\n……（规则/预设内容较长，已按预算截断）"
        text = "\n\n" + body + "\n"
    trace["chars"] = len(text)
    return {"text": text, "trace": trace, "user_text": _skill_user_text}


def _json_obj(v):
    if isinstance(v, (dict, list)):
        return v
    try:
        return db.jload(v, {}) or {}
    except Exception:
        return {}


def shot_check_ctx(shot):
    """给检查器用的本段上下文：可用参考素材数量（只算已生成有文件的）、台词。"""
    if not shot:
        return {}
    slots = _json_obj(shot.get("slots"))
    if not isinstance(slots, dict):
        slots = {}

    def cnt(key):
        arr = [str(x) for x in (slots.get(key) or []) if x]
        if not arr:
            return 0
        q = ",".join("?" for _ in arr)
        rows = db.query("SELECT path FROM assets WHERE id IN (%s)" % q, tuple(arr)) or []
        return sum(1 for r in rows if str(r.get("path") or "").strip())

    return {"images": cnt("img"), "audios": cnt("aud"), "videos": cnt("vid"), "dialogue": shot.get("dialogue") or ""}


def check_text(rules=None, scope="prompt", text="", ctx=None):
    """执行已启用的内置检查 + 自定义检查，返回 [{id, code, level, message}]。"""
    r = rules if rules is not None else (_rules() or {})
    ctx = ctx or {}
    t = str(text or "")
    out = []

    def impl(cid, fn):
        st = _check_state(r, cid)
        if not st:
            return
        ov = (r.get("check_overrides") or {}).get(cid) or {}
        if not isinstance(ov, dict):
            ov = {}
        cond = ov.get("condition")
        terms = [str(x).strip() for x in (ov.get("terms") or []) if str(x).strip()]
        # 检查规则被改成按指定词检查时，用检测词替代内置算法（同影核「检查方法」）
        if cond in ("contains", "missing") and terms:
            low = t.lower()
            ttl = str(ov.get("title") or st["catalog"].get("title") or "")
            if cond == "missing":
                miss = [x for x in terms if x.lower() not in low]
                if miss:
                    out.append({"id": cid, "code": st["catalog"].get("code") or cid, "level": st["level"],
                                "message": "%s：缺少 %s" % (ttl, "、".join(miss[:4]))})
            else:
                hit = [x for x in terms if x.lower() in low]
                if hit:
                    out.append({"id": cid, "code": st["catalog"].get("code") or cid, "level": st["level"],
                                "message": "%s：命中 %s" % (ttl, "、".join(hit[:4]))})
            return
        try:
            msg = fn(t, ctx)
        except Exception:
            msg = ""
        if msg:
            out.append({
                "id": cid,
                "code": (st["catalog"].get("code") or cid),
                "level": st["level"],
                "message": msg,
            })

    if scope == "prompt":
        def c1(t, _):
            hits = [w for w in _RISK_WORDS if w in t]
            return ("含可能触发接口审核风险的用词：" + "、".join(hits)) if hits else ""
        impl("c1", c1)

        def c4(t, _):
            n = len(re.sub(r"\s+", "", t))
            if not n:
                return ""
            if n < 30:
                return "提示词偏短（%d 字符），可能缺少镜头/画面信息" % n
            if n > 4000:
                return "提示词偏长（%d 字符），建议精简到 4000 字内" % n
            return ""
        impl("c4", c4)

        def h5(t, ctx):
            bad = []
            for tag, key, label in (("Picture", "images", "图片"), ("Audio", "audios", "音频"), ("Video", "videos", "视频")):
                nums = [int(x) for x in re.findall(r"<%s\s+(\d+)>" % tag, t, re.I)]
                if not nums:
                    continue
                have = ctx.get(key)
                if have is None:
                    continue
                mx = max(nums)
                if mx > int(have):
                    bad.append("引用了 <%s %d>，但本段只有 %d 个已生成%s参考" % (tag, mx, int(have), label))
            return "；".join(bad)
        impl("h5", h5)

        def h8(t, _):
            low = t.lower()
            bad = []
            for tok in ("```", "<!--", "options", "你是一个", "系统提示词", "json 格式", "<script"):
                if tok in low:
                    bad.append(tok)
            return ("疑似含模板/指令泄漏内容：" + "、".join(bad)) if bad else ""
        impl("h8", h8)

        # ===== 补齐 H1-H4、H6-H7、H9-H16 的真实检查算法（与内置检查清单一一对应） =====
        def h1(t, _):
            six = ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"]
            three = ["integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"]

            def positions(names):
                ps = []
                for n in names:
                    m = re.search(r"(?im)^\s*%s\s*:" % re.escape(n), t)
                    if not m:
                        return None
                    ps.append(m.start())
                return ps

            p6 = positions(six)
            if p6 and all(p6[i] < p6[i + 1] for i in range(len(p6) - 1)):
                return ""
            p3 = positions(three)
            if p3 and all(p3[i] < p3[i + 1] for i in range(len(p3) - 1)):
                return ""
            base = six if ("subject_definitions" in t or "detailed_description" in t) else three
            missing = [n for n in base if not re.search(r"(?im)^\s*%s\s*:" % re.escape(n), t)]
            if missing:
                return "提示词缺少字段：" + "、".join(missing)
            return "提示词字段顺序不正确（应按 H3 模板顺序）"
        impl("h1", h1)

        def h2(t, _):
            ms = list(re.finditer(r"\[Shot\s+(\d+)\]([^\n\[]{0,50})", t, re.I))
            if not ms:
                return ""
            times = []
            bad = []
            for m in ms:
                n = int(m.group(1))
                tail = m.group(2) or ""
                tm = re.search(r"(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?", tail)
                if tm:
                    sec = int(tm.group(1)) * 60 + int(tm.group(2)) + int((tm.group(3) or "0").ljust(3, "0")[:3]) / 1000.0
                    if n == 1 and sec > 0.5:
                        bad.append("[Shot 1] 不应带非零时间戳")
                    times.append((n, sec))
                elif n > 1:
                    bad.append("[Shot %d] 缺少切点时间 MM:SS.mmm" % n)
            for i in range(1, len(times)):
                if times[i][1] <= times[i - 1][1]:
                    bad.append("[Shot %d] 切点时间未严格递增" % times[i][0])
            return "；".join(dict.fromkeys(bad)) if bad else ""
        impl("h2", h2)

        def h3(t, _):
            msgs = []
            m = re.search(r"(?:duration|时长)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?", t, re.I)
            if m:
                d = float(m.group(1))
                if d < 12 or d > 15:
                    msgs.append("声明时长 %.1fs 不在 12-15s" % d)
            secs = []
            for m in re.finditer(r"\[Shot\s+\d+\]([^\n\[]{0,50})", t, re.I):
                tm = re.search(r"(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?", m.group(1) or "")
                if tm:
                    secs.append(int(tm.group(1)) * 60 + int(tm.group(2)) + int((tm.group(3) or "0").ljust(3, "0")[:3]) / 1000.0)
            if secs and max(secs) > 15.001:
                msgs.append("最后切点 %.1fs 超过 15s" % max(secs))
            return "；".join(msgs)
        impl("h3", h3)

        def h4(t, _):
            if "<d>" not in t:
                return ""
            bad = 0
            for m in re.finditer(r"<d>(.*?)</d>", t, re.S):
                body = m.group(1).strip()
                if not re.match(r"^\[[A-Za-z\u4e00-\u9fff ]+\]", body):
                    bad += 1
            return ("有 %d 处对白 <d> 内缺少语言标签（如 <d>[English]...）" % bad) if bad else ""
        impl("h4", h4)

        def h6(t, _):
            allowed = {"fully_preserved", "partially_preserved", "attribute_transfer", "weak_reference", "fully_copy", "partially_copy", "reference"}
            bad = []
            for m in re.finditer(r"\)\s*[:：]\s*([a-z_]+)", t):
                v = m.group(1).lower()
                if v.endswith(("_preserved", "_transfer", "_reference", "_copy")) and v not in allowed:
                    bad.append(v)
            return ("保留度标记非法：" + "、".join(sorted(set(bad)))) if bad else ""
        impl("h6", h6)

        def h7(t, _):
            seen = []
            bad = []
            for m in re.finditer(r"\(S(\d+)\)", t):
                n = int(m.group(1))
                if n not in seen:
                    if n != len(seen) + 1:
                        bad.append("(S%d)" % n)
                    seen.append(n)
            return ("说话人编号未按首现顺序从 (S1) 递增：" + "、".join(bad[:4])) if bad else ""
        impl("h7", h7)

        def h9(t, _):
            msgs = []
            if re.search(r"画外音|旁白|offscreen|voice[- ]?over|O\.S\.", t, re.I):
                if not re.search(r"闭口|嘴唇闭|背对|画外|不在画面|入画外|不出现在画面", t):
                    msgs.append("画外音/旁白缺少闭口或画外依据")
            if re.search(r"[\u4e00-\u9fff]\[[^\]]*\][\u4e00-\u9fff]", t):
                msgs.append("台词出现 [] 字符")
            return "；".join(msgs)
        impl("h9", h9)

        def h10(t, _):
            msgs = []
            for name in ("overall_soundscape", "non_diegetic_music"):
                body = _prompt_section(t, name)
                if body and "<d>" in body:
                    msgs.append("%s 段不应含 <d> 台词" % name)
            return "；".join(msgs)
        impl("h10", h10)

        def h11(t, _):
            bad = []
            seen = set()
            for m in re.finditer(r"\(S(\d+)\)", t):
                n = m.group(1)
                if n in seen:
                    continue
                seen.add(n)
                seg = t[max(0, m.start() - 30):m.end() + 40]
                if not re.search(r"声音|音色|嗓音|语速|语气|声线|低沉|沙哑|清脆|温柔|急促|缓慢|冷", seg):
                    bad.append("(S%s)" % n)
            return ("说话人首次出场缺少语气/音色/语速描述：" + "、".join(bad[:4])) if bad else ""
        impl("h11", h11)

        def h12(t, _):
            m = re.search(r"\[Shot\s+1\](.{0,90})", t, re.I | re.S)
            if not m:
                return ""
            body = m.group(1).strip()
            body = re.sub(r"At\s+\d+:\d+(?:\.\d+)?[,\s]*", "", body, flags=re.I)
            if re.match(r"^(他|她|它)(?!们)|^(He|She|It|They)\b", body, re.I):
                return "首镜以悬空指代词开头，缺少具名主体"
            return ""
        impl("h12", h12)

        def h13(t, _):
            ms = list(re.finditer(r"<Picture\s+(\d+)>(.*?)(?=<(?:Picture|Audio|Video)\s+\d+>|\n\s*\n|\Z)", t, re.S))
            if not ms:
                return ""
            bad = []
            for m in ms:
                body = m.group(2).strip()
                if len(body) < 12 or not re.search(r"is\s|是|帧|构图|画面|参考|场景|角色|主体", body[:140], re.I):
                    bad.append("<Picture %s>" % m.group(1))
            return ("参考图条目缺少构图/用途说明：" + "、".join(bad[:4])) if bad else ""
        impl("h13", h13)

        def h14(t, _):
            msgs = []
            n = len(re.findall(r"<scenetrans\s*/?>", t, re.I))
            if n == 1:
                msgs.append("<scenetrans> 只有 1 处，须成对（≥2）")
            co = [m.start() for m in re.finditer(r"<cutoff\s*/?>", t, re.I)]
            if len(co) > 1:
                msgs.append("<cutoff> 出现 %d 处，至多 1 处" % len(co))
            if len(co) == 1 and len(t) - co[0] > 80:
                msgs.append("<cutoff> 不在正文最末")
            return "；".join(msgs)
        impl("h14", h14)

        def h15(t, _):
            body = _prompt_section(t, "summary")
            if not body:
                return ""
            if not re.match(r"^\[[^\]]+\]", body.strip()):
                return "summary 缺少任务类型前缀（如 [reference generation]）"
            return ""
        impl("h15", h15)

        def h16(t, _):
            msgs = []
            seq = [(m.start(), "(S%s)" % m.group(1)) for m in re.finditer(r"\(S(\d+)\)", t)]
            if len(seq) >= 3:
                seen = set()
                last = None
                for pos, tag in seq:
                    if tag != last:
                        seg = t[max(0, pos - 24):pos + 34]
                        if tag in seen and not re.search(r"声音|音色|语速|语气|嗓音", seg):
                            msgs.append("%s 声音回退且缺少声音描述" % tag)
                        seen.add(tag)
                        last = tag
            return "；".join(dict.fromkeys(msgs))
        impl("h16", h16)

        def style_chk(t, ctx):
            pres = [p for p in active_presets(r) if (p.get("cat") or "") in ("美学风格", "局部色调")]
            if not pres:
                return ""
            toks = []
            skip_en = {"with", "from", "that", "this", "into", "very", "more", "light", "shot", "style", "color", "tone", "scene"}
            for p in pres:
                blob = str(p.get("prompt") or "") + " " + str(p.get("name") or "")
                for w in re.findall(r"[A-Za-z][A-Za-z\-]{3,}", blob):
                    if w.lower() not in skip_en:
                        toks.append(w.lower())
                for w in re.findall(r"[\u4e00-\u9fff]{2,4}", blob):
                    toks.append(w)
            toks = list(dict.fromkeys(toks))[:16]
            if not toks:
                return ""
            tl = t.lower()
            if not any(w in tl for w in toks):
                return "启用了画风/色调预设，但提示词里没有体现画风关键词（如：%s）" % "、".join(toks[:4])
            return ""
        impl("style", style_chk)

        def p0(t, ctx):
            dlg = str(ctx.get("dialogue") or "").strip()
            if not dlg:
                return ""
            parts = [s.strip(' “”"\'「」') for s in re.split(r"[，。！？!?；;\n]+", dlg) if len(s.strip()) >= 4]
            if parts and not any(p in t for p in parts):
                return "本段有对白，但提示词里似乎没有保留原对白"
            return ""
        impl("p0", p0)
    elif scope == "script":
        def c1s(t, _):
            hits = [w for w in _RISK_WORDS if w in t]
            return ("含风险用词提醒：" + "、".join(hits)) if hits else ""
        impl("c1", c1s)

        _CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}

        def _ep_no(title):
            mt = re.search(r"第\s*([0-9一二三四五六七八九十百千]+)\s*集", str(title or ""))
            if not mt:
                return None
            s = mt.group(1)
            if s.isdigit():
                return int(s)
            if s == "十":
                return 10
            if s.startswith("十") and len(s) == 2:
                return 10 + _CN_NUM.get(s[1], 0)
            if s.endswith("十") and len(s) == 2:
                return _CN_NUM.get(s[0], 0) * 10
            if "十" in s and len(s) == 3:
                return _CN_NUM.get(s[0], 0) * 10 + _CN_NUM.get(s[2], 0)
            return _CN_NUM.get(s, None)

        def c9(t, ctx):
            scripts = (ctx or {}).get("scripts") or []
            ns = [n for n in (_ep_no(s.get("title")) for s in scripts) if n]
            if len(ns) < 2:
                return ""
            dups = sorted(set(n for n in ns if ns.count(n) > 1))
            if dups:
                return "分集编号重复：" + "、".join("第%d集" % x for x in dups)
            miss = [i for i in range(1, max(ns) + 1) if i not in ns]
            if miss:
                return "分集编号不连续，缺：" + "、".join("第%d集" % i for i in miss[:6])
            return ""
        impl("c9", c9)

        def c10(t, ctx):
            title = str((ctx or {}).get("cur_title") or "")
            if title and not re.search(r"第\s*[0-9一二三四五六七八九十百千]+\s*集", title):
                return "分集标题缺少「第N集」前缀（当前：%s）" % title[:20]
            return ""
        impl("c10", c10)

        def c11(t, _):
            try:
                min_len = int((r.get("repeated_min_len") if isinstance(r, dict) else 20) or 20)
            except Exception:
                min_len = 20
            paras = [p.strip() for p in re.split(r"\n+", t) if len(p.strip()) >= max(6, min_len)]
            seen = set()
            dup = 0
            samples = []
            for p in paras:
                k = re.sub(r"\s+", "", p)
                if k in seen:
                    dup += 1
                    if len(samples) < 3 and p[:30] not in samples:
                        samples.append(p[:30])
                else:
                    seen.add(k)
            return ("正文有 %d 处重复段落%s" % (dup, ("，如：" + " / ".join(samples)) if samples else "")) if dup else ""
        impl("c11", c11)

        def c12(t, ctx):
            import difflib
            scripts = (ctx or {}).get("scripts") or []
            cur_id = str((ctx or {}).get("script_id") or "")
            if not scripts:
                return ""
            norm = lambda x: re.sub(r"[\s\W_]+", "", str(x or ""))
            nt = norm(t)
            if not nt:
                return ""
            try:
                th = float((r.get("duplicate_threshold") if isinstance(r, dict) else 0.72) or 0.72)
            except Exception:
                th = 0.72
            hits = []
            for s in scripts:
                if str(s.get("id")) == cur_id:
                    continue
                nc = norm(s.get("content"))
                if not nc:
                    continue
                if (len(nc) >= 40 and nc in nt) or difflib.SequenceMatcher(None, nt[:4000], nc[:4000], autojunk=False).ratio() >= th:
                    hits.append(str(s.get("title") or s.get("id")))
            return ("与已有分集高度重复：" + "、".join(hits[:3])) if hits else ""
        impl("c12", c12)

    # 自定义检查：可按「必须出现 / 不得出现」+ 检测词执行；没填检测词时只作为写作要求注入
    for cu in (r.get("custom_checks") or []):
        if not isinstance(cu, dict) or cu.get("deleted"):
            continue
        ov = (r.get("check_overrides") or {}).get(cu.get("id")) or {}
        if ov.get("deleted") or ov.get("enabled") is False or cu.get("enabled") is False:
            continue
        sc = cu.get("scope") or "prompt"
        if sc not in ("any", scope):
            continue
        terms = [str(x).strip() for x in (cu.get("terms") or []) if str(x).strip()]
        if not terms:
            continue
        raw_lv = str(ov.get("level") or cu.get("level") or "WARN").upper()
        lv = "error" if raw_lv in ("FAIL", "ERROR") else ("warn" if raw_lv == "WARN" else "info")
        title = str(cu.get("title") or cu.get("code") or "自定义检查")
        cond = cu.get("condition") or "contains"
        low = t.lower()
        if cond == "missing":
            miss = [x for x in terms if x.lower() not in low]
            if miss:
                out.append({"id": cu.get("id"), "code": cu.get("code") or "U", "level": lv,
                            "message": "%s：缺少 %s" % (title, "、".join(miss[:4]))})
        else:
            hit = [x for x in terms if x.lower() in low]
            if hit:
                out.append({"id": cu.get("id"), "code": cu.get("code") or "U", "level": lv,
                            "message": "%s：命中 %s" % (title, "、".join(hit[:4]))})
    return out


def negative_prompts(rules=None):
    r = rules if rules is not None else (_rules() or {})
    arr = []
    for p in active_presets(r):
        neg = str(p.get("negative") or "").strip()
        if neg:
            arr.append(neg)
            continue
        if (p.get("cat") or "") != "资产卡负面词":
            continue
        txt = str(p.get("prompt") or "").strip()
        if txt:
            arr.append(txt)
    return ", ".join(dict.fromkeys(arr))[:1200]


def score_prompt(text, issues=None, ctx=None):
    """按规则检查结果给提示词一个 0-100 质量分（用于预设效果对比/统计）。"""
    t = str(text or "")
    issues = issues or []
    errs = len([x for x in issues if str(x.get("level")) == "error"])
    warns = len([x for x in issues if str(x.get("level")) == "warn"])
    infos = len([x for x in issues if str(x.get("level")) == "info"])
    score = 100 - errs * 25 - warns * 8 - infos * 2
    if len(re.sub(r"\s+", "", t)) < 20:
        score -= 20
    return max(0, min(100, int(round(score))))


def record_usage(trace, quality=None, issues=None):
    """把本次生成用到的预设计入使用次数与质量统计（settings.rules.preset_usage / preset_stats）。"""
    try:
        ids = [str(p.get("id")) for p in ((trace or {}).get("presets") or []) if p.get("id")]
        ids += [str(p.get("id")) for p in ((trace or {}).get("snippets") or []) if p.get("id")]
        if not ids:
            return
        s = db.get_setting("rules", {}) or {}
        usage = dict(s.get("preset_usage") or {})
        stats = dict(s.get("preset_stats") or {})
        now = int(time.time())
        bad = len([x for x in (issues or []) if str(x.get("level")) in ("error", "warn")])
        for pid in dict.fromkeys(ids):
            usage[pid] = int(usage.get(pid) or 0) + 1
            st = dict(stats.get(pid) or {})
            st["used"] = int(st.get("used") or 0) + 1
            if quality is not None:
                st["score_sum"] = float(st.get("score_sum") or 0) + float(quality)
                st["score_n"] = int(st.get("score_n") or 0) + 1
                st["avg_score"] = round(st["score_sum"] / max(1, st["score_n"]), 1)
            st["issue_sum"] = int(st.get("issue_sum") or 0) + bad
            st["last_at"] = now
            stats[pid] = st
        db.set_setting("rules", {**s, "preset_usage": usage, "preset_stats": stats})
    except Exception:
        pass


def asset_preset_hint(rules=None):
    r = rules if rules is not None else (_rules() or {})
    lines = []
    for p in active_presets(r):
        if (p.get("cat") or "") not in ("资产卡模板", "资产细节优化"):
            continue
        txt = str(p.get("prompt") or "").strip()
        if txt:
            lines.append("- %s：%s" % (p.get("name") or p.get("id"), txt))
    return ("\n\n【资产预设（必须按此模板与细节要求写描述/提示词）】\n" + "\n".join(lines)) if lines else ""
