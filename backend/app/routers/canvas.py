"""画布：服务端持久化（/api/canvases）+ 画布图像工具（/api/canvas/op）。

画布工具（全部真实走本机 ComfyUI / 工作流）：
- upscale 超清放大   → 工作流 cinecore-upscale4x（4x-UltraSharp）
- cutout  抠图去背景 → ComfyUI 节点 LoadBackgroundRemovalModel(birefnet) → RemoveBackground → JoinImageWithAlpha → SaveImage（透明 PNG）
- outpaint 扩图/改画幅 → 工作流 cinecore-moss-edit-single（MOSS-Image 单图编辑，aspect 可选 16:9 / 21:9 / 3:2 等）
- angles  三视图/多角度 → 工作流 cinecore-qwen-turbo-edit（Qwen-Image 2.1 Turbo 图生图，参考图 + 指令）
- edit    通用单图/多图编辑 → 可选工作流（默认 cinecore-qwen-turbo-edit）
"""
import asyncio
import copy
import json
import logging
import os
import re
import subprocess
import time
from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import config as cfg, db, llm, workflows
from ..common import add_asset, create_task, update_task

LOG = logging.getLogger("aistudio")
router = APIRouter()

CANVAS_OPS = ("upscale", "cutout", "outpaint", "angles", "edit", "inpaint", "layers")
BG_REMOVAL_MODEL = os.environ.get("AISTUDIO_BG_MODEL", "birefnet.safetensors")
UPSCALE_MODEL = os.environ.get("AISTUDIO_UPSCALE_MODEL", "4x-UltraSharp.pth")
PROMPT_OUTPAINT = "把画面向外扩展、补全周围环境与背景，主体保持原样，构图自然延伸，画幅更宽，光影与质感一致。"
PROMPT_ANGLES = "根据参考图，生成同一角色/物体的三视图设定：正面、侧面、背面，全身，统一光照、比例与画风，纯色干净背景，无文字。"
PROMPT_EDIT = "按指令修改这张图片，保持主体与构图一致。"


# ---------------- 画布持久化 ----------------
def _canvas_row(r, light=False):
    d = db.jload(r.get("data"), {}) or {}
    item = {k: r.get(k) for k in ("id", "project_id", "title", "source_type", "source_id", "created_at", "updated_at")}
    nodes = d.get("nodes") or []
    edges = d.get("edges") or []
    item["nodes_count"] = len(nodes)
    if not light:
        item["nodes"] = nodes
        item["edges"] = edges
        item["view"] = d.get("view") or {}
    return item


@router.get("/api/canvases")
def list_canvases(project_id: Optional[str] = None, light: int = 0):
    if project_id:
        rows = db.query("SELECT * FROM canvases WHERE project_id=? ORDER BY updated_at DESC", (project_id,))
    else:
        rows = db.query("SELECT * FROM canvases ORDER BY updated_at DESC LIMIT 200")
    return [_canvas_row(r, light=bool(light)) for r in rows]


