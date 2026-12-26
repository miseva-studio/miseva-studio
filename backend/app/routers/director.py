"""导演台：模型目录、动态参数、提示词机检/修正、多版本选片（takes）。"""
import asyncio
import json
import os
import random
import re
import subprocess
import time

from fastapi import APIRouter, HTTPException, Request

from .. import config as cfg, db, llm, model_catalog, plan_store, skill_engine, video_ai, workflows, stale, writing_spec
from ..rules import _rules
from ..common import _llm_done, _llm_fail, _llm_task, normalize_prompt_sections, translate_prompt_cn
from ..preset_engine import compose_prompt_context, check_text, shot_check_ctx, record_usage, score_prompt, apply_overrides, get_model_profile, project_model
from .scripts import save_shot_prompt_version

router = APIRouter()

_PF_CN_SYS = (
    "你是影视提示词翻译。把给定的英文 H3 视频提示词忠实翻译成简体中文：\n"
    "1) 保留原有字段名、字段顺序与英文冒号（subject_definitions / summary / retention_analysis / detailed_description / integrated_multimodal_description / overall_soundscape / non_diegetic_music）；字段名保持英文原样，冒号后的正文译成中文；\n"
    "2) 原样保留所有标签与编号：<Subject N>、<Picture N>、<Audio N>、<Video N>、[Shot N]、At MM:SS.mmm 时间码、(S1)、(S2)、<d>[Chinese] …</d>（<d> 内的对白原文不翻译）、[reference generation]；\n"
    "3) 保留 retention_analysis 里的英文状态值（fully_preserved / partially_preserved / attribute_transfer / weak_reference / fully_copy / partially_copy / reference）；\n"
    "4) 只输出中文译文正文，不要解释、不要 Markdown 代码块、不要增删字段；non_diegetic_music 没有内容（N/A、None、No non-diegetic music.、无背景音乐 等）统一写成两行「non_diegetic_music:」换行「N/A」，不要译成句子；其他字段不要留 N/A、None 等占位符。"
)


async def _pf_translate_cn(text, provider, model):
    return await translate_prompt_cn(text, provider, model)


# ---------------- helpers ----------------
def _shot(sid):
    s = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "镜头不存在")
    return s


def _jobj(v, default=None):
    if isinstance(v, (dict, list)):
        return v
    try:
        return json.loads(v) if v else (default if default is not None else {})
    except Exception:
        return default if default is not None else {}


def _params(shot):
    p = _jobj(shot.get("params"), {})
    return p if isinstance(p, dict) else {}


def _slots(shot):
    s = _jobj(shot.get("slots"), {})
    if not isinstance(s, dict):
        s = {}
    for k, n in (("img", 9), ("aud", 3), ("vid", 3)):
        arr = s.get(k) if isinstance(s.get(k), list) else []
        s[k] = (arr + [""] * n)[:n]
    return s


def _wf_entry(wid):
    try:
        e, _g = workflows.load_entry(wid or "")
        return e or {}
    except Exception:
        return {}


def _wf_list():
    return model_catalog.video_workflows()


def _mode_of(wid, params):
    text = ((wid or "") + " " + str(params.get("workflow") or "")).lower()
    if "fasth3" in text or "fastvideo" in text:
        return "fasth3"
    if "ref2va" in text or "ref2v" in text:
        return "ref2va"
    return "fl2va"


def _slot_assets(shot):
    slots = _slots(shot)
    ids = []
    for k in ("img", "aud", "vid"):
        for x in slots.get(k) or []:
            if x and x not in ids:
                ids.append(x)
    out = []
    if ids:
        q = ",".join("?" for _ in ids)
        rows = db.query("SELECT id,name,kind,path,prompt,meta FROM assets WHERE id IN (%s)" % q, tuple(ids)) or []
        by = {r["id"]: r for r in rows}
        for aid in ids:
            a = by.get(aid)
            if a:
                a["slot_kind"] = "audio" if aid in (slots.get("aud") or []) else ("video" if aid in (slots.get("vid") or []) else "image")
                a["url"] = "/media/" + (a.get("path") or "")
                out.append(a)
    return out


def _image_refs(shot):
    slots = _slots(shot)
    imgs = []
    for aid in slots.get("img") or []:
        if not aid:
            continue
        a = db.one("SELECT id,path FROM assets WHERE id=?", (aid,))
        if a and a.get("path"):
            imgs.append("/media/" + a["path"])
    return imgs


def _issues(shot, prompt, params=None, catalog=None):
    params = params if isinstance(params, dict) else _params(shot)
    catalog = catalog or model_catalog.build_catalog()
    issues = []
    p = str(prompt if prompt is not None else (shot.get("prompt") or "")).strip()
    slots = _slots(shot)
    imgs = [x for x in slots.get("img") or [] if x]
    auds = [x for x in slots.get("aud") or [] if x]
    vids = [x for x in slots.get("vid") or [] if x]
    if not p:
        issues.append({"level": "error", "code": "empty_prompt", "message": "本段还没有填写/生成英文提示词"})
    else:
        if re.search(r"[\u4e00-\u9fff]", p):
            issues.append({"level": "warn", "code": "cjk", "message": "英文投喂提示词里包含中文，建议转成英文（台词可保留中文引号）"})
        if "<!--" in p or "options" in p.lower():
            issues.append({"level": "warn", "code": "markup", "message": "提示词里含有选项/注释标记，建议清理"})
        if len(p) > 3500:
            issues.append({"level": "warn", "code": "too_long", "message": "提示词偏长（%d 字符），可能超出模型上下文" % len(p)})
        for kind, tags, have, label in (
            ("image", r"<(?:Picture|Image)\s+(\d+)>", len(imgs), "图片"),
            ("audio", r"<Audio\s+(\d+)>", len(auds), "音频"),
            ("video", r"<Video\s+(\d+)>", len(vids), "视频"),
        ):
            nums = [int(x) for x in re.findall(tags, p, re.I)]
            if nums and max(nums) > have:
                issues.append({"level": "warn", "code": "ref_missing_" + kind, "message": "提示词引用了 %s %d，但资产卡只绑定了 %d 个%s素材" % (label, max(nums), have, label)})
        if imgs and not re.search(r"<(?:Picture|Image)\s+\d+>", p, re.I):
            issues.append({"level": "info", "code": "ref_unused", "message": "资产卡已绑定 %d 张图片，但提示词里没有 <Picture N> 引用标记" % len(imgs)})
    wid = str(params.get("workflowId") or "")
    wf = _wf_entry(wid)
    if wf:
        req = wf.get("required") or {}
        try:
            need_img = int(req.get("images") or 0)
        except Exception:
            need_img = 0
        if need_img and not imgs and not (wf.get("frameMode") and False):
            issues.append({"level": "error", "code": "need_ref_image", "message": "工作流「%s」至少需要 %d 张参考图，请先在资产卡绑定图片" % (wf.get("name") or wid, need_img)})
        lo, hi = wf.get("durationMin"), wf.get("durationMax")
        try:
            dur = float(params.get("duration") or 0)
        except Exception:
            dur = 0
        if dur and lo is not None and dur < float(lo):
            issues.append({"level": "warn", "code": "duration_short", "message": "当前时长 %ss 小于该工作流下限 %ss" % (dur, lo)})
        if dur and hi is not None and dur > float(hi):
            issues.append({"level": "warn", "code": "duration_long", "message": "当前时长 %ss 超过该工作流上限 %ss" % (dur, hi)})
    # 已选模型/编码器是否仍在本机
    unet = str(params.get("unetFile") or "").strip()
    clip = str(params.get("clipFile") or "").strip()
    if unet and not any(x.get("name") == unet for x in catalog.get("models") or []):
        issues.append({"level": "error", "code": "model_missing", "message": "已选主模型在本机不存在：%s" % unet})
    if clip and not any(x.get("name") == clip for x in catalog.get("encoders") or []):
        issues.append({"level": "error", "code": "encoder_missing", "message": "已选编码器在本机不存在：%s" % clip})
    # 所选模型是否与当前工作流模式/固定 LoRA 结构匹配
    wm = (model_catalog.workflow_models().get(wid) or {}) if wid else {}
    if unet and wm.get("models"):
        hit = next((x for x in wm.get("models") or [] if x.get("name") == unet), None)
        if hit and hit.get("compatible") is False:
            issues.append({"level": "warn", "code": "model_incompatible", "message": "主模型与当前工作流不匹配：%s" % (hit.get("reason") or "")})
    if clip and wm.get("encoders"):
        hit = next((x for x in wm.get("encoders") or [] if x.get("name") == clip), None)
        if hit and hit.get("compatible") is False:
            issues.append({"level": "warn", "code": "encoder_incompatible", "message": "编码器与当前工作流不匹配：%s" % (hit.get("reason") or "")})
    for key, label in (("turboFile", "加速 LoRA"), ("extraLora", "风格 LoRA")):
        f = str(params.get(key) or "").strip()
        if f and not any(x.get("name") == f for x in catalog.get("loras") or []):
            issues.append({"level": "warn", "code": "lora_missing", "message": "已选%s在本机不存在：%s" % (label, f)})
    # 资产卡重复绑定
    all_slots = imgs + auds + vids
    if len(all_slots) != len(set(all_slots)):
        issues.append({"level": "warn", "code": "slot_dup", "message": "资产卡有素材被绑定到了多个槽位"})
    # 设置里「规则与预设 → 检查规则」启用的内置/自定义检查（含检测词）
    try:
        for _x in check_text(scope="prompt", text=p, ctx=shot_check_ctx(shot)):
            issues.append({"level": _x.get("level") or "warn", "code": _x.get("code") or "rule", "message": _x.get("message") or ""})
    except Exception:
        pass
    return issues


