"""自动走查：按内置规则目录只读巡检项目（方案 / 剧本 / 分段 / 分镜 / 提示词 / 素材 / 出片审核 / 故事档案连续性）。

不修改任何业务数据；报告存 settings `autocheck_last`，历史摘要存 `autocheck_history`。
"""
import re
import time

from . import db

GROUPS = [
    ("plan", "创作方案"), ("script", "剧本与分段"), ("shot", "分镜"), ("prompt", "提示词"),
    ("asset", "素材与资产卡"), ("video", "出片与审核"), ("bible", "故事档案与连续性"),
]

RULES = [
    {"id": "plan_visual", "group": "plan", "name": "方案缺画面要求", "desc": "创作方案没有填写统一画面要求 / 画风说明", "level": "info", "tab": "plan"},
    {"id": "script_missing", "group": "script", "name": "项目没有剧本", "desc": "项目里还没有保存任何一集剧本", "level": "warn", "tab": "script"},
    {"id": "script_empty", "group": "script", "name": "某集正文为空", "desc": "存在正文为空的剧本", "level": "error", "tab": "script"},
    {"id": "script_short", "group": "script", "name": "某集正文过短", "desc": "正文字数少于阈值，可能内容不全", "level": "warn", "threshold": "min_script_chars", "tab": "script"},
    {"id": "segments_missing", "group": "script", "name": "未解析段落", "desc": "有剧本正文但还没有解析出段落", "level": "warn", "tab": "overview"},
    {"id": "segment_empty", "group": "script", "name": "段落正文为空", "desc": "段落没有正文内容", "level": "warn", "tab": "script"},
    {"id": "segment_long", "group": "script", "name": "段落过长", "desc": "段落正文超过阈值字数或预计时长超过阈值秒数，建议拆段", "level": "warn", "threshold": "segment", "tab": "script"},
    {"id": "shot_missing_desc", "group": "shot", "name": "分镜缺画面描述", "desc": "分镜没有画面描述，会影响提示词与出片", "level": "info", "tab": "director"},
    {"id": "shot_long", "group": "shot", "name": "镜头时长偏长", "desc": "单个镜头时长超过 15 秒，建议拆段", "level": "info", "tab": "director"},
    {"id": "prompt_missing", "group": "prompt", "name": "段落缺提示词", "desc": "段落还没有生成或填写提示词", "level": "error", "tab": "director"},
    {"id": "prompt_cjk", "group": "prompt", "name": "提示词含中文", "desc": "提示词里含中文字符，可能影响模型效果", "level": "warn", "tab": "director"},
    {"id": "prompt_long", "group": "prompt", "name": "提示词过长", "desc": "提示词超过阈值字符数", "level": "warn", "threshold": "prompt_max_chars", "tab": "director"},
    {"id": "prompt_stale", "group": "prompt", "name": "提示词待更新", "desc": "剧本或资产卡变更后，提示词被标记为待更新", "level": "warn", "tab": "director"},
    {"id": "prompt_locked_changed", "group": "prompt", "name": "锁稿已变更", "desc": "锁稿之后提示词又被修改，需要更新锁稿或解除锁定", "level": "warn", "tab": "director"},
    {"id": "slots_missing", "group": "asset", "name": "段落未绑定素材", "desc": "资产卡还没有绑定任何素材", "level": "info", "tab": "director"},
    {"id": "asset_missing_file", "group": "asset", "name": "素材文件缺失", "desc": "资产卡绑定的素材不存在或尚未生成文件", "level": "warn", "tab": "assets"},
    {"id": "asset_dup", "group": "asset", "name": "资产卡重复绑定", "desc": "同一段资产卡里重复绑定了同一个素材", "level": "info", "tab": "director"},
    {"id": "video_missing", "group": "video", "name": "尚未出片", "desc": "有提示词但还没有已采用成片", "level": "info", "tab": "director"},
    {"id": "video_stale", "group": "video", "name": "成片需更新", "desc": "提示词已更新，现有成片需要重新生成", "level": "warn", "tab": "deliver"},
    {"id": "review_rework", "group": "video", "name": "返工未处理", "desc": "审核已退回返工，尚未重新验收", "level": "warn", "tab": "deliver"},
    {"id": "review_pending", "group": "video", "name": "已出片待审核", "desc": "已有采用成片但还没有通过审核", "level": "info", "tab": "deliver"},
    {"id": "bible_empty", "group": "bible", "name": "故事档案未建立", "desc": "还没有登记人物 / 规则 / 伏笔等故事档案", "level": "info", "tab": "bible"},
    {"id": "continuity_people", "group": "bible", "name": "人物连续性问题", "desc": "未登记角色、已退场人物后续集仍出现等", "level": "warn", "tab": "bible"},
    {"id": "continuity_scene", "group": "bible", "name": "场次衔接问题", "desc": "场景时间跳变未标注过渡、地点未登记等", "level": "info", "tab": "bible"},
    {"id": "continuity_thread", "group": "bible", "name": "伏笔超期未回收", "desc": "埋设的伏笔超过阈值集数仍未回收", "level": "warn", "tab": "bible"},
    {"id": "bible_impact_pending", "group": "bible", "name": "档案变更未同步", "desc": "故事档案改动后，可能有段落的提示词需要复核（尚未标记待更新）", "level": "info", "tab": "bible"},
]
_RMAP = {r["id"]: r for r in RULES}