@router.post("/api/canvases")
async def upsert_canvas(req: Request):
    b = await req.json()
    cid = (b.get("id") or "").strip() or db.uid()
    now = db.now()
    old = db.one("SELECT * FROM canvases WHERE id=?", (cid,))
    title = b.get("title", old["title"] if old else "未命名画布") or "未命名画布"
    project_id = b.get("project_id", old["project_id"] if old else "") or ""
    source_type = b.get("source_type", old["source_type"] if old else "") or ""
    source_id = b.get("source_id", old["source_id"] if old else "") or ""
    if "nodes" in b or "edges" in b or "view" in b:
        old_data = db.jload(old["data"], {}) if old else {}
        data = {
            "nodes": b.get("nodes", old_data.get("nodes") or []),
            "edges": b.get("edges", old_data.get("edges") or []),
            "view": b.get("view", old_data.get("view") or {}),
        }
    else:
        data = db.jload(old["data"], {}) if old else {"nodes": [], "edges": [], "view": {}}
    if old:
        db.execute("UPDATE canvases SET project_id=?, title=?, source_type=?, source_id=?, data=?, updated_at=? WHERE id=?",
                   (project_id, title, source_type, source_id, json.dumps(data, ensure_ascii=False), now, cid))
    else:
        db.execute("INSERT INTO canvases(id,project_id,title,source_type,source_id,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                   (cid, project_id, title, source_type, source_id, json.dumps(data, ensure_ascii=False), now, now))
    return {"id": cid, "updated_at": now, "created": not old}


@router.get("/api/canvases/{cid}")
def get_canvas(cid: str):
    r = db.one("SELECT * FROM canvases WHERE id=?", (cid,))
    if not r:
        raise HTTPException(404, "画布不存在")
    return _canvas_row(r)


@router.put("/api/canvases/{cid}")
async def update_canvas(cid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM canvases WHERE id=?", (cid,))
    if not old:
        # 兼容：服务端还没有该画布时直接创建
        return _create_with(cid, b)
    data = db.jload(old["data"], {}) or {}
    if "nodes" in b:
        data["nodes"] = b.get("nodes") or []
    if "edges" in b:
        data["edges"] = b.get("edges") or []
    if "view" in b:
        data["view"] = b.get("view") or {}
    title = b.get("title", old["title"]) or old["title"]
    now = db.now()
    db.execute("UPDATE canvases SET title=?, data=?, updated_at=? WHERE id=?",
               (title, json.dumps(data, ensure_ascii=False), now, cid))
    return {"ok": True, "id": cid, "updated_at": now}


def _create_with(cid, b):
    now = db.now()
    data = {"nodes": b.get("nodes") or [], "edges": b.get("edges") or [], "view": b.get("view") or {}}
    db.execute("INSERT INTO canvases(id,project_id,title,source_type,source_id,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               (cid, b.get("project_id") or "", b.get("title") or "未命名画布", b.get("source_type") or "",
                b.get("source_id") or "", json.dumps(data, ensure_ascii=False), now, now))
    return {"ok": True, "id": cid, "updated_at": now}


@router.delete("/api/canvases/{cid}")
def delete_canvas(cid: str):
    db.execute("DELETE FROM canvases WHERE id=?", (cid,))
    return {"ok": True}


@router.post("/api/canvases/sync")
async def sync_canvases(req: Request):
    """把前端本地缓存（localStorage）的画布迁移/同步到服务端：仅补充服务端不存在的画布。"""
    b = await req.json()
    items = b.get("canvases") if isinstance(b, dict) else b
    items = items if isinstance(items, list) else []
    added = 0
    now = db.now()
    for it in items[:300]:
        if not isinstance(it, dict):
            continue
        cid = str(it.get("id") or "").strip()
        if not cid:
            continue
        if db.one("SELECT id FROM canvases WHERE id=?", (cid,)):
            continue
        data = {"nodes": it.get("nodes") or [], "edges": it.get("edges") or [], "view": it.get("view") or {}}
        at = int(it.get("at") or it.get("updated_at") or now * 1000)
        ts = int(at / 1000) if at > 10 ** 11 else at
        db.execute("INSERT INTO canvases(id,project_id,title,source_type,source_id,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                   (cid, it.get("project_id") or "", it.get("title") or "未命名画布", it.get("source_type") or it.get("sourceType") or "",
                    it.get("source_id") or it.get("sourceId") or "", json.dumps(data, ensure_ascii=False), ts or now, ts or now))
        added += 1
    return {"ok": True, "added": added}


# ---------------- 画布节点：AI 生成提示词 ----------------
_PROMPT_SYS_VIDEO = (
    "你是短剧分镜的视频提示词师。根据给定信息写一段可直接用于视频生成模型的中文提示词（120~260 字），"
    "按顺序写清：画面主体与动作、场景环境与道具、光线与氛围、镜头景别与运镜（推/拉/摇/移/跟/环绕等）、画面质感。"
    "要具体可拍；不要解释、不要标题、不要 Markdown、不要引号，只输出提示词正文。"
)
_PROMPT_SYS_IMAGE = (
    "你是短剧分镜的画面提示词师。根据给定信息写一段可直接用于图片生成模型的中文提示词（80~200 字），"
    "写清：主体外貌与动作、场景环境、构图与景别、光线与色彩氛围、画面质感。"
    "要具体可画；不要解释、不要标题、不要 Markdown、不要引号，只输出提示词正文。"
)


