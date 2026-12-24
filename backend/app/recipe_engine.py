"""写法配方五维（运镜 / 表演 / 关系 / 光线 / 构图）× auto / fixed / off。

- 内置配方库随包放在 recipe_data/（来自参考实例的公开默认数据：运镜、表演情绪、双人关系、光线、构图）；
- 写提示词时按本段剧情 / 描写 / 对白语气挑候选写法，作为「参考」追加进系统提示（不覆盖剧本与写法 SKILL）；
- 规则：剧本已写明运镜/光线/构图 → 以剧本为准不叠加；动作强度 R1/R2/R3 或打斗文本 → 不叠加运镜与双人关系；
  fixed 指定运镜与剧本方向冲突时保留剧本并给出提示；每维最多 1 条（表演最多 2 条），总预算 900 字，超了先丢自动项；
- 配置存在创作方案 plan_<pid>.recipe = {"routing": "auto|off", "dims": {camera:{mode,id}, acting:{mode,id,level}, ...}}（可项目级/本集覆盖）。
"""
import json
import os
import re

DATA_DIR = os.path.join(os.path.dirname(__file__), "recipe_data")
BUDGET = 900
DIMS = [
    ("camera", "运镜", "镜头运动与景别"),
    ("acting", "表演", "表演情绪与强度（可绑定对白语气）"),
    ("relation", "双人关系", "两人互动与站位关系"),
    ("lighting", "光线", "布光与影调"),
    ("composition", "构图", "画面构图与平衡"),
]
DIM_LABELS = {d: lb for d, lb, _ in DIMS}
INTENSITY_LABEL = {"restrained": "克制", "medium": "中等", "expressive": "外放"}
_LIB = None
_BUILTIN_LIB = None

# 剧本/描写里已经写明时，不再叠加对应配方（以剧本为准）
EXPLICIT_CAMERA = re.compile(
    r"推镜|拉镜|摇镜|移镜|跟拍|航拍|手持|升镜|降镜|环绕镜|俯拍|仰拍|俯视角|仰视角|主观视角|过肩|特写|近景|中景|远景|全景|大远景"
    r"|镜头[推拉摇移跟升降转]|镜头(?:固定|不动|锁定)|镜头从[^，。；\n]{1,18}(?:移[向到至]|转[向到至]|摇[向到至])"
    r"|推近|拉近|拉远|推远|推向|拉开镜头|摇向|甩镜|拉焦|焦点(?:从|由)|慢动作|慢镜头|升格|固定镜头|锁定镜头|一镜到底|长镜头|变焦|景别|运镜|机位"
    r"|dolly|pan |tilt|close-?up|wide shot|tracking|slow.?motion|push.?in|pull.?back|rack focus|locked-off", re.I)
EXPLICIT_LIGHT = re.compile(
    r"布光|打光|灯光|光线|光源|逆光|侧光|顶光|底光|轮廓光|伦勃朗|蝴蝶光|柔光|硬光|高调|低调|剪影|明暗对比|色温|冷暖光|霓虹光|烛光|火光|月光|晨光|夕阳|丁达尔|黄金时刻|蓝调"
    r"|backlight|rim light|low.?key|high.?key|chiaroscuro", re.I)
EXPLICIT_COMPOSITION = re.compile(
    r"构图|三分|居中|对称|留白|引导线|框中框|前景|景深|虚化|层次感|画幅|横构图|竖构图|rule of thirds|leading lines|negative space", re.I)
_COMBAT_RE = re.compile(r"打斗|交手|挥拳|出拳|踢向|踹|劈|斩|开枪|枪战|厮杀|搏斗|对决|冲撞|格斗|打起来|扭打|追杀")
_FIXED_FAMILIES = {"固定"}
_MOVING_FAMILIES = {"推拉", "跟随", "摇", "升降", "环绕", "手持", "横移", "移动", "航拍"}

_HEAD = ("候选写法（本地配方库按这一镜的剧情挑出，只在剧本没有写明时参考；与剧本、人物设定、风格锚冲突时一律以剧本为准；"
         "用自己的话融入画面，不要整句照抄；每镜仍只用一个主运镜，不增加剧本没有的镜头、人物或事件）：")