# ---------------- 模型目录 / 工作流 ----------------
@router.get("/api/director/models")
def director_models():
    cat = model_catalog.build_catalog()
    cat = dict(cat)
    cat["workflows"] = _wf_list()
    return cat


@router.get("/api/shots/{sid}/director")
def director_get(sid: str):
    shot = _shot(sid)
    return {
        "shot": shot,
        "params": _params(shot),
        "slots": _slots(shot),
        "prompt_cn": shot.get("prompt_cn") or "",
        "prompt_locked": int(shot.get("prompt_locked") or 0),
        "takes": _takes_list(sid),
    }


@router.patch("/api/shots/{sid}/director")
async def director_patch(sid: str, req: Request):
    shot = _shot(sid)
    b = await req.json()
    sets, vals = [], []
    if "params" in b and isinstance(b.get("params"), dict):
        cur = _params(shot)
        cur.update(b.get("params") or {})
        sets.append("params=?")
        vals.append(json.dumps(cur, ensure_ascii=False))
    if "slots" in b and isinstance(b.get("slots"), dict):
        sl = _slots(shot)
        for k in ("img", "aud", "vid"):
            if k in b["slots"] and isinstance(b["slots"][k], list):
                n = 9 if k == "img" else 3
                arr = [str(x or "") for x in (b["slots"][k] + [""] * n)][:n]
                sl[k] = arr
        sets.append("slots=?")
        vals.append(json.dumps(sl, ensure_ascii=False))
    if "prompt_cn" in b:
        sets.append("prompt_cn=?")
        vals.append(str(b.get("prompt_cn") or "")[:20000])
    if "prompt_locked" in b:
        sets.append("prompt_locked=?")
        vals.append(1 if b.get("prompt_locked") else 0)
    if sets:
        db.execute("UPDATE shots SET %s WHERE id=?" % ",".join(sets), tuple(vals) + (sid,))
    return director_get(sid)


@router.post("/api/projects/{pid}/director/apply-params")
async def director_apply_params(pid: str, req: Request):
    b = await req.json()
    params = b.get("params") if isinstance(b.get("params"), dict) else {}
    sid = (b.get("script_id") or "").strip()
    if sid:
        rows = db.query("SELECT id,params FROM shots WHERE project_id=? AND script_id=?", (pid, sid)) or []
    else:
        rows = db.query("SELECT id,params FROM shots WHERE project_id=?", (pid,)) or []
    n = 0
    for r in rows:
        cur = _jobj(r.get("params"), {})
        if not isinstance(cur, dict):
            cur = {}
        cur.update(params)
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(cur, ensure_ascii=False), r["id"]))
        n += 1
    return {"ok": True, "updated": n}