@router.post("/api/canvas/prompt")
async def canvas_prompt(req: Request):
    """画布节点：AI 生成视频 / 图片提示词（视频节点没有提示词时的「✦ 生成提示词」按钮）。"""
    b = await req.json()
    kind = str(b.get("kind") or "video").lower()
    brief = str(b.get("brief") or "").strip()[:4000]
    context = str(b.get("context") or "").strip()[:6000]
    subject = str(b.get("subject") or "").strip()[:200]
    if not (brief or context or subject):
        raise HTTPException(400, "缺少描述：先给节点写一句描述，或连接一段文本 / 剧本节点")
    provider, model = llm.resolve_llm()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置写作模型")
    info = []
    if subject:
        info.append("主体 / 镜头：" + subject)
    if brief:
        info.append("节点现有描述 / 提示词：\n" + brief)
    if context:
        info.append("连线参考文本：\n" + context)
    sys = _PROMPT_SYS_VIDEO if kind == "video" else _PROMPT_SYS_IMAGE
    try:
        out = await llm.chat_once(provider, model, [
            {"role": "system", "content": sys}, {"role": "user", "content": "\n\n".join(info)},
        ], temperature=0.6, max_tokens=900)
    except Exception as e:
        raise HTTPException(502, "生成提示词失败：" + str(e)[:200])
    text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (out or "").strip()).strip()
    text = text.strip('"“”').strip()
    if text.startswith("提示词：") or text.startswith("提示词:"):
        text = text.split("：", 1)[-1].split(":", 1)[-1].strip()
    if not text:
        raise HTTPException(502, "模型没有返回可用提示词")
    return {"prompt": text[:1200], "model": model}


