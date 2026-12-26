"""项目 ↔ 项目库联动。

- 每个项目自动拥有一个同名项目库（kb_bases.project_id）。
- 剧本/小说（scripts）→ 项目库「剧本」/「小说」文件夹下的同名 .md（按项目类别自动判断）。
- 分镜（shots）→「分镜」文件夹下 `<剧本名>-分镜.md`。
- 素材（assets）→「素材」文件夹下 `素材清单.md`。
- 项目库文档内容变更（编辑 / 对话存入 / 回滚）若关联了项目剧本，则回写 scripts 表。
- 文档每次变更前保存旧版本（kb_doc_versions，每文档保留最近 20 条）。
"""
import os
import re
import time

from . import db

FOLDER_SCRIPT = "剧本"
FOLDER_NOVEL = "小说"
FOLDER_STORYBOARD = "分镜"
FOLDER_ASSET = "素材"

_SCENE_RE = re.compile(r"(场景\s*\d|^\s*第[一二三四五六七八九十百千0-9]+场|^\s*(?:内景|外景)|^\s*(?:INT\.|EXT\.)|△)", re.M)
_DIALOG_RE = re.compile(r"^[^\n：:]{1,12}(?:（[^）]*）|\([^)]*\))?[:：]", re.M)
_CHAPTER_RE = re.compile(r"第[一二三四五六七八九十百千0-9]+章")


def _now():
    return int(db.now())


def _ext(name):
    return (os.path.splitext(name or "")[1] or "").lstrip(".").lower()


def _chunks(text):
    t = (text or "").strip()
    if not t:
        return 0
    return max(1, (len(t) + 499) // 500)


# ---------------- 卷文档（每50集一卷）辅助 ----------------
_CN_DIG = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_VOL_RANGE_RE = re.compile(r"第\s*(\d{1,3})\s*[-~—至到]\s*(\d{1,3})\s*[集话回章]")
_VOL_SEC_RE = re.compile(r"^##\s*第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]")


def _cn_int(s):
    s = (s or "").strip()
    if s.isdigit():
        return int(s)
    n = cur = 0
    for ch in s:
        if ch == "十":
            n += (cur or 1) * 10
            cur = 0
        elif ch == "百":
            n += (cur or 1) * 100
            cur = 0
        elif ch in _CN_DIG:
            cur = _CN_DIG[ch]
    return n + cur


def _ep_of_title(title):
    m = re.search(r"第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]", title or "")
    return _cn_int(m.group(1)) if m else 0


def _vol_range(name):
    m = _VOL_RANGE_RE.search(name or "")
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


def _find_vol_doc(kb_id, kind, ep):
    if not kb_id or ep <= 0:
        return None
    for d in (db.query("SELECT * FROM kb_docs WHERE kb_id=? AND COALESCE(kind,'')=? ORDER BY created_at", (kb_id, kind)) or []):
        a, b = _vol_range(d.get("name") or "")
        if a > 0 and a <= ep <= b:
            return d
    return None


def _vol_split(content):
    head, sections, cur, buf = [], {}, None, []
    for ln in (content or "").replace("\r", "").split("\n"):
        m = _VOL_SEC_RE.match(ln.strip())
        if m:
            if cur is not None:
                sections[cur] = "\n".join(buf).strip()
            cur = _cn_int(m.group(1))
            buf = [ln]
        elif cur is None:
            head.append(ln)
        else:
            buf.append(ln)
    if cur is not None:
        sections[cur] = "\n".join(buf).strip()
    return "\n".join(head).strip(), sections


def _vol_save(vol_doc, sections, source="project-sync"):
    content = "\n\n".join(sections[e].strip() for e in sorted(sections)).strip() + "\n"
    save_version(vol_doc, source)
    t = _now()
    db.execute("UPDATE kb_docs SET content=?, size=?, chunks=?, status='就绪', updated_at=? WHERE id=?",
               (content, len(content.encode("utf-8")), _chunks(content), t, vol_doc["id"]))
    db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (t, vol_doc.get("kb_id") or ""))
    return content


