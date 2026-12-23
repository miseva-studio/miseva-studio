"""知识库路由：知识库 / 文件夹 / 文档（上传、编辑、下载、重索引）。"""
import base64
import io
import json
import os
import re
import zipfile

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from .. import db, kb_sync

router = APIRouter()

TEXT_EXTS = {"md", "txt", "rst", "html", "htm", "json", "yaml", "yml", "csv", "tsv", "xml", "log", "py", "js", "ts", "css"}
OFFICE_EXTS = {"docx", "pptx", "xlsx", "xlsm"}


def _ext(name):
    return (os.path.splitext(name or "")[1] or "").lstrip(".").lower()


def _chunks(text):
    t = (text or "").strip()
    if not t:
        return 0
    return max(1, (len(t) + 499) // 500)


def _extract_office(data: bytes, ext: str):
    """用 zipfile 粗略提取 docx / xlsx / pptx 的文本。"""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        names = z.namelist()
        parts = []
        if ext == "docx":
            for n in names:
                if n.startswith("word/") and n.endswith(".xml"):
                    xml = z.read(n).decode("utf-8", "ignore")
                    xml = re.sub(r"</w:p>", "\n", xml)
                    parts.append(re.sub(r"<[^>]+>", "", xml))
        elif ext == "pptx":
            for n in sorted(names):
                if n.startswith("ppt/slides/slide") and n.endswith(".xml"):
                    xml = z.read(n).decode("utf-8", "ignore")
                    xml = re.sub(r"</a:p>", "\n", xml)
                    parts.append(re.sub(r"<[^>]+>", "", xml))
        elif ext in ("xlsx", "xlsm"):
            if "xl/sharedStrings.xml" in names:
                xml = z.read("xl/sharedStrings.xml").decode("utf-8", "ignore")
                for si in re.findall(r"<si[^>]*>(.*?)</si>", xml, re.S):
                    parts.append(re.sub(r"<[^>]+>", "", si))
        txt = "\n".join(p for p in parts if p and p.strip())
        return re.sub(r"\n{3,}", "\n\n", txt).strip()
    except Exception:
        return ""


def _decode_upload(name, data_str):
    """data_str 可为 dataURL(base64) 或纯文本（data:...;base64）"""
    ext = _ext(name)
    raw = None
    if isinstance(data_str, str) and data_str.startswith("data:") and ";base64," in data_str:
        try:
            raw = base64.b64decode(data_str.split(";base64,", 1)[1])
        except Exception:
            raw = None
    elif isinstance(data_str, str):
        raw = data_str.encode("utf-8")
    if raw is None:
        raw = b""
    size = len(raw)
    if ext in TEXT_EXTS or ext in ("", "markdown"):
        text = raw.decode("utf-8", "ignore")
    elif ext in OFFICE_EXTS:
        text = _extract_office(raw, ext)
    elif ext == "pdf":
        text = ""  # 仅登记，不解析二进制流
    else:
        try:
            text = raw.decode("utf-8")
        except Exception:
            text = ""
    return text, size


# ---------------- 知识库 ----------------
@router.get("/api/kb")
def list_kb():
    rows = db.query(
        "SELECT b.*, (SELECT COUNT(*) FROM kb_docs d WHERE d.kb_id=b.id) docs FROM kb_bases b ORDER BY b.created_at DESC"
    ) or []
    return rows


@router.post("/api/kb")
async def create_kb(req: Request):
    b = await req.json()
    name = (b.get("name") or "").strip() or "未命名知识库"
    t = int(db.now())
    kid = db.uid()
    db.execute(
        "INSERT INTO kb_bases(id,name,description,creator,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        (kid, name[:80], (b.get("description") or "").strip()[:300], (b.get("creator") or "我").strip()[:40], 1 if b.get("enabled", 1) else 0, t, t),
    )
    return db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))


@router.patch("/api/kb/{kid}")
async def update_kb(kid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not old:
        raise HTTPException(404, "知识库不存在")
    name = (b.get("name", old.get("name")) or old.get("name")).strip()[:80]
    desc = b.get("description", old.get("description") or "")
    enabled = int(b.get("enabled", old.get("enabled") or 0) or 0)
    db.execute("UPDATE kb_bases SET name=?, description=?, enabled=?, updated_at=? WHERE id=?", (name, desc or "", 1 if enabled else 0, int(db.now()), kid))
    return db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))