# ---------------- 画布工具 ----------------
def _slim(o):
    if isinstance(o, str) and o.startswith("data:"):
        return "[data-url]"
    if isinstance(o, dict):
        return {k: _slim(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_slim(v) for v in o]
    return o


def _op_image(b):
    if b.get("image"):
        return b.get("image")
    imgs = b.get("images") or []
    if isinstance(imgs, str):
        imgs = [imgs]
    for x in imgs:
        if isinstance(x, dict) and x.get("url"):
            return x["url"]
        if isinstance(x, str) and x:
            return x
    return ""


@router.post("/api/canvas/op")
async def canvas_op(req: Request):
    b = await req.json()
    op = str(b.get("op") or "")
    if op not in CANVAS_OPS:
        raise HTTPException(400, "不支持的画布工具：%s" % op)
    pid = b.get("project_id") or None
    image = _op_image(b)
    if op in ("upscale", "cutout", "outpaint", "angles", "layers") and not image:
        raise HTTPException(400, "请提供要处理的图片")
    if op == "inpaint" and (not image or not b.get("mask")):
        raise HTTPException(400, "请提供图片与蒙版")
    meta = _slim({"op": op, "prompt": b.get("prompt") or "", "aspect": b.get("aspect") or "", "image": image})
    tid = create_task(pid, "canvas", meta)
    if op == "inpaint":
        asyncio.create_task(_run_inpaint(tid, pid, image, b.get("mask"), b.get("prompt") or ""))
    elif op == "layers":
        asyncio.create_task(_run_layers(tid, pid, image))
    elif op == "cutout":
        asyncio.create_task(_run_cutout(tid, pid, image))
    elif op == "upscale":
        asyncio.create_task(_run_upscale(tid, pid, image))
    elif op == "outpaint":
        asyncio.create_task(_run_outpaint(tid, pid, image, b.get("prompt") or "", b.get("aspect") or "16:9"))
    elif op == "angles":
        params = {"images": [image], "prompt": (b.get("prompt") or "").strip() or PROMPT_ANGLES}
        asyncio.create_task(workflows.run_workflow(tid, "cinecore-qwen-turbo-edit", pid, params))
    else:  # edit
        wid = b.get("wid") or "cinecore-qwen-turbo-edit"
        allowed = ("cinecore-qwen-turbo-edit", "cinecore-moss-edit-single", "cinecore-h3-image-edit", "cinecore-moss-edit-multi", "cinecore-i04")
        if wid not in allowed:
            wid = "cinecore-qwen-turbo-edit"
        imgs = b.get("images") or ([image] if image else [])
        params = {"images": imgs, "prompt": (b.get("prompt") or "").strip() or PROMPT_EDIT}
        if b.get("aspect"):
            params["aspect"] = b.get("aspect")
        asyncio.create_task(workflows.run_workflow(tid, wid, pid, params))
    return {"task_id": tid}


async def _wf_run_bytes(wid, project_id, params):
    """直接跑一个工作流并返回首张输出图片字节（供局部重绘等需要后处理的场景复用）。"""
    e, g = workflows.load_entry(wid)
    if not e or not g:
        raise RuntimeError("工作流不存在：" + wid)
    g = copy.deepcopy(g)
    uploaded = []
    for data, fname, _ext in workflows._decode_images(project_id, params.get("images")):
        uploaded.append(await workflows._upload_image(data, fname))
    g = workflows._apply(g, e, params, uploaded)
    base = ((db.get_setting("comfyui", {}) or {}).get("url") or cfg.COMFY_URL).rstrip("/")
    async with httpx.AsyncClient(timeout=60) as client:
        r = await client.post(base + "/prompt", json={"prompt": g, "client_id": "aistudio-canvas"})
        if r.status_code >= 400:
            raise RuntimeError("ComfyUI 拒绝任务: " + r.text[:300])
        pid = r.json().get("prompt_id")
    deadline = time.time() + 900
    while time.time() < deadline:
        await asyncio.sleep(2)
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.get(base + "/history/" + str(pid))
            h = r.json() if r.status_code == 200 else {}
        if pid not in h:
            continue
        entry = h[pid]
        if entry.get("status", {}).get("status_str") == "error":
            raise RuntimeError("ComfyUI 执行失败（看 logs/comfy.log）")
        outs = workflows._classify_outputs(entry.get("outputs") or {})
        if not outs:
            raise RuntimeError("工作流完成但没有输出文件")
        _k, fn, sub, typ = outs[0]
        async with httpx.AsyncClient(timeout=120) as client:
            rr = await client.get(base + "/view", params={"filename": fn, "subfolder": sub, "type": typ})
            if rr.status_code != 200:
                raise RuntimeError("下载生成结果失败")
            return rr.content, fn
    raise RuntimeError("ComfyUI 处理超时")


async def _run_inpaint(tid, project_id, image, mask, prompt):
    """局部重绘：Qwen-Image 2.1 Turbo 按提示词重绘整张图，再用用户蒙版羽化后与原图精细合成，蒙版外像素完全保留。"""
    import base64
    import io
    try:
        from PIL import Image, ImageFilter
    except Exception:
        update_task(tid, status="failed", error="缺少 Pillow，无法局部重绘")
        return
    try:
        update_task(tid, status="running", progress=10)
        imgs = workflows._decode_images(project_id, [image])
        masks = workflows._decode_images(project_id, [mask])
        if not imgs:
            raise RuntimeError("图片数据无效或文件不存在")
        if not masks:
            raise RuntimeError("蒙版数据无效")
        orig = Image.open(io.BytesIO(imgs[0][0])).convert("RGB")
        m = Image.open(io.BytesIO(masks[0][0])).convert("L").resize(orig.size)
        if m.getextrema()[1] == 0:
            raise RuntimeError("请先在图片上涂抹要重绘的区域")
        buf = io.BytesIO()
        orig.save(buf, format="PNG")
        durl = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        text = (prompt or "").strip() or "自然地重绘这一区域"
        text += "\n（只修改被标记的区域，其他区域保持不变；新内容与原图的光影、透视、比例、画风自然融合）"
        update_task(tid, progress=25)
        out_bytes, _fn = await _wf_run_bytes("cinecore-qwen-turbo-edit", project_id, {"images": [durl], "prompt": text})
        update_task(tid, progress=85)
        edit = Image.open(io.BytesIO(out_bytes)).convert("RGB").resize(orig.size)
        # 蒙版略微膨胀 + 羽化，过渡自然
        m2 = m.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(5))
        comp = Image.composite(edit, orig, m2)
        rel = os.path.join(project_id or "common", f"{tid}_inpaint.png")
        full = os.path.join(cfg.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        comp.save(full, format="PNG")
        aid = add_asset(project_id, "image", "局部重绘.png", rel, prompt or "", {"task_id": tid, "op": "inpaint"})
        update_task(tid, status="done", progress=100, result=json.dumps(
            {"asset_id": aid, "path": rel, "assets": [{"id": aid, "kind": "image", "url": "/media/" + rel}]}, ensure_ascii=False))
    except Exception as ex:
        LOG.warning("canvas inpaint failed: %s", str(ex)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(ex)[:500])


async def _run_outpaint(tid, project_id, image, prompt, aspect):
    """扩图：按目标画幅把原图居中放到更大的空白画布（PIL），再用 Qwen-Image 2.1 Turbo 图生图把四周空白自然补全（输出尺寸跟随输入）。"""
    import base64
    import io
    try:
        from PIL import Image
    except Exception:
        update_task(tid, status="failed", error="缺少 Pillow，无法生成扩图画布")
        return
    try:
        update_task(tid, status="running", progress=10)
        imgs = workflows._decode_images(project_id, [image])
        if not imgs:
            raise RuntimeError("图片数据无效或文件不存在")
        data, _fname, _ext = imgs[0]
        im = Image.open(io.BytesIO(data)).convert("RGB")
        w, h = im.size
        try:
            a, b2 = str(aspect or "16:9").split(":")
            ta = float(a) / float(b2 or 1)
        except Exception:
            ta = 16 / 9
        if w / h < ta:
            nw, nh = int(round(h * ta)), h
        else:
            nw, nh = w, int(round(w / ta))
        nw, nh = max(nw, w), max(nh, h)
        # 限制最大边 2048，避免超大构图
        if max(nw, nh) > 2048:
            k = 2048.0 / max(nw, nh)
            nw, nh = int(nw * k), int(nh * k)
        if (nw, nh) != (w, h):
            im = im.resize((min(w, nw), min(h, nh)))
            w, h = im.size
        canvas = Image.new("RGB", (nw, nh), (245, 245, 245))
        canvas.paste(im, ((nw - w) // 2, (nh - h) // 2))
        buf = io.BytesIO()
        canvas.save(buf, format="PNG")
        durl = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        base_prompt = (prompt or "").strip() or PROMPT_OUTPAINT
        text = base_prompt + "\n（画面四周的空白区域请自然补全为与原图协调的场景与环境，主体内容、人物与细节保持不变，边缘过渡自然无拼接痕迹。）"
        update_task(tid, progress=20)
        await workflows.run_workflow(tid, "cinecore-qwen-turbo-edit", project_id, {"images": [durl], "prompt": text})
    except Exception as ex:
        LOG.warning("canvas outpaint failed: %s", str(ex)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(ex)[:500])


async def _run_layers(tid, project_id, image):
    """图层分离：BiRefNet 生成前景透明图层（RGBA）+ 黑白蒙版，输出两个节点/素材。"""
    from .. import workflows
    try:
        update_task(tid, status="running", progress=10)
        imgs = workflows._decode_images(project_id, [image])
        if not imgs:
            raise RuntimeError("图片数据无效或文件不存在")
        uploaded = await workflows._upload_image(imgs[0][0], imgs[0][1])
        base = ((db.get_setting("comfyui", {}) or {}).get("url") or cfg.COMFY_URL).rstrip("/")
        graph = {
            "1": {"class_type": "LoadImage", "inputs": {"image": uploaded}},
            "2": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": BG_REMOVAL_MODEL}},
            "3": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["2", 0], "image": ["1", 0]}},
            "4": {"class_type": "JoinImageWithAlpha", "inputs": {"image": ["1", 0], "alpha": ["3", 0]}},
            "5": {"class_type": "MaskToImage", "inputs": {"mask": ["3", 0]}},
            "6": {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "canvas/layers_fg_" + str(tid)}},
            "7": {"class_type": "SaveImage", "inputs": {"images": ["5", 0], "filename_prefix": "canvas/layers_mask_" + str(tid)}},
        }
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.post(base + "/prompt", json={"prompt": graph, "client_id": "aistudio-canvas"})
            if r.status_code >= 400:
                raise RuntimeError("ComfyUI 拒绝任务: " + r.text[:300])
            pid = r.json().get("prompt_id")
        update_task(tid, progress=25)
        deadline = time.time() + 600
        entry = None
        while time.time() < deadline:
            await asyncio.sleep(2)
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.get(base + "/history/" + str(pid))
                h = r.json() if r.status_code == 200 else {}
            if pid in h:
                entry = h[pid]
                break
        if entry is None:
            raise RuntimeError("图层分离超时")
        if entry.get("status", {}).get("status_str") == "error":
            raise RuntimeError("ComfyUI 图层分离失败（看 logs/comfy.log）")
        outs = workflows._classify_outputs(entry.get("outputs") or {})
        if not outs:
            raise RuntimeError("图层分离没有输出文件")
        assets = []
        saved = {}
        async with httpx.AsyncClient(timeout=120) as client:
            for _kind, fn, sub, typ in outs:
                low = fn.lower()
                role = "mask" if "layers_mask" in low else "fg"
                if role in saved:
                    continue
                rr = await client.get(base + "/view", params={"filename": fn, "subfolder": sub, "type": typ})
                if rr.status_code != 200:
                    continue
                rel = os.path.join(project_id or "common", f"{tid}_{role}.png")
                full = os.path.join(cfg.ASSET_DIR, rel)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                with open(full, "wb") as f:
                    f.write(rr.content)
                saved[role] = True
                name = "前景图层(透明).png" if role == "fg" else "前景蒙版.png"
                aid = add_asset(project_id, "image", name, rel, "", {"task_id": tid, "op": "layers", "role": role})
                assets.append({"id": aid, "kind": "image", "url": "/media/" + rel, "name": name, "role": role})
        if not assets:
            raise RuntimeError("图层分离结果下载失败")
        # 前景在前，蒙版在后
        assets.sort(key=lambda a: 0 if a.get("role") == "fg" else 1)
        update_task(tid, status="done", progress=100, result=json.dumps(
            {"asset_id": assets[0]["id"], "path": assets[0]["url"][len("/media/"):], "assets": assets}, ensure_ascii=False))
    except Exception as ex:
        LOG.warning("canvas layers failed: %s", str(ex)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(ex)[:500])