# 规则 → 建议开启的写法 SKILL（自动走查联动建议；只读映射，不改任何开关）
RULE_SKILLS = {
    "script_missing": ["builtin:author:premise", "builtin:author:outline"],
    "script_empty": ["builtin:author:premise", "builtin:author:outline"],
    "script_short": ["builtin:author:scene", "builtin:author:dialogue", "builtin:author:handoff"],
    "segment_long": ["builtin:scene:multishot-breakdown", "builtin:speech-pace"],
    "shot_long": ["builtin:scene:multishot-breakdown", "builtin:speech-pace"],
    "shot_missing_desc": ["builtin:visible-action", "builtin:resident:cinematic"],
    "prompt_missing": ["builtin:resident:cinematic", "builtin:visible-action"],
    "continuity_people": ["builtin:continuity", "builtin:resident:cinematic", "builtin:author:knowledge"],
    "continuity_scene": ["builtin:scene:transition", "builtin:continuity"],
    "continuity_thread": ["builtin:author:outline", "builtin:author:handoff"],
    "bible_empty": ["builtin:author:knowledge", "builtin:author:handoff"],
    "bible_impact_pending": ["builtin:continuity", "builtin:author:handoff"],
}
# 这些规则命中时，额外建议开启当前创作方案 format 对应的格式底座（builtin:base:<format>）
FORMAT_BASE_RULES = ("prompt_missing", "prompt_cjk", "prompt_long", "shot_missing_desc")


def catalog():
    gmap = dict(GROUPS)
    out = []
    for r in RULES:
        x = dict(r)
        x["group_label"] = gmap.get(r["group"], r["group"])
        x["suggest_skills"] = list(RULE_SKILLS.get(r["id"], []))
        out.append(x)
    return out


def _j(v):
    if isinstance(v, dict):
        return v
    try:
        import json
        o = json.loads(v or "{}")
        return o if isinstance(o, dict) else {}
    except Exception:
        return {}