# ---------------- 提示词检查 / 修正 / 依据 ----------------
@router.post("/api/shots/{sid}/prompt/check")
async def prompt_check(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    prompt = b.get("prompt") if "prompt" in b else shot.get("prompt") or ""
    params = b.get("params") if isinstance(b.get("params"), dict) else None
    issues = _issues(shot, prompt, params)
    return {"issues": issues, "ok": not any(x.get("level") == "error" for x in issues)}


@router.get("/api/shots/{sid}/prompt/basis")
def prompt_basis(sid: str):
    shot = _shot(sid)
    params = _params(shot)
    return {
        "prompt": shot.get("prompt") or "",
        "prompt_cn": shot.get("prompt_cn") or "",
        "prompt_locked": int(shot.get("prompt_locked") or 0),
        "description": shot.get("description") or "",
        "dialogue": shot.get("dialogue") or "",
        "duration": shot.get("duration") or "",
        "slots": _slot_assets(shot),
        "params": params,
        "issues": _issues(shot, shot.get("prompt") or "", params),
    }


@router.post("/api/shots/{sid}/prompt/fix")
async def prompt_fix(sid: str, req: Request):
    shot = _shot(sid)
    if shot.get("prompt_locked"):
        raise HTTPException(400, "提示词已锁定，请先解除锁定再修正")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    prompt = (b.get("prompt") if "prompt" in b else shot.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "请先填写提示词")
    params = b.get("params") if isinstance(b.get("params"), dict) else _params(shot)
    provider, model = None, None
    try:
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("storyboard") or _allp.get("script") or _allp.get("agent") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
    except Exception:
        pass
    if not provider or not model:
        provider, model = llm.resolve_llm()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置」配置写作/分镜模型")
    _tid_pf = _llm_task(shot.get("project_id"), "prompt_fix",
                        "一键修正提示词：" + (shot.get("title") or ("第%s段" % (shot.get("idx") or ""))).strip()[:30],
                        {"shot_id": sid})
    assets = _slot_assets(shot)
    slot_lines = []
    idx = {"image": 0, "audio": 0, "video": 0}
    tag = {"image": "Picture", "audio": "Audio", "video": "Video"}
    for a in assets:
        k = a.get("slot_kind") or "image"
        idx[k] += 1
        slot_lines.append(f"<{tag[k]} {idx[k]}> = {a.get('name') or a.get('id')}（{a.get('purpose') or ''}）")
    _plan_pf = plan_store.effective(shot.get("project_id") or "", shot.get("script_id") or "")
    _fmt_pf = str(_plan_pf.get("format") or "ref2va").strip().lower()
    _old_pf = shot.get("prompt") or prompt or ""
    if ("subject_definitions:" in _old_pf) or ("retention_analysis:" in _old_pf):
        _shape_pf = "six"
    elif "integrated_multimodal_description:" in _old_pf:
        _shape_pf = "three"
    else:
        _shape_pf = "six" if _fmt_pf in ("ref2va", "") else "three"
    if _shape_pf == "six":
        sys = (
            "你是短剧视频提示词医生。请修正这段 MiniMax H3 Ref2VA 六段式视频提示词："
            "1) 保持 H3 官方六段字段名与顺序：subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music，各占一行加英文冒号，一个不许缺、顺序不许换；"
            "2) 正文用英文（对白、歌词、画面内文字保留原语言；对白写 <d>[Chinese] …</d>，说话人用 (S1)）；"
            "3) subject_definitions 逐个定义 <Subject N>，只在行内引用真实给出的 <Picture N>/<Audio N>/<Video N>；retention_analysis 一行一个标签（<Subject N> (appears in [Shot 1], …): fully_preserved — reason）；"
            "4) detailed_description 从 [Shot 1] 开始，写清景别、画面、人物动作、镜头运动、光线氛围、对白，后续真实切镜写 [Shot N] At MM:SS.mmm；"
            "5) 每个字段都必须写出实际内容；没有配乐时写成两行「non_diegetic_music:」换行「N/A」，其他字段禁止写 N/A、None、无、暂无、TBD 等占位符；没有额外音效写清自然环境声；清理 <!--options-->、选项列表、markdown 代码块等非提示词内容；保留原剧情含义，只能引用给定素材标签。只输出修正后的提示词正文，不要解释。"
        )
    else:
        sys = (
            "你是短剧视频提示词医生。请修正这段 MiniMax H3 三栏视频提示词："
            "1) 保持三栏字段名与顺序：integrated_multimodal_description / overall_soundscape / non_diegetic_music，各占一行加英文冒号，一个不许缺；"
            "2) 正文用英文（对白、歌词、画面内文字保留原语言；对白写 <d>[Chinese] …</d>）；"
            "3) integrated_multimodal_description 从 [Shot 1] 开始写清景别、画面、人物动作、镜头运动、光线氛围、对白，后续真实切镜写 [Shot N] At MM:SS.mmm；不用 <Subject N>/<Audio N> 等参考标签；"
            "4) 每个字段都必须写出实际内容；没有配乐时写成两行「non_diegetic_music:」换行「N/A」，其他字段禁止写 N/A、None、无、暂无、TBD 等占位符；没有额外音效写清自然环境声；清理 <!--options-->、选项列表、markdown 代码块等非提示词内容；保留原剧情含义。只输出修正后的提示词正文，不要解释。"
        )
    _ov_pf = b.get("preset_override") if isinstance(b, dict) else None
    if _ov_pf is None and not (isinstance(b, dict) and b.get("model")):
        try:
            _ov_pf = json.loads(shot.get("params") or "{}").get("presetOverride")
        except Exception:
            _ov_pf = None
    _rules_pf, _model_pf = apply_overrides(_rules(), _ov_pf if isinstance(_ov_pf, (list, dict)) else None, ((b.get("model") if isinstance(b, dict) else None) or project_model(shot.get("project_id")) or None))
    _mpf = get_model_profile(_model_pf)
    if _mpf and _mpf.get("id") != "h3":
        _zh_pf = str(_mpf.get("lang") or "") == "zh"
        sys = (
            "你是短剧提示词医生。请按「%s」的写法与格式修正下面这段提示词：" % (_mpf.get("name") or _model_pf)
            + ("1) 正文用中文；" if _zh_pf else "1) 正文用英文；")
            + "2) 清理 <!--options-->、选项列表、markdown 代码块等非提示词内容；"
            + "3) 按镜头顺序写清景别、画面、人物动作、镜头运动、光线氛围、对白；"
            + "4) 保留原有剧情含义与对白；5) 严格遵循下方【目标模型适配】的格式与写法；只输出修正后的提示词正文，不要解释。"
        )
    _ctx_pf = compose_prompt_context("prompt_fix", rules=_rules_pf, shot=shot, model=_model_pf, extra={"script_id": shot.get("script_id") or "", "text": prompt[:1200]})
    sys = sys + _ctx_pf["text"]
    _sk_user_pf = _ctx_pf.get("user_text") or ""
    _sk_pf = skill_engine.prepare("prompt_fix", shot.get("project_id"), prompt[:1200])
    if _sk_pf:
        sys = sys + "\n\n" + _sk_pf["text"]
    user = f"当前提示词：\n{prompt[:6000]}\n\n本段可用参考素材：\n" + ("\n".join(slot_lines) or "（暂无绑定素材）")
    if _sk_user_pf:
        user = user + "\n\n" + _sk_user_pf
    try:
        out = await skill_engine.run_once(provider, model, [{"role": "system", "content": sys}, {"role": "user", "content": user}], _sk_pf, temperature=0.3)
    except Exception as e:
        _llm_fail(_tid_pf, f"提示词修正失败：{str(e)[:200]}")
        raise HTTPException(502, f"提示词修正失败：{str(e)[:200]}")
    out = re.sub(r"<!--\s*options\s*-->[\s\S]*?<!--\s*/options\s*-->", "", out or "", flags=re.I)
    out = writing_spec.clip_prompt(re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", out.strip()).strip())
    out = normalize_prompt_sections(out)
    if not out:
        _llm_fail(_tid_pf, "模型没有返回修正稿")
        raise HTTPException(502, "模型没有返回修正稿")
    save_shot_prompt_version(sid, shot.get("prompt") or "", "before-fix")
    _cn_pf = await _pf_translate_cn(out, provider, model)
    db.execute("UPDATE shots SET prompt=?, prompt_cn=? WHERE id=?", (out, _cn_pf, sid))
    try:
        from .. import write_skills as _wsk_mod
        _sf = db.one("SELECT params FROM shots WHERE id=?", (sid,)) or {}
        _sp = json.loads(_sf.get("params") or "{}")
        if not isinstance(_sp, dict):
            _sp = {}
        _sk_trace = _ctx_pf["trace"].get("skills") or {}
        _sp["skillReceipt"] = _wsk_mod.receipt({"sent": _sk_trace.get("sent") or [], "skipped": _sk_trace.get("skipped") or []})
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(_sp, ensure_ascii=False), sid))
    except Exception:
        pass
    try:
        stale.clear_prompt_stale(sid)
        if str(out) != str(shot.get("prompt") or "") and stale.has_takes(sid):
            stale.mark_video_stale(sid, "提示词已更新，现有视频需重新生成")
    except Exception:
        pass
    _llm_done(_tid_pf, {"shot_id": sid, "chars": len(out), "cn_chars": len(_cn_pf)})
    _pf_issues = check_text(rules=_rules_pf, scope="prompt", text=out, ctx=shot_check_ctx(shot))
    _pf_quality = score_prompt(out, _pf_issues)
    record_usage(_ctx_pf["trace"], _pf_quality, _pf_issues)
    return {"prompt": out, "prompt_cn": _cn_pf, "ok": True, "compose": _ctx_pf["trace"], "issues": _pf_issues, "quality": _pf_quality, "skills": _ctx_pf["trace"].get("skills")}


@router.get("/api/shots/{sid}/prepare")
def director_prepare(sid: str):
    shot = _shot(sid)
    issues = _issues(shot, shot.get("prompt") or "", _params(shot))
    return {"issues": issues, "ok": not any(x.get("level") == "error" for x in issues)}


# ---------------- 选片 takes ----------------
def _takes_ensure():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS shot_takes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, number INTEGER, asset_id TEXT DEFAULT '', file TEXT DEFAULT '', url TEXT DEFAULT '', source TEXT DEFAULT '', duration REAL DEFAULT 0, status TEXT DEFAULT 'pending', chosen INTEGER DEFAULT 0, starred INTEGER DEFAULT 0, shelved INTEGER DEFAULT 0, params TEXT DEFAULT '{}', prompt TEXT DEFAULT '', seed INTEGER DEFAULT 0, task_id TEXT DEFAULT '', error TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER)")
    except Exception:
        pass


