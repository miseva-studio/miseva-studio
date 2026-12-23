"""上传相关路由（剧本文件 / 画布图片 / 清理）。"""
import base64, io, os, re, time, uuid
from typing import Optional  # noqa: F401

from fastapi import APIRouter, File, HTTPException, Request, UploadFile

from .. import assets_lib, config as cfg, db  # noqa: F401

router = APIRouter()


# ---------------- script document upload ----------------
@router.post("/api/uploads/script")
async def upload_script_file(file: UploadFile = File(...)):
    raw = await file.read()
    if len(raw) > 8 * 1024 * 1024:
        raise HTTPException(400, "文件过大（最大 8MB）")
    name = file.filename or "script.txt"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else "txt"
    text = ""
    if ext == "docx":
        try:
            import io as _io, zipfile
            from xml.etree import ElementTree as ET
            with zipfile.ZipFile(_io.BytesIO(raw)) as z:
                zi = z.getinfo("word/document.xml")
                if zi.file_size > 40 * 1024 * 1024:
                    raise HTTPException(400, "DOCX 内容过大")
                xml = z.read("word/document.xml")
            root = ET.fromstring(xml)
            ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
            paras = []
            for pnode in root.iter(ns + "p"):
                t = "".join(n.text or "" for n in pnode.iter(ns + "t"))
                paras.append(t)
            text = "\n".join(paras)
        except Exception as e:
            raise HTTPException(400, "DOCX 解析失败：" + str(e)[:80])
    elif ext in ("txt", "md", "markdown", "text", "fountain", "json"):
        for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "utf-16"):
            try:
                text = raw.decode(enc)
                break
            except Exception:
                continue
    elif ext == "doc":
        raise HTTPException(400, "暂不支持旧版 .doc，请另存为 .docx 或 .txt 后再上传")
    else:
        raise HTTPException(400, "仅支持 TXT / MD / DOCX 等文本剧本")
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise HTTPException(400, "文件内容为空")
    title = os.path.splitext(os.path.basename(name))[0][:60] or "导入剧本"
    return {"title": title, "content": text[:500000], "chars": len(text), "filename": name}


# ---------------- canvas uploads (persist, cleanup unreferenced) ----------------
UPLOAD_DIR = os.path.join(cfg.ASSET_DIR, "uploads")


@router.post("/api/uploads/image")
async def canvas_upload_image(req: Request):
    b = await req.json()
    s = b.get("data") or ""
    if len(s) > 17 * 1024 * 1024:
        raise HTTPException(413, "图片过大（最大约 12MB）")
    mm = re.match(r"^data:image/([a-zA-Z0-9+.-]+);base64,(.+)$", s, re.S)
    if not mm:
        raise HTTPException(400, "无效的图片数据")
    mime, b64 = mm.group(1).lower(), mm.group(2)
    try:
        raw = base64.b64decode(b64)
    except Exception:
        raise HTTPException(400, "图片解码失败")
    if len(raw) > 12 * 1024 * 1024:
        raise HTTPException(413, "图片过大（最大 12MB）")
    ext = {"jpeg": "jpg", "jpg": "jpg", "png": "png", "webp": "webp", "gif": "gif"}.get(mime, "jpg")
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    fn = "u_%d_%s.%s" % (int(time.time() * 1000), uuid.uuid4().hex[:6], ext)
    with open(os.path.join(UPLOAD_DIR, fn), "wb") as f:
        f.write(raw)
    return {"url": "/media/uploads/" + fn, "name": b.get("name") or fn, "size": len(raw)}


@router.post("/api/uploads/model")
async def canvas_upload_model(file: UploadFile = File(...)):
    """3D 导演台：上传 GLB / GLTF 模型（最大 80MB），存入 /media/uploads/。"""
    raw = await file.read()
    if len(raw) > 80 * 1024 * 1024:
        raise HTTPException(413, "模型过大（最大 80MB）")
    name = file.filename or "model.glb"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in ("glb", "gltf"):
        raise HTTPException(400, "仅支持 .glb / .gltf 模型文件")
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    fn = "m_%d_%s.%s" % (int(time.time() * 1000), uuid.uuid4().hex[:6], ext)
    with open(os.path.join(UPLOAD_DIR, fn), "wb") as f:
        f.write(raw)
    return {"url": "/media/uploads/" + fn, "name": os.path.splitext(os.path.basename(name))[0], "size": len(raw)}


@router.post("/api/uploads/cleanup")
async def canvas_uploads_cleanup(req: Request):
    b = await req.json()
    keep = set()
    for u in (b.get("keep") or []):
        if isinstance(u, str) and "/media/uploads/" in u:
            keep.add(u.split("/media/uploads/")[-1].split("?")[0])
    removed = 0
    try:
        if os.path.isdir(UPLOAD_DIR):
            for fn in os.listdir(UPLOAD_DIR):
                fp = os.path.join(UPLOAD_DIR, fn)
                if os.path.isfile(fp) and fn not in keep:
                    try:
                        os.remove(fp)
                        removed += 1
                    except Exception:
                        pass
    except Exception:
        pass
    return {"ok": True, "removed": removed}


