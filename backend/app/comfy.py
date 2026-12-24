import asyncio, json, os, time
import httpx

from . import db


def _cfg():
    return db.get_setting("comfyui", {}) or {}


def _base():
    return (_cfg().get("url") or "http://127.0.0.1:6008").rstrip("/")


def _checkpoint_workflow(ckpt, prompt, negative, width, height, steps, cfg_s, seed):
    return {
        "3": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": steps, "cfg": cfg_s, "sampler_name": "euler", "scheduler": "simple",
            "denoise": 1, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]}},
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ckpt}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["4", 1]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": ["4", 1]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "aistudio", "images": ["8", 0]}},
    }


def _qwen_workflow(c, prompt, negative, width, height, steps, cfg_s, seed, image_name=None, denoise=1.0):
    wf = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": c.get("unet"), "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": c.get("clip"), "type": "qwen_image"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": c.get("vae")}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": negative or "", "clip": ["2", 0]}},
        "7": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": steps, "cfg": cfg_s,
            "sampler_name": c.get("sampler") or "euler", "scheduler": c.get("scheduler") or "simple",
            "denoise": float(denoise), "model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "aistudio", "images": ["8", 0]}},
    }
    if image_name:
        # 图生图：LoadImage -> 缩放到目标尺寸 -> VAEEncode 作为 latent
        wf["11"] = {"class_type": "LoadImage", "inputs": {"image": image_name}}
        wf["12"] = {"class_type": "ImageScale", "inputs": {
            "image": ["11", 0], "upscale_method": "lanczos", "width": width, "height": height, "crop": "center"}}
        wf["13"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["12", 0], "vae": ["3", 0]}}
        wf["7"]["inputs"]["latent_image"] = ["13", 0]
    else:
        wf["6"] = {"class_type": "EmptySD3LatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}}
        wf["7"]["inputs"]["latent_image"] = ["6", 0]
    lora = (c.get("lora") or "").strip()
    if lora:
        wf["10"] = {"class_type": "LoraLoaderModelOnly", "inputs": {
            "model": ["1", 0], "lora_name": lora, "strength_model": float(c.get("lora_strength") or 1.0)}}
        wf["7"]["inputs"]["model"] = ["10", 0]
    return wf


def _remove_input(name):
    try:
        p = os.path.join(os.environ.get("COMFYUI_INPUT_DIR") or "/opt/ComfyUI/input", os.path.basename(name or ""))
        if name and os.path.isfile(p):
            os.remove(p)
    except Exception:
        pass


async def upload_image(data: bytes, filename: str):
    async with httpx.AsyncClient(timeout=60) as client:
        r = await client.post(_base() + "/upload/image", data={"overwrite": "true", "type": "input"},
                              files={"image": (filename, data, "application/octet-stream")})
        if r.status_code >= 400:
            raise RuntimeError(f"上传参考图失败: {r.text[:200]}")
        return r.json().get("name") or filename


async def _run(wf, kind="image", task_id=""):
    from . import dispatch as _dispatch
    token = await _dispatch.acquire(kind, task_id)
    try:
        # 提交 ComfyUI 前主动释放本机模型显存，避免同时占用导致 OOM
        try:
            from . import config as _cfg
            async with httpx.AsyncClient(timeout=3) as _c:
                await _c.post(_cfg.LOCAL_AI_BASE + "/unload")
        except Exception:
            pass
        base = _base()
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.post(base + "/prompt", json={"prompt": wf, "client_id": "aistudio"})
            if r.status_code >= 400:
                raise RuntimeError(f"ComfyUI 拒绝任务: {r.text[:300]}")
            pid = r.json().get("prompt_id")
        deadline = time.time() + 1200
        while time.time() < deadline:
            await asyncio.sleep(1.5)
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.get(f"{base}/history/{pid}")
                h = r.json() if r.status_code == 200 else {}
            if pid in h:
                entry = h[pid]
                if entry.get("status", {}).get("status_str") == "error":
                    raise RuntimeError("ComfyUI 执行失败（查看日志 /opt/aistudio/logs/comfy.log）")
                for node in (entry.get("outputs") or {}).values():
                    imgs = node.get("images") or []
                    if imgs:
                        im = imgs[0]
                        async with httpx.AsyncClient(timeout=60) as client:
                            rr = await client.get(base + "/view", params={
                                "filename": im.get("filename"), "subfolder": im.get("subfolder", ""), "type": im.get("type", "output")})
                            if rr.status_code == 200:
                                return rr.content
                        raise RuntimeError("ComfyUI 输出文件读取失败")
                raise RuntimeError("ComfyUI 任务完成但没有图片输出")
        raise RuntimeError("ComfyUI 生成超时")
    finally:
        await _dispatch.release(token)


def _pick_mode(c, model=None):
    """返回 (mode, cfg)：model 可显式覆盖本机模型（qwen / ckpt:<checkpoint 文件名>）。"""
    mode = c.get("mode") or "qwen_image"
    cc = dict(c)
    m = (model or "").strip()
    if m.startswith("ckpt:"):
        mode = "checkpoint"
        cc["checkpoint"] = m[5:].strip()
    elif m in ("qwen", "qwen_image"):
        mode = "qwen_image"
    return mode, cc


async def txt2img(prompt: str, negative: str = "", width: int = 1024, height: int = 1024,
                  steps: int | None = None, cfg: float | None = None, seed: int | None = None,
                  lora: str | None = None, model: str | None = None):
    c = _cfg()
    mode, c = _pick_mode(c, model)
    if mode == "checkpoint":
        if not c.get("checkpoint"):
            raise RuntimeError("未配置 ComfyUI 底模（checkpoint），请到 设置 → 本地模型 填写")
        wf = _checkpoint_workflow(c["checkpoint"], prompt, negative, width, height,
                                  int(steps or c.get("steps") or 30), float(cfg or c.get("cfg") or 7.0),
                                  int(seed if seed is not None else time.time()) % (2**31))
    else:
        cc = dict(c)
        if lora is not None:
            cc["lora"] = lora
        wf = _qwen_workflow(cc, prompt, negative, width, height,
                            int(steps or c.get("steps") or 30), float(cfg or cc.get("cfg") or 3.0),
                            int(seed if seed is not None else time.time()) % (2**31))
    return await _run(wf)


async def img2img(prompt: str, negative: str = "", image_bytes: bytes | None = None, filename: str = "ref.png",
                  width: int = 1024, height: int = 1024, steps: int | None = None, cfg: float | None = None,
                  seed: int | None = None, denoise: float = 0.65, lora: str | None = None, model: str | None = None):
    c = _cfg()
    if not image_bytes:
        raise RuntimeError("缺少参考图")
    image_name = await upload_image(image_bytes, filename)
    mode, cc = _pick_mode(c, model)
    if lora is not None:
        cc["lora"] = lora
    wf = _qwen_workflow(cc, prompt, negative, width, height,
                        int(steps or c.get("steps") or 30), float(cfg or c.get("cfg") or 3.0),
                        int(seed if seed is not None else time.time()) % (2**31),
                        image_name=image_name, denoise=denoise)
    try:
        return await _run(wf)
    finally:
        _remove_input(image_name)