def _take_public(r):
    d = dict(r)
    d["params"] = _jobj(d.get("params"), {})
    if not d.get("url") and d.get("file"):
        d["url"] = "/media/" + str(d.get("file")).lstrip("/")
    return d


def _takes_list(sid):
    _takes_ensure()
    rows = db.query("SELECT * FROM shot_takes WHERE shot_id=? ORDER BY number ASC, created_at ASC", (sid,)) or []
    items = [_take_public(r) for r in rows]
    chosen = next((x["id"] for x in items if x.get("chosen")), "")
    return {"items": items, "chosen_id": chosen}


def _take_neighbors(shot):
    """前后段已采用成片（供选片弹窗「前后段连看」用；只读）。"""
    sid = shot.get("script_id") or ""
    try:
        idx = int(shot.get("idx") or 0)
    except Exception:
        idx = 0
    out = {"prev": None, "next": None}
    if not sid or not idx:
        return out
    try:
        _takes_ensure()
    except Exception:
        pass
    for key, ni in (("prev", idx - 1), ("next", idx + 1)):
        try:
            row = db.one("SELECT * FROM shots WHERE script_id=? AND idx=? ORDER BY created_at LIMIT 1", (sid, ni))
            if not row:
                continue
            tid = str((_params(row) or {}).get("chosenTakeId") or "").strip()
            if not tid:
                continue
            t = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (tid, row["id"]))
            if not t or t.get("status") != "done":
                continue
            url = t.get("url") or (("/media/" + str(t.get("file") or "").lstrip("/")) if t.get("file") else "")
            if not url:
                continue
            out[key] = {"shot_id": row["id"], "title": row.get("title") or "", "number": t.get("number") or 0, "url": url}
        except Exception:
            out[key] = None
    return out


@router.get("/api/shots/{sid}/takes")
def takes_list(sid: str):
    shot = _shot(sid)
    r = _takes_list(sid)
    r["neighbors"] = _take_neighbors(shot)
    return r


# ---------------- 交付缩略图：已采用成片统一 ffmpeg 抽帧 + 磁盘缓存（data/thumbs） ----------------
def _thumb_dir():
    d = os.path.join(cfg.DATA_DIR, "thumbs")
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:
        pass
    return d


def _safe_name(v, n=50):
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(v or ""))[:n]


@router.get("/api/shots/{sid}/thumb")
def shot_thumb(sid: str, k: str = "", take_id: str = "", t: float = 0.0):
    """本段视频缩略图（ffmpeg 抽帧，按 take + mtime + 时间点 t 缓存；加 ?k= 可做前端缓存刷新）。
    take_id 指定候选版本（选片弹窗 / 对比用，不要求已采用）；不传则取已采用成片（chosenTakeId 或 chosen=1）。
    t 指定抽帧时间点（秒，0~600），不传或 0 时取 0.1s 首帧。
    找不到 take / 文件不在本机 / 抽帧失败 → 404。"""
    from fastapi.responses import FileResponse
    shot = _shot(sid)
    _takes_ensure()
    if take_id:
        take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (take_id, sid))
        if not take:
            raise HTTPException(404, "候选版本不存在")
        if str(take.get("status") or "") != "done":
            raise HTTPException(404, "该候选版本尚未完成")
    else:
        p = _params(shot)
        ch = str(p.get("chosenTakeId") or "").strip()
        take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (ch, sid)) if ch else None
        if not take:
            take = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY number DESC LIMIT 1", (sid,))
        if not take or str(take.get("status") or "") != "done":
            raise HTTPException(404, "本段还没有已采用成片")
    try:
        from .post import _resolve_media_path
        src = _resolve_media_path(take.get("file")) or _resolve_media_path(take.get("url"))
    except Exception:
        src = ""
    if not src:
        raise HTTPException(404, "成片文件不在本机")
    try:
        st = os.stat(src)
    except Exception:
        raise HTTPException(404, "成片文件不可读")
    tdir = _thumb_dir()
    try:
        seek = max(0.0, min(600.0, float(t or 0)))
    except Exception:
        seek = 0.0
    t_tag = ("_t%d" % int(round(seek * 10))) if seek > 0.01 else ""
    cache = os.path.join(tdir, "%s_%s_%d%s.jpg" % (_safe_name(sid), _safe_name(take.get("id"), 40), int(st.st_mtime), t_tag))
    headers = {"Cache-Control": "public, max-age=300"}
    if not os.path.isfile(cache) or os.path.getsize(cache) < 200:
        tmp = cache + ".%d_%d.tmp.jpg" % (os.getpid(), random.randint(1000, 999999))
        ss_arg = ("%.2f" % seek) if seek > 0.01 else "0.1"
        def _run(args):
            try:
                pr = subprocess.run(args, capture_output=True, timeout=25)
                return pr.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 200
            except Exception:
                return False
        ok = _run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", ss_arg, "-i", src,
                   "-frames:v", "1", "-vf", "scale=160:-2", "-q:v", "6", tmp])
        if not ok and os.path.isfile(tmp):
            try:
                os.remove(tmp)
            except Exception:
                pass
        if not ok:
            ok = _run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src,
                       "-frames:v", "1", "-vf", "scale=160:-2", "-q:v", "6", tmp])
        if not ok:
            if os.path.isfile(tmp):
                try:
                    os.remove(tmp)
                except Exception:
                    pass
            raise HTTPException(404, "缩略图生成失败")
        try:
            os.replace(tmp, cache)
        except Exception:
            pass
    # 清理同一镜头的旧缓存（保留当前 take+mtime 的全部时间点帧；其它版本最多保留 24 个）
    try:
        pre = _safe_name(sid) + "_"
        cur_pre = pre + _safe_name(take.get("id"), 40) + "_" + str(int(st.st_mtime))
        olds = [f for f in os.listdir(tdir) if f.startswith(pre) and f.endswith(".jpg") and not f.startswith(cur_pre)]
        olds.sort(key=lambda f: os.path.getmtime(os.path.join(tdir, f)))
        for f in olds[:-24]:
            fp = os.path.join(tdir, f)
            if fp != cache:
                os.remove(fp)
    except Exception:
        pass
    return FileResponse(cache, media_type="image/jpeg", headers=headers)


def _kf_ensure():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS shot_keyframes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, take_id TEXT, t REAL DEFAULT 0, asset_id TEXT, active INTEGER DEFAULT 0, created_at INTEGER)")
    except Exception:
        pass


def _resolve_take_for_shot(shot, sid, take_id=""):
    _takes_ensure()
    if take_id:
        return db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (take_id, sid))
    p = _params(shot)
    ch = str(p.get("chosenTakeId") or "").strip()
    take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (ch, sid)) if ch else None
    if not take:
        take = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY number DESC LIMIT 1", (sid,))
    return take


def _take_src(take):
    try:
        from .post import _resolve_media_path
        return _resolve_media_path(take.get("file")) or _resolve_media_path(take.get("url")) or ""
    except Exception:
        return ""


def _extract_frame_file(src, seek, project_id, sid, sub, prefix):
    rel = os.path.join(project_id, sub, "%s_%s_%d.jpg" % (prefix, _safe_name(sid), int(time.time() * 1000)))
    full = os.path.join(cfg.ASSET_DIR, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    tmp = full + ".tmp.jpg"
    ok = False
    try:
        pr = subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", "%.2f" % max(0.0, float(seek or 0.1)),
                             "-i", src, "-frames:v", "1", "-q:v", "2", tmp], capture_output=True, timeout=30)
        ok = pr.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 500
    except Exception:
        ok = False
    if not ok:
        try:
            if os.path.isfile(tmp):
                os.remove(tmp)
        except Exception:
            pass
        raise HTTPException(500, "帧提取失败（ffmpeg）")
    try:
        os.replace(tmp, full)
    except Exception:
        pass
    return rel


