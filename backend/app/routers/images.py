"""资产列表与图片 / 视频生成路由。"""
import asyncio
import base64
import json
import os
import re
import time
from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import assets_lib, comfy, config as cfg, db, image_caps, llm, video_ai
from ..common import _CANCELLED, add_asset, create_task, update_task

ASSET_DIR = cfg.ASSET_DIR

router = APIRouter()


def _comfy_ckpts():
    for d in (os.environ.get("COMFY_CKPT_DIR"), "/opt/ComfyUI/models/checkpoints", "/opt/aistudio/deploy/ComfyUI/models/checkpoints"):
        if d and os.path.isdir(d):
            return sorted([f for f in os.listdir(d) if f.lower().endswith((".safetensors", ".ckpt")) and os.path.isfile(os.path.join(d, f))])
    return []


@router.get("/api/images/models")
def image_models():
    """画布图片生成器 / 图片工坊可选模型：本机 ComfyUI 模型 + 已配置的 API 图片模型（附参数能力 caps）。"""
    comfy_cfg = db.get_setting("comfyui", {}) or {}
    local = [{"id": "qwen", "name": "Qwen-Image 2512", "desc": comfy_cfg.get("unet") or "qwen_image_2512", "group": "qwen",
              "caps": image_caps.local_caps("qwen", comfy_cfg)}]
    ckpt_caps = image_caps.local_caps("checkpoint", comfy_cfg)
    for f in _comfy_ckpts():
        local.append({"id": "ckpt:" + f, "name": f.rsplit(".", 1)[0], "desc": f, "group": "checkpoint", "caps": ckpt_caps})
    rows = db.query("SELECT * FROM providers ORDER BY created_at")
    api = []
    for r in rows:
        if (r.get("kind") or "") != "image":
            continue
        ms = db.jload(r.get("models"), [])
        if ms:
            api.append({"provider_id": r["id"], "provider_name": r.get("name") or "", "models": ms, "base_url": r.get("base_url") or "",
                        "capsByModel": {m: image_caps.caps_for(r, m) for m in ms}})
    active = db.get_setting("active_image", {}) or {}
    return {"local": local, "api": api, "active": active,
            "comfy": {"enabled": bool(comfy_cfg.get("enabled")), "mode": comfy_cfg.get("mode") or "qwen_image",
                       "checkpoint": comfy_cfg.get("checkpoint") or "", "unet": comfy_cfg.get("unet") or "",
                       "steps": comfy_cfg.get("steps") or 30, "cfg": comfy_cfg.get("cfg") or 3.0}}


@router.get("/api/videos/models")
async def video_models():
    """画布视频生成器可选模型：本机可运行视频工作流（文生/首尾帧/多参考）+ 已配置的 API 视频模型。"""
    local = []
    try:
        from .. import workflows as wf_mod
        cat = await wf_mod.catalog()
        for w in (cat or []):
            if (w.get("use") or "") != "video":
                continue
            req = w.get("required") or {}
            if req.get("videos") or req.get("audios"):
                continue
            if not w.get("runnable", True):
                continue
            local.append({"id": w.get("id"), "name": w.get("name") or w.get("id"),
                          "desc": w.get("description") or "", "images": int(req.get("images") or 0)})
    except Exception:
        pass
    rows = db.query("SELECT * FROM providers ORDER BY created_at")
    api = []
    for r in rows:
        if (r.get("kind") or "") != "video":
            continue
        ms = db.jload(r.get("models"), [])
        if ms:
            api.append({"provider_id": r["id"], "provider_name": r.get("name") or "", "models": ms, "base_url": r.get("base_url") or ""})
    return {"local": local, "api": api, "active": db.get_setting("active_video", {}) or {}}


@router.get("/api/assets")
def list_assets(project_id: Optional[str] = None, kind: Optional[str] = None):
    if project_id:
        rows = db.query("SELECT * FROM assets WHERE project_id=? ORDER BY created_at DESC", (project_id,))
    else:
        rows = db.query("SELECT * FROM assets ORDER BY created_at DESC LIMIT 2000")
        # 素材库（在册资产）只登记有实际文件的资产：提取清单里未生成的占位项（path 为空）不进素材库；
        # 已登记但磁盘文件丢失的仍保留并标记 exists=False（异常）。
        rows = [r for r in rows if (r.get("path") or "").strip()]
    for r in rows:
        assets_lib.enrich_asset(r)
    if kind:
        rows = [r for r in rows if (r.get("kind") or "") == kind]
    return rows