@router.post("/api/kb/{kid}/bind")
async def bind_kb_project(kid: str, req: Request):
    """将知识库关联到项目（一个项目只允许一个关联知识库），默认同时同步项目内容。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    pid = (b.get("project_id") or "").strip()
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        raise HTTPException(404, "知识库不存在")
    p = db.one("SELECT * FROM projects WHERE id=?", (pid,))
    if not p:
        raise HTTPException(404, "项目不存在")
    if (kb.get("project_id") or "") == pid:
        return {"ok": True, "already": True, "kb_id": kid, "project_id": pid}
    other = db.one("SELECT * FROM kb_bases WHERE project_id=? AND id<>?", (pid, kid))
    if other:
        raise HTTPException(400, f"该项目已有关联知识库「{other.get('name') or ''}」，请先解除后再关联")
    t = int(db.now())
    db.execute("UPDATE kb_bases SET project_id=?, updated_at=? WHERE id=?", (pid, t, kid))
    synced = False
    if b.get("sync", True):
        try:
            kb_sync.sync_project(pid)
            synced = True
        except Exception:
            synced = False
    return {"ok": True, "kb_id": kid, "project_id": pid, "synced": synced, "project_name": p.get("name") or ""}


@router.post("/api/kb/{kid}/unbind")
def unbind_kb_project(kid: str):
    """解除知识库与项目的关联：停止双向同步，文档保留在知识库。"""
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        raise HTTPException(404, "知识库不存在")
    t = int(db.now())
    db.execute("UPDATE kb_bases SET project_id='', updated_at=? WHERE id=?", (t, kid))
    db.execute("UPDATE kb_docs SET project_id='', script_id='' WHERE kb_id=?", (kid,))
    return {"ok": True, "kb_id": kid}


@router.delete("/api/kb/{kid}")
def delete_kb(kid: str, confirm_name: str = ""):
    """彻底删除知识库：必须输入完整名称确认；联动删除该知识库的全部会话与消息，
    若绑定了项目则连同项目及其全部数据一起级联删除。"""
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        raise HTTPException(404, "知识库不存在")
    if (confirm_name or "").strip() != (kb.get("name") or "").strip():
        raise HTTPException(400, "请输入完整知识库名称以确认删除")
    r = kb_sync.cascade_delete_kb(kid)
    return {"ok": True, "deleted_kb_id": kid, "deleted_project_ids": r.get("project_ids") or []}


# ---------------- 文件夹 ----------------
@router.get("/api/kb/{kid}/items")
def kb_items(kid: str, folder_id: str = ""):
    folders = db.query("SELECT * FROM kb_folders WHERE kb_id=? AND COALESCE(parent_id,'')=? ORDER BY created_at", (kid, folder_id or "")) or []
    docs = db.query(
        "SELECT id,kb_id,folder_id,name,ext,size,chunks,status,project_id,script_id,kind,source,created_at,updated_at FROM kb_docs WHERE kb_id=? AND COALESCE(folder_id,'')=? ORDER BY created_at DESC",
        (kid, folder_id or ""),
    ) or []
    return {"folders": folders, "docs": docs}


@router.get("/api/kb/{kid}/tree")
def kb_tree(kid: str):
    """整库树：所有文件夹 + 所有文档（带 folder 名称/路径），供选择器使用。"""
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        raise HTTPException(404, "知识库不存在")
    folders = db.query("SELECT * FROM kb_folders WHERE kb_id=? ORDER BY created_at", (kid,)) or []
    docs = db.query(
        "SELECT id,folder_id,name,ext,size,chunks,kind,source,script_id,project_id,updated_at FROM kb_docs WHERE kb_id=? ORDER BY created_at DESC",
        (kid,),
    ) or []
    by_id = {f["id"]: f for f in folders}
    paths = {}

    def fpath(fid):
        if not fid:
            return ""
        if fid in paths:
            return paths[fid]
        f = by_id.get(fid)
        if not f:
            return ""
        p = (fpath(f.get("parent_id") or "") + "/" + (f.get("name") or "")).strip("/")
        paths[fid] = p
        return p

    for f in folders:
        f["path"] = fpath(f["id"])
    for d in docs:
        d["folder_path"] = fpath(d.get("folder_id") or "")
    return {"kb": kb, "folders": folders, "docs": docs}


@router.post("/api/kb/{kid}/folders")
async def create_folder(kid: str, req: Request):
    b = await req.json()
    name = (b.get("name") or "").strip() or "新建文件夹"
    fid = db.uid()
    db.execute("INSERT INTO kb_folders(id,kb_id,parent_id,name,created_at) VALUES(?,?,?,?,?)", (fid, kid, b.get("parent_id") or "", name[:60], int(db.now())))
    return db.one("SELECT * FROM kb_folders WHERE id=?", (fid,))


@router.patch("/api/kb/folders/{fid}")
async def update_folder(fid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM kb_folders WHERE id=?", (fid,))
    if not old:
        raise HTTPException(404, "文件夹不存在")
    name = (b.get("name", old.get("name")) or old.get("name")).strip()[:60]
    db.execute("UPDATE kb_folders SET name=? WHERE id=?", (name, fid))
    return db.one("SELECT * FROM kb_folders WHERE id=?", (fid,))


def _del_folder_tree(fid):
    subs = db.query("SELECT id FROM kb_folders WHERE parent_id=?", (fid,)) or []
    for s in subs:
        _del_folder_tree(s["id"])
    for d in (db.query("SELECT id FROM kb_docs WHERE folder_id=?", (fid,)) or []):
        try:
            db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (d["id"],))
        except Exception:
            pass
    db.execute("DELETE FROM kb_docs WHERE folder_id=?", (fid,))
    db.execute("DELETE FROM kb_folders WHERE id=?", (fid,))


@router.delete("/api/kb/folders/{fid}")
def delete_folder(fid: str):
    _del_folder_tree(fid)
    return {"ok": True}


# ---------------- 文档 ----------------
@router.post("/api/kb/{kid}/docs/upload")
async def upload_doc(kid: str, req: Request):
    b = await req.json()
    name = (b.get("name") or "").strip() or "未命名文档"
    text, size = _decode_upload(name, b.get("data") or "")
    # fix-F7: 解析不出文字的文档不落库
    if not str(text or "").strip():
        raise HTTPException(400, "文件没有可用的文字内容")
    ext = _ext(name)
    t = int(db.now())
    did = db.uid()
    db.execute(
        "INSERT INTO kb_docs(id,kb_id,folder_id,name,ext,size,chunks,status,content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (did, kid, b.get("folder_id") or "", name[:120], ext, size, _chunks(text), "就绪", text, t, t),
    )
    db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (t, kid))
    return db.one("SELECT id,kb_id,folder_id,name,ext,size,chunks,status,created_at,updated_at FROM kb_docs WHERE id=?", (did,))


@router.post("/api/kb/{kid}/docs")
async def create_doc(kid: str, req: Request):
    b = await req.json()
    name = (b.get("name") or "").strip() or "未命名文档"
    if "." not in name:
        name += ".md"
    content = b.get("content") or ""
    # fix-F7: 空内容不允许保存（旧行为会生成 0 字节空壳文档）
    if not str(content).strip():
        raise HTTPException(400, "文档内容为空，不能保存")
    ext = _ext(name)
    t = int(db.now())
    did = db.uid()
    db.execute(
        "INSERT INTO kb_docs(id,kb_id,folder_id,name,ext,size,chunks,status,content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (did, kid, b.get("folder_id") or "", name[:120], ext, len(content.encode("utf-8")), _chunks(content), "就绪", content, t, t),
    )
    db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (t, kid))
    return db.one("SELECT id,kb_id,folder_id,name,ext,size,chunks,status,created_at,updated_at FROM kb_docs WHERE id=?", (did,))


@router.get("/api/kb/docs/{did}")
def get_doc(did: str):
    r = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    if not r:
        raise HTTPException(404, "文档不存在")
    return r


@router.patch("/api/kb/docs/{did}")
async def update_doc(did: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    if not old:
        raise HTTPException(404, "文档不存在")
    name = (b.get("name", old.get("name")) or old.get("name")).strip()[:120]
    content = b.get("content", old.get("content") or "")
    # fix-F7: 空内容不允许保存
    if not str(content or "").strip():
        raise HTTPException(400, "文档内容为空，不能保存")
    folder_id = b.get("folder_id", old.get("folder_id") or "")
    ext = _ext(name)
    t = int(db.now())
    if (old.get("content") or "") != (content or "") or (old.get("name") or "") != name:
        try:
            kb_sync.save_version(old, "edit")
        except Exception:
            pass
    db.execute(
        "UPDATE kb_docs SET name=?, ext=?, folder_id=?, content=?, size=?, chunks=?, status=?, updated_at=? WHERE id=?",
        (name, ext, folder_id or "", content or "", len((content or "").encode("utf-8")), _chunks(content), "就绪", t, did),
    )
    new_doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    try:
        kb_sync.sync_doc_to_project(new_doc)
    except Exception:
        pass
    return db.one("SELECT id,kb_id,folder_id,name,ext,size,chunks,status,project_id,script_id,kind,source,created_at,updated_at FROM kb_docs WHERE id=?", (did,))


@router.delete("/api/kb/docs/{did}")
def delete_doc(did: str):
    try:
        db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (did,))
    except Exception:
        pass
    db.execute("DELETE FROM kb_docs WHERE id=?", (did,))
    return {"ok": True}


@router.post("/api/kb/docs/{did}/reindex")
def reindex_doc(did: str):
    old = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    if not old:
        raise HTTPException(404, "文档不存在")
    t = int(db.now())
    content = old.get("content") or ""
    db.execute("UPDATE kb_docs SET size=?, chunks=?, status=?, updated_at=? WHERE id=?", (len(content.encode("utf-8")), _chunks(content), "就绪", t, did))
    return db.one("SELECT id,kb_id,folder_id,name,ext,size,chunks,status,created_at,updated_at FROM kb_docs WHERE id=?", (did,))


@router.get("/api/kb/docs/{did}/download")
def download_doc(did: str):
    r = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    if not r:
        raise HTTPException(404, "文档不存在")
    from urllib.parse import quote
    fn = quote(r.get("name") or "doc.txt")
    return PlainTextResponse(r.get("content") or "", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{fn}"})


# ---------------- 版本历史 / 回滚 ----------------
@router.get("/api/kb/docs/{did}/versions")
def doc_versions(did: str):
    doc = db.one("SELECT id FROM kb_docs WHERE id=?", (did,))
    if not doc:
        raise HTTPException(404, "文档不存在")
    rows = db.query("SELECT id, doc_id, name, content, source, created_at FROM kb_doc_versions WHERE doc_id=? ORDER BY created_at DESC, rowid DESC LIMIT 50", (did,)) or []
    for r in rows:
        c = r.pop("content", "") or ""
        r["size"] = len(c.encode("utf-8"))
        r["preview"] = " ".join(c[:160].split())
    return rows


@router.get("/api/kb/docs/{did}/versions/{vid}")
def doc_version_get(did: str, vid: str):
    v = db.one("SELECT * FROM kb_doc_versions WHERE id=? AND doc_id=?", (vid, did))
    if not v:
        raise HTTPException(404, "版本不存在")
    return v


@router.post("/api/kb/docs/{did}/rollback")
async def doc_rollback(did: str, req: Request):
    b = await req.json()
    vid = (b.get("version_id") or "").strip()
    doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    if not doc:
        raise HTTPException(404, "文档不存在")
    ver = db.one("SELECT * FROM kb_doc_versions WHERE id=? AND doc_id=?", (vid, did))
    if not ver:
        raise HTTPException(404, "版本不存在")
    t = int(db.now())
    try:
        kb_sync.save_version(doc, "before-rollback")
    except Exception:
        pass
    content = ver.get("content") or ""
    name = (ver.get("name") or doc.get("name") or "文档.md").strip()[:120] or "文档.md"
    db.execute(
        "UPDATE kb_docs SET name=?, ext=?, content=?, size=?, chunks=?, status=?, updated_at=? WHERE id=?",
        (name, _ext(name), content, len(content.encode("utf-8")), _chunks(content), "就绪", t, did),
    )
    new_doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
    synced = False
    try:
        synced = kb_sync.sync_doc_to_project(new_doc)
    except Exception:
        synced = False
    return {"ok": True, "doc": new_doc, "synced_script": synced}


# ---------------- 对话写入知识库（新建 / 追加 / 替换，带版本） ----------------
_ARCHIVE_FOLDERS = {"script": "剧本", "storyboard": "分镜", "novel": "小说", "outline": "大纲", "setting": "设定", "asset": "素材", "note": "笔记"}
_KIND_LABELS = {"script": "剧本", "storyboard": "分镜", "novel": "小说", "outline": "大纲", "setting": "设定", "asset": "素材", "note": "笔记", "chat": "对话整理"}


def _auto_archive_name(content, kind, title=""):
    """从生成内容的首行标题推导归档文件名；按类型补后缀（分镜/小说/大纲/设定）。"""
    lines = [l.strip() for l in (content or "").splitlines() if l.strip()]
    base = ""
    for l in lines[:10]:
        s = re.sub(r"^#{1,6}\s*", "", l)
        s = re.sub(r"^\*\*(.+?)\*\*$", r"\1", s).strip()
        if not s or set(s) <= set("-—=_*#|> "):
            continue
        if l.startswith("#") or re.match(r"^(第\s*[\d一二三四五六七八九十百零两]+\s*[集章回节]|《)", s):
            base = s
            break
    if not base:
        base = (title or "").strip()
    if not base:
        base = "对话整理"
    base = re.sub(r"[\\/:*?\"<>|\n\r\t]", " ", base)
    base = re.sub(r"\s+", " ", base).strip(" .。#*_-—")
    if len(base) > 36:
        base = base[:36].rstrip()
    suffix = {"storyboard": "分镜", "novel": "小说", "setting": "设定"}.get(kind, "")
    if suffix and suffix not in base:
        base = f"{base}-{suffix}"
    if not base:
        base = "对话整理"
    if "." not in base:
        base += ".md"
    return base[:120]


_CN_EP_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


def _ep_num(s):
    """集/章号转数字（支持中文数字与阿拉伯数字）。"""
    s = (s or "").strip()
    if s.isdigit():
        return int(s)
    n, cur = 0, 0
    for ch in s:
        if ch == "十":
            n += (cur or 1) * 10
            cur = 0
        elif ch == "百":
            n += (cur or 1) * 100
            cur = 0
        elif ch in _CN_EP_DIGIT:
            cur = _CN_EP_DIGIT[ch]
    return n + cur


VOL_STEP = 50
_VOL_LABELS = {"script": "剧本", "storyboard": "分镜", "novel": "小说"}
_RANGE_RE = re.compile(r"第\s*(\d{1,3})\s*[-~—至到]\s*(\d{1,3})\s*([集话回章])")
_SINGLE_RE = re.compile(r"第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*([集话回章])")


def _series_from_kb(name):
    """从知识库名推导剧名：去掉「测试剧本·」「测试小说·」等前缀。"""
    nm = (name or "").strip()
    if not nm:
        return ""
    nm2 = re.sub(r"^(?:测试)?(?:短剧|剧本|小说|项目)?[·\-—_ ]+", "", nm).strip()
    return (nm2 or nm)[:30]


def _vol_doc_name(kind, start, end, series=""):
    label = _VOL_LABELS.get(kind) or _ARCHIVE_FOLDERS.get(kind) or kind
    unit = "章" if kind == "novel" else "集"
    prefix = f"《{series}》" if series else ""
    return f"{prefix}{label}·第{start}-{end}{unit}.md"


def _doc_ep_range(name):
    """从文档名解析集数范围：卷文档「第1-50集」→(1,50)，单集「第2集」→(2,2)。"""
    nm = name or ""
    m = _RANGE_RE.search(nm)
    if m:
        return int(m.group(1)), int(m.group(2))
    m = _SINGLE_RE.search(nm)
    if m:
        n = _ep_num(m.group(1))
        if n > 0:
            return n, n
    return (0, 0)


def _split_ep_heading(line):
    m = re.search(r"第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]\s*(?:[·・\-—:：]\s*)?(.*)$", line or "")
    if not m:
        return 0, ""
    num = _ep_num(m.group(1))
    title = re.sub(r"[《》\[\]【】#*`]+", " ", m.group(2) or "")
    title = re.sub(r"\s+", " ", title).strip(" -—·・:：|")
    return num, title[:30]


def _split_episode_content(content, fallback_ep=0, fallback_title=""):
    """拆分一集正文：返回 (集号, 标题, 去掉开头标题/寒暄后的正文)。"""
    lines = (content or "").replace("\r", "").split("\n")
    ep, title, body_start = 0, "", 0
    seen = 0
    for i, ln in enumerate(lines):
        s = ln.strip()
        if not s:
            continue
        seen += 1
        if s.startswith("#"):
            n, t = _split_ep_heading(s)
            if n:
                ep, title, body_start = n, t, i + 1
                break
        if seen >= 12:
            break
    if not ep:
        ep, title = fallback_ep, fallback_title
        for i, ln in enumerate(lines):
            s = ln.strip()
            if not s:
                continue
            if s.startswith("#"):
                body_start = i + 1
            break
    body = "\n".join(lines[body_start:]).strip()
    return ep or fallback_ep, title or fallback_title, body


def _parse_ep_sections(content):
    """解析卷文档：返回 (卷头, {集号: 段落全文})。"""
    head, sections = [], {}
    cur, buf = None, []
    for ln in (content or "").replace("\r", "").split("\n"):
        m = re.match(r"^##\s*第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]", ln.strip())
        if m:
            if cur is not None:
                sections[cur] = "\n".join(buf).strip()
            cur = _ep_num(m.group(1))
            buf = [ln]
        elif cur is None:
            head.append(ln)
        else:
            buf.append(ln)
    if cur is not None:
        sections[cur] = "\n".join(buf).strip()
    return "\n".join(head).strip(), sections


def _ep_section(ep, title, body, kind):
    unit = "章" if kind == "novel" else "集"
    h = f"## 第{ep}{unit}" + (f" {title}" if title else "")
    return h + "\n\n" + (body or "").strip() + "\n"


def _assemble_vol(header, sections):
    # 不写入卷头标题（否则预览目录首行会出现一个空的「剧本·第1-50集」条目）；卷名已在文件名里
    parts = []
    for e in sorted(sections):
        parts.append(sections[e].strip())
    return "\n\n".join(parts).strip() + "\n"


# ---------------- 对话归档 → 同步写入项目（剧本 / 分镜） ----------------
def _project_ep_script(pid, ep):
    for s in (db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []):
        mt = _SINGLE_RE.search(s.get("title") or "")
        if mt and _ep_num(mt.group(1)) == ep:
            return s
    return None


def _save_script_history(sc):
    try:
        db.execute(
            "INSERT INTO script_history(id,script_id,project_id,title,content,created_at) VALUES(?,?,?,?,?,?)",
            (db.uid(), sc["id"], sc.get("project_id"), sc.get("title") or "", sc.get("content") or "", int(db.now())),
        )
        rows = db.query("SELECT id FROM script_history WHERE script_id=? ORDER BY created_at DESC", (sc["id"],)) or []
        for r in rows[50:]:
            db.execute("DELETE FROM script_history WHERE id=?", (r["id"],))
    except Exception:
        pass


def _parse_storyboard_rows(text):
    """把分镜 markdown 表格解析成项目 shots 行。"""
    rows, header = [], None
    for ln in (text or "").replace("\r", "").split("\n"):
        s = ln.strip()
        if not (s.startswith("|") and s.endswith("|")):
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if not cells or all(set(c) <= set("-:— ") for c in cells):
            continue
        if header is None and any(k in " ".join(cells) for k in ("镜号", "景别", "画面", "标题", "运镜", "台词", "提示词")):
            header = cells
            continue
        if header is None:
            header = ["镜号", "标题", "景别", "时长", "画面", "台词", "运镜", "提示词"]
        rec = {"idx": "", "title": "", "scene": "", "shot_size": "", "duration": "", "description": "", "dialogue": "", "camera": "", "prompt": ""}
        extras = []
        for i, val in enumerate(cells):
            h = header[i] if i < len(header) else ""
            if not val:
                continue
            if "镜号" in h or h in ("#", "序号"):
                rec["idx"] = val
            elif "标题" in h or "名称" in h:
                rec["title"] = val
            elif "景别" in h:
                rec["shot_size"] = val
            elif "时长" in h:
                m = re.search(r"\d+(?:\.\d+)?", val)
                rec["duration"] = m.group(0) if m else val
            elif "台词" in h or "对白" in h:
                rec["dialogue"] = val
            elif "运镜" in h or "镜头" in h or "机位" in h or "运动" in h:
                rec["camera"] = val
            elif "提示词" in h or "prompt" in h.lower():
                rec["prompt"] = val
            elif "场景" in h:
                rec["scene"] = val
            elif "画面" in h or "描述" in h or "内容" in h:
                rec["description"] = (rec["description"] + " " + val).strip()
            else:
                extras.append(f"{h}：{val}" if h else val)
        if extras:
            rec["prompt"] = (rec["prompt"] + "，" if rec["prompt"] else "") + "，".join(extras)
        rows.append(rec)
    return rows


def _push_archive_to_project(kb, kind, ep, ep_title, body):
    """归档到项目联动知识库时同步写入项目：剧本/小说→scripts，分镜→shots。返回同步摘要或 None。"""
    pid = (kb.get("project_id") or "").strip() if kb else ""
    if not pid or kind not in ("script", "storyboard", "novel") or ep <= 0:
        return None
    try:
        if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
            return None
    except Exception:
        return None
    unit = "章" if kind == "novel" else "集"
    t = int(db.now())
    title_clean = re.sub(r"\s+", " ", (ep_title or "")).strip()[:40]
    sc = _project_ep_script(pid, ep)
    res = {"kind": kind, "episode": ep}
    if kind in ("script", "novel"):
        if sc:
            _save_script_history(sc)
            new_title = (sc.get("title") or "").strip()
            if not re.search(r"第\s*[\d一二三四五六七八九十百零两]+\s*[集话回章]", new_title):
                new_title = f"第{ep}{unit}" + (f" {title_clean}" if title_clean else "")
            db.execute("UPDATE scripts SET title=?, content=?, updated_at=? WHERE id=?", (new_title[:100], body or "", t, sc["id"]))
            res.update({"action": "updated", "script_id": sc["id"], "script_title": new_title[:100]})
        else:
            new_title = f"第{ep}{unit}" + (f" {title_clean}" if title_clean else "")
            sid = db.uid()
            db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                       (sid, pid, new_title[:100], body or "", t, t))
            res.update({"action": "created", "script_id": sid, "script_title": new_title[:100]})
    else:
        if not sc:
            new_title = f"第{ep}{unit}"
            sid = db.uid()
            db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                       (sid, pid, new_title[:100], "", t, t))
            sc = {"id": sid, "title": new_title, "project_id": pid, "content": ""}
            res["script_created"] = True
        shots = _parse_storyboard_rows(body)
        db.execute("DELETE FROM shots WHERE project_id=? AND script_id=?", (pid, sc["id"]))
        n = 0
        for i, r in enumerate(shots, 1):
            ttl = r.get("title") or ""
            if r.get("idx"):
                ttl = (r["idx"] + (" " + ttl if ttl else ""))[:80]
            db.execute(
                "INSERT INTO shots(id,project_id,script_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (db.uid(), pid, sc["id"], i, ttl, r.get("scene") or "", r.get("shot_size") or "", r.get("duration") or "", r.get("description") or "", r.get("dialogue") or "", r.get("camera") or "", r.get("prompt") or "", "idle", t),
            )
            n += 1
        res.update({"action": "shots", "script_id": sc["id"], "script_title": sc.get("title") or "", "shots": n})
    try:
        db.execute("UPDATE projects SET updated_at=? WHERE id=?", (t, pid))
    except Exception:
        pass
    return res


@router.post("/api/chat/save-to-kb")
async def chat_save_to_kb(req: Request):
    b = await req.json()
    kid = (b.get("kb_id") or "").strip()
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        raise HTTPException(404, "请选择知识库")
    mode = b.get("mode") or "new"
    content = (b.get("content") or "").strip()
    if not content:
        raise HTTPException(400, "内容为空")
    kind = (b.get("kind") or "").strip()[:20]
    t = int(db.now())
    if mode in ("append", "replace"):
        did = (b.get("doc_id") or "").strip()
        doc = db.one("SELECT * FROM kb_docs WHERE id=? AND kb_id=?", (did, kid))
        if not doc:
            raise HTTPException(400, "请选择要写入的已有文档")
        try:
            kb_sync.save_version(doc, "chat-" + mode)
        except Exception:
            pass
        if mode == "append":
            note = (b.get("note") or "").strip()
            new_content = ((doc.get("content") or "").rstrip() + "\n\n---\n\n" + (note + "\n\n" if note else "") + content).strip() + "\n"
        else:
            new_content = content
        db.execute(
            "UPDATE kb_docs SET content=?, size=?, chunks=?, status=?, updated_at=? WHERE id=?",
            (new_content, len(new_content.encode("utf-8")), _chunks(new_content), "就绪", t, did),
        )
        db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (t, kid))
        new_doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
        synced = False
        try:
            synced = kb_sync.sync_doc_to_project(new_doc)
        except Exception:
            synced = False
        dk = (new_doc.get("kind") or kind or "chat")
        return {"ok": True, "doc_id": did, "kb_id": kid, "name": new_doc.get("name"), "mode": mode, "updated": True, "synced_script": synced, "kind": dk, "kind_label": _KIND_LABELS.get(dk, ""), "folder_id": new_doc.get("folder_id") or ""}
    auto = bool(b.get("auto"))
    name = (b.get("name") or "").strip()
    folder_id = (b.get("folder_id") or "").strip()
    folder_name = ""
    if auto:
        label = _ARCHIVE_FOLDERS.get(kind)
        if label:
            fl = db.query("SELECT * FROM kb_folders WHERE kb_id=? AND COALESCE(parent_id,'')='' ORDER BY created_at", (kid,)) or []
            hit = next((f for f in fl if (f.get("name") or "").strip() == label), None) or next((f for f in fl if label in (f.get("name") or "")), None)
            if not hit:
                fid = db.uid()
                db.execute("INSERT INTO kb_folders(id,kb_id,parent_id,name,created_at) VALUES(?,?,?,?,?)", (fid, kid, "", label, int(db.now())))
                hit = {"id": fid, "name": label}
            folder_id = hit.get("id") or ""
            folder_name = hit.get("name") or label
        if not name:
            name = _auto_archive_name(content, kind, b.get("title") or "")
    name = (name or "对话整理.md").strip()[:120] or "对话整理.md"
    if "." not in name.rsplit("/", 1)[-1]:
        name += ".md"
    if not kind:
        kind = "chat"
    if not folder_name and folder_id:
        ff = db.one("SELECT name FROM kb_folders WHERE id=?", (folder_id,)) or {}
        folder_name = ff.get("name") or ""
    # 每 50 集一卷：剧本/分镜/小说按集（章）号归入卷文档，卷内按「## 第N集」段落增改，其余集不动
    ep_guess, _t0, _b0 = _split_episode_content(content, 0, "")
    if not ep_guess and name:
        mr = _SINGLE_RE.search(re.sub(r"\.(md|markdown|txt)$", "", name, flags=re.I))
        if mr:
            ep_guess = _ep_num(mr.group(1))
    replaced = False
    synced = False
    ps = None
    vol_start = vol_end = 0
    if kind in ("script", "storyboard", "novel") and ep_guess > 0:
        vol_start = ((ep_guess - 1) // VOL_STEP) * VOL_STEP + 1
        vol_end = vol_start + VOL_STEP - 1
        vol_name = _vol_doc_name(kind, vol_start, vol_end, _series_from_kb(kb.get("name") or ""))
        label = _VOL_LABELS.get(kind) or ""
        unit = "章" if kind == "novel" else "集"
        if label and auto:
            fl = db.query("SELECT * FROM kb_folders WHERE kb_id=? AND COALESCE(parent_id,'')='' ORDER BY created_at", (kid,)) or []
            hit = next((f for f in fl if (f.get("name") or "").strip() == label), None) or next((f for f in fl if label in (f.get("name") or "")), None)
            if not hit:
                fid = db.uid()
                db.execute("INSERT INTO kb_folders(id,kb_id,parent_id,name,created_at) VALUES(?,?,?,?,?)", (fid, kid, "", label, int(db.now())))
                hit = {"id": fid, "name": label}
            folder_id = hit.get("id") or ""
            folder_name = hit.get("name") or label
        vol_doc = None
        for d in (db.query("SELECT * FROM kb_docs WHERE kb_id=? AND COALESCE(kind,'')=? ORDER BY created_at", (kid, kind)) or []):
            va, vb = _doc_ep_range(d.get("name") or "")
            if va == vol_start and vb == vol_end:
                vol_doc = d
                break
        header = f"# {label} · 第{vol_start}-{vol_end}{unit}"
        sections = {}
        if vol_doc:
            _h, sections = _parse_ep_sections(vol_doc.get("content") or "")
            header = _h or header
        # 同卷内旧的单集聊天归档文档：迁入卷后删除原单集文档
        old_ids = []
        for d in (db.query("SELECT * FROM kb_docs WHERE kb_id=? AND COALESCE(kind,'')=? AND COALESCE(source,'')='chat' ORDER BY created_at", (kid, kind)) or []):
            if vol_doc and d.get("id") == vol_doc.get("id"):
                continue
            va, vb = _doc_ep_range(d.get("name") or "")
            if va == vb and va > 0 and vol_start <= va <= vol_end:
                base_name = re.sub(r"\.(md|markdown|txt)$", "", d.get("name") or "", flags=re.I)
                mt = re.search(r"第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]\s*[·・\-—:：]?\s*(.*)$", base_name)
                ttl = re.sub(r"\s+", " ", (mt.group(2) if mt else "")).strip(" -—·・:：_")[:30]
                _de, _dt, _db = _split_episode_content(d.get("content") or "", va, ttl)
                if va not in sections:
                    sections[va] = _ep_section(va, _dt or ttl, _db, kind)
                old_ids.append(d.get("id"))
        ep_no, ep_title, ep_body = _split_episode_content(content, ep_guess, "")
        if not ep_title and name:
            _n2, _t2 = _split_ep_heading(re.sub(r"\.(md|markdown|txt)$", "", name, flags=re.I))
            ep_title = _t2
        replaced = ep_no in sections
        sections[ep_no or ep_guess] = _ep_section(ep_no or ep_guess, ep_title, ep_body, kind)
        new_content = _assemble_vol(header, sections)
        if vol_doc:
            did = vol_doc["id"]
            try:
                kb_sync.save_version(vol_doc, "chat-replace")
            except Exception:
                pass
            name = vol_doc.get("name") or vol_name
            folder_id = vol_doc.get("folder_id") or folder_id
            if folder_id:
                ff = db.one("SELECT name FROM kb_folders WHERE id=?", (folder_id,)) or {}
                folder_name = ff.get("name") or folder_name
            db.execute(
                "UPDATE kb_docs SET content=?, size=?, chunks=?, status=?, updated_at=? WHERE id=?",
                (new_content, len(new_content.encode("utf-8")), _chunks(new_content), "就绪", t, did),
            )
        else:
            did = db.uid()
            name = vol_name
            db.execute(
                "INSERT INTO kb_docs(id,kb_id,folder_id,name,ext,size,chunks,status,content,kind,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (did, kid, folder_id, name, _ext(name), len(new_content.encode("utf-8")), _chunks(new_content), "就绪", new_content, kind, "chat", t, t),
            )
        for oid in old_ids:
            if not oid:
                continue
            try:
                db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (oid,))
            except Exception:
                pass
            db.execute("DELETE FROM kb_docs WHERE id=?", (oid,))
        new_doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
        try:
            synced = kb_sync.sync_doc_to_project(new_doc)
        except Exception:
            synced = False
        try:
            ps = _push_archive_to_project(kb, kind, ep_no or ep_guess, ep_title, ep_body)
        except Exception:
            ps = None
    else:
        # 大纲/设定等非集数内容：同类型同名文档已存在则覆盖（先存历史版本），避免重复归档产生同名副本
        old_doc = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND COALESCE(kind,'')=? AND name=?", (kid, kind, name))
        if old_doc:
            replaced = True
            did = old_doc["id"]
            try:
                kb_sync.save_version(old_doc, "chat-replace")
            except Exception:
                pass
            folder_id = old_doc.get("folder_id") or folder_id
            if folder_id:
                ff = db.one("SELECT name FROM kb_folders WHERE id=?", (folder_id,)) or {}
                folder_name = ff.get("name") or folder_name
            db.execute(
                "UPDATE kb_docs SET content=?, size=?, chunks=?, status=?, updated_at=?, folder_id=? WHERE id=?",
                (content, len(content.encode("utf-8")), _chunks(content), "就绪", t, folder_id or "", did),
            )
            new_doc = db.one("SELECT * FROM kb_docs WHERE id=?", (did,))
            try:
                synced = kb_sync.sync_doc_to_project(new_doc)
            except Exception:
                synced = False
        else:
            did = db.uid()
            db.execute(
                "INSERT INTO kb_docs(id,kb_id,folder_id,name,ext,size,chunks,status,content,kind,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (did, kid, folder_id, name, _ext(name), len(content.encode("utf-8")), _chunks(content), "就绪", content, kind, "chat", t, t),
            )
    db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (t, kid))
    archive = {
        "kb_id": kid, "kb_name": kb.get("name") or "", "doc_id": did, "doc_name": name,
        "folder": folder_name, "folder_id": folder_id, "kind": kind, "kind_label": _KIND_LABELS.get(kind, ""),
        "replaced": replaced, "episode": ep_guess if vol_start else 0, "project_sync": ps,
    }
    mid = (b.get("message_id") or "").strip()
    if mid:
        row = db.one("SELECT meta FROM messages WHERE id=?", (mid,))
        if row:
            mm = db.jload(row.get("meta"), {}) or {}
            if isinstance(mm, dict):
                mm["archive"] = archive
                lst = mm.get("archives") if isinstance(mm.get("archives"), list) else []
                lst = [a for a in lst if not (isinstance(a, dict) and a.get("doc_id") == archive.get("doc_id") and a.get("kind") == archive.get("kind"))]
                lst.append(archive)
                mm["archives"] = lst
                db.execute("UPDATE messages SET meta=? WHERE id=?", (json.dumps(mm, ensure_ascii=False), mid))
    return {"ok": True, "doc_id": did, "kb_id": kid, "name": name, "mode": ("replace" if replaced else "new"), "updated": replaced, "replaced": replaced, "synced_script": synced, "kind": kind, "kind_label": archive["kind_label"], "folder": folder_name, "folder_id": folder_id, "episode": archive.get("episode", 0), "project_sync": ps, "archive": archive}


# ---------------- 手动全量同步项目到知识库 ----------------
@router.post("/api/projects/{pid}/kb-sync")
def sync_project_kb(pid: str):
    kid = kb_sync.sync_project(pid)
    if not kid:
        raise HTTPException(404, "项目不存在")
    return {"ok": True, "kb_id": kid, "kb": db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))}
