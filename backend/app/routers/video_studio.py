"""视频工坊（独立工作台）：
- GET  /api/video-studio/catalog     工作流列表 + 每个工作流适配的模型 / 编码器 / 分辨率 / 参考素材槽位
- POST /api/video-studio/upload      参考素材上传（图片 / 音频 / 视频）→ /media/video_studio/...
- POST /api/video-studio/prompt/check   提示词格式与素材引用检查（不依赖镜头）
- POST /api/video-studio/prompt/fix     智能优化（optimize）/ 定向修正（fix）提示词（LLM）
- POST /api/video-studio/prompt/translate 英文提示词 → 中文对照
"""
import asyncio
import json
import os
import re
import time
import uuid

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from .. import config as cfg, db, llm, model_catalog, workflows as wf_mod
from ..common import _llm_done, _llm_fail, _llm_task, normalize_prompt_sections, translate_prompt_cn

router = APIRouter()

VS_DIR = os.path.join(cfg.ASSET_DIR, "video_studio")
MAX_BYTES = {"image": 20 * 1024 * 1024, "audio": 60 * 1024 * 1024, "video": 300 * 1024 * 1024}
EXT = {
    "image": ("jpg", "jpeg", "png", "webp", "bmp", "gif"),
    "audio": ("mp3", "wav", "m4a", "flac", "ogg", "aac"),
    "video": ("mp4", "webm", "mov", "mkv", "avi"),
}


def _mode_label(mode, slots, required):
    if int(required.get("videos") or 0) > 0 and slots.get("videos"):
        return "动作迁移"
    if (mode or "").startswith(("ref2va", "hybrid", "hyperflow_ref2va", "pika_ref2va")):
        return "多参考图"
    if (slots.get("images") or 0) >= 2:
        return "首尾帧"
    if (slots.get("images") or 0) == 1:
        return "首帧"
    if (mode or "") == "preserve" and slots.get("images"):
        return "参考素材"
    return "文生视频"


def _slot_counts(mapping):
    def cnt(k):
        v = mapping.get(k)
        if isinstance(v, list):
            return len(v)
        if isinstance(v, str) and v:
            return 1
        return 0
    return {"images": min(9, cnt("images")), "audios": min(3, cnt("audios")), "videos": min(3, cnt("videos"))}


@router.get("/api/video-studio/catalog")
async def vs_catalog():
    try:
        cat = await asyncio.to_thread(model_catalog.build_catalog)
    except Exception:
        cat = {}
    wm = cat.get("workflowModels") or {}
    wfcat = await wf_mod.catalog()
    out = []
    for w in wfcat:
        if (w.get("use") or "") != "video":
            continue
        wid = w["id"]
        e, _g = wf_mod.load_entry(wid)
        e = e or {}
        m = e.get("mapping") or {}
        slots = _slot_counts(m)
        ww = wm.get(wid) or {}
        aspects = e.get("aspects") or {}
        if not isinstance(aspects, dict):
            aspects = {}
        row = dict(w)
        row.update({
            "slots": slots,
            "aspectMap": aspects,
            "durationDefault": e.get("defaultSeconds") or None,
            "hasAspect": bool(m.get("aspect")),
            "hasSeconds": bool(m.get("seconds") or m.get("duration")),
            "hasPrompt": bool(m.get("prompt")),
            "hasSeed": bool(m.get("seed")),
            "mode": ww.get("mode") or "",
            "modeLabel": _mode_label(ww.get("mode"), slots, e.get("required") or {}),
            "defaultUnet": ww.get("defaultUnet") or "",
            "defaultClip": ww.get("defaultClip") or "",
            "modelNotes": ww.get("notes") or [],
            "models": ww.get("models") or [],
            "encoders": ww.get("encoders") or [],
            "resolution": ww.get("resolution") or {},
            "loraCount": ww.get("loraCount") or 0,
        })
        out.append(row)
    try:
        from .. import video_post as _vpost
        upinfo = _vpost.upscale_available()
    except Exception as _e:
        upinfo = {"available": False, "engine": "FlashVSR-v1.1", "label": "2× 超分（FlashVSR）", "missing": [str(_e)[:80]]}
    return {
        "workflows": out,
        "gpu": cat.get("gpu"),
        "gpuPlan": cat.get("gpuPlan"),
        "upscale": upinfo,
    }