def _vol_upsert(vol_doc, ep, sub, body, kind):
    _h, sections = _vol_split(vol_doc.get("content") or "")
    unit = "章" if kind == "novel" else "集"
    h = f"## 第{ep}{unit}" + (f" {sub}" if sub else "")
    sections[ep] = (h + "\n\n" + (body or "").strip()).strip()
    return _vol_save(vol_doc, sections)


def _vol_remove(vol_doc, ep):
    _h, sections = _vol_split(vol_doc.get("content") or "")
    if ep in sections:
        sections.pop(ep, None)
        return _vol_save(vol_doc, sections)
    return None


def _del_doc_rows(doc_ids):
    for did in doc_ids or []:
        if not did:
            continue
        try:
            db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (did,))
        except Exception:
            pass
        db.execute("DELETE FROM kb_docs WHERE id=?", (did,))


def _pname(pid):
    p = db.one("SELECT id, name FROM projects WHERE id=?", (pid,)) or {}
    return (p.get("name") or "未命名项目").strip()


def detect_kind(pid, name=""):
    """项目类别：novel（小说）/ script（剧本）。优先名称，其次内容格式。"""
    nm = name or ""
    if "小说" in nm:
        return "novel"
    if "剧本" in nm:
        return "script"
    rows = db.query("SELECT title, content FROM scripts WHERE project_id=? ORDER BY rowid LIMIT 3", (pid,)) or []
    text = "\n".join(((r.get("title") or "") + "\n" + (r.get("content") or "")) for r in rows)
    if len(text.strip()) < 20:
        try:
            o = db.get_setting("outline_" + pid, {}) or {}
            if isinstance(o, dict):
                text += "\n" + "\n".join(str(v or "") for v in o.values())
        except Exception:
            pass
    if len(text.strip()) < 20:
        return "script"
    scene = len(_SCENE_RE.findall(text))
    dialog = len(_DIALOG_RE.findall(text))
    chapter = len(_CHAPTER_RE.findall(text))
    if scene >= 2 or (scene >= 1 and dialog >= 2):
        return "script"
    if chapter >= 1:
        return "novel"
    if scene == 0 and dialog <= 2:
        return "novel"
    return "script"


# ---------------- 项目库 / 文件夹 ----------------
def ensure_project_kb(pid, name=None):
    """获取（或创建）项目的同名项目库 id。"""
    pid = (pid or "").strip()
    if not pid:
        return ""
    kb = db.one("SELECT id FROM kb_bases WHERE project_id=?", (pid,))
    if kb:
        return kb["id"]
    nm = ((name or _pname(pid)) or "未命名项目").strip()[:80] or "未命名项目"
    same = db.one("SELECT * FROM kb_bases WHERE name=? AND COALESCE(project_id,'')='' ORDER BY created_at LIMIT 1", (nm,))
    t = _now()
    if same:
        # 已有同名且未绑定的项目库：直接关联，不重复创建
        db.execute("UPDATE kb_bases SET project_id=?, updated_at=? WHERE id=?", (pid, t, same["id"]))
        return same["id"]
    kid = db.uid()
    db.execute(
        "INSERT INTO kb_bases(id,name,description,creator,enabled,project_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        (kid, nm, "", "我", 1, pid, t, t),
    )
    return kid


def _folder(kb_id, path):
    """按路径获取或创建文件夹（支持 '分镜/第1集' 多级），返回末级 folder_id。"""
    parent = ""
    fid = ""
    for part in [p.strip() for p in str(path or "").split("/") if p.strip()]:
        row = db.one("SELECT id FROM kb_folders WHERE kb_id=? AND COALESCE(parent_id,'')=? AND name=?", (kb_id, parent, part))
        if row:
            fid = row["id"]
        else:
            fid = db.uid()
            db.execute("INSERT INTO kb_folders(id,kb_id,parent_id,name,created_at) VALUES(?,?,?,?,?)", (fid, kb_id, parent, part[:60], _now()))
        parent = fid
    return fid