def _load(name):
    try:
        with open(os.path.join(DATA_DIR, name), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _norm(r, kind):
    if not isinstance(r, dict) or not r.get("id"):
        return None
    return {
        "id": str(r.get("id"))[:64], "kind": kind,
        "name": str(r.get("name") or r.get("id"))[:60],
        "group": str(r.get("family") or r.get("cat") or "")[:30],
        "scale": str(r.get("scale") or "")[:20],
        "zh": str(r.get("zh") or "")[:400],
        "en": str(r.get("en") or "")[:600],
        "lens": str(r.get("lens") or "")[:200],
        "risk": str(r.get("risk") or "")[:200],
        "cues": [str(x) for x in (r.get("cues") or []) if isinstance(x, str)][:30],
        "avoid": [str(x) for x in (r.get("avoid") or []) if isinstance(x, str)][:20],
    }


def builtin_library():
    """只含随包内置配方（不合并用户停用 / 覆盖 / 自建），供配方库管理与校验使用。"""
    global _BUILTIN_LIB
    if _BUILTIN_LIB is not None:
        return _BUILTIN_LIB
    cam, seen = [], set()
    for fn in ("recipes-camera.json", "recipes-camera-ext.json"):
        for r in (_load(fn).get("recipes") or []):
            x = _norm(r, "camera")
            if x and x["id"] not in seen:
                seen.add(x["id"])
                cam.append(x)
    emos, rels = [], []
    seen_e, seen_r = set(), set()
    for fn in ("recipes-acting.json", "recipes-acting-ext.json"):
        d = _load(fn)
        for e in (d.get("emotions") or []):
            if not isinstance(e, dict) or not e.get("id") or e["id"] in seen_e:
                continue
            seen_e.add(e["id"])
            emos.append({
                "id": str(e["id"])[:64], "kind": "acting", "name": str(e.get("name") or e["id"])[:40],
                "group": "情绪", "scale": "", "zh": "", "risk": "",
                "cues": [str(x) for x in (e.get("cues") or []) if isinstance(x, str)][:30],
                "avoid": [str(x) for x in (e.get("avoid") or []) if isinstance(x, str)][:20],
                "en": str(e.get("medium") or e.get("expressive") or e.get("restrained") or "")[:400],
                "levels": {
                    "restrained": str(e.get("restrained") or "")[:400],
                    "medium": str(e.get("medium") or "")[:400],
                    "expressive": str(e.get("expressive") or "")[:400],
                },
                "tone4": e.get("tone4") if isinstance(e.get("tone4"), dict) else {},
            })
        for r in (d.get("relations") or []):
            x = _norm(r, "relation")
            if x and x["id"] not in seen_r:
                seen_r.add(x["id"])
                x["zh"] = x["name"]
                rels.append(x)
    lit = [x for x in (_norm(r, "lighting") for r in (_load("recipes-lighting.json").get("recipes") or [])) if x]
    seen = set()
    lit2 = []
    for x in lit:
        if x["id"] not in seen:
            seen.add(x["id"])
            lit2.append(x)
    cmp_ = []
    seen = set()
    for r in (_load("recipes-composition.json").get("recipes") or []):
        x = _norm(r, "composition")
        if x and x["id"] not in seen:
            seen.add(x["id"])
            cmp_.append(x)
    _BUILTIN_LIB = {"camera": cam, "emotions": emos, "relations": rels, "lighting": lit2, "composition": cmp_}
    return _BUILTIN_LIB


def invalidate():
    """用户配方库变更后清掉合并缓存。"""
    global _LIB
    _LIB = None


def library():
    """内置配方 + 用户停用 / 覆盖 / 自建（recipe_store.apply_overlay）。"""
    global _LIB
    if _LIB is not None:
        return _LIB
    base = builtin_library()
    try:
        from . import recipe_store
        _LIB = recipe_store.apply_overlay(base)
    except Exception:
        _LIB = base
    return _LIB


def catalog():
    """给前端：五维配方目录（不含英文大段细节也可；含 zh/en/cues 便于浏览）。"""
    lib = library()
    def slim(r, with_levels=False):
        out = {"id": r["id"], "name": r["name"], "group": r.get("group") or "", "zh": r.get("zh") or "",
               "en": r.get("en") or "", "cues": r.get("cues") or [], "risk": r.get("risk") or ""}
        if r.get("scale"):
            out["scale"] = r["scale"]
        if with_levels:
            out["levels"] = [{"level": k, "label": INTENSITY_LABEL[k], "text": (r.get("levels") or {}).get(k) or ""} for k in ("restrained", "medium", "expressive")]
        return out
    return {
        "dims": [{"id": d, "label": lb, "desc": ds} for d, lb, ds in DIMS],
        "camera": [slim(x) for x in lib["camera"]],
        "acting": [slim(x, True) for x in lib["emotions"]],
        "relation": [slim(x) for x in lib["relations"]],
        "lighting": [slim(x) for x in lib["lighting"]],
        "composition": [slim(x) for x in lib["composition"]],
        "counts": {"camera": len(lib["camera"]), "acting": len(lib["emotions"]), "relation": len(lib["relations"]),
                   "lighting": len(lib["lighting"]), "composition": len(lib["composition"])},
    }


# ---------------- 路由 / 挑选 ----------------
def _hits(text, words):
    tl = str(text or "").lower()
    out = []
    for w in (words or []):
        w = str(w or "").strip()
        if w and w.lower() in tl and w not in out:
            out.append(w)
    return out


def _rank(items, text, min_hits=1):
    scored = []
    for r in (items or []):
        hit = _hits(text, r.get("cues"))
        bad = _hits(text, r.get("avoid"))
        if len(hit) >= min_hits and not bad:
            scored.append({"r": r, "hit": hit})
    scored.sort(key=lambda x: (-len(x["hit"]), -sum(len(w) for w in x["hit"]), x["r"]["id"]))
    return scored


def intensity_of(text, mode=""):
    t = str(text or "")
    if re.search(r"强忍|压抑|克制|压着|隐忍|不动声色|强压|咬牙忍|默默|轻声|微微", t):
        return "restrained"
    if re.search(r"咆哮|崩溃|嘶吼|放声|嚎啕|歇斯底里|失控|暴怒|大吼|痛哭|狂", t):
        return "expressive"
    if re.search(r"纪实|历史|科普|人物志|新闻|解说|narration", str(mode or ""), re.I):
        return "restrained"
    return "medium"


def _camera_direction(text):
    t = str(text or "")
    if re.search(r"固定镜头|镜头固定|镜头不动|锁定镜头|固定机位|static|locked-off", t, re.I):
        return "still"
    if EXPLICIT_CAMERA.search(t):
        return "moving"
    return ""


def _disp(v):
    if v in (None, "", [], {}):
        return False
    return True


def norm_dims(dims):
    dims = dims if isinstance(dims, dict) else {}
    out = {}
    for d, _, _ in DIMS:
        x = dims.get(d) if isinstance(dims.get(d), dict) else {}
        mode = str(x.get("mode") or "auto")
        if mode not in ("auto", "fixed", "off"):
            mode = "auto"
        item = {"mode": mode, "id": str(x.get("id") or "").strip()[:64]}
        if d == "acting":
            item["level"] = x.get("level") if x.get("level") in ("restrained", "medium", "expressive") else ""
        out[d] = item
    return out


def route(*, text="", dialogue=None, relation_text=None, mode="", fight=False, off=False, dims=None, skip_ids=None, skip_labels=None):
    """按五维配置挑选候选写法。返回 {camera, acting, relation, lighting, composition, trace, skipped, conflict?, routing, dims}。
    skip_ids = 当前画风不推荐的配方 id（不会进入候选池；人工指定命中时给出说明）。"""
    out = {"camera": [], "acting": [], "relation": None, "lighting": None, "composition": None,
           "trace": [], "skipped": [], "routing": "off" if off else "auto", "dims": norm_dims(dims)}
    skip = set(skip_ids or [])
    if skip_labels:
        out["skipped"].append("画风不推荐：" + "；".join(skip_labels))
    if off:
        out["skipped"].append("已在创作方案中整体关闭写法配方")
        return out
    dm = out["dims"]
    dim_spec = lambda d: dm.get(d) or {"mode": "auto", "id": ""}
    body = str(text or "")
    dialogue = dialogue if isinstance(dialogue, list) else []
    has_fixed = any(dim_spec(d)["mode"] == "fixed" for d, _, _ in DIMS)
    if not has_fixed and len(re.sub(r"\s+", "", body)) < 6:
        out["skipped"].append("本段剧情/画面文字太少，不自动挑配方")
        return out
    lib = library()
    all_cam, all_emos, all_rels, all_lit, all_cmp = lib["camera"], lib["emotions"], lib["relations"], lib["lighting"], lib["composition"]
    cam_pool = [c for c in all_cam if c["id"] not in skip]
    emos = [e for e in all_emos if e["id"] not in skip]
    rels = [r for r in all_rels if r["id"] not in skip]
    lit_pool = [r for r in all_lit if r["id"] not in skip]
    cmp_pool = [r for r in all_cmp if r["id"] not in skip]

    # 1) 运镜
    cs = dim_spec("camera")
    direction = _camera_direction(body)
    if cs["mode"] == "off":
        out["skipped"].append("已关闭运镜配方")
    elif fight:
        if cs["mode"] == "fixed":
            out["skipped"].append("动作/打戏段：已保留动作编排，未套用指定的运镜配方")
        else:
            out["skipped"].append("动作/打戏段：运镜交给动作/镜头规则，不再叠加运镜配方")
    elif cs["mode"] == "fixed":
        cam = next((c for c in all_cam if c["id"] == cs.get("id")), None)
        if not cam:
            out["skipped"].append("指定的运镜配方「%s」不存在或已停用" % (cs.get("id") or ""))
        elif cam["id"] in skip:
            out["skipped"].append("指定运镜「%s」与当前画风冲突（画风不推荐）" % cam["name"])
        else:
            fam = cam.get("group") or ""
            req = "still" if fam in _FIXED_FAMILIES else ("moving" if fam in _MOVING_FAMILIES else _camera_direction(cam.get("name") or ""))
            if direction and req and direction != req:
                out["conflict"] = {"id": cam["id"], "name": cam["name"],
                                   "reason": "指定运镜「%s」与剧本已写明的运镜方向冲突，已保留剧本要求；请把运镜改为自动或选择一致的方向。" % cam["name"]}
                out["skipped"].append(out["conflict"]["reason"])
            else:
                out["camera"] = [cam]
                out["trace"].append({"kind": "camera", "id": cam["id"], "name": cam["name"], "why": ["人工指定"]})
    elif EXPLICIT_CAMERA.search(body) or direction:
        out["skipped"].append("剧本/画面描述已写明运镜或景别：以剧本为准，不叠加运镜配方")
    else:
        top = _rank(cam_pool, body)
        if top:
            out["camera"] = [top[0]["r"]]
            out["trace"].append({"kind": "camera", "id": top[0]["r"]["id"], "name": top[0]["r"]["name"], "why": top[0]["hit"][:5]})
        else:
            out["skipped"].append("没有贴合的运镜配方：沿用通用镜头调度")

    # 2) 表演
    aspec = dim_spec("acting")
    def add_acting(recipe, level, speaker, why, dnum=0):
        out["acting"].append({"recipe": recipe, "level": level, "speaker": speaker, "dialogueNumber": dnum})
        out["trace"].append({"kind": "acting", "id": recipe["id"], "name": recipe["name"], "level": level,
                             "speaker": speaker, "dialogueNumber": dnum, "why": why})
    if aspec["mode"] == "off":
        out["skipped"].append("已关闭表演配方")
    elif aspec["mode"] == "fixed":
        fx = next((e for e in all_emos if e["id"] == aspec.get("id")), None)
        if not fx:
            out["skipped"].append("指定的表演配方「%s」不存在或已停用" % (aspec.get("id") or ""))
        elif fx["id"] in skip:
            out["skipped"].append("指定表演「%s」与当前画风冲突（画风不推荐）" % fx["name"])
        else:
            level = aspec.get("level") or intensity_of(body, mode)
            add_acting(fx, level, "", ["人工指定"])
    else:
        scene = _rank(emos, body)
        if scene:
            add_acting(scene[0]["r"], intensity_of(body, mode), "", ["命中：" + "、".join(scene[0]["hit"][:5])])
        for idx, d in enumerate(dialogue):
            if not isinstance(d, dict):
                continue
            spk, txt, tone = str(d.get("spk") or "").strip(), str(d.get("text") or "").strip(), str(d.get("tone") or "").strip()
            if not spk or not txt or not tone:
                continue
            top = _rank(emos, tone)
            if not top:
                continue
            if len(out["acting"]) >= 2:
                out["skipped"].append("本段已选两条表演配方，未发送第 %d 句对白的「%s」语气参考" % (idx + 1, tone))
                continue
            add_acting(top[0]["r"], intensity_of(tone, mode), spk, ["第 %d 句对白语气：%s" % (idx + 1, tone)], idx + 1)

    # 3) 双人关系
    rspec = dim_spec("relation")
    if rspec["mode"] == "off":
        out["skipped"].append("已关闭双人关系配方")
    elif fight:
        if rspec["mode"] == "fixed":
            out["skipped"].append("动作/打戏段：已保留动作编排，未套用指定的双人关系配方")
    elif rspec["mode"] == "fixed":
        fx = next((r for r in all_rels if r["id"] == rspec.get("id")), None)
        if not fx:
            out["skipped"].append("指定的双人关系配方「%s」不存在或已停用" % (rspec.get("id") or ""))
        elif fx["id"] in skip:
            out["skipped"].append("指定双人关系「%s」与当前画风冲突（画风不推荐）" % fx["name"])
        else:
            out["relation"] = fx
            out["trace"].append({"kind": "relation", "id": fx["id"], "name": fx["name"], "why": ["人工指定"]})
    else:
        scene = relation_text if isinstance(relation_text, str) else body
        # 排除画外叙述与被否定的动作（简化版）
        scene = re.sub(r"(?:画外音?|独白|旁白|电话那头|(?:没有|并未|从未|不曾|未曾|没)(?:向|对|跟|与|和|给))[^，,。！？!?；;\n]*", " ", scene)
        for item in _rank(rels, scene):
            r = item["r"]
            if r["id"] == "rel-proposal" and re.search(r"拒绝|被拒|婉拒|回绝|摇头|(?:没有|没|未|不)(?:点头|同意|答应|愿意|接受|回答|回应|作答)", body):
                continue
            out["relation"] = r
            out["trace"].append({"kind": "relation", "id": r["id"], "name": r["name"], "why": item["hit"][:5]})
            break

    # 4) 光线
    lspec = dim_spec("lighting")
    if lspec["mode"] == "off":
        out["skipped"].append("已关闭光线配方")
    elif lspec["mode"] == "fixed":
        fx = next((r for r in all_lit if r["id"] == lspec.get("id")), None)
        if not fx:
            out["skipped"].append("指定的光线配方「%s」不存在或已停用" % (lspec.get("id") or ""))
        elif fx["id"] in skip:
            out["skipped"].append("指定光线「%s」与当前画风冲突（画风不推荐）" % fx["name"])
        else:
            out["lighting"] = fx
            out["trace"].append({"kind": "lighting", "id": fx["id"], "name": fx["name"], "why": ["人工指定"]})
    elif EXPLICIT_LIGHT.search(body):
        out["skipped"].append("剧本/画面描述已写明光线：以剧本为准，不叠加光线配方")
    else:
        top = _rank(lit_pool, body)
        if top:
            out["lighting"] = top[0]["r"]
            out["trace"].append({"kind": "lighting", "id": top[0]["r"]["id"], "name": top[0]["r"]["name"], "why": top[0]["hit"][:5]})

    # 5) 构图
    compspec = dim_spec("composition")
    if compspec["mode"] == "off":
        out["skipped"].append("已关闭构图配方")
    elif compspec["mode"] == "fixed":
        fx = next((r for r in all_cmp if r["id"] == compspec.get("id")), None)
        if not fx:
            out["skipped"].append("指定的构图配方「%s」不存在或已停用" % (compspec.get("id") or ""))
        elif fx["id"] in skip:
            out["skipped"].append("指定构图「%s」与当前画风冲突（画风不推荐）" % fx["name"])
        else:
            out["composition"] = fx
            out["trace"].append({"kind": "composition", "id": fx["id"], "name": fx["name"], "why": ["人工指定"]})
    elif EXPLICIT_COMPOSITION.search(body):
        out["skipped"].append("剧本/画面描述已写明构图：以剧本为准，不叠加构图配方")
    else:
        top = _rank(cmp_pool, body)
        if top:
            out["composition"] = top[0]["r"]
            out["trace"].append({"kind": "composition", "id": top[0]["r"]["id"], "name": top[0]["r"]["name"], "why": top[0]["hit"][:5]})
    return out


def _norm_space(s):
    return re.sub(r"\s+", " ", str(s or "")).strip()


def assemble_tail(route_obj):
    """把路由结果拼成候选写法尾部文本（≤900 字）。返回 (tail, rows, duplicates)。"""
    fixed = set(t["kind"] for t in (route_obj.get("trace") or []) if "人工指定" in (t.get("why") or []))
    rows, duplicates = [], []

    def add(kind, recipe, text, dnum=0):
        body = "" if kind == "acting" else _norm_space(recipe.get("en"))
        row = {"kind": kind, "id": recipe.get("id"), "name": recipe.get("name"), "text": text, "body": body, "dialogueNumber": dnum}
        prior = next((i for i, x in enumerate(rows) if x["body"] and x["body"] == body), -1)
        if prior >= 0:
            if kind in fixed and rows[prior]["kind"] not in fixed:
                duplicates.append(rows.pop(prior))
            else:
                duplicates.append(row)
                return
        rows.append(row)

    for c in route_obj.get("camera") or []:
        add("camera", c, "- 运镜参考「%s」：%s" % (c["name"], _norm_space(c.get("en"))))
    for a in route_obj.get("acting") or []:
        r = a["recipe"]
        level = a.get("level") or "medium"
        if a.get("speaker"):
            tone_txt = (r.get("tone4") or {}).get(level) or ""
            line = "- 已有对白可参照语气「%s」：第 %s 句对白（%s的原有台词），%s。画面表演仍按剧本。" % (
                r["name"], a.get("dialogueNumber") or 1, a["speaker"], tone_txt)
        else:
            txt = (r.get("levels") or {}).get(level) or r.get("en") or ""
            line = "- 表演参考「%s·%s」（按剧本确定人物）：%s" % (r["name"], INTENSITY_LABEL.get(level, "中等"), txt)
        add("acting", r, line, a.get("dialogueNumber") or 0)
    rel = route_obj.get("relation")
    if rel:
        add("relation", rel, "- 双人关系参考「%s」：%s" % (rel["name"], _norm_space(rel.get("en"))))
    lit = route_obj.get("lighting")
    if lit:
        add("lighting", lit, "- 光线参考「%s」（服从本镜的风格锚和局部色调）：%s" % (lit["name"], _norm_space(lit.get("en"))))
    cmp_ = route_obj.get("composition")
    if cmp_:
        add("composition", cmp_, "- 构图参考「%s」（服从画幅和已绑定参考图）：%s" % (cmp_["name"], _norm_space(cmp_.get("en"))))

    def render():
        return (_HEAD + "\n" + "\n".join(x["text"] for x in rows)) if rows else ""

    tail = render()
    while len(tail) > BUDGET and len(rows) > 1:
        drop = next((i for i in range(len(rows) - 1, -1, -1) if rows[i]["kind"] not in fixed), len(rows) - 1)
        popped = rows.pop(drop)
        duplicates.append(popped)
        tail = render()
    if len(tail) > BUDGET + 200:
        return "", [], duplicates
    return tail, rows, duplicates


def route_tail(route_obj):
    tail, rows, duplicates = assemble_tail(route_obj)
    keys = {(r["kind"], r["id"], r.get("dialogueNumber") or 0) for r in rows}
    route_obj["trace"] = [t for t in (route_obj.get("trace") or []) if (t["kind"], t["id"], t.get("dialogueNumber") or 0) in keys]
    if duplicates:
        route_obj["skipped"].append("超出预算或重复的配方未发送：" + "、".join(x["name"] for x in duplicates[:4]))
    return {"route": route_obj, "tail": tail}


def _parse_dialogues(shot, params):
    out = []
    meta = params.get("dialogueMeta") if isinstance(params, dict) else None
    if isinstance(meta, dict) and isinstance(meta.get("lines"), list):
        for ln in meta["lines"][:8]:
            if not isinstance(ln, dict):
                continue
            txt = str(ln.get("text") or ln.get("dialogue") or "").strip()
            spk = str(ln.get("speaker") or ln.get("spk") or "").strip()
            tone = str(ln.get("tone") or "").strip()
            if txt:
                out.append({"spk": spk, "text": txt, "tone": tone})
    if not out:
        for ln in str((shot or {}).get("dialogue") or "").split("\n"):
            m = re.match(r"^\s*([^\s：:（(]{1,12})(?:[（(][^）)]{0,20}[）)])?\s*[：:]\s*(.+)$", ln.strip())
            if m:
                out.append({"spk": m.group(1).strip(), "text": m.group(2).strip(), "tone": ""})
    return out


def _jobj(v):
    if isinstance(v, dict):
        return v
    try:
        o = json.loads(v or "{}")
        return o if isinstance(o, dict) else {}
    except Exception:
        return {}


def route_for_plan(pid, script_id="", shot=None, extra=None, plan=None, dims_override=None, text_override=None, mode_override=None, script=None):
    """按项目/集创作方案（plan.recipe）为某一镜挑五维配方。返回 {route, tail, recipe, dims_used}。"""
    if plan is None:
        try:
            from . import plan_store
            plan = plan_store.effective(pid, script_id) if pid else {}
        except Exception:
            plan = {}
    plan = plan if isinstance(plan, dict) else {}
    recipe = plan.get("recipe") if isinstance(plan.get("recipe"), dict) else {}
    off = str(recipe.get("routing") or "auto") == "off"
    base_dims = norm_dims(recipe.get("dims") if isinstance(recipe.get("dims"), dict) else {})
    dims = norm_dims(dims_override) if isinstance(dims_override, dict) else base_dims
    shot = shot if isinstance(shot, dict) else {}
    params = _jobj(shot.get("params"))
    visual = str(shot.get("description") or "").strip()
    dialogues = _parse_dialogues(shot, params)
    if isinstance(text_override, str) and text_override.strip():
        visual = text_override.strip()
    elif not visual:
        # 没有画面描述时，退回对白 / 附加文本 / 剧本文本（预览无分镜时）
        if isinstance(extra, dict):
            visual = str(extra.get("text") or "").strip()[:1200]
        if not visual and isinstance(script, dict):
            visual = str(script.get("content") or "").strip()[:800]
        if not visual:
            visual = "\n".join(d["text"] for d in dialogues)[:800]
    action = str(params.get("actionChoice") or plan.get("action") or "").strip()
    fight = action in ("R1", "R2", "R3") or bool(_COMBAT_RE.search(visual))
    mode = mode_override or str(plan.get("workType") or "")
    try:
        from . import recipe_store
        compat = recipe_store.aesthetic_skip(plan.get("aesthetic"), plan.get("styleNote"))
    except Exception:
        compat = {"ids": [], "labels": [], "rules": []}
    rt = route(text=visual, dialogue=dialogues, relation_text=visual, mode=mode, fight=fight, off=off, dims=dims,
               skip_ids=compat.get("ids"), skip_labels=compat.get("labels"))
    if compat.get("rules"):
        rt["compat"] = compat
    res = route_tail(rt)
    return {"route": res["route"], "tail": res["tail"], "recipe": recipe, "dims_used": dims, "off": off, "fight": fight,
            "compat": compat}