async def _run_cutout(tid, project_id, image):
    """抠图去背景：ComfyUI LoadImage → BiRefNet 背景移除 → 加 Alpha → 保存透明 PNG。"""
    graph = lambda up: {
        "1": {"class_type": "LoadImage", "inputs": {"image": up}},
        "2": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": BG_REMOVAL_MODEL}},
        "3": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["2", 0], "image": ["1", 0]}},
        "4": {"class_type": "JoinImageWithAlpha", "inputs": {"image": ["1", 0], "alpha": ["3", 0]}},
        "5": {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "canvas/cutout_" + str(tid)}},
    }
    await _run_simple_graph(tid, project_id, image, graph, "抠图去背景.png", {"op": "cutout", "bg_model": BG_REMOVAL_MODEL})


async def _run_upscale(tid, project_id, image):
    """超清放大：ComfyUI LoadImage → UpscaleModelLoader(4x-UltraSharp) → ImageUpscaleWithModel → SaveImage。"""
    graph = lambda up: {
        "1": {"class_type": "LoadImage", "inputs": {"image": up}},
        "2": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": UPSCALE_MODEL}},
        "3": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["2", 0], "image": ["1", 0]}},
        "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "canvas/upscale_" + str(tid)}},
    }
    await _run_simple_graph(tid, project_id, image, graph, "超清放大.png", {"op": "upscale", "upscale_model": UPSCALE_MODEL})