# ---------------- 版本 ----------------
def save_version(doc, source=""):
    """保存文档当前内容为历史版本（相同内容不重复存，每文档保留最近 20 条）。"""
    if not doc or not doc.get("id"):
        return
    content = doc.get("content") or ""
    name = doc.get("name") or ""
    if not content.strip() and not name:
        return
    last = db.one("SELECT * FROM kb_doc_versions WHERE doc_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (doc["id"],))
    if last and (last.get("content") or "") == content and (last.get("name") or "") == name:
        return
    db.execute(
        "INSERT INTO kb_doc_versions(id,doc_id,kb_id,name,content,source,created_at) VALUES(?,?,?,?,?,?,?)",
        (db.uid(), doc["id"], doc.get("kb_id") or "", name, content, source or doc.get("source") or "", _now()),
    )
    rows = db.query("SELECT id FROM kb_doc_versions WHERE doc_id=? ORDER BY created_at DESC, rowid DESC", (doc["id"],)) or []
    for r in rows[20:]:
        db.execute("DELETE FROM kb_doc_versions WHERE id=?", (r["id"],))


# ---------------- 文档 upsert ----------------
def _upsert_doc(kb_id, folder_id, name, content, project_id="", script_id="", kind="", source="project"):
    """按 (script_id + kind) 或 (文件夹 + 名称) 匹配已有文档，更新或新建。返回 (doc_id, changed)。"""
    content = content or ""
    name = (name or "未命名.md").strip()[:120] or "未命名.md"
    doc = None
    if script_id and kind:
        doc = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND script_id=? AND kind=? LIMIT 1", (kb_id, script_id, kind))
    if not doc:
        doc = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND COALESCE(folder_id,'')=? AND name=? LIMIT 1", (kb_id, folder_id or "", name))
    t = _now()
    if doc:
        if (doc.get("name") or "") != name:
            other = db.one("SELECT id FROM kb_docs WHERE kb_id=? AND COALESCE(folder_id,'')=? AND name=? AND id<>?", (kb_id, folder_id or "", name, doc["id"]))
            if other:
                base, ext = os.path.splitext(name)
                name = f"{base} ({doc['id'][:4]}){ext or '.md'}"
        if ((doc.get("content") or "") == content and (doc.get("name") or "") == name
                and (doc.get("folder_id") or "") == (folder_id or "")
                and (doc.get("script_id") or "") == (script_id or "")):
            return doc["id"], False
        save_version(doc, source)
        db.execute(
            "UPDATE kb_docs SET folder_id=?, name=?, ext=?, size=?, chunks=?, status=?, content=?, project_id=?, script_id=?, kind=?, source=?, updated_at=? WHERE id=?",
            (
                folder_id or "", name, _ext(name), len(content.encode("utf-8")), _chunks(content), "就绪", content,
                project_id or doc.get("project_id") or "", script_id or doc.get("script_id") or "",
                kind or doc.get("kind") or "", source, t, doc["id"],
            ),
        )
        return doc["id"], True
    # 新建：同文件夹重名时加序号
    final = name
    other = db.one("SELECT id FROM kb_docs WHERE kb_id=? AND COALESCE(folder_id,'')=? AND name=?", (kb_id, folder_id or "", final))
    if other:
        base, ext = os.path.splitext(name)
        final = f"{base} ({db.uid(4)}){ext or '.md'}"
    did = db.uid()
    db.execute(
        "INSERT INTO kb_docs(id,kb_id,folder_id,name,ext,size,chunks,status,content,project_id,script_id,kind,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (did, kb_id, folder_id or "", final, _ext(final), len(content.encode("utf-8")), _chunks(content), "就绪", content,
         project_id or "", script_id or "", kind or "", source, t, t),
    )
    return did, True


