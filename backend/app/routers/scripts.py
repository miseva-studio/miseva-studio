"""剧本 / 分镜路由：剧集 CRUD、查重、重新分集、一键拆镜、镜头编辑。"""
import asyncio
import difflib
import json
import os
import re
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, Request

from .. import db, kb_sync, llm, seg_archive, skill_engine, stale
from ..common import _chk_cancel, _llm_done, _llm_fail, _llm_task, create_task, extract_json
from ..rules import _preset_prompt, _rules
from ..preset_engine import compose_prompt_context, check_text, shot_check_ctx

def _seg_ensure():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS script_segments(id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, idx INTEGER, title TEXT DEFAULT '', duration INTEGER DEFAULT 0, content TEXT DEFAULT '', status TEXT DEFAULT '待制作', created_at INTEGER)")
    except Exception:
        pass


def _prompt_ver_ensure():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS shot_prompt_versions(id TEXT PRIMARY KEY, shot_id TEXT, prompt TEXT DEFAULT '', source TEXT DEFAULT '', created_at INTEGER)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_spv_shot ON shot_prompt_versions(shot_id, created_at)")
    except Exception:
        pass


def _reset_project_transitions(pid, prune=True):
    """剧集/段落变化后清理失效的镜头衔接记录；按集确认：仅清理快照已失效的集，不影响其它集。"""
    try:
        from .segments import _trans_load, _trans_persist, _trans_all_segments
        d = _trans_load(pid)
        links = d.get("links") or {}
        if prune:
            ids = {r["id"] for r in (db.query("SELECT id FROM script_segments WHERE project_id=?", (pid,)) or [])}
            links = {k: v for k, v in links.items() if k in ids}
        d["links"] = links
        cur = _trans_all_segments(pid)
        cs = d.setdefault("confirmed_by_script", {})
        for sid_ in list(cs.keys()):
            rec = cs.get(sid_)
            if sid_ not in cur or not isinstance(rec, dict) or rec.get("ids") != list(cur.get(sid_) or []):
                cs.pop(sid_, None)
        _trans_persist(pid, d)
    except Exception:
        pass


def save_shot_prompt_version(shot_id, prompt, source="edit"):
    p = str(prompt or "").strip()
    if not shot_id or not p:
        return
    try:
        _prompt_ver_ensure()
        db.execute("INSERT INTO shot_prompt_versions(id,shot_id,prompt,source,created_at) VALUES(?,?,?,?,?)",
                   (db.uid(), shot_id, p, source or "edit", db.now()))
        rows = db.query("SELECT id FROM shot_prompt_versions WHERE shot_id=? ORDER BY created_at DESC, rowid DESC", (shot_id,)) or []
        for r in rows[30:]:
            db.execute("DELETE FROM shot_prompt_versions WHERE id=?", (r["id"],))
    except Exception:
        pass


router = APIRouter()


_CN_NUM = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_EP_RE = re.compile(r"第\s*([0-9]+|[零一二两三四五六七八九十百千万]+)\s*[集话章节回]")


def _cn_to_int(s):
    s = (s or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    total, section, num = 0, 0, 0
    for ch in s:
        if ch in _CN_NUM:
            num = _CN_NUM[ch]
        elif ch == "十":
            section += (num or 1) * 10
            num = 0
        elif ch == "百":
            section += (num or 1) * 100
            num = 0
        elif ch == "千":
            section += (num or 1) * 1000
            num = 0
        elif ch == "万":
            total += (section + num) * 10000
            section, num = 0, 0
        else:
            return None
    return total + section + num


def _order_scripts(rows):
    """按「第 N 集」集号升序（与项目系统目录一致）；无集号的按创建顺序排后面。"""
    def num_of(r, i):
        m = _EP_RE.search(r.get("title") or "")
        if m:
            try:
                n = _cn_to_int(m.group(1))
                if n is not None:
                    return n
            except Exception:
                pass
        return i + 1

    indexed = [(num_of(r, i), i, r) for i, r in enumerate(rows or [])]
    indexed.sort(key=lambda x: (x[0], x[1]))
    return [x[2] for x in indexed]


@router.get("/api/projects/{pid}/scripts")
def list_scripts(pid: str, light: int = 0):
    if light:
        rows = db.query("SELECT id, project_id, title, created_at, updated_at, length(content) AS chars FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
        for r in rows:
            r["content"] = ""
        return _order_scripts(rows)
    rows = db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,)) or []
    return _order_scripts(rows)