def _dataurl_bytes(s):
    if not isinstance(s, str):
        return None, "png"
    if s.startswith("data:"):
        try:
            head, b64 = s.split(",", 1)
            ext = "jpg" if ("jpeg" in head or "jpg" in head) else ("webp" if "webp" in head else "png")
            return base64.b64decode(b64), ext
        except Exception:
            return None, "png"
    return None, "png"


def _calc_dims(opts):
    if opts.get("width") and opts.get("height"):
        return int(opts["width"]), int(opts["height"])
    aspect = opts.get("aspect") or ""
    mp = opts.get("mp")
    if aspect and mp:
        try:
            a, b = [float(x) for x in aspect.split(":")]
            area = float(mp) * 1024 * 1024
            w = int(round((area * a / b) ** 0.5 / 16) * 16)
            h = int(round((area * b / a) ** 0.5 / 16) * 16)
            return max(256, w), max(256, h)
        except Exception:
            pass
    sz = (opts.get("size") or "1024x1024").lower().replace("×", "x")
    if "x" in sz:
        try:
            w, h = [int(x) for x in sz.split("x")[:2]]
            return w, h
        except Exception:
            pass
    return 1024, 1024


def _is_ark_image(provider, model):
    """火山方舟 · 即梦 Seedream：文生图与参考图编辑都走 /images/generations（image 参数）。"""
    base = str(provider.get("base_url") or "").lower()
    m = str(model or "").lower()
    return ("ark.cn-beijing.volces.com" in base) or ("volces.com/api/v3" in base and "seedream" in m)


def _truthy_flag(v):
    return str(v).strip().lower() in ("1", "true", "on", "yes")