# ---------------- 项目 → 项目库 ----------------
def sync_script(script_id):
    """把项目中的一个剧本/小说同步到同名项目库（剧本/小说 文件夹）。"""
    s = db.one("SELECT * FROM scripts WHERE id=?", (script_id,))
    if not s:
        return
    pid = s.get("project_id") or ""
    if not pid:
        return
    # fix-F7: 剧本内容为空 → 不往项目库同步（否则生成 0 字节空壳 .md）；若历史遗留则清掉
    if not str(s.get("content") or "").strip():
        try:
            delete_script_docs(script_id)
        except Exception:
            pass
        return
    kb_id = ensure_project_kb(pid)
    kind = detect_kind(pid, _pname(pid))
    title = (s.get("title") or "未命名剧本").strip()[:100] or "未命名剧本"
    # 若该集已归入卷文档（每50集一卷），同步到卷内对应段落而不是新建单集文档
    ep = _ep_of_title(title)
    if ep > 0:
        vd = _find_vol_doc(kb_id, "script", ep) or _find_vol_doc(kb_id, "novel", ep)
        if vd:
            vkind = vd.get("kind") or "script"
            sub = re.sub(r"^第\s*[\d一二三四五六七八九十百零两]+\s*[集话回章]\s*[·・\-—:：]?\s*", "", title).strip()[:30]
            _vol_upsert(vd, ep, sub, s.get("content") or "", vkind)
            old = db.query("SELECT id FROM kb_docs WHERE kb_id=? AND script_id=? AND COALESCE(kind,'')=? AND id<>?", (kb_id, script_id, vkind, vd["id"])) or []
            _del_doc_rows([o["id"] for o in old])
            return
    fid = _folder(kb_id, FOLDER_NOVEL if kind == "novel" else FOLDER_SCRIPT)
    name = title if title.lower().endswith((".md", ".markdown", ".txt")) else title + ".md"
    _, changed = _upsert_doc(kb_id, fid, name, s.get("content") or "", pid, script_id, "script", "project")
    if changed:
        db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (_now(), kb_id))


def delete_script_docs(script_id):
    """剧本删除时移除其同步文档（含分镜/卷内段落）与历史版本。"""
    if not script_id:
        return
    s = db.one("SELECT * FROM scripts WHERE id=?", (script_id,)) or {}
    pid = s.get("project_id") or ""
    ep = _ep_of_title(s.get("title") or "")
    if pid and ep > 0:
        kb = db.one("SELECT id FROM kb_bases WHERE project_id=?", (pid,)) or {}
        kid = kb.get("id") or ""
        if kid:
            for kd in ("script", "novel", "storyboard"):
                vd = _find_vol_doc(kid, kd, ep)
                if vd:
                    try:
                        _vol_remove(vd, ep)
                    except Exception:
                        pass
    for d in db.query("SELECT id FROM kb_docs WHERE script_id=?", (script_id,)) or []:
        db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (d["id"],))
        db.execute("DELETE FROM kb_docs WHERE id=?", (d["id"],))


def _esc_cell(s, limit=200):
    t = " ".join(str(s or "").split()).replace("|", "｜")
    return t[:limit]