@router.get("/api/scripts/{sid}")
def get_script(sid: str):
    r = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not r:
        raise HTTPException(404, "剧本不存在")
    return r


@router.post("/api/projects/{pid}/scripts")
async def create_script(pid: str, req: Request):
    b = await req.json()
    # fix-F7: 空内容不允许保存（旧行为会落一条 0 字剧本 → 项目库里多出一份 0 字节空壳 .md）
    if not str(b.get("content") or "").strip():
        raise HTTPException(400, "内容为空，不能保存")
    sid = db.uid()
    t = db.now()
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (sid, pid, b.get("title") or "未命名剧本", b.get("content") or "", t, t))
    try:
        kb_sync.sync_script(sid)
    except Exception:
        pass
    return db.one("SELECT * FROM scripts WHERE id=?", (sid,))


@router.get("/api/projects/{pid}/script-history")
def list_script_history(pid: str, script_id: Optional[str] = None):
    try:
        db.execute("CREATE TABLE IF NOT EXISTS script_history(id TEXT PRIMARY KEY, script_id TEXT, project_id TEXT, title TEXT, content TEXT, created_at INTEGER)")
    except Exception:
        pass
    if script_id:
        return db.query("SELECT * FROM script_history WHERE project_id=? AND script_id=? ORDER BY created_at DESC LIMIT 100", (pid, script_id))
    return db.query("SELECT * FROM script_history WHERE project_id=? ORDER BY created_at DESC LIMIT 100", (pid,))


@router.patch("/api/scripts/{sid}")
async def update_script(sid: str, req: Request):
    b = await req.json()
    cur = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    new_title = b.get("title") if b.get("title") is not None else ((cur or {}).get("title") or "")
    new_content = b.get("content") if b.get("content") is not None else ((cur or {}).get("content") or "")
    # fix-F7: 空内容不允许保存
    if not str(new_content or "").strip():
        raise HTTPException(400, "内容为空，不能保存")
    if cur and (cur.get("title") != new_title or (cur.get("content") or "") != (new_content or "")):
        try:
            db.execute("CREATE TABLE IF NOT EXISTS script_history(id TEXT PRIMARY KEY, script_id TEXT, project_id TEXT, title TEXT, content TEXT, created_at INTEGER)")
            db.execute("INSERT INTO script_history(id,script_id,project_id,title,content,created_at) VALUES(?,?,?,?,?,?)",
                       (db.uid(), sid, cur.get("project_id"), cur.get("title") or "", cur.get("content") or "", db.now()))
            old = db.query("SELECT id FROM script_history WHERE script_id=? ORDER BY created_at DESC", (sid,))
            for r in old[50:]:
                db.execute("DELETE FROM script_history WHERE id=?", (r["id"],))
        except Exception:
            pass
    db.execute("UPDATE scripts SET title=?, content=?, updated_at=? WHERE id=?", (new_title, new_content, db.now(), sid))
    if cur and (cur.get("title") != new_title or (cur.get("content") or "") != (new_content or "")):
        try:
            stale.mark_script_stale(sid, "剧本已更新，请核对并重新生成提示词")
        except Exception:
            pass
    try:
        kb_sync.sync_script(sid)
    except Exception:
        pass
    return db.one("SELECT * FROM scripts WHERE id=?", (sid,))


