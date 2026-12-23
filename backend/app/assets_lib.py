import hashlib, json, os, re, shutil, uuid
from typing import Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from . import db

router = APIRouter()

ASSET_DIR = os.path.join(db.DATA_DIR, "assets")
LIB_DIR = os.path.join(ASSET_DIR, "library")

KINDS = {
    "CHR": "角色 4 View",
    "SCN": "场景母版/机位版",
    "VFX": "视觉特效参考图",
    "PRP": "道具",
    "AUD": "角色音色",
    "FRAME": "首帧/段逐帧",
    "SND": "环境声/音效与音乐",
    "IMG": "通用图片",
    "VID": "视频素材/成片",
}
EXT_IMAGE = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
EXT_AUDIO = {".wav", ".mp3", ".m4a", ".flac", ".ogg"}
EXT_VIDEO = {".mp4", ".mov", ".mkv", ".webm"}
LIMIT_MEDIA = 25 * 1024 * 1024
LIMIT_VIDEO = 150 * 1024 * 1024
TYPE_HINT = "不支持的文件类型：仅支持 JPG/PNG/WebP/BMP/GIF、WAV/MP3/M4A/FLAC、MP4/MOV/MKV/WebM"


def category_of(path):
    ext = os.path.splitext((path or "").lower())[1]
    if ext in EXT_IMAGE:
        return "image"
    if ext in EXT_AUDIO:
        return "audio"
    if ext in EXT_VIDEO:
        return "video"
    return "other"


def enrich_asset(row):
    meta = row.get("meta")
    if not isinstance(meta, dict):
        meta = db.jload(meta, {}) or {}
    row["meta"] = meta
    path = row.get("path") or ""
    row["url"] = "/media/" + path
    row["category"] = meta.get("category") or category_of(path)
    fp = os.path.join(ASSET_DIR, path) if path else ""
    exists = bool(path) and os.path.isfile(fp)
    row["exists"] = exists
    size = meta.get("size") or 0
    if not size and exists:
        try:
            size = os.path.getsize(fp)
        except Exception:
            size = 0
    row["size"] = size
    return row


def _safe_kind(kind):
    k = (kind or "IMG").strip().upper()
    return k if k in KINDS else "IMG"


def _clean_filename(name):
    name = os.path.basename(name or "").strip()
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name)
    return name[:120] or ("asset_" + uuid.uuid4().hex[:8])