def _storyboard_md(script, shots):
    title = (script.get("title") or "未命名").strip()
    lines = [f"# {title} · 分镜", "", "| 镜号 | 标题 | 场景 | 景别 | 时长 | 画面 | 台词 | 运镜 | 提示词 |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for i, st in enumerate(shots, 1):
        lines.append("| " + " | ".join([
            str(st.get("idx") or i), _esc_cell(st.get("title"), 40), _esc_cell(st.get("scene"), 60),
            _esc_cell(st.get("shot_size"), 20), _esc_cell(st.get("duration"), 20), _esc_cell(st.get("description"), 300),
            _esc_cell(st.get("dialogue"), 200), _esc_cell(st.get("camera"), 60), _esc_cell(st.get("prompt"), 300),
        ]) + " |")
    return "\n".join(lines) + "\n"


def sync_storyboard(pid, script_id=None):
    """把项目的分镜同步到项目库「分镜」文件夹（每个剧本一份分镜表 md）。"""
    pid = (pid or "").strip()
    if not pid or not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        return
    kb0 = db.one("SELECT id FROM kb_bases WHERE project_id=?", (pid,))
    scripts = db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
    if not kb0 and not scripts:
        return
    kb_id = kb0["id"] if kb0 else ensure_project_kb(pid)
    fid = _folder(kb_id, FOLDER_STORYBOARD)
    targets = [s for s in scripts if (script_id is None or s["id"] == script_id)]
    changed = False
    for s in targets:
        shots = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx, rowid", (s["id"],)) or []
        doc = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND script_id=? AND kind='storyboard' LIMIT 1", (kb_id, s["id"]))
        if not shots:
            ep0 = _ep_of_title(s.get("title") or "")
            if ep0 > 0:
                vd0 = _find_vol_doc(kb_id, "storyboard", ep0)
                if vd0:
                    try:
                        _vol_remove(vd0, ep0)
                    except Exception:
                        pass
            if doc:
                db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (doc["id"],))
                db.execute("DELETE FROM kb_docs WHERE id=?", (doc["id"],))
                changed = True
            continue
        title = (s.get("title") or "未命名").strip()[:90] or "未命名"
        name = f"{title}-分镜.md"
        ep = _ep_of_title(title)
        vd = _find_vol_doc(kb_id, "storyboard", ep) if ep > 0 else None
        if vd:
            sub = re.sub(r"^第\s*[\d一二三四五六七八九十百零两]+\s*[集话回章]\s*[·・\-—:：]?\s*", "", title).strip()[:30]
            _vol_upsert(vd, ep, sub, _storyboard_md(s, shots), "storyboard")
            old = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND script_id=? AND kind='storyboard' LIMIT 1", (kb_id, s["id"]))
            if old and old.get("id") != vd.get("id"):
                db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (old["id"],))
                db.execute("DELETE FROM kb_docs WHERE id=?", (old["id"],))
            changed = True
            continue
        _, ch = _upsert_doc(kb_id, fid, name, _storyboard_md(s, shots), pid, s["id"], "storyboard", "project")
        changed = changed or ch
    if changed:
        db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (_now(), kb_id))


def _ts(v):
    try:
        n = int(v or 0)
        if n > 1e12:
            n //= 1000
        return time.strftime("%Y/%m/%d %H:%M", time.localtime(n)) if n else ""
    except Exception:
        return ""