@router.delete("/api/scripts/{sid}")
def delete_script(sid: str):
    row = db.one("SELECT project_id FROM scripts WHERE id=?", (sid,)) or {}
    pid = row.get("project_id") or ""
    try:
        kb_sync.delete_script_docs(sid)
    except Exception:
        pass
    db.execute("DELETE FROM scripts WHERE id=?", (sid,))
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (sid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_takes WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (sid,))
    except Exception:
        pass
    db.execute("DELETE FROM shots WHERE script_id=?", (sid,))
    try:
        db.execute("DELETE FROM script_segments WHERE script_id=?", (sid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM script_history WHERE script_id=?", (sid,))
    except Exception:
        pass
    if pid:
        _reset_project_transitions(pid, prune=True)
        try:
            kb_sync.sync_storyboard(pid)
        except Exception:
            pass
    return {"ok": True}


STORYBOARD_SYSTEM = """你是资深分镜师。把剧本拆成镜头，严格只输出 JSON，不要任何解释。
JSON 格式：
{"shots":[{"title":"分镜标题(<=10字)","scene":"场景","shot_size":"景别(特写/近景/中景/全景/远景)","duration":"时长如 3s",
"description":"画面描述，具体到人物位置、朝向、光线","dialogue":"台词，无则空字符串","camera":"运镜","prompt":"用于 AI 生图的英文提示词"}]}
每个镜头都要有画面感，描述要能直接拿去生图。"""


@router.post("/api/projects/{pid}/storyboard/generate")
async def gen_storyboard(pid: str, req: Request):
    b = await req.json()
    script = db.one("SELECT * FROM scripts WHERE id=?", (b.get("script_id"),))
    if not script:
        raise HTTPException(404, "剧本不存在")
    _tid_sb = _llm_task(pid, "storyboard", "一键解析剧本：" + (script.get("title") or "")[:30], {"script_id": script["id"]})
    provider, model = None, None
    pid_s = b.get("provider_id")
    model_s = b.get("model")
    if not pid_s:
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("script") or _allp.get("storyboard") or {}
        if pp.get("provider_id"):
            pid_s, model_s = pp.get("provider_id"), (model_s or pp.get("model"))
    provider, model = llm.resolve_llm(pid_s, model_s)
    if not provider or not model:
        _llm_fail(_tid_sb, "未配置写作模型")
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置大模型")
    instruction = b.get("instruction") or "按剧情节奏拆分，每个镜头 2-5 秒，镜头数量按内容自适应。"
    _ctx_sb = compose_prompt_context("storyboard", script=script)
    _sk_sb = skill_engine.prepare("storyboard", pid, (script.get("title") or "") + " " + (script.get("content") or "")[:1500])
    _sys_sb = ((_rules().get("storyboard_prompt") or "").strip() or STORYBOARD_SYSTEM) + _ctx_sb["text"]
    if _sk_sb:
        _sys_sb += "\n\n" + _sk_sb["text"]
    msgs = [
        {"role": "system", "content": _sys_sb},
        {"role": "user", "content": f"剧本标题：{script['title']}\n\n{script['content']}\n\n分镜要求：{instruction}"},
    ]
    try:
        text = await skill_engine.run_once(provider, model, msgs, _sk_sb, temperature=0.4)
    except Exception as e:
        bk = db.get_setting("backup_llm", {}) or {}
        bk_p = llm.get_provider(bk.get("provider_id")) if bk.get("provider_id") else None
        bk_model = (bk.get("model") or (bk_p["models"][0] if bk_p and bk_p.get("models") else "")) if bk_p else ""
        if bk.get("enabled") and bk_p and bk_model:
            try:
                text = await skill_engine.run_once(bk_p, bk_model, msgs, _sk_sb, temperature=0.4)
            except Exception as e2:
                _llm_fail(_tid_sb, f"主接口 {str(e)[:100]}；备用接口 {str(e2)[:100]}")
                raise HTTPException(500, f"生成分镜失败：主接口 {str(e)[:100]}；备用接口 {str(e2)[:100]}")
        else:
            _llm_fail(_tid_sb, f"生成分镜失败：{e}")
            raise HTTPException(500, f"生成分镜失败：{e}")
    try:
        data = extract_json(text)
        shots = data.get("shots") or []
    except Exception as e:
        _llm_fail(_tid_sb, f"模型返回无法解析：{e}")
        raise HTTPException(500, f"生成分镜失败：模型返回无法解析（{e}）")
    if not shots:
        _llm_fail(_tid_sb, "模型没有返回分镜")
        raise HTTPException(500, "模型没有返回分镜")
    _chk_cancel(_tid_sb)
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (script["id"],))
    except Exception:
        pass
    db.execute("DELETE FROM shots WHERE script_id=?", (script["id"],))
    for i, s in enumerate(shots, 1):
        db.execute(
            "INSERT INTO shots(id,project_id,script_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (db.uid(), pid, script["id"], i, s.get("title", ""), s.get("scene", ""), s.get("shot_size", ""),
             s.get("duration", ""), s.get("description", ""), s.get("dialogue", ""), s.get("camera", ""), s.get("prompt", ""), db.now()))
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
    try:
        kb_sync.sync_storyboard(pid, script["id"])
    except Exception:
        pass
    _llm_done(_tid_sb, {"count": len(shots), "episode": script.get("title")})
    return {"count": len(shots), "shots": db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx", (script["id"],)), "compose": _ctx_sb["trace"]}


@router.get("/api/projects/{pid}/shots")
def list_shots(pid: str, script_id: Optional[str] = None, segmented: int = 0):
    sql = "SELECT * FROM shots WHERE project_id=?"
    args = [pid]
    if script_id:
        sql += " AND script_id=?"
        args.append(script_id)
    if segmented:
        sql += " AND segment_id != '' AND segment_id IS NOT NULL"
    sql += " ORDER BY script_id, idx"
    return db.query(sql, tuple(args))


def _norm_script(s: str) -> str:
    return re.sub(r"[\s\u3000，。！？、；：,.!?;:\"'“”‘’（）()【】\[\]《》<>·—\-…~`@#%^&*+=|\\/]+", "", s or "")


@router.post("/api/projects/{pid}/scripts/check")
async def check_script(pid: str, req: Request):
    import difflib
    rules = _rules()
    b = await req.json()
    text = (b.get("content") or "").strip()
    cur_id = b.get("script_id") or ""
    nt = _norm_script(text)
    try:
        threshold = float(rules.get("duplicate_threshold", 0.72))
    except Exception:
        threshold = 0.72
    threshold = max(0.3, min(0.99, threshold))
    dups = []
    rows = db.query("SELECT id,title,content FROM scripts WHERE project_id=?", (pid,))
    for r in rows:
        if r["id"] == cur_id:
            continue
        nc = _norm_script(r.get("content") or "")
        if not nc or not nt:
            continue
        sm = difflib.SequenceMatcher(None, nt[:6000], nc[:6000], autojunk=False)
        ratio = sm.ratio()
        matched = sum(m.size for m in sm.get_matching_blocks())
        overlap = matched / max(1, min(len(nt), len(nc)))
        contained = (len(nc) >= 40 and nc in nt) or (len(nt) >= 40 and nt in nc)
        score = max(ratio, overlap, 1.0 if contained else 0.0)
        if score >= threshold:
            dups.append({"type": "duplicate", "script_id": r["id"], "title": r.get("title") or "", "similarity": round(score, 2), "contained": bool(contained)})
    try:
        min_len = int(rules.get("repeated_min_len", 20))
    except Exception:
        min_len = 20
    paras = [p.strip() for p in re.split(r"\n+", text) if len(p.strip()) >= max(6, min_len)] if rules.get("check_repeated", True) else []
    seen = set()
    repeated = 0
    samples = []
    for p in paras:
        k = _norm_script(p)
        if k in seen:
            repeated += 1
            if len(samples) < 3 and p[:40] not in samples:
                samples.append(p[:40])
        else:
            seen.add(k)
    check_issues = []
    try:
        _cur_title = b.get("title") or ""
        if not _cur_title and cur_id:
            _cr = db.one("SELECT title FROM scripts WHERE id=?", (cur_id,)) or {}
            _cur_title = _cr.get("title") or ""
        check_issues = check_text(rules=rules, scope="script", text=text, ctx={"scripts": rows, "script_id": cur_id, "cur_title": _cur_title})
    except Exception:
        check_issues = []
    return {"duplicates": dups, "issues": dups + check_issues, "check_issues": check_issues, "repeated": repeated, "repeated_samples": samples, "chars": len(text)}


RESPLIT_SYSTEM = """你是短剧编剧与分集编辑。用户给出的一部分短剧剧本（可能混有重复内容、重复分集或上传错集）。
请按剧情节奏整理并分集：去除重复段落与重复剧情，保留本段全部关键剧情、对白、人物和场景，不遗漏内容。
严格只输出 JSON，不要任何解释，不要 markdown，格式：
{"episodes":[{"title":"第1集 简短标题","content":"这一集完整剧本正文"}]}
每集正文 300-1500 字；如果本段内容较短就只输出 1 集，内容较长可拆成多集。"""


def _script_chunks(text: str, size: int = 9000):
    paras = re.split(r"\n+", text)
    chunks, cur, n = [], [], 0
    for p in paras:
        if n + len(p) > size and cur:
            chunks.append("\n".join(cur))
            cur, n = [], 0
        cur.append(p)
        n += len(p) + 1
    if cur:
        chunks.append("\n".join(cur))
    return chunks or [text]


_CN_NUM = "0-9一二三四五六七八九十百千零两"


def _split_by_headings(text: str):
    lines = text.split("\n")
    def find(pat):
        return [(i, re.match(pat, l)) for i, l in enumerate(lines) if re.match(pat, l)]
    md_hits = find(r"^\s*#{1,4}\s*第\s*([" + _CN_NUM + r"]+)\s*集\s*[｜|：:\-—]?\s*(.*)$")
    plain_hits = [(i, m) for i, m in find(r"^\s*第\s*([" + _CN_NUM + r"]+)\s*集\s*(?:[：:、.．\-—|｜]\s*)?(.{0,30})$") if len(lines[i].strip()) <= 44]
    if len(md_hits) >= 2:
        hits = md_hits
    elif len(plain_hits) >= 2:
        hits = plain_hits
    else:
        return []
    eps = []
    for hi, (idx, m) in enumerate(hits):
        end = hits[hi + 1][0] if hi + 1 < len(hits) else len(lines)
        num = m.group(1)
        name = (m.group(2) or "").strip().strip("｜|:：-— ")
        name = re.sub(r"^第\s*[" + _CN_NUM + r"]+\s*集\s*[：:｜|\-—]?\s*", "", name).strip()
        body_lines = []
        for l in lines[idx + 1:end]:
            if re.match(r"^\s*第\s*[" + _CN_NUM + r"]+\s*集\s*[：:]\s*第\s*[" + _CN_NUM + r"]+\s*集\s*$", l):
                continue
            body_lines.append(l)
        body = "\n".join(body_lines).strip()
        if not body:
            continue
        title = (f"第{num}集" + (f" {name}" if name else ""))[:80]
        eps.append({"num": num, "title": title, "content": body})
    merged, order = {}, []
    for e in eps:
        k = e["num"]
        if k not in merged:
            merged[k] = e
            order.append(k)
        elif len(e["content"]) > len(merged[k]["content"]):
            merged[k] = e
    return [merged[k] for k in order]


@router.post("/api/projects/{pid}/scripts/resplit")
async def resplit_scripts(pid: str, req: Request):
    import difflib
    b = await req.json()
    content = (b.get("content") or "").strip()
    if not content:
        raise HTTPException(400, "剧本内容为空")
    _tid_rs = _llm_task(pid, "resplit", "重新分集", {"chars": len(content)})
    rules = _rules()
    all_eps = _split_by_headings(content) if rules.get("split_headings", True) else []
    mode = "headings" if len(all_eps) >= 2 else "ai"
    if mode == "ai":
        provider, model = None, None
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("script") or _allp.get("storyboard") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
        if not provider or not model:
            provider, model = llm.resolve_llm()
        if not provider or not model:
            _llm_fail(_tid_rs, "未配置写作模型")
            raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置写作模型（或给剧本加上「第N集」分集标题）")
        all_eps = []
        chunks = _script_chunks(content, 9000)
        sys_prompt = (rules.get("resplit_prompt") or "").strip() or RESPLIT_SYSTEM
        sys_prompt += compose_prompt_context("resplit", rules=rules, extra={"pid": pid, "text": content[:3000]})["text"]
        _sk_rs = skill_engine.prepare("resplit", pid, content[:2000])
        if _sk_rs:
            sys_prompt += "\n\n" + _sk_rs["text"]
        for ci, chunk in enumerate(chunks, 1):
            msgs = [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": f"这是完整剧本的第 {ci}/{len(chunks)} 段。请只处理本段剧情并分集（去掉重复内容，如与上一段有重复请去掉重复部分），输出 JSON：\n\n{chunk}"},
            ]
            eps, last_err = [], ""
            for attempt in range(2):
                try:
                    text = await skill_engine.run_once(provider, model, msgs, _sk_rs, temperature=0.4, max_tokens=8000 if attempt == 0 else 4096)
                    data = extract_json(text)
                    eps = [e for e in (data.get("episodes") or []) if isinstance(e, dict) and (e.get("content") or "").strip()]
                    if eps:
                        break
                except Exception as e:
                    last_err = str(e)[:180]
                    eps = []
                    await asyncio.sleep(0.4)
            _chk_cancel(_tid_rs)
            if not eps:
                _llm_fail(_tid_rs, f"第 {ci}/{len(chunks)} 段：{last_err or '模型返回无法解析'}")
                raise HTTPException(500, f"重新分集失败（第 {ci}/{len(chunks)} 段）：{last_err or '模型返回无法解析'}")
            for e in eps:
                body = (e.get("content") or "").strip()
                nb = _norm_script(body)
                dup = False
                for oe in (all_eps[-4:] if rules.get("dedupe", True) else []):
                    no = _norm_script(oe["content"])
                    if nb and no and min(len(nb), len(no)) >= 40:
                        if nb in no or no in nb:
                            dup = True
                            break
                        if difflib.SequenceMatcher(None, nb[:3000], no[:3000], autojunk=False).ratio() > 0.8:
                            dup = True
                            break
                if not dup:
                    all_eps.append({"title": (e.get("title") or "").strip(), "content": body})
    if not all_eps:
        _llm_fail(_tid_rs, "模型没有返回分集内容")
        raise HTTPException(500, "模型没有返回分集内容")
    _chk_cancel(_tid_rs)
    old = db.query("SELECT id,title,content FROM scripts WHERE project_id=?", (pid,))
    for r in old:
        try:
            seg_archive.snapshot(r["id"], "重新分集前存档", "重新分集前自动存档旧剧本段落", title=r.get("title") or "", pid=pid)
        except Exception:
            pass
    try:
        _seg_ensure()
    except Exception:
        pass
    for r in old:
        try:
            db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (r["id"],))
        except Exception:
            pass
        try:
            db.execute("DELETE FROM shot_takes WHERE shot_id IN (SELECT id FROM shots WHERE script_id=?)", (r["id"],))
        except Exception:
            pass
        db.execute("DELETE FROM shots WHERE script_id=?", (r["id"],))
        try:
            db.execute("DELETE FROM script_segments WHERE script_id=?", (r["id"],))
        except Exception:
            pass
        try:
            db.execute("DELETE FROM script_history WHERE script_id=?", (r["id"],))
        except Exception:
            pass
        try:
            kb_sync.delete_script_docs(r["id"])
        except Exception:
            pass
        db.execute("DELETE FROM scripts WHERE id=?", (r["id"],))
    out = []
    now_t = db.now()
    for i, e in enumerate(all_eps, 1):
        sid = db.uid()
        title = e.get("title") or ""
        if not re.match(r"^第\s*\d+\s*集", title):
            title = f"第{i}集 {title}".strip()
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   (sid, pid, title[:80], e["content"], now_t, now_t))
        out.append(db.one("SELECT * FROM scripts WHERE id=?", (sid,)))
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
    _reset_project_transitions(pid, prune=True)
    try:
        for s in out:
            kb_sync.sync_script(s["id"])
        kb_sync.sync_storyboard(pid)
    except Exception:
        pass
    _llm_done(_tid_rs, {"count": len(out), "mode": mode, "removed": len(old)})
    return {"count": len(out), "scripts": out, "removed": len(old), "mode": mode}