async def _run_simple_graph(tid, project_id, image, graph_fn, asset_name, meta):
    """通用：上传图片 → 提交 ComfyUI 图 → 轮询 → 下载首个输出存为素材 → 更新任务。"""
    from .. import workflows
    try:
        update_task(tid, status="running", progress=10)
        imgs = workflows._decode_images(project_id, [image])
        if not imgs:
            raise RuntimeError("图片数据无效或文件不存在")
        data, fname, _ext = imgs[0]
        uploaded = await workflows._upload_image(data, fname)
        base = ((db.get_setting("comfyui", {}) or {}).get("url") or cfg.COMFY_URL).rstrip("/")
        graph = graph_fn(uploaded)
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.post(base + "/prompt", json={"prompt": graph, "client_id": "aistudio-canvas"})
            if r.status_code >= 400:
                raise RuntimeError("ComfyUI 拒绝任务: " + r.text[:300])
            pid = r.json().get("prompt_id")
        update_task(tid, progress=25)
        deadline = time.time() + 600
        entry = None
        while time.time() < deadline:
            await asyncio.sleep(2)
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.get(base + "/history/" + str(pid))
                h = r.json() if r.status_code == 200 else {}
            if pid in h:
                entry = h[pid]
                break
        if entry is None:
            raise RuntimeError("ComfyUI 处理超时")
        st = entry.get("status", {})
        if st.get("status_str") == "error":
            raise RuntimeError("ComfyUI 执行失败（看 logs/comfy.log）")
        outs = workflows._classify_outputs(entry.get("outputs") or {})
        if not outs:
            raise RuntimeError("处理完成但没有输出文件")
        _kind, fn, sub, typ = outs[0]
        async with httpx.AsyncClient(timeout=120) as client:
            rr = await client.get(base + "/view", params={"filename": fn, "subfolder": sub, "type": typ})
            if rr.status_code != 200:
                raise RuntimeError("下载处理结果失败")
            img_bytes = rr.content
        ext = os.path.splitext(fn)[1].lstrip(".") or "png"
        rel = os.path.join(project_id or "common", f"{tid}_{meta.get('op', 'op')}.{ext}")
        full = os.path.join(cfg.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(img_bytes)
        aid = add_asset(project_id, "image", asset_name, rel, "", {**meta, "task_id": tid})
        update_task(tid, status="done", progress=100, result=json.dumps(
            {"asset_id": aid, "path": rel, "assets": [{"id": aid, "kind": "image", "url": "/media/" + rel}]}, ensure_ascii=False))
    except Exception as ex:
        LOG.warning("canvas %s failed: %s", (meta or {}).get("op"), str(ex)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(ex)[:500])


# ---------------- 画布版本快照 ----------------
@router.post("/api/canvases/{cid}/snapshots")
async def create_snapshot(cid: str, req: Request):
    b = await req.json()
    data = {"nodes": b.get("nodes") or [], "edges": b.get("edges") or [], "view": b.get("view") or {}}
    sid = db.uid()
    now = db.now()
    title = (b.get("title") or "").strip() or time.strftime("%m-%d %H:%M") + " · %d 个节点" % len(data["nodes"])
    db.execute("INSERT INTO canvas_snapshots(id,canvas_id,title,data,created_at) VALUES(?,?,?,?,?)",
               (sid, cid, title, json.dumps(data, ensure_ascii=False), now))
    # 每个画布最多保留 20 个快照
    old = db.query("SELECT id FROM canvas_snapshots WHERE canvas_id=? ORDER BY created_at DESC", (cid,))
    for r in old[20:]:
        db.execute("DELETE FROM canvas_snapshots WHERE id=?", (r["id"],))
    return {"id": sid, "title": title, "created_at": now, "nodes_count": len(data["nodes"])}


@router.get("/api/canvases/{cid}/snapshots")
def list_snapshots(cid: str):
    rows = db.query("SELECT id,canvas_id,title,data,created_at FROM canvas_snapshots WHERE canvas_id=? ORDER BY created_at DESC", (cid,))
    out = []
    for r in rows:
        d = db.jload(r.get("data"), {}) or {}
        out.append({"id": r["id"], "canvas_id": r["canvas_id"], "title": r["title"], "created_at": r["created_at"],
                    "nodes_count": len(d.get("nodes") or [])})
    return out


@router.get("/api/canvas-snapshots/{sid}")
def get_snapshot(sid: str):
    r = db.one("SELECT * FROM canvas_snapshots WHERE id=?", (sid,))
    if not r:
        raise HTTPException(404, "快照不存在")
    d = db.jload(r.get("data"), {}) or {}
    return {"id": r["id"], "canvas_id": r["canvas_id"], "title": r["title"], "created_at": r["created_at"],
            "nodes": d.get("nodes") or [], "edges": d.get("edges") or []}


@router.delete("/api/canvas-snapshots/{sid}")
def delete_snapshot(sid: str):
    db.execute("DELETE FROM canvas_snapshots WHERE id=?", (sid,))
    return {"ok": True}


# ---------------- 视频节点拼接导出 ----------------
def _ffprobe_info(path):
    try:
        dur = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
                             capture_output=True, text=True, timeout=20).stdout.strip()
        audio = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path],
                               capture_output=True, text=True, timeout=20).stdout.strip()
        return float(dur or 0), bool(audio)
    except Exception:
        return 0.0, False


