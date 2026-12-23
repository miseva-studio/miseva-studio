"""云端视频生成（官方渠道）：火山方舟 Seedance 2.5/2.6、阿里云百炼 HappyWan。

- 火山方舟：POST {base}/contents/generations/tasks  →  GET {base}/contents/generations/tasks/{id}
- 阿里云百炼：POST {base}/api/v1/services/aigc/video-generation/video-synthesis（需 X-DashScope-Async: enable）
              →  GET {base}/api/v1/tasks/{task_id}

能力：文生视频、首帧/尾帧/首尾帧、参考图/参考视频/参考音频、视频编辑 / 延长、有声/无声、分辨率、比例、时长、水印。
"""
import asyncio
import base64
import json
import logging
import os
import re
import time

import httpx

from . import config as cfg, db
from .common import add_asset, update_task

LOG = logging.getLogger("aistudio")

ARK_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3"
ARK_MODELS = ["doubao-seedance-2-6-261215", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115"]
BAILIAN_MODELS = ["happywan-prime", "happywan", "happywan-prime-us"]
MEDIA_TYPES = ("first_frame", "last_frame", "reference_image", "reference_video", "reference_audio")


def detect_style(provider, model=""):
    base = ((provider or {}).get("base_url") or "").lower()
    m = (model or "").lower()
    if "volces.com" in base or m.startswith("doubao-seedance") or "seedance" in m:
        return "ark"
    if "maas.aliyuncs.com" in base or "dashscope" in base or m.startswith("happywan"):
        return "bailian"
    return "unknown"


def _norm_base(provider, style):
    base = ((provider or {}).get("base_url") or "").strip().rstrip("/")
    if style == "ark":
        if base.endswith("/contents/generations/tasks"):
            base = base[: -len("/contents/generations/tasks")]
        if not re.search(r"/api/v3$", base):
            base = base + "/api/v3"
        return base
    for suf in ("/api/v1/services/aigc/video-generation/video-synthesis", "/api/v1"):
        if base.endswith(suf):
            base = base[: -len(suf)]
    return base


def _norm_resolution(style, res):
    r = str(res or "").strip().lower()
    if not r:
        return ""
    if r in ("4k", "2160p"):
        r = "4k"
    elif r.endswith("p") and r[:-1].isdigit():
        r = r[:-1] + "p"
    else:
        r = r + "p" if r.isdigit() else r
    if style == "ark":
        return r
    return r.upper()


def _media_ref(url, kind="image"):
    """本地 /media/... 图片/音频转 data URL（两家官方都支持 Base64）；公网 URL / data: 原样返回；视频必须公网 URL。"""
    s = str(url or "").strip()
    if not s:
        return ""
    if s.startswith(("data:", "http://", "https://", "oss://", "asset://")):
        return s
    if s.startswith("/media/"):
        if kind == "video":
            raise RuntimeError("参考视频需公网 URL（本地素材没有公网地址，请改用公开可访问的链接）")
        p = os.path.join(cfg.ASSET_DIR, s[len("/media/"):])
        if not os.path.isfile(p):
            raise RuntimeError("素材文件不存在：" + s)
        ext = os.path.splitext(p)[1].lstrip(".").lower()
        if kind == "image":
            mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
                    "gif": "image/gif", "bmp": "image/bmp", "tif": "image/tiff", "tiff": "image/tiff",
                    "heic": "image/heic", "heif": "image/heif"}.get(ext, "image/png")
        else:
            mime = {"mp3": "audio/mpeg", "wav": "audio/wav"}.get(ext, "audio/mpeg")
        with open(p, "rb") as f:
            b64 = base64.b64encode(f.read()).decode("ascii")
        return "data:%s;base64,%s" % (mime, b64)
    return s


def normalize_media(opts):
    """把各种入参统一成 [{'type':..., 'url':...}]，保持顺序并去重。"""
    items = []

    def add(t, url):
        if url and t in MEDIA_TYPES:
            items.append({"type": t, "url": str(url).strip()})

    def add_many(t, arr):
        if isinstance(arr, str):
            arr = [arr]
        for u in (arr or []):
            add(t, u)

    if opts.get("first_frame"):
        add("first_frame", opts.get("first_frame"))
    if opts.get("last_frame"):
        add("last_frame", opts.get("last_frame"))
    imgs = opts.get("images") or []
    if isinstance(imgs, str):
        imgs = [imgs]
    for it in imgs:
        if isinstance(it, dict):
            role = it.get("role") or "reference_image"
            add(role if role in ("first_frame", "last_frame", "reference_image") else "reference_image", it.get("url"))
        else:
            add("reference_image", it)
    add_many("reference_image", opts.get("reference_images"))
    add_many("reference_video", opts.get("reference_videos"))
    add_many("reference_audio", opts.get("reference_audios"))
    for it in (opts.get("media") or []):
        if isinstance(it, dict):
            add(it.get("type"), it.get("url"))
    seen, out = set(), []
    for it in items:
        k = (it["type"], it["url"])
        if k not in seen:
            seen.add(k)
            out.append(it)
    return out