@router.patch("/api/shots/{sid}")
async def update_shot(sid: str, req: Request):
    b = await req.json()
    old = db.one("SELECT * FROM shots WHERE id=?", (sid,)) or {}
    allowed = ("title", "scene", "shot_size", "duration", "description", "dialogue", "camera", "prompt", "params", "slots", "prompt_cn", "prompt_locked")
    if "prompt" in b and str(b.get("prompt") or "") != str(old.get("prompt") or ""):
        save_shot_prompt_version(sid, old.get("prompt") or "", "edit")
    vals = []
    cols = []
    for k in allowed:
        if k in b:
            v = b[k]
            if k in ("params", "slots") and isinstance(v, (dict, list)):
                v = json.dumps(v, ensure_ascii=False)
            cols.append(k)
            vals.append(v)
    if cols:
        db.execute(f"UPDATE shots SET {','.join(c + '=?' for c in cols)} WHERE id=?", tuple(vals) + (sid,))
    try:
        if "prompt" in b and str(b.get("prompt") or "") != str(old.get("prompt") or ""):
            stale.clear_prompt_stale(sid)
            if stale.has_takes(sid):
                stale.mark_video_stale(sid, "提示词已更新，现有视频需重新生成")
        if "slots" in b:
            old_slots = str(old.get("slots") or "")
            new_slots = str(b.get("slots") or "")
            if new_slots != old_slots and str(old.get("prompt") or "").strip():
                stale.mark_slots_stale(sid, "资产卡素材已变更，请重新生成提示词匹配图片和顺序")
    except Exception:
        pass
    shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    try:
        if shot:
            kb_sync.sync_storyboard(shot.get("project_id") or "", shot.get("script_id") or "")
    except Exception:
        pass
    return shot