def _sha1_file(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _find_by_sha1(kind, sha1):
    for r in db.query("SELECT * FROM assets WHERE kind=?", (kind,)):
        m = db.jload(r.get("meta"), {}) or {}
        if m.get("sha1") == sha1:
            return r
    return None


def _kb_assets_sync(pid):
    try:
        if pid:
            from . import kb_sync
            kb_sync.sync_assets(pid)
    except Exception:
        pass


def _store_and_register(kind, project_id, name, src_path, orig_name):
    kind = _safe_kind(kind)
    orig = orig_name or os.path.basename(src_path)
    ext = os.path.splitext(orig)[1].lower()
    cat = category_of(orig)
    if cat == "other":
        raise HTTPException(400, TYPE_HINT)
    limit = LIMIT_VIDEO if cat == "video" else LIMIT_MEDIA
    size = os.path.getsize(src_path)
    if size > limit:
        raise HTTPException(400, "文件超过大小限制（%d MB）" % (limit // 1024 // 1024))
    sha1 = _sha1_file(src_path)
    existing = _find_by_sha1(kind, sha1)
    if existing:
        dest = os.path.join(ASSET_DIR, existing.get("path") or "")
        if not os.path.isfile(dest):
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(src_path, dest)
        nm = (name or "").strip()
        if nm:
            db.execute("UPDATE assets SET name=? WHERE id=?", (nm, existing["id"]))
            existing["name"] = nm
        if project_id and not existing.get("project_id"):
            db.execute("UPDATE assets SET project_id=? WHERE id=?", (project_id, existing["id"]))
            existing["project_id"] = project_id
        return enrich_asset(existing), True
    dest_dir = os.path.join(LIB_DIR, kind)
    os.makedirs(dest_dir, exist_ok=True)
    fn = _clean_filename(orig)
    dest = os.path.join(dest_dir, fn)
    if os.path.isfile(dest) and os.path.abspath(dest) != os.path.abspath(src_path):
        if _sha1_file(dest) != sha1:
            stem, e = os.path.splitext(fn)
            fn = "%s_%s%s" % (stem, uuid.uuid4().hex[:6], e)
            dest = os.path.join(dest_dir, fn)
    if os.path.abspath(dest) != os.path.abspath(src_path):
        shutil.copyfile(src_path, dest)
    rel = "library/%s/%s" % (kind, fn)
    display = (name or "").strip() or os.path.splitext(fn)[0]
    meta = {"size": size, "ext": ext.lstrip("."), "category": cat, "sha1": sha1, "original": os.path.basename(orig)}
    pid = (project_id or "").strip() if isinstance(project_id, str) else ""
    aid = db.uid()
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (aid, pid or None, kind, display, rel, "", json.dumps(meta, ensure_ascii=False), db.now()))
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    return enrich_asset(row), False


@router.post("/api/assets/upload")
async def upload_asset(file: UploadFile = File(...), kind: str = Form("IMG"), project_id: str = Form(""), name: str = Form("")):
    orig = os.path.basename(file.filename or "file")
    ext = os.path.splitext(orig)[1].lower()
    cat = category_of(orig)
    if cat == "other":
        raise HTTPException(400, TYPE_HINT)
    limit = LIMIT_VIDEO if cat == "video" else LIMIT_MEDIA
    tmp_dir = os.path.join(LIB_DIR, ".tmp")
    os.makedirs(tmp_dir, exist_ok=True)
    tmp = os.path.join(tmp_dir, uuid.uuid4().hex + ext)
    size = 0
    try:
        with open(tmp, "wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > limit:
                    raise HTTPException(400, "文件超过大小限制（%d MB）" % (limit // 1024 // 1024))
                f.write(chunk)
        if size == 0:
            raise HTTPException(400, "文件为空")
        asset, updated = _store_and_register(kind, project_id, name or "", tmp, orig)
    finally:
        try:
            os.remove(tmp)
        except Exception:
            pass
    _kb_assets_sync(project_id)
    return {"asset": asset, "updated": updated}


@router.post("/api/assets/{aid}/replace-file")
async def replace_asset_file(aid: str, file: UploadFile = File(...)):
    """就地替换资产文件：保留资产 id / 名称 / 描述 / 提示词 / 镜头关联，只换文件与基础元信息。"""
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not row:
        raise HTTPException(404, "资产不存在")
    _meta0 = db.jload(row.get("meta"), {}) or {}
    if _meta0.get("locked"):
        raise HTTPException(400, "这张资产卡已锁定（版本固定），请先到制作素材解除锁定后再替换")
    orig = os.path.basename(file.filename or "file")
    ext = os.path.splitext(orig)[1].lower()
    cat = category_of(orig)
    if cat == "other":
        raise HTTPException(400, TYPE_HINT)
    limit = LIMIT_VIDEO if cat == "video" else LIMIT_MEDIA
    tmp_dir = os.path.join(LIB_DIR, ".tmp")
    os.makedirs(tmp_dir, exist_ok=True)
    tmp = os.path.join(tmp_dir, uuid.uuid4().hex + ext)
    size = 0
    try:
        with open(tmp, "wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > limit:
                    raise HTTPException(400, "文件超过大小限制（%d MB）" % (limit // 1024 // 1024))
                f.write(chunk)
        if size == 0:
            raise HTTPException(400, "文件为空")
        kind = _safe_kind(row.get("kind"))
        dest_dir = os.path.join(LIB_DIR, kind)
        os.makedirs(dest_dir, exist_ok=True)
        fn = _clean_filename(orig)
        dest = os.path.join(dest_dir, fn)
        sha1 = _sha1_file(tmp)
        if os.path.isfile(dest) and _sha1_file(dest) != sha1:
            stem, e = os.path.splitext(fn)
            fn = "%s_%s%s" % (stem, uuid.uuid4().hex[:6], e)
            dest = os.path.join(dest_dir, fn)
        shutil.copyfile(tmp, dest)
        rel = "library/%s/%s" % (kind, fn)
        meta = db.jload(row.get("meta"), {}) or {}
        try:
            n = int(str(meta.get("version") or "v1").lstrip("vV")) + 1
        except Exception:
            n = 2
        meta.update({"size": size, "ext": ext.lstrip("."), "category": cat, "sha1": sha1,
                     "original": orig, "version": "v%d" % n, "uploaded": True, "status": "ready"})
        _oldp = str(row.get("path") or "").strip()
        if _oldp and _oldp != rel:
            _vers = list(meta.get("versions") or [])
            _vers.insert(0, {"path": _oldp, "model": meta.get("model") or "", "at": db.now()})
            meta["versions"] = _vers[:6]
        for k in ("generated", "width", "height", "model", "task_id", "error", "cleared_at"):
            meta.pop(k, None)
        db.execute("UPDATE assets SET path=?, meta=? WHERE id=?", (rel, json.dumps(meta, ensure_ascii=False), aid))
        try:
            from . import stale as _stale
            _stale.mark_asset_stale(aid, "资产卡素材已替换，请重新生成提示词")
        except Exception:
            pass
    finally:
        try:
            os.remove(tmp)
        except Exception:
            pass
    _kb_assets_sync(row.get("project_id") or "")
    out = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    return enrich_asset(out)


@router.post("/api/assets/register")
async def register_asset(req: Request):
    b = await req.json()
    local_path = (b.get("path") or "").strip().strip('"').strip("'")
    if not local_path:
        raise HTTPException(400, "给出文件路径，或先用「选择文件」上传")
    if not os.path.isabs(local_path):
        raise HTTPException(400, "请填写本机的完整绝对路径")
    if not os.path.isfile(local_path):
        raise HTTPException(400, "找不到该文件：" + local_path)
    asset, updated = _store_and_register(b.get("kind"), b.get("project_id") or "", b.get("name") or "", local_path, os.path.basename(local_path))
    _kb_assets_sync(b.get("project_id") or "")
    return {"asset": asset, "updated": updated}


@router.post("/api/assets/quote")
async def quote_assets(req: Request):
    b = await req.json()
    ids = [x for x in (b.get("ids") or []) if isinstance(x, str)]
    target = (b.get("project_id") or "").strip()
    if not target:
        raise HTTPException(400, "请选择目标项目")
    if not db.one("SELECT id FROM projects WHERE id=?", (target,)):
        raise HTTPException(400, "目标项目不存在")
    added = skipped = 0
    for aid in ids:
        a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
        if not a or (a.get("project_id") or "") == target:
            skipped += 1
            continue
        if not os.path.isfile(os.path.join(ASSET_DIR, a.get("path") or "")):
            skipped += 1
            continue
        if db.one("SELECT id FROM assets WHERE project_id=? AND path=?", (target, a.get("path"))):
            skipped += 1
            continue
        meta = db.jload(a.get("meta"), {}) or {}
        meta["quote_from"] = aid
        db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
                   (db.uid(), target, a.get("kind") or "IMG", a.get("name") or "", a.get("path") or "", a.get("prompt") or "", json.dumps(meta, ensure_ascii=False), db.now()))
        added += 1
    _kb_assets_sync(target)
    return {"ok": True, "added": added, "skipped": skipped}


@router.delete("/api/assets/{aid}")
def delete_asset(aid: str):
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not row:
        raise HTTPException(404, "素材不存在")
    # 已被镜头资产卡 / 镜头画面引用的素材不能直接删，需先在导演台移除绑定（同影核：已被项目使用的素材先解除绑定）
    ref = db.one("SELECT id FROM shots WHERE asset_id=? OR slots LIKE ? LIMIT 1", (aid, '%"' + str(aid) + '"%'))
    if ref:
        raise HTTPException(400, "该素材仍被段落资产卡引用，请先在导演台移除该卡后再删除")
    db.execute("DELETE FROM assets WHERE id=?", (aid,))
    _kb_assets_sync(row.get("project_id") or "")
    return {"ok": True, "file_kept": True}