def _bind_start_slot(shot, sid, aid):
    sl = _slots(shot)
    imgs = [aid] + [x for x in (sl.get("img") or []) if x and x != aid]
    sl["img"] = (imgs + [""] * 9)[:9]
    db.execute("UPDATE shots SET slots=? WHERE id=?", (json.dumps(sl, ensure_ascii=False), sid))
    return sl


def _kf_public(r):
    d = dict(r)
    a = db.one("SELECT path, name FROM assets WHERE id=?", (d.get("asset_id") or "",)) or {}
    d["url"] = "/media/" + (a.get("path") or "")
    t = db.one("SELECT number FROM shot_takes WHERE id=?", (d.get("take_id") or "",)) or {}
    d["take_number"] = t.get("number")
    d["active"] = bool(d.get("active"))
    return d


@router.post("/api/shots/{sid}/keyframes")
async def keyframe_create(sid: str, req: Request):
    """从指定候选版本（默认已采用成片）的指定时间点抽帧，保存为关键帧；默认同时设为起始图（写入资产卡图 1）。"""
    shot = _shot(sid)
    _kf_ensure()
    try:
        b = await req.json()
    except Exception:
        b = {}
    take = _resolve_take_for_shot(shot, sid, str(b.get("take_id") or "").strip())
    if not take or str(take.get("status") or "") != "done":
        raise HTTPException(400, "本段还没有已完成成片，无法抽取关键帧")
    src = _take_src(take)
    if not src:
        raise HTTPException(400, "成片文件不在本机")
    try:
        seek = max(0.0, float(b.get("t") if b.get("t") is not None else 0.1))
    except Exception:
        seek = 0.1
    project_id = shot.get("project_id") or "common"
    rel = _extract_frame_file(src, seek, project_id, sid, "keyframes", "kf")
    from ..common import add_asset as _add_asset
    name = ((shot.get("title") or "镜头")[:14] + " · 关键帧 %.2fs.jpg" % seek)
    aid = _add_asset(project_id, "image", name, rel, "关键帧（可用于起始图/首尾帧工作流）",
                     {"kind": "keyframe", "shot_id": sid, "take_id": take.get("id"), "t": seek})
    kid = db.uid()
    activate = not (b.get("activate") is False or b.get("activate") == 0)
    now = int(time.time())
    if activate:
        db.execute("UPDATE shot_keyframes SET active=0 WHERE shot_id=?", (sid,))
    db.execute("INSERT INTO shot_keyframes(id,shot_id,project_id,take_id,t,asset_id,active,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (kid, sid, project_id, take.get("id") or "", seek, aid, 1 if activate else 0, now))
    sl = _bind_start_slot(shot, sid, aid) if activate else _slots(shot)
    row = _kf_public(db.one("SELECT * FROM shot_keyframes WHERE id=?", (kid,)))
    return {"ok": True, "keyframe": row, "asset_id": aid, "url": "/media/" + rel, "slots": sl}


@router.get("/api/shots/{sid}/keyframes")
def keyframe_list(sid: str):
    _kf_ensure()
    rows = db.query("SELECT * FROM shot_keyframes WHERE shot_id=? ORDER BY created_at DESC", (sid,)) or []
    items = [_kf_public(r) for r in rows]
    active = next((x for x in items if x.get("active")), None)
    return {"items": items, "active_id": (active or {}).get("id") or ""}


@router.post("/api/shots/{sid}/keyframes/{kid}/activate")
def keyframe_activate(sid: str, kid: str):
    shot = _shot(sid)
    _kf_ensure()
    row = db.one("SELECT * FROM shot_keyframes WHERE id=? AND shot_id=?", (kid, sid))
    if not row:
        raise HTTPException(404, "关键帧不存在")
    db.execute("UPDATE shot_keyframes SET active=0 WHERE shot_id=?", (sid,))
    db.execute("UPDATE shot_keyframes SET active=1 WHERE id=?", (kid,))
    sl = _bind_start_slot(shot, sid, row.get("asset_id") or "")
    return {"ok": True, "slots": sl, "active_id": kid}


@router.delete("/api/shots/{sid}/keyframes/{kid}")
def keyframe_delete(sid: str, kid: str):
    shot = _shot(sid)
    _kf_ensure()
    row = db.one("SELECT * FROM shot_keyframes WHERE id=? AND shot_id=?", (kid, sid))
    if not row:
        raise HTTPException(404, "关键帧不存在")
    was_active = bool(row.get("active"))
    db.execute("DELETE FROM shot_keyframes WHERE id=?", (kid,))
    aid = row.get("asset_id") or ""
    sl = _slots(shot)
    if was_active and aid:
        ids = [x for x in (sl.get("img") or []) if x and x != aid]
        sl["img"] = (ids + [""] * 9)[:9]
        db.execute("UPDATE shots SET slots=? WHERE id=?", (json.dumps(sl, ensure_ascii=False), sid))
    if aid:
        try:
            a = db.one("SELECT path FROM assets WHERE id=?", (aid,))
            db.execute("DELETE FROM assets WHERE id=?", (aid,))
            if a and a.get("path"):
                fp = os.path.join(cfg.ASSET_DIR, a["path"])
                if os.path.isfile(fp):
                    os.remove(fp)
        except Exception:
            pass
    return {"ok": True, "slots": sl}


@router.post("/api/shots/{sid}/start-frame")
async def shot_start_frame(sid: str, req: Request):
    """兼容旧接口：取成片首帧 → 关键帧表 + 资产卡图 1（起始图）。"""
    return await keyframe_create(sid, req)


@router.post("/api/shots/{sid}/partial-reshoot")
async def partial_reshoot(sid: str, req: Request):
    """局部补拍：按时间范围 [start, end] 用新生成片段替换基准成片对应片段，生成新候选版本。"""
    _takes_ensure()
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        b = {}
    pid = shot.get("project_id") or ""
    base_take = _resolve_take_for_shot(shot, sid, str(b.get("base_take_id") or b.get("take_id") or "").strip())
    if not base_take or str(base_take.get("status") or "") != "done":
        raise HTTPException(400, "请先选择一个已完成的基准成片版本")
    base_src = _take_src(base_take)
    if not base_src or not os.path.isfile(base_src):
        raise HTTPException(400, "基准成片文件不在本机")
    params = dict(_params(shot))
    if isinstance(b.get("params"), dict):
        params.update(b.get("params") or {})
    try:
        from .. import video_post as _vpost
        info = _vpost.ffprobe_info(base_src)
    except Exception as e:
        raise HTTPException(400, "读取基准成片失败：" + str(e)[:160])
    bd = float(info.get("duration") or 0)
    try:
        start = max(0.0, float(b.get("start") if b.get("start") is not None else 0))
        end = float(b.get("end") if b.get("end") is not None else bd)
    except Exception:
        raise HTTPException(400, "请填写正确的开始/结束秒数")
    if bd > 0:
        end = min(end, bd)
    if end <= start + 0.1:
        raise HTTPException(400, "补拍时间范围无效：结束需大于开始（成片总长 %.2fs）" % bd)
    need = end - start
    wid = str(b.get("workflowId") or params.get("workflowId") or "cinecore-v24").strip()
    wf_entry = _wf_entry(wid)
    if not wf_entry or wf_entry.get("use") != "video":
        raise HTTPException(400, "请选择可用的本机视频工作流")
    lo = wf_entry.get("durationMin"); hi = wf_entry.get("durationMax")
    try: lo_f = float(lo) if lo is not None else max(1.0, need)
    except Exception: lo_f = max(1.0, need)
    try: hi_f = float(hi) if hi is not None else max(need, lo_f)
    except Exception: hi_f = max(need, lo_f)
    gen_d = min(max(need, lo_f), hi_f) if hi_f >= lo_f else need
    gen_d = int(gen_d) if float(gen_d) == int(gen_d) else round(gen_d, 2)
    images = _image_refs(shot)
    req_ref = wf_entry.get("required") or {}
    try: need_img = int(req_ref.get("images") or 0)
    except Exception: need_img = 0
    if need_img and len(images) < need_img:
        raise HTTPException(400, "工作流「%s」至少需要 %d 张参考图" % (wf_entry.get("name") or wid, need_img))
    clip_prompt = str(b.get("prompt") or "").strip()
    if not clip_prompt:
        all_prompt = str(shot.get("prompt") or "")
        m = re.search(r"\[Shot\s+%s\]" % re.escape(str(b.get("shot_no") or "")), all_prompt, re.I) if b.get("shot_no") else None
        if m:
            nxt = re.search(r"\[Shot\s+\d+\]", all_prompt[m.end():], re.I)
            clip_prompt = all_prompt[m.start(): (m.end() + nxt.start() if nxt else len(all_prompt))][:2000]
        else:
            clip_prompt = all_prompt[:2000]
    if not clip_prompt:
        raise HTTPException(400, "请填写补拍片段提示词")
    try: seed = int(b.get("seed") or 0)
    except Exception: seed = 0
    if seed <= 0:
        seed = random.randint(1, 2147483646)
    take_id = db.uid()
    num = _next_take_no(sid)
    now = db.now()
    ratio = params.get("ratio") or "16:9"
    patch_meta = {"base_take_id": base_take.get("id"), "start": round(start, 3), "end": round(end, 3), "need": round(need, 3),
                  "gen_duration": gen_d, "workflowId": wid, "patchSeed": seed}
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,starred,shelved,params,prompt,seed,task_id,error,created_at,updated_at) "
               "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (take_id, sid, pid, num, "", "", "", "patch", round(need, 2), "pending", 0, 0, 0,
                json.dumps(patch_meta, ensure_ascii=False), clip_prompt[:4000], seed, "", "", now, now))
    from ..common import create_task as _ct
    tid = _ct(pid, "video", {"kind": "partial_reshoot", "shot_id": sid, "take_id": take_id, "workflow": wid, "prompt": clip_prompt[:80], "start": round(start, 2), "end": round(end, 2)})
    db.execute("UPDATE shot_takes SET task_id=? WHERE id=?", (tid, take_id))
    asyncio.create_task(_run_partial_take(tid, take_id, sid, pid, wid, clip_prompt, gen_d, ratio, images, params, seed, base_src, start, end, need, base_take.get("id") or "", num))
    row = db.one("SELECT * FROM shot_takes WHERE id=?", (take_id,))
    return {"ok": True, "take_id": take_id, "task_id": tid, "item": _take_public(row)}