def build_ark_payload(model, prompt, items, opts):
    content = []
    if prompt:
        content.append({"type": "text", "text": prompt})
    for it in items:
        t = it["type"]
        if t == "reference_video":
            url = _media_ref(it["url"], "video")
            content.append({"type": "video_url", "role": "reference_video", "video_url": {"url": url}})
        elif t == "reference_audio":
            url = _media_ref(it["url"], "audio")
            content.append({"type": "audio_url", "role": "reference_audio", "audio_url": {"url": url}})
        else:
            url = _media_ref(it["url"], "image")
            role = t if t in ("first_frame", "last_frame") else "reference_image"
            content.append({"type": "image_url", "role": role, "image_url": {"url": url}})
    if not content:
        raise RuntimeError("请输入提示词或提供参考素材")
    body = {"model": model, "content": content}
    res = _norm_resolution("ark", opts.get("resolution"))
    if res:
        body["resolution"] = res
    if opts.get("ratio"):
        body["ratio"] = opts.get("ratio")
    if opts.get("duration") not in (None, ""):
        body["duration"] = int(opts["duration"])
    if "audio" in opts and opts.get("audio") is not None:
        body["generate_audio"] = bool(opts.get("audio"))
    elif opts.get("generate_audio") is not None:
        body["generate_audio"] = bool(opts.get("generate_audio"))
    body["watermark"] = bool(opts.get("watermark", False))
    tt = opts.get("task_type") or "auto"
    if tt in ("reference", "edit", "extend"):
        body["omni_reference_task_type"] = tt
    return body


def build_bailian_payload(model, prompt, items, opts):
    media = []
    for it in items:
        t = it["type"]
        kind = "video" if t == "reference_video" else ("audio" if t == "reference_audio" else "image")
        media.append({"type": t, "url": _media_ref(it["url"], kind)})
    inp = {}
    if prompt:
        inp["prompt"] = prompt
    if media:
        inp["media"] = media
    if not inp:
        raise RuntimeError("请输入提示词或提供参考素材")
    tt = opts.get("task_type") or "auto"
    params = {
        "reference_task_type": tt if tt in ("auto", "reference", "edit", "extend") else "auto",
        "resolution": _norm_resolution("bailian", opts.get("resolution") or "1080P"),
        "audio": bool(opts.get("audio", True)),
        "watermark": bool(opts.get("watermark", False)),
    }
    if opts.get("ratio"):
        params["ratio"] = opts.get("ratio")
    if opts.get("duration") not in (None, ""):
        params["duration"] = int(opts["duration"])
    if opts.get("output_format") in ("mp4", "mov"):
        params["output_format"] = opts["output_format"]
    if opts.get("return_last_frame"):
        params["return_last_frame"] = True
    return {"model": model, "input": inp, "parameters": params}


async def _create_task(style, provider, body):
    base = _norm_base(provider, style)
    headers = {"Authorization": "Bearer " + (provider.get("api_key") or ""), "Content-Type": "application/json"}
    if style == "ark":
        url = base + "/contents/generations/tasks"
    else:
        url = base + "/api/v1/services/aigc/video-generation/video-synthesis"
        headers["X-DashScope-Async"] = "enable"
    async with httpx.AsyncClient(timeout=60) as client:
        r = await client.post(url, headers=headers, json=body)
        if r.status_code >= 400:
            raise RuntimeError("创建视频任务失败 HTTP %d: %s" % (r.status_code, r.text[:300]))
        data = r.json()
    if style == "ark":
        tid = data.get("id") or data.get("task_id") or (data.get("output") or {}).get("task_id")
    else:
        tid = (data.get("output") or {}).get("task_id")
    if not tid:
        raise RuntimeError("上游未返回任务 ID：" + json.dumps(data, ensure_ascii=False)[:200])
    return tid