def sync_assets(pid):
    """把项目素材汇总为项目库「素材」文件夹下的 素材清单.md。"""
    pid = (pid or "").strip()
    if not pid or not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        return
    assets = db.query("SELECT * FROM assets WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
    kb = db.one("SELECT id FROM kb_bases WHERE project_id=?", (pid,))
    if not assets:
        if kb:
            doc = db.one("SELECT * FROM kb_docs WHERE kb_id=? AND kind='asset' LIMIT 1", (kb["id"],))
            if doc:
                db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (doc["id"],))
                db.execute("DELETE FROM kb_docs WHERE id=?", (doc["id"],))
        return
    kb_id = kb["id"] if kb else ensure_project_kb(pid)
    fid = _folder(kb_id, FOLDER_ASSET)
    lines = [
        "# 素材清单", "",
        f"共 {len(assets)} 个素材（自动同步自项目素材库）", "",
        "| 序号 | 类型 | 名称 | 提示词 / 描述 | 文件 | 创建时间 |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for i, a in enumerate(assets[:500], 1):
        meta = db.jload(a.get("meta"), {}) or {}
        desc = a.get("prompt") or (meta.get("prompt") if isinstance(meta, dict) else "") or (meta.get("desc") if isinstance(meta, dict) else "") or ""
        lines.append("| " + " | ".join([
            str(i), _esc_cell(a.get("kind"), 20), _esc_cell(a.get("name"), 60), _esc_cell(desc, 160),
            _esc_cell(a.get("path"), 80), _ts(a.get("created_at")),
        ]) + " |")
    if len(assets) > 500:
        lines.append(f"\n（仅列出前 500 个，共 {len(assets)} 个）")
    _, changed = _upsert_doc(kb_id, fid, "素材清单.md", "\n".join(lines) + "\n", pid, "", "asset", "project")
    if changed:
        db.execute("UPDATE kb_bases SET updated_at=? WHERE id=?", (_now(), kb_id))


# ---------------- 项目库 → 项目 ----------------
def sync_doc_to_project(doc):
    """项目库文档（关联项目剧本）内容/名称变更后回写 scripts 表。返回是否有回写。"""
    if not doc:
        return False
    sid = (doc.get("script_id") or "").strip()
    if not sid or (doc.get("kind") or "") not in ("script", "novel"):
        return False
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        return False
    new_content = doc.get("content") or ""
    name = (doc.get("name") or "").strip()
    new_title = re.sub(r"\.(md|markdown|txt)$", "", name, flags=re.I).strip() if name else (sc.get("title") or "")
    new_title = new_title[:80] or (sc.get("title") or "")
    if (sc.get("content") or "") == new_content and (sc.get("title") or "") == new_title:
        return False
    t = _now()
    try:
        db.execute(
            "INSERT INTO script_history(id,script_id,project_id,title,content,created_at) VALUES(?,?,?,?,?,?)",
            (db.uid(), sid, sc.get("project_id"), sc.get("title") or "", sc.get("content") or "", t),
        )
        rows = db.query("SELECT id FROM script_history WHERE script_id=? ORDER BY created_at DESC", (sid,)) or []
        for r in rows[50:]:
            db.execute("DELETE FROM script_history WHERE id=?", (r["id"],))
    except Exception:
        pass
    db.execute("UPDATE scripts SET title=?, content=?, updated_at=? WHERE id=?", (new_title, new_content, t, sid))
    if sc.get("project_id"):
        db.execute("UPDATE projects SET updated_at=? WHERE id=?", (t, sc.get("project_id")))
    return True


# ---------------- 项目生命周期 ----------------
def on_project_created(pid):
    try:
        ensure_project_kb(pid)
    except Exception:
        pass


def on_project_updated(pid, old_name, new_name):
    if (old_name or "") == (new_name or ""):
        return
    kb = db.one("SELECT id FROM kb_bases WHERE project_id=?", (pid,))
    if kb:
        db.execute("UPDATE kb_bases SET name=?, updated_at=? WHERE id=?", ((new_name or "").strip()[:80] or "未命名项目", _now(), kb["id"]))


def _conv_ids_for(pids=(), kbs=()):
    """收集项目 / 项目库名下的全部会话 id。"""
    ids = set()
    for pid in [p for p in pids if p]:
        for r in db.query("SELECT id FROM conversations WHERE project_id=?", (pid,)) or []:
            ids.add(r["id"])
    for kid in [k for k in kbs if k]:
        for r in db.query("SELECT id FROM conversations WHERE kb_id=?", (kid,)) or []:
            ids.add(r["id"])
    return list(ids)


def _purge_orphan_messages():
    try:
        db.execute("DELETE FROM messages WHERE conversation_id NOT IN (SELECT id FROM conversations)")
    except Exception:
        pass


def delete_kb_data(kid):
    """仅删除项目库自身数据（文档 / 文件夹 / 历史版本），不处理会话与项目。"""
    for d in db.query("SELECT id FROM kb_docs WHERE kb_id=?", (kid,)) or []:
        try:
            db.execute("DELETE FROM kb_doc_versions WHERE doc_id=?", (d["id"],))
        except Exception:
            pass
    for sql, args in (
        ("DELETE FROM kb_doc_versions WHERE kb_id=?", (kid,)),
        ("DELETE FROM kb_docs WHERE kb_id=?", (kid,)),
        ("DELETE FROM kb_folders WHERE kb_id=?", (kid,)),
        ("DELETE FROM kb_bases WHERE id=?", (kid,)),
    ):
        try:
            db.execute(sql, args)
        except Exception:
            pass


def cascade_delete_project(pid):
    """彻底删除项目及全部关联数据：
    关联项目库（文档/文件夹/版本）、项目与关联项目库的会话和消息、
    剧本/分镜/段落/历史、素材行与文件、画布与快照、任务、项目相关设置。
    返回被删除的项目库 id 列表。
    """
    pid = (pid or "").strip()
    if not pid:
        return []
    kbs = [r["id"] for r in (db.query("SELECT id FROM kb_bases WHERE project_id=?", (pid,)) or [])]
    conv_ids = _conv_ids_for(pids=[pid], kbs=kbs)
    for cid in conv_ids:
        try:
            db.execute("DELETE FROM messages WHERE conversation_id=?", (cid,))
        except Exception:
            pass
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE project_id=?)", (pid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_takes WHERE project_id=?", (pid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_keyframes WHERE project_id=?", (pid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_keyframes WHERE shot_id IN (SELECT id FROM shots WHERE project_id=?)", (pid,))
    except Exception:
        pass
    for t in ("conversations", "scripts", "shots", "script_history", "script_segments", "tasks"):
        try:
            db.execute(f"DELETE FROM {t} WHERE project_id=?", (pid,))
        except Exception:
            pass
    for kid in kbs:
        try:
            db.execute("DELETE FROM conversations WHERE kb_id=?", (kid,))
        except Exception:
            pass
    # 画布及快照
    try:
        for c in db.query("SELECT id FROM canvases WHERE project_id=?", (pid,)) or []:
            db.execute("DELETE FROM canvas_snapshots WHERE canvas_id=?", (c["id"],))
        db.execute("DELETE FROM canvases WHERE project_id=?", (pid,))
    except Exception:
        pass
    # 素材行 + 磁盘文件（仍被其他素材引用时保留文件）
    asset_dir = os.path.join(db.DATA_DIR, "assets")
    for r in db.query("SELECT id,path FROM assets WHERE project_id=?", (pid,)) or []:
        try:
            db.execute("DELETE FROM assets WHERE id=?", (r["id"],))
        except Exception:
            pass
        rel = r.get("path") or ""
        fp = os.path.join(asset_dir, rel)
        try:
            other = (db.one("SELECT COUNT(*) n FROM assets WHERE path=?", (rel,)) or {}).get("n") or 0
        except Exception:
            other = 1
        if other == 0 and rel and os.path.isfile(fp):
            try:
                os.remove(fp)
            except Exception:
                pass
    # 删除项目素材目录残留（含未登记到 assets 表的临时片段/关键帧）
    try:
        import shutil as _sh
        _sh.rmtree(os.path.join(asset_dir, pid), ignore_errors=True)
    except Exception:
        pass
    for _k in ("transitions_" + pid, "outline_" + pid):
        try:
            db.execute("DELETE FROM settings WHERE key=?", (_k,))
        except Exception:
            pass
    for kid in kbs:
        delete_kb_data(kid)
    try:
        db.execute("DELETE FROM projects WHERE id=?", (pid,))
    except Exception:
        pass
    _purge_orphan_messages()
    return kbs