async def _run_partial_take(tid, take_id, sid, pid, wid, clip_prompt, gen_d, ratio, images, params, seed, base_src, start, end, need, base_take_id, take_num):
    from ..common import create_task as _ct, update_task as _ut
    from .. import video_post as _vpost
    temp_tid = ""
    try:
        p2 = {**params, "seed": seed, "seedMode": "固定"}
        wp = {
            "prompt": clip_prompt, "seed": seed, "seconds": gen_d, "aspect": ratio, "images": images,
            "unetFile": params.get("unetFile") or "", "clipFile": params.get("clipFile") or "",
            "steps": params.get("steps") or "",
            "graphSets": model_catalog.resolution_overrides(wid, p2),
        }
        temp_tid = _ct(pid, "workflow", {"workflow": wid, "kind": "partial_clip", "shot_id": sid, "take_id": take_id, "prompt": clip_prompt[:80]})
        _ut(tid, status="running", progress=10)
        db.execute("UPDATE shot_takes SET status='running', updated_at=? WHERE id=?", (db.now(), take_id))
        await workflows.run_workflow(temp_tid, wid, pid, wp)
        t = db.one("SELECT * FROM tasks WHERE id=?", (temp_tid,)) or {}
        if t.get("status") != "done":
            raise RuntimeError("片段生成失败：" + str(t.get("error") or "未知错误")[:300])
        res = _jobj(t.get("result"), {}) or {}
        tassets = res.get("assets") or []
        vid = next((a for a in tassets if a.get("kind") == "video" and a.get("url")), None)
        if not vid:
            raise RuntimeError("片段生成完成但没有视频输出")
        clip_rel = vid["url"].replace("/media/", "")
        clip_path = os.path.join(cfg.ASSET_DIR, clip_rel)
        if not os.path.isfile(clip_path):
            raise RuntimeError("片段文件不存在")
        _ut(tid, progress=70)
        out_rel = os.path.join(pid or "common", f"patch_{take_id}.mp4")
        out_full = os.path.join(cfg.ASSET_DIR, out_rel)
        await asyncio.to_thread(_vpost.splice_partial, base_src, clip_path, start, end, out_full)
        final_dur = float(_vpost.ffprobe_info(out_full).get("duration") or need)
        from ..common import add_asset as _add_asset
        name = f"局部补拍_第{take_num}版.mp4"
        aid = _add_asset(pid, "video", name, out_rel, clip_prompt[:200],
                         {"kind": "partial_reshoot", "shot_id": sid, "take_id": take_id, "base_take_id": base_take_id,
                          "patch_start": round(start, 3), "patch_end": round(end, 3), "workflow": wid})
        p_meta = {"base_take_id": base_take_id, "start": round(start, 3), "end": round(end, 3), "need": round(need, 3),
                  "gen_duration": gen_d, "workflowId": wid, "patchSeed": seed}
        db.execute("UPDATE shot_takes SET status='done', asset_id=?, file=?, url=?, duration=?, params=?, updated_at=? WHERE id=?",
                   (aid, out_rel, "/media/" + out_rel, round(final_dur, 2), json.dumps(p_meta, ensure_ascii=False), db.now(), take_id))
        _ut(tid, status="done", progress=100, result=json.dumps({"assets": [{"id": aid, "kind": "video", "url": "/media/" + out_rel}], "take_id": take_id}, ensure_ascii=False))
        try:
            for a in tassets:
                if a.get("id"):
                    ar = db.one("SELECT path FROM assets WHERE id=?", (a["id"],)) or {}
                    db.execute("DELETE FROM assets WHERE id=?", (a["id"],))
                    fp = os.path.join(cfg.ASSET_DIR, ar.get("path") or "")
                    if ar.get("path") and os.path.isfile(fp):
                        os.remove(fp)
            db.execute("DELETE FROM tasks WHERE id=?", (temp_tid,))
        except Exception:
            pass
    except Exception as e:
        try:
            db.execute("UPDATE shot_takes SET status='failed', error=?, updated_at=? WHERE id=?", (str(e)[:500], db.now(), take_id))
        except Exception:
            pass
        try:
            _ut(tid, status="failed", progress=100, error=str(e)[:500])
        except Exception:
            pass