@router.post("/api/canvas/concat")
async def canvas_concat(req: Request):
    """把多个视频节点（按传入顺序）统一到 1280x720@24fps 后用 ffmpeg 拼接成一个 MP4 素材。"""
    b = await req.json()
    videos = b.get("videos") or []
    if isinstance(videos, str):
        videos = [videos]
    videos = [v for v in videos if isinstance(v, str) and v]
    if len(videos) < 1:
        raise HTTPException(400, "请至少提供 1 个视频")
    if len(videos) > 30:
        raise HTTPException(400, "一次最多拼接 30 个视频")
    pid = b.get("project_id") or None
    tid = create_task(pid, "canvas", {"op": "concat", "videos": videos})
    asyncio.create_task(_run_concat(tid, pid, videos, (b.get("name") or "拼接成片.mp4").strip() or "拼接成片.mp4"))
    return {"task_id": tid}


async def _run_concat(tid, project_id, videos, name):
    try:
        update_task(tid, status="running", progress=10)
        paths, infos = [], []
        for v in videos:
            if not v.startswith("/media/"):
                raise RuntimeError("仅支持画布/素材库内的视频（/media/...）")
            try:
                _abase = os.path.realpath(cfg.ASSET_DIR)
                p = os.path.realpath(os.path.join(_abase, v[len("/media/"):]))
                _inside = p == _abase or p.startswith(_abase + os.sep)
            except Exception:
                _inside, p = False, ""
            if not _inside:
                raise RuntimeError("非法视频路径：" + v)
            if not os.path.isfile(p):
                raise RuntimeError("视频文件不存在：" + v)
            dur, has_a = _ffprobe_info(p)
            paths.append(p)
            infos.append((max(dur, 0.5), has_a))
        n = len(paths)
        parts = []
        for i, (dur, has_a) in enumerate(infos):
            parts.append(f"[{i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v{i}]")
            if has_a:
                parts.append(f"[{i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{i}]")
            else:
                parts.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{dur:.3f}[a{i}]")
        parts.append("".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[v][a]")
        filter_complex = ";".join(parts)
        rel = os.path.join(project_id or "common", f"{tid}_concat.mp4")
        full = os.path.join(cfg.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        args = ["ffmpeg", "-y", "-loglevel", "error"]
        for p in paths:
            args += ["-i", p]
        args += ["-filter_complex", filter_complex, "-map", "[v]", "-map", "[a]",
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                 "-r", "24", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", full]
        update_task(tid, progress=30)
        r = await asyncio.to_thread(subprocess.run, args, capture_output=True, text=True, timeout=900)
        if r.returncode != 0 or not os.path.isfile(full) or os.path.getsize(full) == 0:
            raise RuntimeError("ffmpeg 拼接失败：" + (r.stderr or "")[-300:])
        aid = add_asset(project_id, "video", name, rel, "", {"task_id": tid, "op": "concat", "parts": n})
        update_task(tid, status="done", progress=100, result=json.dumps(
            {"asset_id": aid, "path": rel, "assets": [{"id": aid, "kind": "video", "url": "/media/" + rel}]}, ensure_ascii=False))
    except Exception as ex:
        LOG.warning("canvas concat failed: %s", str(ex)[:200], extra={"task_id": tid})
        update_task(tid, status="failed", error=str(ex)[:500])