def cascade_delete_kb(kid):
    """彻底删除项目库；若绑定了项目则连同项目一起级联删除。
    返回 {"ok", "project_ids"}。
    """
    kid = (kid or "").strip()
    kb = db.one("SELECT * FROM kb_bases WHERE id=?", (kid,))
    if not kb:
        return {"ok": False, "project_ids": []}
    pid = (kb.get("project_id") or "").strip()
    conv_ids = _conv_ids_for(pids=[pid] if pid else [], kbs=[kid])
    for cid in conv_ids:
        try:
            db.execute("DELETE FROM messages WHERE conversation_id=?", (cid,))
        except Exception:
            pass
    try:
        db.execute("DELETE FROM conversations WHERE kb_id=?", (kid,))
    except Exception:
        pass
    if pid and db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        cascade_delete_project(pid)
    else:
        delete_kb_data(kid)
        if pid:
            try:
                db.execute("DELETE FROM conversations WHERE project_id=?", (pid,))
            except Exception:
                pass
    _purge_orphan_messages()
    return {"ok": True, "project_ids": [pid] if pid else []}


def on_project_deleted(pid, delete_text=True):
    """兼容旧调用：项目删除一律走完整级联清理。"""
    try:
        cascade_delete_project(pid)
    except Exception:
        pass


def sync_project(pid):
    """全量同步一个项目到项目库（建库 + 剧本/小说 + 分镜 + 素材），返回项目库 id。"""
    pid = (pid or "").strip()
    if not pid or not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        return ""
    kb_id = ensure_project_kb(pid)
    for s in db.query("SELECT id FROM scripts WHERE project_id=?", (pid,)) or []:
        try:
            sync_script(s["id"])
        except Exception:
            pass
    try:
        sync_storyboard(pid)
    except Exception:
        pass
    try:
        sync_assets(pid)
    except Exception:
        pass
    return kb_id