@router.post("/api/shots/{sid}/takes/import")
async def takes_import(sid: str, req: Request):
    """从素材库/本机上传的视频添加为本段候选版本（候选版本存在 shot_takes，不改 shots 结构）。"""
    _takes_ensure()
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    aid = str(b.get("asset_id") or "").strip()
    if not aid:
        raise HTTPException(400, "请选择要添加的视频")
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "素材不存在")
    rel = str(a.get("path") or "").lstrip("/")
    ext = os.path.splitext(rel.lower())[1]
    if str(a.get("kind") or "").upper() != "VID" and ext not in (".mp4", ".mov", ".mkv", ".webm"):
        raise HTTPException(400, "只能添加视频文件作为候选版本")
    url = "/media/" + rel
    dup = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND asset_id=? AND status='done'", (sid, aid))
    if dup:
        return {"ok": True, "item": _take_public(dup), "duplicated": True, "chosen_id": dup.get("id") if dup.get("chosen") else ""}
    num = _next_take_no(sid)
    tid = db.uid()
    now = db.now()
    has = (db.one("SELECT COUNT(*) n FROM shot_takes WHERE shot_id=? AND chosen=1", (sid,)) or {}).get("n") or 0
    chosen = 0 if has else 1
    db.execute(
        "INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,starred,shelved,params,prompt,seed,task_id,error,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, sid, shot.get("project_id") or "", num, aid, rel, url, "import", 0, "done", chosen, 0, 0, "{}", shot.get("prompt") or "", 0, "", "", now, now),
    )
    if chosen:
        try:
            p = _params(shot)
            p["chosenTakeId"] = tid
            db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), sid))
        except Exception:
            pass
    row = db.one("SELECT * FROM shot_takes WHERE id=?", (tid,))
    return {"ok": True, "item": _take_public(row), "chosen_id": tid if chosen else ""}


def _next_take_no(sid):
    r = db.one("SELECT COALESCE(MAX(number),0) n FROM shot_takes WHERE shot_id=?", (sid,)) or {}
    return int(r.get("n") or 0) + 1


async def _finish_take(tid, take_id, sid, kind):
    t = db.one("SELECT * FROM tasks WHERE id=?", (tid,)) or {}
    if t.get("status") == "done":
        res = _jobj(t.get("result"), {})
        assets = res.get("assets") or []
        video = next((a for a in assets if (a.get("kind") == "video")), None) or (assets[0] if assets else None)
        if video and (video.get("url") or video.get("id")):
            url = video.get("url") or ""
            rel = url[len("/media/"):] if url.startswith("/media/") else (video.get("path") or "")
            db.execute("UPDATE shot_takes SET status='done', asset_id=?, file=?, url=?, updated_at=? WHERE id=?",

                       (video.get("id") or "", rel, url, db.now(), take_id))
            has = (db.one("SELECT COUNT(*) n FROM shot_takes WHERE shot_id=? AND chosen=1 AND id<>?", (sid, take_id)) or {}).get("n") or 0
            if not has:
                db.execute("UPDATE shot_takes SET chosen=1 WHERE id=?", (take_id,))
                try:
                    stale.clear_video_stale(sid)
                except Exception:
                    pass
            return
        msg = "任务完成但没有视频输出"
    else:
        msg = t.get("error") or "生成失败"
    db.execute("UPDATE shot_takes SET status='failed', error=?, updated_at=? WHERE id=?", (str(msg)[:500], db.now(), take_id))


async def _run_local_take(tid, take_id, sid, pid, wid, wparams):
    try:
        await workflows.run_workflow(tid, wid, pid, wparams)
    except Exception as e:
        db.execute("UPDATE shot_takes SET status='failed', error=?, updated_at=? WHERE id=?", (str(e)[:500], db.now(), take_id))
        return
    await _finish_take(tid, take_id, sid, "local")


async def _run_cloud_take(tid, take_id, sid, pid, provider, model, opts):
    try:
        await video_ai.run_task(tid, pid, provider, model, opts)
    except Exception as e:
        db.execute("UPDATE shot_takes SET status='failed', error=?, updated_at=? WHERE id=?", (str(e)[:500], db.now(), take_id))
        return
    await _finish_take(tid, take_id, sid, "cloud")


@router.post("/api/shots/{sid}/takes/generate")
async def takes_generate(sid: str, req: Request):
    _takes_ensure()
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    pid = shot.get("project_id") or ""
    params = dict(_params(shot))
    if isinstance(b.get("params"), dict):
        params.update(b.get("params") or {})
    prompt = (b.get("prompt") if b.get("prompt") is not None else shot.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "请先生成或填写本段提示词")
    count = max(1, min(4, int(b.get("count") or 1)))
    endpoint = str(b.get("endpoint") or params.get("endpoint") or "local").strip()
    wid = str(b.get("workflowId") or params.get("workflowId") or "cinecore-v24").strip()
    images = _image_refs(shot)
    # 版本种子
    src_take = None
    if b.get("seed_from_take_id"):
        src_take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (b.get("seed_from_take_id"), sid))
    same_seed = bool(b.get("same_seed")) and src_take is not None
    def _rand_seed():
        return random.randint(1, 2147483646)
    try:
        fixed_seed = int(params.get("seed") or 0)
    except Exception:
        fixed_seed = 0
    if fixed_seed < 0:
        fixed_seed = 0
    seed_mode = str(params.get("seedMode") or "固定")
    is_random = seed_mode in ("随机", "random")
    sr = params.get("seedRolled")
    rolled = sr is True or str(sr).lower() in ("true", "1")
    if is_random:
        # 随机模式：面板显示的号码就是本次实际使用的种子（预抽过才用）；用完立刻滚动到下一个
        shown_seed = fixed_seed if (rolled and fixed_seed > 0) else _rand_seed()
        next_seed = _rand_seed()
        if next_seed == shown_seed:
            next_seed = _rand_seed()
    else:
        shown_seed = fixed_seed if fixed_seed > 0 else _rand_seed()
        next_seed = shown_seed
    # 预检查本地工作流/云端接口
    wf_entry, provider, cloud_model = {}, None, ""
    if endpoint == "local":
        wf_entry = _wf_entry(wid)
        if not wf_entry or wf_entry.get("use") != "video":
            raise HTTPException(400, "请选择可用的视频工作流")
        req = wf_entry.get("required") or {}
        try:
            need = int(req.get("images") or 0)
        except Exception:
            need = 0
        if need and not images:
            raise HTTPException(400, "工作流「%s」至少需要 %d 张参考图，请先在资产卡绑定图片" % (wf_entry.get("name") or wid, need))
    else:
        provider, cloud_model = llm.resolve_video(b.get("provider_id") or params.get("videoProvider"), b.get("model") or params.get("videoModel"))
        if not provider or not cloud_model:
            raise HTTPException(400, "未配置云端视频接口：请在「接口配置 → 视频生成」配置并设为当前视频接口")
    created = []
    task_ids = []
    jobs = []
    dur = params.get("duration") or shot.get("duration") or 9
    try:
        dur = float(str(dur).replace("s", "").strip() or 9)
    except Exception:
        dur = 9.0
    ratio = params.get("ratio") or "16:9"
    res = params.get("resolution") or ""
    for i in range(count):
        if same_seed and src_take:
            seed = int(src_take.get("seed") or 0) or shown_seed
        elif is_random:
            seed = shown_seed if i == 0 else _rand_seed()
        else:
            seed = shown_seed
        take_id = db.uid()
        tid = create_task_safe(pid, "video", {"kind": "take", "shot_id": sid, "take_id": take_id, "workflow": wid, "prompt": prompt[:80]})
        now = db.now()
        db.execute(
            "INSERT INTO shot_takes(id,shot_id,project_id,number,source,duration,status,chosen,starred,shelved,params,prompt,seed,task_id,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (take_id, sid, pid, _next_take_no(sid), endpoint, dur, "pending", 0, 0, 0,
             json.dumps({**params, "workflowId": wid, "endpoint": endpoint}, ensure_ascii=False), prompt, int(seed), tid, now, now),
        )
        created.append(_take_public(db.one("SELECT * FROM shot_takes WHERE id=?", (take_id,))))
        task_ids.append(tid)
        if endpoint == "local":
            wp = {
                "prompt": prompt, "seed": seed, "seconds": dur, "aspect": ratio, "images": images,
                "unetFile": params.get("unetFile") or "", "clipFile": params.get("clipFile") or "",
                "steps": params.get("steps") or "",
                "graphSets": model_catalog.resolution_overrides(wid, params),
            }
            jobs.append(("local", tid, take_id, wid, wp))
        else:
            opts = {"prompt": prompt, "duration": int(round(dur)), "ratio": ratio, "resolution": res, "seed": seed}
            if images:
                if "fl2v" in str(wid).lower() or "pika" in str(wid).lower():
                    opts["first_frame"] = images[0]
                else:
                    opts["images"] = images[:9]
            jobs.append(("cloud", tid, take_id, provider, cloud_model, opts))

    if is_random:
        try:
            stored = dict(_params(shot))
            stored.update(params)
            stored["seed"] = next_seed
            stored["seedMode"] = "随机"
            stored["seedRolled"] = True
            db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(stored, ensure_ascii=False), sid))
        except Exception:
            pass

    async def runner():
        for job in jobs:
            if job[0] == "local":
                _, tid, take_id, jwid, wp = job
                await _run_local_take(tid, take_id, sid, pid, jwid, wp)
            else:
                _, tid, take_id, prov, cmodel, opts = job
                await _run_cloud_take(tid, take_id, sid, pid, prov, cmodel, opts)

    try:
        asyncio.get_running_loop().create_task(runner())
    except Exception:
        pass
    return {"items": created, "task_ids": task_ids, "seed_used": shown_seed, "seed_next": next_seed, "seed_mode": "random" if is_random else "fixed"}