@router.post("/api/video-studio/upload")
async def vs_upload(file: UploadFile = File(...), kind: str = Form("image")):
    k = (kind or "image").lower()
    if k not in EXT:
        raise HTTPException(400, "不支持的素材类型")
    name = file.filename or f"ref.{EXT[k][0]}"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else EXT[k][0]
    if ext not in EXT[k]:
        raise HTTPException(400, "文件格式不支持：.%s（%s 仅支持 %s）" % (ext, k, "/".join(EXT[k])))
    raw = await file.read()
    if not raw:
        raise HTTPException(400, "文件为空")
    if len(raw) > MAX_BYTES[k]:
        raise HTTPException(413, "文件过大（%s 最大 %d MB）" % (name, MAX_BYTES[k] // (1024 * 1024)))
    os.makedirs(VS_DIR, exist_ok=True)
    fn = "vs_%d_%s.%s" % (int(time.time() * 1000), uuid.uuid4().hex[:6], ext)
    with open(os.path.join(VS_DIR, fn), "wb") as f:
        f.write(raw)
    return {"url": "/media/video_studio/" + fn, "name": name, "kind": k, "size": len(raw)}


def _wf_info(wid):
    e, _g = wf_mod.load_entry(wid)
    return e or {}


def _check_issues(prompt, wid, counts, params):
    issues = []
    p = str(prompt or "").strip()
    imgs = int((counts or {}).get("images") or 0)
    auds = int((counts or {}).get("audios") or 0)
    vids = int((counts or {}).get("videos") or 0)
    if not p:
        issues.append({"level": "error", "code": "empty_prompt", "message": "还没有填写提示词"})
    else:
        if re.search(r"[\u4e00-\u9fff]", p):
            issues.append({"level": "warn", "code": "cjk", "message": "提示词里包含中文，建议转成英文（台词可保留中文）"})
        if "<!--" in p or "options" in p.lower():
            issues.append({"level": "warn", "code": "markup", "message": "提示词里含有选项/注释标记，建议清理"})
        if len(p) > 3500:
            issues.append({"level": "warn", "code": "too_long", "message": "提示词偏长（%d 字符），可能超出模型上下文" % len(p)})
        for kind, tags, have, label in (
            ("image", r"<(?:Picture|Image)\s+(\d+)>", imgs, "图片"),
            ("audio", r"<Audio\s+(\d+)>", auds, "音频"),
            ("video", r"<Video\s+(\d+)>", vids, "视频"),
        ):
            nums = [int(x) for x in re.findall(tags, p, re.I)]
            if nums and max(nums) > have:
                issues.append({"level": "warn", "code": "ref_missing_" + kind,
                               "message": "提示词引用了 %s %d，但只选了 %d 个%s素材" % (label, max(nums), have, label)})
        if imgs and not re.search(r"<(?:Picture|Image)\s+\d+>", p, re.I):
            issues.append({"level": "info", "code": "ref_unused", "message": "已选 %d 张参考图，但提示词里没有 <Picture N> 引用标记" % imgs})
    wf = _wf_info(wid) if wid else {}
    req = wf.get("required") or {}
    name = wf.get("name") or wid
    need_img = int(req.get("images") or 0)
    if need_img and imgs < need_img:
        issues.append({"level": "error", "code": "need_ref_image", "message": "工作流「%s」至少需要 %d 张参考图（当前 %d 张）" % (name, need_img, imgs)})
    need_vid = int(req.get("videos") or 0)
    if need_vid and vids < need_vid:
        issues.append({"level": "error", "code": "need_ref_video", "message": "工作流「%s」至少需要 %d 个参考视频（当前 %d 个）" % (name, need_vid, vids)})
    need_aud = int(req.get("audios") or 0)
    if need_aud and auds < need_aud:
        issues.append({"level": "error", "code": "need_ref_audio", "message": "工作流「%s」至少需要 %d 个参考音频（当前 %d 个）" % (name, need_aud, auds)})
    if wid and wf:
        lo, hi = wf.get("durationMin"), wf.get("durationMax")
        try:
            dur = float((params or {}).get("duration") or 0)
        except Exception:
            dur = 0
        if dur and lo is not None and dur < float(lo):
            issues.append({"level": "warn", "code": "duration_short", "message": "当前时长 %ss 小于该工作流下限 %ss" % (dur, lo)})
        if dur and hi is not None and dur > float(hi):
            issues.append({"level": "warn", "code": "duration_long", "message": "当前时长 %ss 超过该工作流上限 %ss" % (dur, hi)})
    # 模型 / 编码器是否本机存在且与当前工作流匹配
    try:
        cat = model_catalog.build_catalog()
        wm = (cat.get("workflowModels") or {}).get(wid) or {}
        unet = str((params or {}).get("unetFile") or "").strip()
        clip = str((params or {}).get("clipFile") or "").strip()
        if unet and not any(x.get("name") == unet for x in cat.get("models") or []):
            issues.append({"level": "error", "code": "model_missing", "message": "已选主模型在本机不存在：%s" % unet})
        if clip and not any(x.get("name") == clip for x in cat.get("encoders") or []):
            issues.append({"level": "error", "code": "encoder_missing", "message": "已选编码器在本机不存在：%s" % clip})
        if unet and wm.get("models"):
            hit = next((x for x in wm.get("models") or [] if x.get("name") == unet), None)
            if hit and hit.get("compatible") is False:
                issues.append({"level": "warn", "code": "model_incompatible", "message": "主模型与当前工作流不匹配：%s" % (hit.get("reason") or "")})
        if clip and wm.get("encoders"):
            hit = next((x for x in wm.get("encoders") or [] if x.get("name") == clip), None)
            if hit and hit.get("compatible") is False:
                issues.append({"level": "warn", "code": "encoder_incompatible", "message": "编码器与当前工作流不匹配：%s" % (hit.get("reason") or "")})
    except Exception:
        pass
    return issues


@router.post("/api/video-studio/prompt/check")
async def vs_prompt_check(req: Request):
    b = await req.json()
    issues = _check_issues(b.get("prompt"), b.get("workflowId") or "", b.get("counts") or {}, b.get("params") or {})
    return {"issues": issues, "ok": not any(x.get("level") == "error" for x in issues)}


def _prompt_sys(wf, mode):
    slots = _slot_counts((wf.get("mapping") or {})) if wf else {"images": 0, "audios": 0, "videos": 0}
    multi = (slots.get("images") or 0) > 1 or bool(slots.get("audios")) or bool(slots.get("videos"))
    name = wf.get("name") or "视频"
    if mode == "optimize":
        head = "你是短剧视频提示词编剧。请把用户的一句想法/简短描述扩写成可直接投喂 MiniMax H3 视频模型的完整提示词（%s 工作流）。" % name
    else:
        head = "你是短剧视频提示词医生。请修正这段 MiniMax H3 视频提示词（%s 工作流）。" % name
    if multi:
        rule = (
            "1) 保持 H3 官方六段字段名与顺序：subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music，各占一行加英文冒号，一个不许缺、顺序不许换；"
            "2) 正文用英文（对白、歌词、画面内文字保留原语言；对白写 <d>[Chinese] …</d>，说话人用 (S1)）；"
            "3) subject_definitions 逐个定义 <Subject N>，只在行内引用真实给出的 <Picture N>/<Audio N>/<Video N>；retention_analysis 一行一个标签（<Subject N> (appears in [Shot 1], …): fully_preserved — reason）；"
            "4) detailed_description 从 [Shot 1] 开始，写清景别、画面、人物动作、镜头运动、光线氛围、对白，后续真实切镜写 [Shot N] At MM:SS.mmm；"
            "5) 每个字段都必须写出实际内容；没有配乐时写成两行「non_diegetic_music:」换行「N/A」，其他字段禁止写 N/A、None、无、暂无、TBD 等占位符；没有额外音效写清自然环境声；清理 <!--options-->、选项列表、markdown 代码块等非提示词内容；保留原剧情含义，只能引用给定素材标签。只输出修正后的提示词正文，不要解释。"
        )
    else:
        rule = (
            "1) 保持三栏字段名与顺序：integrated_multimodal_description / overall_soundscape / non_diegetic_music，各占一行加英文冒号，一个不许缺；"
            "2) 正文用英文（对白、歌词、画面内文字保留原语言；对白写 <d>[Chinese] …</d>）；"
            "3) integrated_multimodal_description 从 [Shot 1] 开始写清景别、画面、人物动作、镜头运动、光线氛围、对白，后续真实切镜写 [Shot N] At MM:SS.mmm；不用 <Subject N>/<Audio N> 等参考标签；"
            "4) 每个字段都必须写出实际内容；没有配乐时写成两行「non_diegetic_music:」换行「N/A」，其他字段禁止写 N/A、None、无、暂无、TBD 等占位符；没有额外音效写清自然环境声；清理 <!--options-->、选项列表、markdown 代码块等非提示词内容；保留原剧情含义。只输出修正后的提示词正文，不要解释。"
        )
    return head + rule


@router.post("/api/video-studio/prompt/fix")
async def vs_prompt_fix(req: Request):
    b = await req.json()
    prompt = str(b.get("prompt") or "").strip()
    mode = str(b.get("mode") or "fix").lower()
    if not prompt:
        raise HTTPException(400, "请先填写提示词")
    wid = str(b.get("workflowId") or "")
    project_id = str(b.get("project_id") or "")
    provider, model = llm.resolve_llm()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置」配置写作模型")
    wf = _wf_info(wid) if wid else {}
    slots = _slot_counts((wf.get("mapping") or {})) if wf else {"images": 0, "audios": 0, "videos": 0}
    counts = b.get("counts") or {}
    info = []
    info.append("工作流：%s（%s）" % (wf.get("name") or wid or "视频工作流", _mode_label((model_catalog.workflow_models() or {}).get(wid, {}).get("mode"), slots, wf.get("required") or {})))
    info.append("已选参考素材：图片 %d / 音频 %d / 视频 %d（槽位：图最多 %d、音最多 %d、视最多 %d）" % (
        int(counts.get("images") or 0), int(counts.get("audios") or 0), int(counts.get("videos") or 0),
        slots.get("images") or 0, slots.get("audios") or 0, slots.get("videos") or 0))
    params = b.get("params") or {}
    if params.get("ratio"):
        info.append("画幅：%s" % params.get("ratio"))
    if params.get("duration"):
        info.append("时长：%s 秒" % params.get("duration"))
    direction = str(b.get("direction") or "").strip()
    if direction:
        info.append("修正方向：" + direction[:300])
    sys = _prompt_sys(wf, mode)
    tid = _llm_task(project_id, "prompt_fix", ("智能优化提示词" if mode == "optimize" else "定向修正提示词") + "：" + (wf.get("name") or wid or "视频")[:20], {"workflow": wid})
    try:
        out = await llm.chat_once(provider, model, [
            {"role": "system", "content": sys},
            {"role": "user", "content": "\n".join(info) + "\n\n提示词 / 想法：\n" + prompt},
        ], temperature=0.4, max_tokens=2600)
        out = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (out or "").strip()).strip()
        out = normalize_prompt_sections(out)
        if not out:
            raise RuntimeError("模型未返回有效提示词")
        cn = ""
        try:
            cn = await translate_prompt_cn(out, provider, model)
        except Exception:
            cn = ""
        _llm_done(tid, {"workflow": wid, "mode": mode, "chars": len(out)})
        return {"prompt": out, "prompt_cn": cn}
    except Exception as e:
        _llm_fail(tid, str(e))
        raise HTTPException(502, "提示词处理失败：" + str(e)[:200])


@router.post("/api/video-studio/prompt/translate")
async def vs_prompt_translate(req: Request):
    b = await req.json()
    prompt = str(b.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "请先填写提示词")
    try:
        cn = await translate_prompt_cn(prompt)
    except Exception as e:
        raise HTTPException(502, "翻译失败：" + str(e)[:160])
    if not cn:
        raise HTTPException(400, "翻译失败：未配置可用写作模型，或模型未返回中文对照")
    return {"prompt_cn": cn}
