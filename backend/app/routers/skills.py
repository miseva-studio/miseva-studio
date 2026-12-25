"""专家 Skill 路由：专家 + 技能（SKILL）+ 导入/导出 + AI 润色。"""
import base64
import io
import json
import os
import re
import urllib.request
import zipfile
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response

from .. import db, llm
from ..common import _llm_done, _llm_fail, _llm_task

router = APIRouter()


# ---------------- 工具函数 ----------------
def _norm_slug(s):
    t = (s or "").strip().lower()
    t = re.sub(r"\s+", "-", t)
    t = re.sub(r"[^a-z0-9\u4e00-\u9fff\-_]+", "", t)
    t = re.sub(r"-{2,}", "-", t).strip("-_")
    return t


def _parse_frontmatter(md):
    """解析 SKILL.md 顶部的 --- yaml --- 键值（支持缩进续行折叠）。"""
    out = {}
    t = (md or "").lstrip("\ufeff")
    m = re.match(r"^---\s*\n(.*?)\n---\s*(\n|$)", t, re.S)
    if not m:
        return out, t
    body = m.group(1)
    rest = t[m.end():]
    key = None
    for ln in body.split("\n"):
        if not ln.strip():
            continue
        if ln[:1] in (" ", "\t") and key:
            # YAML 续行：折叠到上一个 key
            v = ln.strip()
            if not v.startswith("-"):
                out[key] = (out.get(key, "") + " " + v).strip()
            continue
        if ":" not in ln:
            key = None
            continue
        k, v = ln.split(":", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k:
            out[k] = v
            key = k
        else:
            key = None
    return out, rest


def _first_para(md):
    body = re.sub(r"^---.*?---\s*", "", (md or "").lstrip("\ufeff"), flags=re.S)
    for ln in body.split("\n"):
        t = ln.strip().lstrip("#").strip()
        if t and not t.startswith("```"):
            return t[:300]
    return ""


def _compose_fm(slug, descr):
    name = (slug or "skill").replace("\n", " ").strip()
    desc = " ".join((descr or "").split())
    return f"---\nname: {name}\ndescription: {desc}\n---\n\n"


def _with_fm(md, slug, descr):
    """只更新 SKILL.md frontmatter 的 name/description，其余键（如 trigger_words、displayName）原样保留。"""
    t = (md or "").lstrip("\ufeff")
    m = re.match(r"^---\s*\n(.*?)\n---\s*(\n|$)", t, re.S)
    if not m:
        return _compose_fm(slug, descr) + t.lstrip("\n")
    fm_body = m.group(1)
    rest = t[m.end():]
    lines = fm_body.split("\n")
    out_lines = []
    done = {"name": False, "description": False}
    i = 0
    while i < len(lines):
        ln = lines[i]
        mm = re.match(r"^([A-Za-z0-9_\-]+)\s*:", ln)
        if mm and mm.group(1) in done:
            key = mm.group(1)
            i += 1
            while i < len(lines) and lines[i][:1] in (" ", "\t") and lines[i].strip():
                i += 1
            val = slug if key == "name" else " ".join((descr or "").split())
            out_lines.append(f"{key}: {val}")
            done[key] = True
            continue
        out_lines.append(ln)
        i += 1
    if not done["name"]:
        out_lines.insert(0, f"name: {slug}")
    if not done["description"]:
        out_lines.append(f"description: {' '.join((descr or '').split())}")
    body = "\n".join(out_lines).strip("\n")
    return "---\n" + body + "\n---\n\n" + rest.lstrip("\n")


def _meta_text(s):
    meta = {}
    extra = (s.get("meta_extra") or "").strip()
    if extra:
        try:
            ex = json.loads(extra)
            if isinstance(ex, dict):
                meta.update(ex)
        except Exception:
            pass
    meta.update({
        "name": s.get("slug") or "",
        "description": s.get("descr") or "",
        "emoji": s.get("emoji") or "",
        "display_name": {"zh": s.get("name_cn") or "", "en": s.get("name_en") or ""},
        "brief": {"zh": s.get("brief_cn") or "", "en": s.get("brief_en") or ""},
        "source": s.get("source") or "专家Skill",
    })
    return json.dumps(meta, ensure_ascii=False, indent=2)


def _readme_text(s):
    if s.get("readme"):
        return s.get("readme")
    title = s.get("name_cn") or s.get("slug") or "skill"
    lines = [f"# {title}", ""]
    if s.get("descr"):
        lines += [s.get("descr"), ""]
    if s.get("brief_cn"):
        lines += [s.get("brief_cn"), ""]
    lines += ["## 使用方式", "", "把本技能挂载到专家后，在对话中提到相关任务即可自动触发。", ""]
    return "\n".join(lines)


def _skill_md_text(s):
    md = (s.get("skill_md") or "").strip("\n")
    if md:
        return _with_fm(md, s.get("slug") or "", s.get("descr") or "")
    title = s.get("name_cn") or s.get("slug") or "skill"
    parts = [_compose_fm(s.get("slug") or "", s.get("descr") or ""), f"# {title}", ""]
    if s.get("brief_cn"):
        parts += [s.get("brief_cn"), ""]
    parts += ["## 适用场景", "", s.get("descr") or "（请补充技能的使用说明）", ""]
    return "\n".join(parts)


def _read_extra(s):
    try:
        ex = json.loads(s.get("files_extra") or "[]")
        return ex if isinstance(ex, list) else []
    except Exception:
        return []


def _files_of(s):
    files = [
        {"name": "_meta.json", "content": _meta_text(s)},
        {"name": "README.md", "content": _readme_text(s)},
        {"name": "SKILL.md", "content": _skill_md_text(s)},
    ]
    std = {"skill.md", "readme.md", "_meta.json", "meta.json"}
    for f in _read_extra(s):
        if isinstance(f, dict) and f.get("name"):
            nm = str(f.get("name"))
            if nm.rsplit("/", 1)[-1].lower() in std:
                continue
            files.append({"name": nm, "content": str(f.get("content") or "")})
    for f in files:
        f["size"] = len(f["content"].encode("utf-8"))
    return files


def _public_expert(e):
    if not e:
        return e
    row = db.one("SELECT COUNT(1) AS n FROM skills WHERE expert_id=?", (e["id"],))
    e["skills"] = row["n"] if row else 0
    return e


def _public_skill(s, with_files=False):
    if not s:
        return s
    if not with_files:
        keep = ("id", "expert_id", "slug", "descr", "name_cn", "name_en", "brief_cn", "brief_en", "emoji", "source", "created_at", "updated_at")
        return {k: s.get(k) for k in keep}
    s["meta_json"] = _meta_text(s)
    s["skill_md_effective"] = _skill_md_text(s)
    s["readme_effective"] = _readme_text(s)
    s["files"] = _files_of(s)
    return s


# ---------------- 专家 ----------------
@router.get("/api/experts")
def list_experts():
    rows = db.query(
        "SELECT e.*, (SELECT COUNT(1) FROM skills s WHERE s.expert_id=e.id) AS skills FROM experts e ORDER BY e.created_at, e.rowid"
    ) or []
    return rows


EXPERT_SEED_URL = os.environ.get("AISTUDIO_EXPERT_SEED_URL") or "https://cdn.jsdelivr.net/gh/miseva-studio/miseva-studio@3bf2708/seed/experts.json"
EXPERT_SEED_FALLBACK_URLS = [
    EXPERT_SEED_URL,
    "https://ghproxy.net/https://raw.githubusercontent.com/miseva-studio/miseva-studio/main/seed/experts.json",
]


def _fetch_seed_url(url, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": "aistudio-seed/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read(15 * 1024 * 1024).decode("utf-8", "ignore"))


def _load_expert_seed():
    """优先从 GitHub 仓库拉取官方专家种子（总超时很短，失败自动换镜像源）；最后回退本地 seed/experts.json。"""
    import threading
    urls = []
    for u in EXPERT_SEED_FALLBACK_URLS:
        if u and u not in urls:
            urls.append(u)
    for idx, url in enumerate(urls):
        box = {}
        def _work(u=url, b=box):
            try:
                b["data"] = _fetch_seed_url(u)
            except Exception as e:
                b["err"] = str(e)
        th = threading.Thread(target=_work, daemon=True)
        th.start(); th.join(40.0 if idx == 0 else 12.0)
        data = box.get("data")
        if isinstance(data, dict) and isinstance(data.get("experts"), list) and data["experts"]:
            return data, "github"
    home = os.environ.get("AISTUDIO_HOME", "/opt/aistudio")
    for p in (os.path.join(home, "seed", "experts.json"), "/root/miseva-studio/seed/experts.json"):
        try:
            if os.path.isfile(p):
                with open(p, encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("experts"):
                    return data, "local"
        except Exception:
            continue
    raise HTTPException(502, "获取官方专家失败：请检查网络或仓库 seed/experts.json")


@router.post("/api/experts/seed")
async def import_expert_seed(req: Request):
    """一键获取：把仓库里的官方专家与技能导入本地（按名称/slug 去重，overwrite=true 则覆盖更新）。"""
    try:
        b = await req.json()
    except Exception:
        b = {}
    overwrite = bool((b or {}).get("overwrite"))
    data, src = _load_expert_seed()
    added_e = skipped_e = added_s = skipped_s = updated_s = 0
    first_id = ""
    t = int(db.now())
    for ex in (data.get("experts") or []):
        name = str(ex.get("name") or "").strip()[:60]
        if not name:
            continue
        row = db.one("SELECT * FROM experts WHERE name=?", (name,))
        cp = ex.get("copy_policy") if ex.get("copy_policy") in ("copy", "readonly", "forbid") else "copy"
        allow = 1 if ex.get("allow_download", 1) else 0
        avatar = str(ex.get("avatar") or "")[:16]
        descr = str(ex.get("descr") or "").strip()[:4000]
        if row and not overwrite:
            eid = row["id"]
            skipped_e += 1
        elif row:
            eid = row["id"]
            db.execute("UPDATE experts SET avatar=?, descr=?, copy_policy=?, allow_download=?, updated_at=? WHERE id=?", (avatar, descr, cp, allow, t, eid))
        else:
            eid = db.uid()
            db.execute("INSERT INTO experts(id,name,avatar,descr,copy_policy,allow_download,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)", (eid, name, avatar, descr, cp, allow, t, t))
            added_e += 1
        if not first_id:
            first_id = eid
        for sk in (ex.get("skills") or []):
            slug = _norm_slug(sk.get("slug") or sk.get("name") or sk.get("name_cn") or "")
            if not slug:
                continue
            old = db.one("SELECT * FROM skills WHERE expert_id=? AND slug=?", (eid, slug))
            d = {
                "descr": str(sk.get("descr") or "").strip()[:2000],
                "name_cn": str(sk.get("name_cn") or sk.get("name") or "").strip()[:80],
                "name_en": str(sk.get("name_en") or "").strip()[:80],
                "brief_cn": str(sk.get("brief_cn") or "").strip()[:2000],
                "brief_en": str(sk.get("brief_en") or "").strip()[:2000],
                "emoji": str(sk.get("emoji") or "").strip()[:16],
                "source": str(sk.get("source") or "官方专家").strip()[:40],
                "skill_md": str(sk.get("skill_md") or "").strip("\n"),
                "readme": str(sk.get("readme") or "")[:8000],
                "meta_extra": "",
            }
            meta_raw = str(sk.get("meta_extra") or "").strip()
            if meta_raw:
                try:
                    if isinstance(json.loads(meta_raw), dict):
                        d["meta_extra"] = meta_raw[:4000]
                except Exception:
                    pass
            files_extra = "[]"
            if isinstance(sk.get("files"), list) and sk.get("files"):
                try:
                    ex = [{"name": str(f.get("name") or ""), "content": str(f.get("content") or "")} for f in sk.get("files") if isinstance(f, dict) and f.get("name")]
                    if ex:
                        files_extra = json.dumps(ex, ensure_ascii=False)
                except Exception:
                    files_extra = "[]"
            d["files_extra"] = files_extra
            d["skill_md"] = _skill_md_text({"slug": slug, **d})
            if old and not overwrite:
                skipped_s += 1
                continue
            if old:
                db.execute(
                    "UPDATE skills SET descr=?, name_cn=?, name_en=?, brief_cn=?, brief_en=?, emoji=?, source=?, skill_md=?, readme=?, meta_extra=?, files_extra=?, updated_at=? WHERE id=?",
                    (d["descr"], d["name_cn"], d["name_en"], d["brief_cn"], d["brief_en"], d["emoji"], d["source"], d["skill_md"], d["readme"], d["meta_extra"], d["files_extra"], t, old["id"]),
                )
                updated_s += 1
            else:
                db.execute(
                    "INSERT INTO skills(id,expert_id,slug,descr,name_cn,name_en,brief_cn,brief_en,emoji,source,skill_md,readme,meta_extra,files_extra,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (db.uid(), eid, slug, d["descr"], d["name_cn"], d["name_en"], d["brief_cn"], d["brief_en"], d["emoji"], d["source"], d["skill_md"], d["readme"], d["meta_extra"], d["files_extra"], t, t),
                )
                added_s += 1
    return {"ok": True, "source": src, "experts_added": added_e, "experts_skipped": skipped_e,
            "skills_added": added_s, "skills_updated": updated_s, "skills_skipped": skipped_s, "first_expert_id": first_id}


@router.post("/api/experts")
async def create_expert(req: Request):
    b = await req.json()
    name = (b.get("name") or "").strip() or "新专家"
    eid = db.uid()
    t = int(db.now())
    avatar = (b.get("avatar") or "").strip()
    if len(avatar) > 3_000_000:
        raise HTTPException(400, "头像图片过大（不超过 5MB）")
    db.execute(
        "INSERT INTO experts(id,name,avatar,descr,copy_policy,allow_download,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        (
            eid, name[:60], avatar, (b.get("descr") or "").strip()[:4000],
            b.get("copy_policy") if b.get("copy_policy") in ("copy", "readonly", "forbid") else "copy",
            1 if b.get("allow_download", 1) else 0, t, t,
        ),
    )
    return _public_expert(db.one("SELECT * FROM experts WHERE id=?", (eid,)))


@router.patch("/api/experts/{eid}")
async def update_expert(eid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM experts WHERE id=?", (eid,))
    if not old:
        raise HTTPException(404, "专家不存在")
    name = (b.get("name", old.get("name")) or old.get("name") or "").strip()[:60] or "未命名专家"
    descr = b.get("descr", old.get("descr") or "")
    avatar = b.get("avatar", old.get("avatar") or "")
    if len(avatar or "") > 3_000_000:
        raise HTTPException(400, "头像图片过大（不超过 5MB）")
    cp = b.get("copy_policy", old.get("copy_policy") or "copy")
    if cp not in ("copy", "readonly", "forbid"):
        cp = "copy"
    allow = b.get("allow_download", old.get("allow_download"))
    db.execute(
        "UPDATE experts SET name=?, descr=?, avatar=?, copy_policy=?, allow_download=?, updated_at=? WHERE id=?",
        (name, (descr or "")[:4000], avatar or "", cp, 1 if allow else 0, int(db.now()), eid),
    )
    return _public_expert(db.one("SELECT * FROM experts WHERE id=?", (eid,)))


@router.delete("/api/experts/{eid}")
def delete_expert(eid: str):
    db.execute("DELETE FROM skills WHERE expert_id=?", (eid,))
    db.execute("DELETE FROM experts WHERE id=?", (eid,))
    return {"ok": True}


# ---------------- 技能 ----------------
@router.get("/api/skills")
def list_all_skills():
    """全部专家携带的技能（首页 Agent 技能面板引用：来自「专家SKILL」页的技能）。"""
    rows = db.query(
        "SELECT s.*, e.name AS expert_name FROM skills s LEFT JOIN experts e ON e.id=s.expert_id "
        "ORDER BY e.created_at, e.rowid, s.created_at, s.rowid"
    ) or []
    out = []
    for r in rows:
        d = _public_skill(r)
        d["expert_name"] = r.get("expert_name") or ""
        out.append(d)
    return out


@router.get("/api/experts/{eid}/skills")
def list_skills(eid: str):
    rows = db.query("SELECT * FROM skills WHERE expert_id=? ORDER BY created_at, rowid", (eid,)) or []
    return [_public_skill(r) for r in rows]


@router.post("/api/experts/{eid}/skills")
async def create_skill(eid: str, req: Request):
    e = db.one("SELECT id FROM experts WHERE id=?", (eid,))
    if not e:
        raise HTTPException(404, "专家不存在")
    b = await req.json()
    raw_name = (b.get("slug") or b.get("name") or "").strip()
    slug = _norm_slug(raw_name)
    if not slug:
        raise HTTPException(400, "请填写技能名称")
    descr = (b.get("descr") or "").strip()
    if db.one("SELECT id FROM skills WHERE expert_id=? AND slug=?", (eid, slug)):
        raise HTTPException(400, f"技能「{slug}」已存在")
    t = int(db.now())
    sid = db.uid()
    skill_md = (b.get("skill_md") or "").strip("\n")
    data = {
        "id": sid, "expert_id": eid, "slug": slug, "descr": descr[:2000],
        "name_cn": (b.get("name_cn") or "").strip()[:80],
        "name_en": (b.get("name_en") or "").strip()[:80],
        "brief_cn": (b.get("brief_cn") or "").strip()[:2000],
        "brief_en": (b.get("brief_en") or "").strip()[:2000],
        "emoji": (b.get("emoji") or "").strip()[:16],
        "source": (b.get("source") or "专家Skill").strip()[:40],
        "skill_md": skill_md, "readme": "", "meta_extra": "",
    }
    extra_raw = (b.get("meta_extra") or "").strip()
    if extra_raw:
        try:
            if isinstance(json.loads(extra_raw), dict):
                data["meta_extra"] = extra_raw[:4000]
        except Exception:
            pass
    data["skill_md"] = _skill_md_text(data)
    db.execute(
        "INSERT INTO skills(id,expert_id,slug,descr,name_cn,name_en,brief_cn,brief_en,emoji,source,skill_md,readme,meta_extra,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            sid, eid, slug, data["descr"], data["name_cn"], data["name_en"], data["brief_cn"], data["brief_en"],
            data["emoji"], data["source"], data["skill_md"], data["readme"], data["meta_extra"], t, t,
        ),
    )
    db.execute("UPDATE experts SET updated_at=? WHERE id=?", (t, eid))
    return _public_skill(db.one("SELECT * FROM skills WHERE id=?", (sid,)), True)


@router.get("/api/skills/{sid}")
def get_skill(sid: str):
    s = db.one("SELECT * FROM skills WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "技能不存在")
    return _public_skill(s, True)


@router.patch("/api/skills/{sid}")
async def update_skill(sid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM skills WHERE id=?", (sid,))
    if not old:
        raise HTTPException(404, "技能不存在")
    slug = _norm_slug(b.get("slug", old.get("slug"))) or old.get("slug")
    if slug != old.get("slug") and db.one("SELECT id FROM skills WHERE expert_id=? AND slug=? AND id<>?", (old.get("expert_id"), slug, sid)):
        raise HTTPException(400, f"技能「{slug}」已存在")
    data = {
        "slug": slug,
        "descr": (b.get("descr", old.get("descr")) or "").strip()[:2000],
        "name_cn": (b.get("name_cn", old.get("name_cn")) or "").strip()[:80],
        "name_en": (b.get("name_en", old.get("name_en")) or "").strip()[:80],
        "brief_cn": (b.get("brief_cn", old.get("brief_cn")) or "").strip()[:2000],
        "brief_en": (b.get("brief_en", old.get("brief_en")) or "").strip()[:2000],
        "emoji": (b.get("emoji", old.get("emoji")) or "").strip()[:16],
        "source": (b.get("source", old.get("source")) or "专家Skill").strip()[:40],
    }
    md = b.get("skill_md")
    if md is None:
        md = old.get("skill_md") or ""
    data["skill_md"] = _with_fm(md, data["slug"], data["descr"])
    readme = b.get("readme")
    if readme is None:
        readme = old.get("readme") or ""
    meta_extra = b.get("meta_extra", old.get("meta_extra") or "") or ""
    meta_extra = meta_extra.strip()
    if meta_extra:
        try:
            if not isinstance(json.loads(meta_extra), dict):
                meta_extra = ""
        except Exception:
            raise HTTPException(400, "Metadata 需要是合法的 JSON 对象")
    db.execute(
        "UPDATE skills SET slug=?, descr=?, name_cn=?, name_en=?, brief_cn=?, brief_en=?, emoji=?, source=?, skill_md=?, readme=?, meta_extra=?, updated_at=? WHERE id=?",
        (
            data["slug"], data["descr"], data["name_cn"], data["name_en"], data["brief_cn"], data["brief_en"],
            data["emoji"], data["source"], data["skill_md"], readme or "", meta_extra[:4000], int(db.now()), sid,
        ),
    )
    db.execute("UPDATE experts SET updated_at=? WHERE id=?", (int(db.now()), old.get("expert_id")))
    return _public_skill(db.one("SELECT * FROM skills WHERE id=?", (sid,)), True)


@router.delete("/api/skills/{sid}")
def delete_skill(sid: str):
    db.execute("DELETE FROM skills WHERE id=?", (sid,))
    return {"ok": True}


# ---------------- 导入 ----------------
def _read_zip_texts(data: bytes):
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except Exception:
        raise HTTPException(400, "ZIP 文件无法解析")
    files = {}
    for info in z.infolist():
        name = info.filename.replace("\\", "/")
        if info.is_dir() or name.startswith("__MACOSX/") or "/._" in name or name.endswith(".DS_Store"):
            continue
        if info.file_size > 2 * 1024 * 1024:
            continue
        try:
            files[name] = z.read(info).decode("utf-8", "ignore")
        except Exception:
            continue
    if not files:
        raise HTTPException(400, "ZIP 中没有可读取的文件")
    return files


def _pick_root(files):
    """找到 SKILL.md 所在的最浅目录作为技能根目录。"""
    best = None
    for name in files:
        base = name.rsplit("/", 1)[-1].lower()
        if base == "skill.md":
            depth = name.count("/")
            if best is None or depth < best[0]:
                best = (depth, name.rsplit("/", 1)[0] if "/" in name else "")
    return best


def _all_roots(files):
    """找出所有独立的技能根目录（含 SKILL.md；嵌套在已选根目录内的忽略）。"""
    roots = sorted({ (name.rsplit("/", 1)[0] if "/" in name else "") for name in files if name.rsplit("/", 1)[-1].lower() == "skill.md" },
                   key=lambda x: (x.count("/") if x else -1, x))
    out = []
    for r in roots:
        if any(p == "" or r == p or r.startswith(p + "/") for p in out):
            continue
        out.append(r)
    return out


def _assert_public_url(u: str):
    """SSRF 防护：仅允许公网 http(s) 地址，拒绝本机 / 内网 / 链路本地地址。"""
    import ipaddress, socket
    from urllib.parse import urlparse
    p = urlparse(u)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise HTTPException(400, "请输入以 http(s):// 开头的技能 URL")
    try:
        infos = socket.getaddrinfo(p.hostname, p.port or (443 if p.scheme == "https" else 80))
    except Exception:
        raise HTTPException(400, "无法解析该域名")
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except Exception:
            continue
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise HTTPException(400, "不支持访问本机或内网地址")


def _fetch_url_files(url: str):
    """从 URL 抓取技能文件：支持 GitHub tree/blob 链接、raw 链接与直链 SKILL.md。"""
    u = url.strip()
    m = re.match(r"^https?://github\.com/([^/]+)/([^/]+)/tree/([^/]+)/(.+?)/?$", u)
    if m:
        owner, repo, branch, path = m.groups()
        base = f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}/"
        files = {}
        for fn in ("SKILL.md", "README.md", "_meta.json", "meta.json"):
            try:
                req = urllib.request.Request(base + fn, headers={"User-Agent": "aistudio-skills/1.0"})
                with urllib.request.urlopen(req, timeout=15) as r:
                    files[path + "/" + fn] = r.read(2 * 1024 * 1024).decode("utf-8", "ignore")
            except Exception:
                continue
        if not any(k.lower().endswith("skill.md") for k in files):
            raise HTTPException(400, "该 GitHub 地址下未找到 SKILL.md")
        return files
    m = re.match(r"^https?://github\.com/([^/]+)/([^/]+)/blob/(.+)$", u)
    if m:
        owner, repo, rest = m.groups()
        raw = f"https://raw.githubusercontent.com/{owner}/{repo}/{rest}"
        try:
            req = urllib.request.Request(raw, headers={"User-Agent": "aistudio-skills/1.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                data = r.read(2 * 1024 * 1024)
        except Exception as e:
            raise HTTPException(400, f"无法访问该 URL：{e}")
        text = data.decode("utf-8", "ignore")
        return {"SKILL.md": text}
    if not re.match(r"^https?://", u):
        raise HTTPException(400, "请输入以 http(s):// 开头的技能 URL")
    _assert_public_url(u)
    try:
        req = urllib.request.Request(u, headers={"User-Agent": "aistudio-skills/1.0"})
        with urllib.request.urlopen(req, timeout=15) as r:
            data = r.read(4 * 1024 * 1024)
    except Exception as e:
        raise HTTPException(400, f"无法访问该 URL：{e}")
    if data[:2] == b"PK":
        files = _read_zip_texts(data)
        if not _all_roots(files):
            raise HTTPException(400, "下载的 ZIP 中未找到 SKILL.md")
        return files
    text = data.decode("utf-8", "ignore")
    tail = u.split("?", 1)[0].rsplit("/", 1)[-1].lower()
    folder = u.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1] or "imported-skill"
    if tail == "skill.md":
        return {"SKILL.md": text}
    return {folder + "/SKILL.md": text}


def _skill_from_files(files, root=None):
    pre = None
    if root is None:
        best = _pick_root(files)
        if best:
            pre = (best[1] + "/") if best[1] else ""
        else:
            # 没有 SKILL.md 时，取任意 markdown/meta 作为根
            cand = sorted(files.keys(), key=lambda k: k.count("/"))[0]
            pre = (cand.rsplit("/", 1)[0] + "/") if "/" in cand else ""
    else:
        pre = (root + "/") if root else ""
    sub = {k[len(pre):]: v for k, v in files.items() if k.startswith(pre)}
    skill_md = sub.get("SKILL.md") or sub.get("skill.md") or ""
    readme = sub.get("README.md") or sub.get("readme.md") or ""
    meta_raw = sub.get("_meta.json") or sub.get("meta.json") or ""
    meta = {}
    if meta_raw:
        try:
            meta = json.loads(meta_raw) or {}
        except Exception:
            meta = {}
    fm, body = _parse_frontmatter(skill_md)
    dirname = pre.strip("/").rsplit("/", 1)[-1] if pre else ""
    raw_name = (
        (meta.get("slug") if isinstance(meta, dict) else "")
        or (meta.get("name") if isinstance(meta, dict) else "")
        or fm.get("name")
        or dirname
        or "imported-skill"
    )
    slug = _norm_slug(raw_name) or ("imported-skill-" + db.uid(4))
    descr = (
        (meta.get("description") if isinstance(meta, dict) else "")
        or fm.get("description")
        or _first_para(skill_md)
        or ""
    )
    dn = meta.get("display_name") if isinstance(meta, dict) else None
    br = meta.get("brief") if isinstance(meta, dict) else None
    fm_name = (fm.get("name") or "").strip()
    fm_disp = (fm.get("displayName") or fm.get("display_name") or "").strip()
    has_cjk = lambda x: bool(re.search(r"[\u4e00-\u9fff]", x or ""))
    name_cn = (
        (dn.get("zh") if isinstance(dn, dict) else (dn if isinstance(dn, str) else ""))
        or fm.get("name_cn") or fm_disp
        or (fm_name if has_cjk(fm_name) and _norm_slug(fm_name) != slug else "")
        or ""
    )
    name_en = (
        (dn.get("en") if isinstance(dn, dict) else "")
        or fm.get("name_en")
        or (fm_name if fm_name and not has_cjk(fm_name) and _norm_slug(fm_name) != slug else "")
        or ""
    )
    brief_cn = (br.get("zh") if isinstance(br, dict) else (br if isinstance(br, str) else "")) or fm.get("brief_cn") or ""
    brief_en = (br.get("en") if isinstance(br, dict) else "") or fm.get("brief_en") or ""
    emoji = (meta.get("emoji") if isinstance(meta, dict) else "") or fm.get("emoji") or ""
    if not skill_md and body.strip():
        skill_md = body
    # 保留技能目录附带的其余文件（references / scripts / assets 等）
    std = {"skill.md", "readme.md", "_meta.json", "meta.json"}
    extras = []
    total = 0
    for k in sorted(sub.keys()):
        if k.rsplit("/", 1)[-1].lower() in std:
            continue
        c = sub[k] or ""
        if total + len(c) > 3_000_000 or len(extras) >= 300:
            break
        extras.append({"name": k, "content": c})
        total += len(c)
    meta_extra = {}
    if isinstance(meta, dict):
        meta_extra = {k: v for k, v in meta.items() if k not in ("name", "description", "emoji", "display_name", "brief", "source", "slug")}
    return {
        "slug": slug, "descr": (descr or "")[:2000],
        "name_cn": (name_cn or "")[:80], "name_en": (name_en or "")[:80],
        "brief_cn": (brief_cn or "")[:2000], "brief_en": (brief_en or "")[:2000],
        "emoji": (emoji or "")[:16], "source": "导入", "skill_md": skill_md, "readme": readme,
        "files_extra": json.dumps(extras, ensure_ascii=False),
        "meta_extra": (json.dumps(meta_extra, ensure_ascii=False) if meta_extra else ""),
        "_root": pre.strip("/"),
    }


def _import_one(eid, sk, overwrite):
    slug = _norm_slug(sk.get("slug"))
    if not slug:
        return {"ok": False, "skipped": True, "slug": sk.get("slug") or "", "message": "无法解析技能名称"}
    sk["slug"] = slug
    if not (sk.get("skill_md") or "").strip():
        sk["skill_md"] = _skill_md_text(sk)
    t = int(db.now())
    old = db.one("SELECT * FROM skills WHERE expert_id=? AND slug=?", (eid, slug))
    if old and not overwrite:
        return {"ok": False, "skipped": True, "slug": slug, "message": f"已存在同名技能「{slug}」，已跳过"}
    files_extra = sk.get("files_extra") or "[]"
    meta_extra = sk.get("meta_extra") or ""
    if old:
        db.execute(
            "UPDATE skills SET descr=?, name_cn=?, name_en=?, brief_cn=?, brief_en=?, emoji=?, source=?, skill_md=?, readme=?, meta_extra=?, files_extra=?, updated_at=? WHERE id=?",
            (sk["descr"], sk["name_cn"], sk["name_en"], sk["brief_cn"], sk["brief_en"], sk["emoji"], sk["source"], sk["skill_md"], sk["readme"], meta_extra[:4000], files_extra, t, old["id"]),
        )
        sid = old["id"]
        updated = True
    else:
        sid = db.uid()
        db.execute(
            "INSERT INTO skills(id,expert_id,slug,descr,name_cn,name_en,brief_cn,brief_en,emoji,source,skill_md,readme,meta_extra,files_extra,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (sid, eid, slug, sk["descr"], sk["name_cn"], sk["name_en"], sk["brief_cn"], sk["brief_en"], sk["emoji"], sk["source"], sk["skill_md"], sk["readme"], meta_extra[:4000], files_extra, t, t),
        )
        updated = False
    return {"ok": True, "updated": updated, "slug": slug, "skill": _public_skill(db.one("SELECT * FROM skills WHERE id=?", (sid,)), True)}


@router.post("/api/experts/{eid}/skills/import")
async def import_skill(eid: str, req: Request):
    e = db.one("SELECT id FROM experts WHERE id=?", (eid,))
    if not e:
        raise HTTPException(404, "专家不存在")
    b = await req.json()
    overwrite = bool(b.get("overwrite"))
    mode = b.get("mode") or "url"
    if mode == "zip":
        raw = b.get("data") or ""
        if "," in raw and raw.strip().startswith("data:"):
            raw = raw.split(",", 1)[1]
        try:
            data = base64.b64decode(raw)
        except Exception:
            raise HTTPException(400, "ZIP 数据无效")
        files = _read_zip_texts(data)
    else:
        url = (b.get("url") or "").strip()
        if not url:
            raise HTTPException(400, "请输入技能 URL")
        files = _fetch_url_files(url)
    roots = _all_roots(files)
    if not roots:
        # 没有任何 SKILL.md：退化为单技能（取最浅文件所在目录）
        roots = [None]
    results = []
    for root in roots:
        try:
            sk = _skill_from_files(files, root)
            res = _import_one(eid, sk, overwrite)
        except Exception as ex:
            res = {"ok": False, "skipped": True, "slug": root or "", "message": f"导入失败：{ex}"}
        if root is not None:
            res["root"] = root
        res.pop("skill", None)
        results.append(res)
    done = [r for r in results if r.get("ok")]
    skipped = [r for r in results if not r.get("ok")]
    t = int(db.now())
    db.execute("UPDATE experts SET updated_at=? WHERE id=?", (t, eid))
    if not done:
        msg = skipped[0].get("message") if len(skipped) == 1 else f"{len(skipped)} 个技能已存在同名，已跳过"
        return {"ok": False, "count": 0, "total": len(results), "updated": False, "skipped": len(skipped), "results": results, "message": msg}
    first = db.one("SELECT * FROM skills WHERE expert_id=? AND slug=?", (eid, done[0]["slug"]))
    return {
        "ok": True, "count": len(done), "total": len(results),
        "updated": any(r.get("updated") for r in done), "skipped": len(skipped),
        "results": results, "skill": _public_skill(first, True),
        "message": f"已导入 {len(done)} 个技能" + (f"，跳过 {len(skipped)} 个重名" if skipped else ""),
    }


# ---------------- 导出 ----------------
def _zip_bytes(skills):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for s in skills:
            for f in _files_of(s):
                z.writestr(f"{s.get('slug') or 'skill'}/{f['name']}", f["content"])
    return buf.getvalue()


@router.get("/api/experts/{eid}/export")
def export_expert(eid: str):
    e = db.one("SELECT * FROM experts WHERE id=?", (eid,))
    if not e:
        raise HTTPException(404, "专家不存在")
    rows = db.query("SELECT * FROM skills WHERE expert_id=? ORDER BY created_at, rowid", (eid,)) or []
    data = _zip_bytes(rows)
    fn = quote((e.get("name") or "skills").strip() + ".zip")
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{fn}"})


@router.get("/api/skills/{sid}/download")
def download_skill(sid: str):
    s = db.one("SELECT * FROM skills WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "技能不存在")
    data = _zip_bytes([s])
    fn = quote((s.get("slug") or "skill") + ".zip")
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{fn}"})


# ---------------- AI 润色 ----------------
_POLISH_ROLE = "你是 AI 创作平台的文案与提示词编辑助手。只输出润色/生成后的正文本身，不要解释、不要编号、不要包裹引号。"

_POLISH_GUIDE = {
    "expert_desc": "请把下面这段「专家/技能包」描述润色为 60-140 字中文简介：说明这个专家能做什么、擅长哪些任务、适合什么场景。保持原意，语言自然专业。",
    "skill_desc": "请把下面这段「技能」描述润色为 60-140 字中文：说明该技能在什么情境下被触发、能解决什么问题。第一人称技能口吻或客观说明均可，语言精炼专业。",
    "display_name": "请根据技能名称与描述，生成一个简洁的中文展示名称（4-14 个字，不要重复英文原名，不要引号）。",
    "brief": "请根据技能名称与描述，写一段 60-120 字的中文简短描述，用于技能卡片展示，语言简洁吸引人。",
}


@router.post("/api/skills/polish")
async def polish(req: Request):
    b = await req.json()
    kind = b.get("kind") or "skill_desc"
    text = (b.get("text") or "").strip()
    name = (b.get("name") or "").strip()
    lang = "英文" if (b.get("lang") or "zh") == "en" else "中文"
    pp = (db.get_setting("purposes", {}) or {}).get("agent") or {}
    if not pp.get("provider_id"):
        raise HTTPException(400, "未配置 AGENT 模式通用接口（仅支持 API 模型），无法 AI 润色")
    provider, model = llm.resolve_agent_llm(pp.get("provider_id"), pp.get("model"))
    if not provider or not model:
        raw_p = llm.get_provider(pp.get("provider_id"))
        if raw_p and llm.is_local_url(raw_p.get("base_url")):
            raise HTTPException(400, "AGENT 模式只能使用 API 模型，不能使用本机模型或内网地址：请到「接口配置 → AGENT 模式通用接口」改选公网 API 服务商")
        raise HTTPException(400, "AGENT 模式通用接口未配置模型")
    _tid_pl = _llm_task(b.get("project_id") or "", "polish", "AI 润色：" + (name or text or kind).strip()[:26], {"kind": kind})
    guide = _POLISH_GUIDE.get(kind) or _POLISH_GUIDE["skill_desc"]
    prompt = (
        f"{guide}\n输出语言：{lang}。\n技能/专家名称：{name or '（未填写）'}\n"
        f"原文：{text or '（空，请根据名称生成）'}"
    )
    try:
        out = await llm.chat_once(
            provider, model,
            [{"role": "system", "content": _POLISH_ROLE}, {"role": "user", "content": prompt}],
            temperature=0.5, max_tokens=500,
        )
    except Exception as e:
        _llm_fail(_tid_pl, f"AI 润色失败：{str(e)[:200]}")
        raise HTTPException(502, f"AI 润色失败：{e}")
    t = (out or "").strip()
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z]*\n?|\n?```$", "", t).strip()
    _llm_done(_tid_pl, {"chars": len(t)})
    return {"text": t.strip('"“”')}
