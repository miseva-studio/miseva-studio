"""云端视频生成（官方渠道）：火山方舟 Seedance 2.5/2.6、阿里云百炼 HappyWan、AutoDL ComfyUI API（云端工作流）。

- 火山方舟：POST {base}/contents/generations/tasks  →  GET {base}/contents/generations/tasks/{id}
- 阿里云百炼：POST {base}/api/v1/services/aigc/video-generation/video-synthesis（需 X-DashScope-Async: enable）
              →  GET {base}/api/v1/tasks/{task_id}
- AutoDL ComfyUI API：POST {base}/comfyui_workflow/{workflow_id}  →  GET {base}/comfyui_workflow/result/{task_id}
  （base 默认 https://autodl.art/api/v1/comfyui；模型名即工作流 ID；结果 URL 24 小时内有效）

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
    if (provider or {}).get("kind") == "comfyapi" or "comfyui_workflow" in base or "autodl.art/api/v1/comfyui" in base or base.rstrip("/").endswith("/comfyui"):
        return "comfyapi"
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
    if style == "comfyapi":
        if not base:
            base = "https://autodl.art/api/v1/comfyui"
        if base.endswith("/comfyui_workflow"):
            base = base[: -len("/comfyui_workflow")]
        elif base.endswith("/api/v1"):
            base = base + "/comfyui"
        return base.rstrip("/")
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


def _comfyapi_headers(token):
    return {"Authorization": token or "", "Content-Type": "application/json"}


async def _comfyapi_request(client, method, url, token, json_body=None):
    """ComfyUI API 鉴权兼容：先按文档裸 Token，401/403 时再试 Bearer Token。"""
    tok = (token or "").strip()
    r = None
    for auth in (tok, "Bearer " + tok):
        r = await client.request(method, url, headers=_comfyapi_headers(auth), json=json_body)
        if r.status_code not in (401, 403):
            return r
    return r


def _extract_result_urls(results):
    """从 ComfyUI API 的 results 字段中尽量兼容地提取 http(s) 结果地址。"""
    urls = []

    def walk(x):
        if isinstance(x, str):
            s = x.strip()
            if s.startswith("http://") or s.startswith("https://"):
                urls.append(s)
        elif isinstance(x, dict):
            for k in ("url", "video_url", "image_url", "audio_url", "file_url", "output_url", "path"):
                v = x.get(k)
                if isinstance(v, str) and v.startswith(("http://", "https://")):
                    urls.append(v)
            for v in x.values():
                if not isinstance(v, str):
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(results)
    seen, out = set(), []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


_IMG_EXT = ("png", "jpg", "jpeg", "webp", "bmp", "gif")
_AUD_EXT = ("mp3", "wav", "flac", "ogg", "m4a")


def _guess_media_ext(url, ct=""):
    u = (url or "").split("?")[0].split("#")[0].lower()
    m = re.search(r"\.(mp4|webm|mov|mkv|gif|png|jpe?g|webp|bmp|mp3|wav|flac|ogg|m4a)$", u)
    if m:
        e = m.group(1)
        return "jpg" if e == "jpeg" else e
    c = (ct or "").lower().split(";")[0].strip()
    if c.startswith("video/"):
        return "webm" if "webm" in c else "mp4"
    if c.startswith("image/"):
        return {"image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp"}.get(c, "png")
    if c.startswith("audio/"):
        return "wav" if "wav" in c else "mp3"
    return "mp4"


def _kind_for_ext(ext):
    e = (ext or "").lower()
    if e in _IMG_EXT:
        return "image"
    if e in _AUD_EXT:
        return "audio"
    return "video"


def build_comfyapi_payload(prompt, items, opts):
    """ComfyUI API 入参按工作流而异：固定带 prompt + 常用字段，params 字典可整体透传覆盖。"""
    body = {}
    if prompt:
        body["prompt"] = prompt
    for k in ("duration", "resolution", "ratio", "aspect", "seed", "fps", "steps", "width", "height"):
        v = opts.get(k)
        if v not in (None, ""):
            body[k] = v
    pr = opts.get("params")
    if isinstance(pr, dict):
        for k, v in pr.items():
            if isinstance(k, str) and k:
                body[k] = v
    return body


async def _comfyapi_submit(provider, model, body):
    base = _norm_base(provider, "comfyapi")
    wid = str(model or "").strip().strip("/")
    if not wid:
        raise RuntimeError("未填写 ComfyUI API 工作流 ID（模型栏填 workflow_id）")
    url = base + "/comfyui_workflow/" + wid
    async with httpx.AsyncClient(timeout=60) as client:
        r = await _comfyapi_request(client, "POST", url, provider.get("api_key") or "", body)
    if r.status_code >= 400:
        raise RuntimeError("提交 ComfyUI API 任务失败 HTTP %d: %s" % (r.status_code, r.text[:300]))
    try:
        j = r.json()
    except Exception:
        raise RuntimeError("ComfyUI API 返回非 JSON：" + r.text[:200])
    if str(j.get("code") or "").lower() != "success":
        raise RuntimeError("ComfyUI API 提交失败：" + str(j.get("msg") or j.get("code") or "")[:200])
    tid = (j.get("data") or {}).get("task_id")
    if not tid:
        raise RuntimeError("ComfyUI API 未返回 task_id")
    return tid


async def _comfyapi_query(provider, vtask):
    base = _norm_base(provider, "comfyapi")
    url = base + "/comfyui_workflow/result/" + str(vtask)
    async with httpx.AsyncClient(timeout=40) as client:
        r = await _comfyapi_request(client, "GET", url, provider.get("api_key") or "")
    if r.status_code >= 400:
        raise RuntimeError("查询 ComfyUI API 任务失败 HTTP %d: %s" % (r.status_code, r.text[:300]))
    try:
        j = r.json()
    except Exception:
        raise RuntimeError("ComfyUI API 返回非 JSON：" + r.text[:200])
    if str(j.get("code") or "").lower() != "success":
        raise RuntimeError("查询 ComfyUI API 任务失败：" + str(j.get("msg") or j.get("code") or "")[:200])
    d = j.get("data") or {}
    return str(d.get("status") or "").upper(), d.get("results"), str(d.get("message") or d.get("error") or "")


async def test_provider(provider):
    """轻量化鉴权检测：对已知协议的官方渠道调用一个不存在任务 ID 的只读接口。
    密钥无效返回 401/403；密钥有效会返回业务错误（400/404 等），据此判断。"""
    style = detect_style(provider, (provider.get("models") or [""])[0])
    base = (provider.get("base_url") or "").strip()
    if style == "comfyapi":
        url = _norm_base(provider, "comfyapi") + "/comfyui_workflow/result/00000000-0000-0000-0000-000000000000"
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                r = await _comfyapi_request(client, "GET", url, provider.get("api_key") or "")
            ok = r.status_code not in (401, 403)
            detail = ("密钥可用" if ok else "密钥无效或未授权") + "（HTTP %d）" % r.status_code
            return ok, r.status_code, detail
        except Exception as e:
            return False, 0, str(e)[:180]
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


async def _run_comfyapi_task(tid, project_id, provider, model, prompt, items, opts):
    """AutoDL ComfyUI API（云端托管工作流）：提交 → 轮询 → 下载结果存素材。"""
    try:
        body = build_comfyapi_payload(prompt, items, opts)
        if not body:
            raise RuntimeError("请输入提示词或提供工作流入参（prompt / duration / resolution 等）")
        vtask = await _comfyapi_submit(provider, model, body)
        LOG.info("comfyui api task submitted", extra={"task_id": tid, "vendor_task": vtask, "video_channel": "comfyapi", "model": model})
        deadline = time.time() + 2400
        results = None
        prog = 15
        while time.time() < deadline:
            await asyncio.sleep(5)
            st, results, verr = await _comfyapi_query(provider, vtask)
            if st in ("SUCCESS", "SUCCEEDED", "DONE", "COMPLETED"):
                break
            if st in ("FAILED", "FAIL", "ERROR", "CANCELLED", "CANCELED"):
                raise RuntimeError(verr or ("ComfyUI API 任务失败（%s）" % st))
            prog = min(90, prog + 3)
            update_task(tid, progress=prog)
        else:
            raise RuntimeError("ComfyUI API 任务超时（40 分钟）")
        urls = _extract_result_urls(results)
        if not urls:
            raise RuntimeError("任务成功但未返回结果地址")
        assets = []
        first_rel = ""
        for u in urls[:6]:
            async with httpx.AsyncClient(timeout=180, follow_redirects=True) as client:
                r = await client.get(u)
            if r.status_code >= 400:
                continue
            data = r.content
            ext = _guess_media_ext(u, r.headers.get("content-type") or "")
            kind = _kind_for_ext(ext)
            rel = os.path.join(project_id or "common", "%s_%d.%s" % (tid, len(assets), ext))
            full = os.path.join(cfg.ASSET_DIR, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as f:
                f.write(data)
            name = ((prompt or model or "comfyapi")[:20].strip() or "comfyapi") + "." + ext
            aid = add_asset(project_id, kind, name, rel, prompt or "", {
                "task_id": tid, "provider_id": provider.get("id"), "model": model, "channel": "comfyapi",
                "upstream_task_id": vtask, "source_url": u[:400],
            })
            assets.append({"id": aid, "kind": kind, "url": "/media/" + rel})
            if not first_rel:
                first_rel = rel
        if not assets:
            raise RuntimeError("下载 ComfyUI API 结果失败")
        first = assets[0]
        result = {"asset_id": first["id"], "path": first_rel, "url": first["url"], "provider": provider.get("id"),
                  "model": model, "channel": "comfyapi", "upstream_task_id": vtask, "assets": assets}
        # 视频结果按「后期默认补帧」设置做后处理（默认关闭）
        vid_assets = [a for a in assets if a.get("kind") == "video"]
        if vid_assets:
            try:
                from . import postproc
                pp = await postproc.interpolate_assets(tid, project_id, vid_assets, prompt)
                if pp.get("assets"):
                    result["assets"].extend(pp["assets"])
                    result["postproc"] = {"algo": pp.get("algo"), "x": pp.get("x")}
                if pp.get("error"):
                    result["postproc_error"] = pp["error"]
            except Exception as ex:
                result["postproc_error"] = str(ex)[:200]
        update_task(tid, status="done", progress=100, result=json.dumps(result, ensure_ascii=False))
    except Exception as e:
        LOG.warning("comfyui api generation failed: %s", str(e)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(e)[:500])


async def run_task(tid, project_id, provider, model, opts):
    try:
        style = detect_style(provider, model)
        if style == "unknown":
            raise RuntimeError("未能识别该视频接口协议（目前支持火山方舟 Seedance、阿里云百炼 HappyWan 与 AutoDL ComfyUI API）")
        base = (provider.get("base_url") or "").strip()
        if "{WorkspaceId}" in base:
            raise RuntimeError("请把接口地址里的 {WorkspaceId} 替换为百炼业务空间 ID")
        prompt = (opts.get("prompt") or "").strip()
        items = normalize_media(opts)
        if not prompt and not items:
            raise RuntimeError("请输入提示词或参考素材")
        update_task(tid, status="running", progress=10)
        if style == "comfyapi":
            await _run_comfyapi_task(tid, project_id, provider, model, prompt, items, opts)
            return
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