async def _query_task(style, provider, vid):
    base = _norm_base(provider, style)
    headers = {"Authorization": "Bearer " + (provider.get("api_key") or "")}
    url = (base + "/contents/generations/tasks/" + vid) if style == "ark" else (base + "/api/v1/tasks/" + vid)
    async with httpx.AsyncClient(timeout=40) as client:
        r = await client.get(url, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError("查询视频任务失败 HTTP %d: %s" % (r.status_code, r.text[:300]))
        data = r.json()
    if style == "ark":
        status = str(data.get("status") or "").lower()
        vurl = (data.get("content") or {}).get("video_url") or ""
        err = ((data.get("error") or {}).get("message") or "")
        return status, vurl, err
    out = data.get("output") or {}
    return str(out.get("task_status") or "").upper(), out.get("video_url") or "", (out.get("message") or data.get("message") or "")


async def test_provider(provider):
    """轻量化鉴权检测：对已知协议的官方渠道调用一个不存在任务 ID 的只读接口。
    密钥无效返回 401/403；密钥有效会返回业务错误（400/404 等），据此判断。"""
    style = detect_style(provider, (provider.get("models") or [""])[0])
    base = (provider.get("base_url") or "").strip()
    if "{WorkspaceId}" in base:
        return False, 0, "请把 {WorkspaceId} 替换为阿里云百炼业务空间 ID"
    if not base.startswith(("http://", "https://")):
        return False, 0, "请填写以 http(s):// 开头的接口地址"
    headers = {"Authorization": "Bearer " + (provider.get("api_key") or "")}
    if style == "ark":
        url = _norm_base(provider, "ark") + "/contents/generations/tasks/0"
    elif style == "bailian":
        url = _norm_base(provider, "bailian") + "/api/v1/tasks/0"
    else:
        url = base.rstrip("/") + "/models"
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.get(url, headers=headers)
        ok = r.status_code not in (401, 403)
        detail = ("密钥可用" if ok else "密钥无效或未授权") + "（HTTP %d）" % r.status_code
        return ok, r.status_code, detail
    except Exception as e:
        return False, 0, str(e)[:180]


async def run_task(tid, project_id, provider, model, opts):
    try:
        style = detect_style(provider, model)
        if style == "unknown":
            raise RuntimeError("未能识别该视频接口协议（目前支持火山方舟 Seedance 与阿里云百炼 HappyWan）")
        base = (provider.get("base_url") or "").strip()
        if "{WorkspaceId}" in base:
            raise RuntimeError("请把接口地址里的 {WorkspaceId} 替换为百炼业务空间 ID")
        prompt = (opts.get("prompt") or "").strip()
        items = normalize_media(opts)
        if not prompt and not items:
            raise RuntimeError("请输入提示词或参考素材")
        update_task(tid, status="running", progress=10)
        if style == "ark":
            body = build_ark_payload(model, prompt, items, opts)
        else:
            body = build_bailian_payload(model, prompt, items, opts)
        vid = await _create_task(style, provider, body)
        LOG.info("video task submitted", extra={"task_id": tid, "vendor_task": vid, "video_channel": style, "model": model})
        deadline = time.time() + 2400
        vurl = ""
        prog = 15
        while time.time() < deadline:
            await asyncio.sleep(6)
            status, vurl, verr = await _query_task(style, provider, vid)
            st = status.lower()
            if st in ("succeeded", "success"):
                if not vurl:
                    raise RuntimeError("任务成功但未返回视频地址")
                break
            if st in ("failed", "error", "cancelled", "canceled"):
                raise RuntimeError(verr or ("视频生成失败（%s）" % status))
            prog = min(90, prog + 3)
            update_task(tid, progress=prog)
        else:
            raise RuntimeError("视频生成超时（40 分钟）")
        async with httpx.AsyncClient(timeout=180, follow_redirects=True) as client:
            r = await client.get(vurl)
            if r.status_code >= 400:
                raise RuntimeError("下载生成视频失败 HTTP %d" % r.status_code)
            data = r.content
        rel = os.path.join(project_id or "common", tid + ".mp4")
        full = os.path.join(cfg.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(data)
        name = (prompt[:24] or model or "video") + ".mp4"
        aid = add_asset(project_id, "video", name, rel, prompt, {
            "task_id": tid, "provider_id": provider.get("id"), "model": model, "channel": style,
            "resolution": opts.get("resolution"), "ratio": opts.get("ratio"), "duration": opts.get("duration"),
            "audio": bool(opts.get("audio", True)), "task_type": opts.get("task_type") or "auto",
        })
        result = {"asset_id": aid, "path": rel, "url": "/media/" + rel, "provider": provider.get("id"),
                  "model": model, "channel": style, "assets": [{"id": aid, "kind": "video", "url": "/media/" + rel}]}
        # 按「后期默认补帧」设置做后处理（默认关闭）
        try:
            from . import postproc
            pp = await postproc.interpolate_assets(tid, project_id, result["assets"], prompt)
            if pp.get("assets"):
                result["assets"].extend(pp["assets"])
                result["postproc"] = {"algo": pp.get("algo"), "x": pp.get("x")}
            if pp.get("error"):
                result["postproc_error"] = pp["error"]
        except Exception as ex:
            result["postproc_error"] = str(ex)[:200]
        update_task(tid, status="done", progress=100, result=json.dumps(result, ensure_ascii=False))
    except Exception as e:
        LOG.warning("video generation failed: %s", str(e)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(e)[:500])