@router.post("/api/scripts/{sid}/deliver/concat")
async def deliver_concat_episode(sid: str, req: Request):
    """串接本集成片：按段顺序拼接已采用视频版本（默认只串已通过审核的段）。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    only_accepted = (b or {}).get("only_accepted", True) is not False
    # shot_ids：按筛选只串接选中的段（保持整集顺序）；传空数组视为范围为空（避免误串整集）
    raw_ids = (b or {}).get("shot_ids")
    scoped = isinstance(raw_ids, list)
    scope_ids = []
    if scoped:
        seen = set()
        for x in raw_ids:
            x = str(x or "").strip()
            if x and x not in seen:
                seen.add(x); scope_ids.append(x)
        if not scope_ids:
            raise HTTPException(400, "筛选范围内没有段落：请调整筛选或选择「全部」")
    shots = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx", (sid,)) or []
    if scoped:
        keep = set(scope_ids)
        shots = [sh for sh in shots if sh.get("id") in keep]
    vids = []
    skipped = []
    for sh in shots:
        p = db.jload(sh.get("params"), {}) or {}
        if only_accepted and p.get("review") != "accepted":
            skipped.append(sh.get("title") or sh.get("id"))
            continue
        take = None
        ch = str(p.get("chosenTakeId") or "")
        if ch:
            take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (ch, sh.get("id")))
        if not take:
            take = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY number DESC LIMIT 1", (sh.get("id"),))
        if not take or str(take.get("status") or "") != "done":
            skipped.append(sh.get("title") or sh.get("id"))
            continue
        url = str(take.get("url") or "").strip()
        if not url:
            f = str(take.get("file") or "").strip()
            if f:
                url = f if f.startswith("/media/") else ("/media/" + f)
        if url.startswith("/media/"):
            vids.append(url)
        else:
            skipped.append(sh.get("title") or sh.get("id"))
    if not vids:
        raise HTTPException(400, "没有可串接的成片：请先完成出片并在选片采用" + ("，且通过本段审核" if only_accepted else "") + ("（当前筛选范围）" if scoped else ""))
    pid = sc.get("project_id") or None
    tid = create_task(pid, "canvas", {"op": "deliver_concat", "script_id": sid, "count": len(vids), "scoped": scoped})
    name = str(sc.get("title") or "本集") + " · 成片串接.mp4"
    from .canvas import _run_concat
    asyncio.create_task(_run_concat(tid, pid, vids[:30], name))
    return {"task_id": tid, "count": len(vids), "skipped": len(skipped), "scoped": scoped,
            "shot_ids": scope_ids if scoped else []}


@router.get("/api/shots/{sid}/prompt/versions")
def shot_prompt_versions(sid: str):
    _prompt_ver_ensure()
    rows = db.query("SELECT id, shot_id, prompt, source, created_at FROM shot_prompt_versions WHERE shot_id=? ORDER BY created_at DESC, rowid DESC LIMIT 30", (sid,)) or []
    return rows


@router.post("/api/shots/{sid}/prompt/restore")
async def restore_shot_prompt(sid: str, req: Request):
    _prompt_ver_ensure()
    b = await req.json()
    vid = (b.get("version_id") or "").strip()
    row = db.one("SELECT * FROM shot_prompt_versions WHERE id=? AND shot_id=?", (vid, sid))
    if not row:
        raise HTTPException(404, "历史版本不存在")
    old = db.one("SELECT * FROM shots WHERE id=?", (sid,)) or {}
    if str(old.get("prompt") or "") != str(row.get("prompt") or ""):
        save_shot_prompt_version(sid, old.get("prompt") or "", "before-restore")
    db.execute("UPDATE shots SET prompt=?, prompt_cn='' WHERE id=?", (row.get("prompt") or "", sid))
    try:
        stale.clear_prompt_stale(sid)
        if stale.has_takes(sid):
            stale.mark_video_stale(sid, "提示词已恢复历史版本，现有视频需重新生成")
    except Exception:
        pass
    shot = db.one("SELECT id, project_id, script_id FROM shots WHERE id=?", (sid,))
    try:
        if shot:
            kb_sync.sync_storyboard(shot.get("project_id") or "", shot.get("script_id") or "")
    except Exception:
        pass
    return shot