async def _api_image(provider, model, prompt, opts, images):
    """调用 OpenAI 兼容 / 方舟 / 百炼 / OpenAI 图片接口；参数按 image_caps 的模型族适配。"""
    headers = {"Authorization": f"Bearer {provider['api_key']}"}
    gen_url = llm.image_url(provider["base_url"])
    caps = image_caps.caps_for(provider, model)
    family = caps.get("family") or "openai-compat"
    ex = opts.get("extras") if isinstance(opts.get("extras"), dict) else {}
    size = image_caps.api_size(provider, model, opts)
    negative = (opts.get("negative") or "") if caps.get("negative") else ""
    data_urls = []
    for s in (images or []):
        data, ext = _dataurl_bytes(s)
        if not data:
            continue
        mime = "image/jpeg" if ext in ("jpg", "jpeg") else ("image/webp" if ext == "webp" else "image/png")
        data_urls.append("data:%s;base64,%s" % (mime, base64.b64encode(data).decode()))

    def base_body():
        body = {"model": model, "prompt": prompt, "size": size}
        if family == "seedream":
            # 即梦 Seedream：无负面提示词 / 步数；多图由 image 参数传入
            body["watermark"] = _truthy_flag(ex.get("watermark"))
        elif family == "qwen-image":
            # 通义千问图像（百炼兼容模式）：size 用 宽*高 枚举，支持负面提示词 / 水印 / 智能扩写
            body["n"] = 1
            if negative:
                body["negative_prompt"] = negative
            body["watermark"] = _truthy_flag(ex.get("watermark"))
            body["prompt_extend"] = _truthy_flag(ex.get("prompt_extend"))
        elif family == "gpt-image":
            body["n"] = 1
            if ex.get("quality") and ex.get("quality") != "auto":
                body["quality"] = ex["quality"]
            if ex.get("background") and ex.get("background") != "auto":
                body["background"] = ex["background"]
            if ex.get("output_format") and ex.get("output_format") != "png":
                body["output_format"] = ex["output_format"]
        else:
            body["n"] = 1
            if negative:
                body["negative_prompt"] = negative
        return body

    async with httpx.AsyncClient(timeout=300) as client:
        async def gen_json(extra=None):
            body = base_body()
            if extra:
                body.update(extra)
            return await client.post(gen_url, headers=headers, json=body)

        async def gen_edits():
            files = []
            for i, s in enumerate(images or []):
                data, ext = _dataurl_bytes(s)
                if not data:
                    continue
                mime = "image/jpeg" if ext in ("jpg", "jpeg") else ("image/webp" if ext == "webp" else "image/png")
                files.append(("image", (f"ref{i}.{ext}", data, mime)))
            if not files:
                raise RuntimeError("参考图数据无效")
            url = gen_url.replace("/generations", "/edits")
            form = {"model": model, "prompt": prompt, "n": "1"}
            if size:
                form["size"] = size
            if negative:
                form["negative_prompt"] = negative
            if family == "gpt-image":
                if ex.get("quality") and ex.get("quality") != "auto":
                    form["quality"] = ex["quality"]
                if ex.get("background") and ex.get("background") != "auto":
                    form["background"] = ex["background"]
                if ex.get("output_format") and ex.get("output_format") != "png":
                    form["output_format"] = ex["output_format"]
            return await client.post(url, headers=headers, data=form, files=files)

        r = None
        alt_err = ""
        if images:
            if not data_urls:
                raise RuntimeError("参考图数据无效")
            img_field = data_urls if len(data_urls) > 1 else data_urls[0]
            if _is_ark_image(provider, model) or family == "seedream":
                # 火山方舟 Seedream：单图 / 多参考图都通过 /images/generations 的 image 参数
                r = await gen_json({"image": img_field})
            else:
                # 先走 OpenAI 标准 /images/edits；不支持编辑端点的兼容服务（千问图像 / 中转）回退到 /images/generations + image
                r = await gen_edits()
                if r.status_code in (400, 404, 405, 415, 422):
                    alt = await gen_json({"image": img_field})
                    if alt.status_code < 400:
                        r = alt
                    else:
                        alt_err = alt.text[:200]
        else:
            r = await gen_json()
        if r.status_code >= 400:
            raise RuntimeError(f"图片接口返回 {r.status_code}: {(r.text or alt_err)[:300]}")
        data = r.json()
        item = (data.get("data") or [{}])[0]
        if item.get("b64_json"):
            return base64.b64decode(item["b64_json"]), "png"
        if item.get("url"):
            rr = await client.get(item["url"])
            ct = rr.headers.get("content-type", "")
            ext = "jpg" if ("jpeg" in ct or "jpg" in ct) else "png"
            return rr.content, ext
    raise RuntimeError("图片接口未返回图片")