def create_task_safe(pid, ttype, payload):
    try:
        from ..common import create_task
        return create_task(pid, ttype, payload)
    except Exception:
        tid = db.uid()
        t = db.now()
        db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                   (tid, pid, ttype, "pending", 0, json.dumps(payload, ensure_ascii=False), t, t))
        return tid


@router.post("/api/shots/{sid}/takes/{tid}/star")
async def take_star(sid: str, tid: str, req: Request):
    _takes_ensure()
    row = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (tid, sid))
    if not row:
        raise HTTPException(404, "版本不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    starred = 1 if b.get("starred", not row.get("starred")) else 0
    db.execute("UPDATE shot_takes SET starred=?, updated_at=? WHERE id=?", (starred, db.now(), tid))
    return {"ok": True, "item": _take_public(db.one("SELECT * FROM shot_takes WHERE id=?", (tid,)))}


@router.post("/api/shots/{sid}/takes/{tid}/shelve")
async def take_shelve(sid: str, tid: str, req: Request):
    _takes_ensure()
    row = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (tid, sid))
    if not row:
        raise HTTPException(404, "版本不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    shelved = 1 if b.get("shelved", not row.get("shelved")) else 0
    if shelved and (row.get("chosen") or row.get("starred")):
        raise HTTPException(400, "采用中或已留选的版本不能暂时收起")
    db.execute("UPDATE shot_takes SET shelved=?, updated_at=? WHERE id=?", (shelved, db.now(), tid))
    return {"ok": True, "item": _take_public(db.one("SELECT * FROM shot_takes WHERE id=?", (tid,)))}


def _adopt_warnings(sid, shot, take):
    warnings = []
    nxt = db.one("SELECT * FROM shots WHERE script_id=? AND idx>? ORDER BY idx ASC LIMIT 1", (shot.get("script_id"), shot.get("idx") or 0))
    if nxt:
        sl = _slots(nxt)
        if not any(sl.get("img") or []):
            warnings.append("下一段「%s」还没有绑定参考图/首帧，采用后请核对衔接" % (nxt.get("title") or ("镜头 " + str(nxt.get("idx")))))
    if not take.get("duration"):
        warnings.append("未能读取到成片时长，请人工核对")
    if not take.get("asset_id"):
        warnings.append("该版本没有关联素材记录")
    return warnings


@router.post("/api/shots/{sid}/takes/{tid}/adopt")
async def take_adopt(sid: str, tid: str, req: Request):
    _takes_ensure()
    shot = _shot(sid)
    row = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (tid, sid))
    if not row:
        raise HTTPException(404, "版本不存在")
    if row.get("status") != "done" or not (row.get("url") or row.get("file")):
        raise HTTPException(400, "该版本还没有生成完成，不能采用")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    warnings = _adopt_warnings(sid, shot, row)
    if b.get("preview"):
        return {"ok": True, "preview": True, "warnings": warnings}
    db.execute("UPDATE shot_takes SET chosen=0 WHERE shot_id=?", (sid,))
    db.execute("UPDATE shot_takes SET chosen=1, shelved=0, updated_at=? WHERE id=?", (db.now(), tid))
    try:
        stale.clear_video_stale(sid)
    except Exception:
        pass
    try:
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps({**_params(shot), "chosenTakeId": tid}, ensure_ascii=False), sid))
    except Exception:
        pass
    auto_tail = None
    try:
        from .. import delivery as _dlv
        auto_tail = _dlv.on_take_adopted(shot)
    except Exception:
        auto_tail = None
    return {"ok": True, "warnings": warnings, "chosen_id": tid, "auto_tail": auto_tail}


@router.post("/api/shots/{sid}/takes/compare")
async def take_compare(sid: str, req: Request):
    _takes_ensure()
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (b.get("take_id"), sid))
    if not take:
        raise HTTPException(404, "版本不存在")
    cur = _params(shot)
    old = _jobj(take.get("params"), {})
    fields = [
        ("主模型", "unetFile"), ("编码器", "clipFile"), ("工作流", "workflowId"), ("画幅", "ratio"),
        ("分辨率", "resolution"), ("时长", "duration"), ("步数", "steps"), ("加速 LoRA", "turboFile"), ("风格 LoRA", "extraLora"),
    ]
    rows = []
    for label, key in fields:
        cv = cur.get(key) if cur.get(key) not in (None, "") else "（工作流默认）"
        ov = old.get(key) if old.get(key) not in (None, "") else "（工作流默认）"
        rows.append({"label": label, "current": str(cv), "previous": str(ov), "state": "changed" if str(cv) != str(ov) else "same"})
    cp = (shot.get("prompt") or "").strip()
    op = (take.get("prompt") or "").strip()
    rows.append({"label": "提示词", "current": cp[:600] or "（空）", "previous": op[:600] or "（空）", "state": "changed" if cp != op else "same"})
    rows.append({"label": "种子", "current": str(cur.get("seed") or "随机"), "previous": str(take.get("seed") or ""), "state": "changed" if str(cur.get("seed") or "") != str(take.get("seed") or "") else "same"})
    return {"rows": rows, "reusableSeed": take.get("seed") or None, "take": _take_public(take)}


@router.post("/api/shots/{sid}/takes/cleanup")
async def takes_cleanup(sid: str):
    _takes_ensure()
    rows = db.query("SELECT * FROM shot_takes WHERE shot_id=? AND shelved=1 AND chosen=0 AND starred=0", (sid,)) or []
    removed, freed = 0, 0
    for r in rows:
        rel = r.get("file") or ""
        fp = os.path.join(cfg.ASSET_DIR, rel) if rel else ""
        if r.get("asset_id"):
            try:
                db.execute("DELETE FROM assets WHERE id=?", (r["asset_id"],))
            except Exception:
                pass
        if fp and os.path.isfile(fp):
            try:
                freed += os.path.getsize(fp)
                os.remove(fp)
            except Exception:
                pass
        try:
            db.execute("DELETE FROM shot_takes WHERE id=?", (r["id"],))
            removed += 1
        except Exception:
            pass
    return {"ok": True, "removed": removed, "freed_bytes": freed}