def _run_project(p, cfg, add):
    from .routers.scripts import _order_scripts
    pid = p["id"]
    pname = p.get("name") or "未命名项目"
    disabled = set(cfg.get("disabled_rules") or [])
    th = cfg.get("thresholds") or {}
    th = {
        "segment_max_chars": int(th.get("segment_max_chars") or 140),
        "segment_max_sec": int(th.get("segment_max_sec") or 15),
        "prompt_max_chars": int(th.get("prompt_max_chars") or 6000),
        "thread_stale": int(th.get("thread_stale") or 3),
        "min_script_chars": int(th.get("min_script_chars") or 100),
    }

    def on(rid):
        return rid not in disabled

    plan = db.get_setting("plan_" + pid, {}) or {}
    if on("plan_visual") and not (str(plan.get("visualBrief") or "").strip() or str(plan.get("styleNote") or "").strip()):
        add("plan_visual", "info", pid, pname, "创作方案还没有填写「统一画面要求 / 画风说明」", "去「创作方案 → 结构化方案」补充")

    scripts = _order_scripts(db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or [])
    if not scripts:
        if on("script_missing"):
            add("script_missing", "warn", pid, pname, "项目还没有保存任何一集剧本", "先在短剧工作室上传原文或用 AI 编剧写第一集")
        return
    segs = db.query("SELECT * FROM script_segments WHERE project_id=? ORDER BY script_id, idx, created_at", (pid,)) or []
    shots = db.query("SELECT * FROM shots WHERE project_id=? ORDER BY script_id, idx, created_at", (pid,)) or []
    assets = {a["id"]: a for a in (db.query("SELECT id, kind, name, path FROM assets WHERE project_id=?", (pid,)) or [])}
    takes = {}
    try:
        for t in (db.query("SELECT shot_id, chosen, status, number FROM shot_takes WHERE project_id=?", (pid,)) or []):
            takes.setdefault(t["shot_id"], []).append(t)
    except Exception:
        pass
    segs_by_sid, shots_by_sid, shot_by_seg = {}, {}, {}
    for g in segs:
        segs_by_sid.setdefault(g["script_id"], []).append(g)
    for s in shots:
        shots_by_sid.setdefault(s["script_id"], []).append(s)
        if s.get("segment_id"):
            shot_by_seg.setdefault(s["segment_id"], s)

    for i, sc in enumerate(scripts, 1):
        sid = sc["id"]
        content = sc.get("content") or ""
        chars = len(re.sub(r"\s+", "", content))
        stitle = sc.get("title") or ("第%d集" % i)
        if not content.strip():
            if on("script_empty"):
                add("script_empty", "error", pid, pname, "第%d集《%s》正文为空" % (i, stitle), "补写或重新保存本集剧本", script=sc)
        elif on("script_short") and chars < th["min_script_chars"]:
            add("script_short", "warn", pid, pname, "第%d集《%s》正文仅 %d 字（少于 %d 字）" % (i, stitle, chars, th["min_script_chars"]),
                "确认内容是否完整", script=sc)
        s_segs = segs_by_sid.get(sid, [])
        if content.strip() and not s_segs and on("segments_missing"):
            add("segments_missing", "warn", pid, pname, "第%d集《%s》还没有解析段落" % (i, stitle), "到「概览」点「一键解析剧本」先拆段", script=sc)
        rows = []
        if s_segs:
            for j, g in enumerate(s_segs, 1):
                sh = shot_by_seg.get(g["id"])
                if sh is None:
                    sh = next((x for x in shots_by_sid.get(sid, []) if int(x.get("idx") or 0) == int(g.get("idx") or j) and not x.get("segment_id")), None)
                rows.append((j, g, sh))
        else:
            for j, sh in enumerate(shots_by_sid.get(sid, []), 1):
                rows.append((j, {"id": "", "title": sh.get("title") or "", "content": sh.get("description") or "",
                                 "duration": sh.get("duration") or 0, "idx": j, "_virtual": True}, sh))
        for idx, g, sh in rows:
            gtitle = g.get("title") or (sh or {}).get("title") or ("第%d段" % idx)
            gc = str(g.get("content") or "")
            if not g.get("_virtual"):
                if on("segment_empty") and not gc.strip():
                    add("segment_empty", "warn", pid, pname, "第%d集第%d段「%s」正文为空" % (i, idx, gtitle), "补写段落正文或重新解析剧本", script=sc, seg=g)
                try:
                    sec = int(float(g.get("duration") or 0))
                except Exception:
                    sec = 0
                gchars = len(re.sub(r"\s+", "", gc))
                if on("segment_long") and (gchars > th["segment_max_chars"] or sec > th["segment_max_sec"]):
                    add("segment_long", "warn", pid, pname, "第%d集第%d段「%s」偏长（%d 字 / %d 秒）" % (i, idx, gtitle, gchars, sec),
                        "建议 ≤%d 字且 ≤%d 秒，必要时拆段" % (th["segment_max_chars"], th["segment_max_sec"]), script=sc, seg=g)
            if not sh:
                continue
            if on("shot_missing_desc") and not str(sh.get("description") or "").strip():
                add("shot_missing_desc", "info", pid, pname, "第%d集第%d段「%s」分镜缺画面描述" % (i, idx, gtitle), "到导演台或剧本页补全画面描述", script=sc, seg=g, shot=sh)
            try:
                sdur = float(re.sub(r"[^\d.]", "", str(sh.get("duration") or "")) or 0)
            except Exception:
                sdur = 0
            if on("shot_long") and sdur > 15:
                add("shot_long", "info", pid, pname, "第%d集第%d段镜头时长 %gs 偏长（>15s）" % (i, idx, sdur), "考虑拆成两个镜头，节奏更稳", script=sc, seg=g, shot=sh)
            prompt = str(sh.get("prompt") or "")
            params = _j(sh.get("params"))
            if not prompt.strip():
                if on("prompt_missing"):
                    add("prompt_missing", "error", pid, pname, "第%d集第%d段「%s」缺提示词" % (i, idx, gtitle), "到导演台生成本段提示词", script=sc, seg=g, shot=sh)
            else:
                if on("prompt_cjk") and re.search(r"[\u4e00-\u9fff]", prompt):
                    add("prompt_cjk", "warn", pid, pname, "第%d集第%d段「%s」提示词含中文" % (i, idx, gtitle), "提示词应为英文；可在导演台重新生成或翻译", script=sc, seg=g, shot=sh)
                if on("prompt_long") and len(prompt) > th["prompt_max_chars"]:
                    add("prompt_long", "warn", pid, pname, "第%d集第%d段提示词 %d 字符，超过 %d" % (i, idx, len(prompt), th["prompt_max_chars"]),
                        "精简重复描述，保留关键镜头信息", script=sc, seg=g, shot=sh)
            if on("prompt_stale") and str(sh.get("prompt_stale") or "").strip():
                add("prompt_stale", "warn", pid, pname, "第%d集第%d段「%s」提示词待更新：%s" % (i, idx, gtitle, str(sh.get("prompt_stale"))[:60]),
                    "重新生成提示词并核对现有视频", script=sc, seg=g, shot=sh)
            if on("prompt_locked_changed") and sh.get("prompt_locked") and params.get("lockedPrompt") and str(params.get("lockedPrompt")) != prompt:
                add("prompt_locked_changed", "warn", pid, pname, "第%d集第%d段「%s」锁稿已变更" % (i, idx, gtitle),
                    "在导演台点「更新锁稿」或解除锁定", script=sc, seg=g, shot=sh)
            # 资产卡
            slots = _j(sh.get("slots"))
            ids = []
            for k in ("img", "aud", "vid"):
                arr = slots.get(k) if isinstance(slots.get(k), list) else []
                ids += [x for x in arr if x]
            if on("slots_missing") and not ids:
                add("slots_missing", "info", pid, pname, "第%d集第%d段「%s」资产卡还没有绑定素材" % (i, idx, gtitle), "到导演台匹配或绑定素材", script=sc, seg=g, shot=sh)
            if ids:
                if on("asset_dup") and len(ids) != len(set(ids)):
                    add("asset_dup", "info", pid, pname, "第%d集第%d段「%s」资产卡有重复绑定的素材" % (i, idx, gtitle), "在导演台移出重复项", script=sc, seg=g, shot=sh)
                missing = []
                for aid in dict.fromkeys(ids):
                    a = assets.get(aid)
                    if not a or not str(a.get("path") or "").strip():
                        missing.append((a or {}).get("name") or aid)
                if on("asset_missing_file") and missing:
                    add("asset_missing_file", "warn", pid, pname, "第%d集第%d段资产卡缺素材文件：%s%s" % (i, idx, "、".join(missing[:3]), "…" if len(missing) > 3 else ""),
                        "到「制作素材」补生成图片或上传文件", script=sc, seg=g, shot=sh)
            # 出片与审核
            tk = takes.get(sh["id"], [])
            chosen = next((x for x in tk if x.get("chosen")), None)
            rv = str(params.get("review") or "pending")
            if on("video_missing") and prompt.strip() and not chosen:
                add("video_missing", "info", pid, pname, "第%d集第%d段「%s」有提示词但还没有采用成片" % (i, idx, gtitle), "到导演台生成视频并选片采用", script=sc, seg=g, shot=sh)
            if on("video_stale") and chosen and str(sh.get("video_stale") or "").strip():
                add("video_stale", "warn", pid, pname, "第%d集第%d段成片需更新：%s" % (i, idx, str(sh.get("video_stale"))[:60]), "重新生成视频并选片采用", script=sc, seg=g, shot=sh)
            if on("review_rework") and rv == "rework":
                extra = ("：" + str(params.get("reworkReason"))[:50]) if params.get("reworkReason") else ""
                add("review_rework", "warn", pid, pname, "第%d集第%d段「%s」已退回返工未处理%s" % (i, idx, gtitle, extra), "按返工原因修改后重新生成并验收", script=sc, seg=g, shot=sh)
            elif on("review_pending") and chosen and rv != "accepted":
                add("review_pending", "info", pid, pname, "第%d集第%d段「%s」已有成片但待审核" % (i, idx, gtitle), "到「审片与交付」复看并通过或退回", script=sc, seg=g, shot=sh)

    # 故事档案与连续性
    from .routers import bible as bible_mod
    b = db.get_setting("bible_" + pid, {}) or {}
    nonempty = isinstance(b, dict) and any((b.get(k) or []) for k in ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events"))
    if not nonempty:
        if on("bible_empty"):
            add("bible_empty", "info", pid, pname, "还没有建立故事档案（人物 / 规则 / 伏笔）", "到「故事档案」点快速扫描或 AI 抽取")
    else:
        try:
            ck = bible_mod._check_bible(pid, bible_mod._clean_bible(b), th["thread_stale"])
        except Exception:
            ck = {"issues": []}
        smap = {sc["id"]: sc for sc in scripts}
        for it in ck.get("issues") or []:
            kind = it.get("kind")
            lv = it.get("level") or "info"
            msg = it.get("message") or ""
            hint = it.get("hint") or ""
            if kind == "people":
                if lv == "info" and "还没有人物" in msg:
                    continue
                rule = "continuity_people"
            elif kind == "scene":
                rule = "continuity_scene"
            elif kind == "thread":
                rule = "continuity_thread"
            else:
                continue
            if not on(rule):
                continue
            sc = smap.get(it.get("script_id") or "")
            add(rule, lv, pid, pname, msg, hint, script=sc)

        if on("bible_impact_pending"):
            try:
                imp = db.get_setting("bible_impact_" + pid, None) or {}
                affected = imp.get("affected") if isinstance(imp, dict) else None
                if isinstance(affected, list) and affected:
                    stale_now = {r["id"]: str(r.get("prompt_stale") or "") for r in (db.query("SELECT id, prompt_stale FROM shots WHERE project_id=?", (pid,)) or [])}
                    un = [x for x in affected if str(x.get("shot_id")) in stale_now and "故事档案" not in stale_now[str(x.get("shot_id"))] and bool(x.get("has_prompt", True))]
                    if un:
                        sc = smap.get(un[0].get("script_id") or "")
                        add("bible_impact_pending", "info", pid, pname,
                            "故事档案最近一次变更可能影响 %d 段提示词（尚未标记待更新）" % len(un),
                            "到「故事档案 → 变更影响」查看受影响段落并一键标记待更新", script=sc)
            except Exception:
                pass


def run_all(project_id=None, auto=False):
    from . import dispatch
    cfg = dispatch.get_rules().get("autocheck") or {}
    if project_id:
        ps = db.query("SELECT id, name FROM projects WHERE id=?", (project_id,)) or []
    else:
        ps = db.query("SELECT id, name FROM projects ORDER BY COALESCE(pinned,0) DESC, updated_at DESC") or []
    now_ms = int(time.time() * 1000)
    out_projects = []
    rule_counts = {}
    total = {"error": 0, "warn": 0, "info": 0, "total": 0}
    for p in ps:
        issues = []

        def add(rule, level, pid, pname, message, hint="", script=None, seg=None, shot=None):
            rr = _RMAP.get(rule) or {"name": rule, "tab": "script"}
            issues.append({
                "rule": rule, "ruleName": rr["name"], "level": level,
                "project_id": pid, "project_name": pname,
                "script_id": (script or {}).get("id") or "", "script_title": (script or {}).get("title") or "",
                "segment_id": (seg or {}).get("id") or "", "shot_id": (shot or {}).get("id") or "",
                "title": (seg or {}).get("title") or (shot or {}).get("title") or "",
                "message": message, "hint": hint, "tab": rr.get("tab") or "script",
            })

        try:
            _run_project(p, cfg, add)
        except Exception as e:
            issues.append({"rule": "internal", "ruleName": "走查异常", "level": "warn", "project_id": p["id"], "project_name": p.get("name") or "",
                           "script_id": "", "script_title": "", "segment_id": "", "shot_id": "", "title": "",
                           "message": "走查该项目时出错：" + str(e)[:160], "hint": "", "tab": "overview"})
        lv = {"error": 0, "warn": 0, "info": 0}
        for it in issues:
            lv[it["level"]] = lv.get(it["level"], 0) + 1
            rule_counts[it["rule"]] = rule_counts.get(it["rule"], 0) + 1
        lv["total"] = len(issues)
        for k in total:
            total[k] += lv.get(k, 0)
        out_projects.append({"id": p["id"], "name": p.get("name") or "未命名项目", "summary": lv, "issues": issues})

    report = {"at": now_ms, "auto": bool(auto), "scope": ("project" if project_id else "all"),
              "projectIds": [p["id"] for p in ps], "summary": total, "ruleCounts": rule_counts, "projects": out_projects,
              "thresholds": cfg.get("thresholds") or {}, "disabledRules": cfg.get("disabled_rules") or []}
    # 限制总问题条数，避免 settings 过大
    cnt, truncated = 0, False
    for pr in report["projects"]:
        keep = []
        for it in pr["issues"]:
            if cnt >= 400:
                truncated = True
                break
            keep.append(it)
            cnt += 1
        pr["issues"] = keep
    report["truncated"] = truncated
    try:
        db.set_setting("autocheck_last", report)
        hist = db.get_setting("autocheck_history", []) or []
        if not isinstance(hist, list):
            hist = []
        hist = ([{"at": now_ms, "auto": bool(auto), "scope": report["scope"], "summary": total}] + hist)[:20]
        db.set_setting("autocheck_history", hist)
    except Exception:
        pass
    return report


def maybe_auto_run():
    """定时自动走查：按 dispatch_rules.autocheck.interval_min 触发（0=关闭）。"""
    from . import dispatch
    cfg = dispatch.get_rules().get("autocheck") or {}
    try:
        interval = int(cfg.get("interval_min") or 0)
    except Exception:
        interval = 0
    if not cfg.get("enabled", True) or interval <= 0:
        return None
    last = db.get_setting("autocheck_auto_at", 0) or 0
    try:
        last = float(last)
    except Exception:
        last = 0.0
    last_s = last / 1000.0 if last > 1e12 else last
    now = time.time()
    if now - last_s < interval * 60:
        return None
    db.set_setting("autocheck_auto_at", int(now * 1000))
    return run_all(None, auto=True)


def last_report():
    return {"report": db.get_setting("autocheck_last", None), "history": db.get_setting("autocheck_history", []) or [],
            "autoAt": db.get_setting("autocheck_auto_at", 0) or 0}