async def _run_image_task(tid, project_id, prompt, opts):
    try:
        update_task(tid, status="running", progress=10)
        img_bytes = None
        ext = "png"
        w, h = _calc_dims(opts)
        mode = opts.get("mode") or ""
        images = opts.get("images") or []
        if isinstance(images, str):
            images = [images]
        provider, model = llm.resolve_image(opts.get("provider_id"), opts.get("model"))
        comfy_cfg = db.get_setting("comfyui", {}) or {}
        local_model = str(opts.get("local_model") or "").strip()
        use_api = mode == "api" or (mode != "local" and not local_model and bool(provider and model))
        if use_api:
            if not provider or not model:
                raise RuntimeError("未配置 API 图片模型：请到「设置 → 模型供应商」添加图片模型并设为当前图片模型")
            img_bytes, ext = await _api_image(provider, model, prompt, opts, images)
            try:
                from .. import budget as _budget
                _budget.record(project_id, "image", (provider or {}).get("id") or "", model or "", note="API 图片生成")
            except Exception:
                pass
            api_sz = image_caps.api_size(provider, model, opts)
            m = re.match(r"(\d+)\s*[x*×X]\s*(\d+)", api_sz or "")
            if m:
                w, h = int(m.group(1)), int(m.group(2))
            used_channel = "api:" + str(model)
        elif mode == "local" or comfy_cfg.get("enabled"):
            if not comfy_cfg.get("enabled"):
                raise RuntimeError("本地出图未开启：请在「设置 → 本地模型」启用 ComfyUI")
            update_task(tid, progress=25)
            steps = int(opts["steps"]) if opts.get("steps") else None
            cfg_v = float(opts["cfg"]) if opts.get("cfg") else None
            if images:
                raw, iext = _dataurl_bytes(images[0])
                if not raw:
                    raise RuntimeError("参考图数据无效")
                img_bytes = await comfy.img2img(
                    prompt, negative=opts.get("negative") or "", image_bytes=raw, filename=f"ref_{tid}.{iext}",
                    width=w, height=h, steps=steps, cfg=cfg_v,
                    denoise=float(opts.get("denoise") or 0.65), lora=opts.get("lora"), model=local_model or None)
            else:
                img_bytes = await comfy.txt2img(
                    prompt, negative=opts.get("negative") or "", width=w, height=h,
                    steps=steps, cfg=cfg_v, lora=opts.get("lora"), model=local_model or None)
            used_channel = "comfyui" + (":" + local_model if local_model else "")
        else:
            raise RuntimeError("没有可用的出图通道：请到「设置」配置图片模型，或启用本地 ComfyUI")
        rel = os.path.join(project_id or "common", f"{tid}.{ext}")
        full = os.path.join(ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(img_bytes)
        aid = add_asset(project_id, "image", f"{prompt[:24]}.{ext}", rel, prompt,
                        {"width": w, "height": h, "task_id": tid, "model": used_channel, "mode": mode or "auto",
                         "steps": opts.get("steps"), "refs": len(images)})
        update_task(tid, status="done", progress=100, result=json.dumps({"asset_id": aid, "path": rel}, ensure_ascii=False))
    except Exception as e:
        update_task(tid, status="failed", error=str(e)[:500])



@router.post("/api/images/generate")
async def generate_image(req: Request):
    b = await req.json()
    prompt = (b.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "请输入提示词")
    pid = b.get("project_id")
    if (b.get("mode") or "") == "api":
        try:
            from .. import budget as _budget
            gate = _budget.precheck("image", pid or "", b)
            if not gate.get("ok"):
                raise HTTPException(402, gate.get("detail") or "预算已用完")
        except HTTPException:
            raise
        except Exception:
            pass
    meta = {k: v for k, v in b.items() if k != "images"}
    if b.get("images"):
        meta["refs"] = len(b.get("images") or [])
    tid = create_task(pid, "image", meta)
    asyncio.create_task(_run_image_task(tid, pid, prompt, b))
    return {"task_id": tid}


@router.post("/api/videos/generate")
async def generate_video(req: Request):
    """云端视频生成（官方渠道）：火山方舟 Seedance 2.5/2.6、阿里云百炼 HappyWan。
    入参：prompt / first_frame / last_frame / images / reference_images / reference_videos / reference_audios /
          media / duration / resolution / ratio / audio / watermark / task_type / provider_id / model / project_id"""
    b = await req.json()
    pid = b.get("project_id")
    prompt = (b.get("prompt") or "").strip()
    items = video_ai.normalize_media(b)
    if not prompt and not items:
        raise HTTPException(400, "请输入提示词或提供参考素材")
    provider, model = llm.resolve_video(b.get("provider_id"), b.get("model"))
    if not provider or not model:
        raise HTTPException(400, "未配置云端视频接口：请在「接口配置 → 视频生成」配置并设为当前视频接口（火山方舟 Seedance / 阿里云百炼 HappyWan）")

    def _slim(o):
        if isinstance(o, str) and o.startswith("data:"):
            return "[data-url]"
        if isinstance(o, dict):
            return {k: _slim(v) for k, v in o.items()}
        if isinstance(o, list):
            return [_slim(v) for v in o]
        return o

    meta = _slim({k: v for k, v in b.items()})
    meta["provider_id"] = provider.get("id")
    meta["model"] = model
    try:
        from .. import budget as _budget
        gate = _budget.precheck("video", pid or "", b)
        if not gate.get("ok"):
            raise HTTPException(402, gate.get("detail") or "预算已用完")
        _budget.record(pid, "video", provider.get("id") or "", model or "", note="云端视频生成 · 参考时长 %.1fs" % float(b.get("duration") or 0))
    except HTTPException:
        raise
    except Exception:
        pass
    tid = create_task(pid, "video", meta)
    asyncio.create_task(video_ai.run_task(tid, pid, provider, model, b))
    return {"task_id": tid}


