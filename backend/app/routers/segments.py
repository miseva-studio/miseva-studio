"""剧本分段 / 镜头衔接 / 单镜生成路由。"""
import asyncio
import json
import re
import time

from fastapi import APIRouter, HTTPException, Request

from .. import comfy, config as cfg, db, kb_sync, llm, plan_store, seg_archive, skill_engine, stale, writing_spec
from ..common import _chk_cancel, _is_cancelled, _llm_done, _llm_fail, _llm_task, add_asset, create_task, extract_json, normalize_prompt_sections, translate_prompt_cn, update_task
from ..rules import _rules
from ..preset_engine import compose_prompt_context, check_text, shot_check_ctx, record_usage, score_prompt, apply_overrides, get_model_profile, project_model
from .images import _run_image_task

router = APIRouter()


def _seg_ensure():
    db.execute("CREATE TABLE IF NOT EXISTS script_segments (id TEXT PRIMARY KEY, project_id TEXT, script_id TEXT, idx INTEGER, title TEXT, content TEXT, duration INTEGER, status TEXT, created_at INTEGER)")


def _trans_all_segments(pid):
    """按集返回当前段落 id 列表（按 idx / rowid 排序）。"""
    rows = db.query("SELECT id, script_id FROM script_segments WHERE project_id=? ORDER BY script_id, idx, rowid", (pid,)) or []
    out = {}
    for r in rows:
        sid = r.get("script_id") or ""
        out.setdefault(sid, []).append(r.get("id"))
    return out


def _trans_load(pid):
    """读取并规范化镜头衔接状态；旧版全项目 confirmed 惰性迁移为按集确认快照。"""
    key = "transitions_" + (pid or "")
    d = db.get_setting(key, {}) or {}
    if not isinstance(d, dict):
        d = {}
    if not d.get("per_script"):
        cur = _trans_all_segments(pid)
        cs = {}
        if d.get("confirmed"):
            now_t = db.now()
            for sid_, ids_ in cur.items():
                if ids_:
                    cs[sid_] = {"ids": list(ids_), "at": now_t}
        d["confirmed_by_script"] = cs
        d["per_script"] = True
        db.set_setting(key, d)
    if not isinstance(d.get("confirmed_by_script"), dict):
        d["confirmed_by_script"] = {}
    return d


def _trans_public(pid, d):
    """对外的镜头衔接状态：confirmed 为全项目兼容字段（需要确认的集全部已确认），confirmed_scripts 为按集状态。"""
    cur = _trans_all_segments(pid)
    cs = d.get("confirmed_by_script") or {}
    eff = {}
    for sid_, ids_ in cur.items():
        rec = cs.get(sid_)
        eff[sid_] = bool(isinstance(rec, dict) and rec.get("ids") == list(ids_))
    need = [sid_ for sid_, ids_ in cur.items() if len(ids_) > 1]
    return {
        "links": d.get("links") or {},
        "confirmed": bool(need) and all(eff.get(sid_) for sid_ in need),
        "confirmed_scripts": eff,
        "auto": bool(d.get("auto")),
        "mode": d.get("mode") or "",
    }


def _trans_persist(pid, d):
    pub = _trans_public(pid, d)
    d["confirmed"] = pub["confirmed"]
    d["per_script"] = True
    db.set_setting("transitions_" + (pid or ""), d)
    return pub


def _trans_set_confirm(pid, d, script_id, val):
    """按集写入 / 清除确认快照；script_id 为空时按旧接口语义作用于全部集。"""
    cs = d.setdefault("confirmed_by_script", {})
    if script_id:
        if val:
            ids = _trans_all_segments(pid).get(script_id) or []
            if ids:
                cs[script_id] = {"ids": list(ids), "at": db.now()}
            else:
                cs.pop(script_id, None)
        else:
            cs.pop(script_id, None)
        return
    if val:
        cur = _trans_all_segments(pid)
        now_t = db.now()
        cs.clear()
        for sid_, ids_ in cur.items():
            if ids_:
                cs[sid_] = {"ids": list(ids_), "at": now_t}
    else:
        cs.clear()


def _seg_prune_transitions(pid, reset_confirmed=True, remove_ids=None, script_id=None):
    """段落变化后清理失效的镜头衔接记录；按集确认：只重置受影响集的确认，不影响其它集。"""
    try:
        d = _trans_load(pid)
        links = d.get("links") or {}
        ids = {r["id"] for r in (db.query("SELECT id FROM script_segments WHERE project_id=?", (pid,)) or [])}
        links = {k: v for k, v in links.items() if k in ids}
        for k in (remove_ids or []):
            links.pop(k, None)
        d["links"] = links
        if reset_confirmed:
            cs = d.setdefault("confirmed_by_script", {})
            if script_id:
                cs.pop(script_id, None)
            else:
                # 未指定集：只清掉快照已失效的确认，其它集保持不变
                cur = _trans_all_segments(pid)
                for sid_ in list(cs.keys()):
                    rec = cs.get(sid_)
                    if sid_ not in cur or not isinstance(rec, dict) or rec.get("ids") != list(cur.get(sid_) or []):
                        cs.pop(sid_, None)
        _trans_persist(pid, d)
    except Exception:
        pass


def _seg_duration(text: str) -> int:
    n = len(re.sub(r"\s+", "", text or ""))
    return max(3, min(12, int(round(n / 28.0)) + 2))


def _parse_dur_sec(v):
    return writing_spec.parse_duration_sec(v)


def _h3_multishot_rule(dur):
    return writing_spec.multishot_rule(dur)


def _seg_title_rule(text, i):
    lines = [l.strip() for l in (text or "").split("\n") if l.strip()]
    first = lines[0] if lines else ""
    if first.startswith("场景"):
        parts = re.split(r"[｜|]", first)
        loc = parts[1].strip() if len(parts) > 1 else ""
        if loc and len(loc) <= 12:
            return loc
    m = re.match(r"^[^（(：:\s]{1,10}[（(]([^）)]{1,16})[）)][：:]?\s*(.*)$", first)
    if m:
        act = m.group(1).strip()
        said = m.group(2).strip()
        if act and not any(k in act for k in ("声音", "画外", "旁白", "内心", "心声")):
            cut = re.split(r"[，。！？；;：:]", act)[0].strip()
            if cut:
                return cut[:12]
        if said:
            cut = re.split(r"[，。！？；;：:]", re.sub(r"^[△▲\s]+", "", said))[0].strip()
            if cut:
                return cut[:12]
    m2 = re.match(r"^[^：:\s]{1,10}[：:]\s*(.+)$", first)
    if m2:
        cut = re.split(r"[，。！？；;：:]", re.sub(r"^[△▲\s]+", "", m2.group(1)))[0].strip()
        if cut:
            return cut[:12]
    t = re.sub(r"^[△▲\-\s【】\[\]]+", "", first)
    t = re.sub(r"^场景\s*\d+\s*[｜|]\s*", "", t)
    cut = re.split(r"[，。！？；;：:｜|\s]", t)[0].strip()
    return (cut or ("片段 %d" % i))[:12]


def _seg_build(content: str):
    lines = [l.strip() for l in (content or "").replace("\r", "").split("\n")]
    blocks, buf = [], []

    def flush():
        if not buf:
            return
        text = "\n".join(buf).strip()
        buf.clear()
        if text:
            blocks.append(text)

    for l in lines:
        if not l:
            continue
        if re.match(r"^#{1,4}\s*第\s*\d+\s*集", l):
            continue
        if re.match(r"^第\s*\d+\s*集\s*[：:]\s*第\s*\d+\s*集\s*$", l):
            continue
        if re.match(r"^场景\s*\d+", l) and buf:
            flush()
        buf.append(l)
        if sum(len(x) for x in buf) >= 80:
            flush()
    flush()
    out = []
    for i, b in enumerate(blocks, 1):
        out.append({"idx": i, "title": _seg_title_rule(b, i), "content": b, "duration": _seg_duration(b)})
    return out


def _seg_llm_cfg():
    provider, model = None, None
    try:
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("script") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
    except Exception:
        pass
    if not provider or not model:
        provider, model = llm.resolve_llm()
    return provider, model


SEG_TITLE_SYS = ("你是短剧剪辑师。下面给出按顺序切好的剧情片段（编号、场景、正文摘要）。"
                 "请为每段起一个 4-12 字的中文短标题：体现该段发生的事、动作、情绪或地点，具体、有画面感；"
                 "不要用「某某（声音）」「某某（闭眼」这种格式，不要人物名加括号，不要编号，不要句末标点。"
                 "严格只输出 JSON：{\"titles\":{\"编号\":\"标题\"}}，必须覆盖全部编号。")


async def _seg_llm_titles(items, provider, model, sys_extra=""):
    results = {}
    batches = [items[i:i + 50] for i in range(0, len(items), 50)]
    sem = asyncio.Semaphore(6)

    async def one(batch):
        lines = []
        for it in batch:
            scene = _trans_scene(it.get("content") or "")
            c = re.sub(r"\s+", " ", it.get("content") or "")[:75]
            lines.append("[%s] 场景:%s｜%s" % (it["key"], scene or "未标注", c))
        msg = "请为以下片段起标题：\n" + "\n".join(lines)
        async with sem:
            for attempt in range(2):
                try:
                    text = await llm.chat_once(provider, model, [{"role": "system", "content": SEG_TITLE_SYS + (sys_extra or "")},
                                                                 {"role": "user", "content": msg if attempt == 0 else msg + "\n\n只输出合法 JSON，不要任何解释。"}],
                                               temperature=0.3, max_tokens=1800)
                    data = extract_json(text)
                    obj = data.get("titles") or {}
                    res = {}
                    for k, v in obj.items():
                        title = re.sub(r"[\r\n\"“”]", "", str(v)).strip().strip("，。！？…:：、 ")
                        if title:
                            res[str(k).strip().strip("[]")] = title[:14]
                    if res:
                        return res
                except Exception:
                    continue
        return {}

    outs = await asyncio.gather(*[one(b) for b in batches]) if batches else []
    for d in outs:
        results.update(d)
    return results


@router.post("/api/scripts/{sid}/segments/generate")
async def gen_segments(sid: str, req: Request):
    _seg_ensure()
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    if not (sc.get("content") or "").strip():
        raise HTTPException(400, "剧本正文为空，无法分段")
    _tid_seg = _llm_task(sc["project_id"], "segments", "剧本分段：" + (sc.get("title") or "")[:26], {"script_id": sid})
    segs = _seg_build(sc["content"])
    if not segs:
        _llm_fail(_tid_seg, "没有可分段的剧情内容")
        raise HTTPException(400, "没有可分段的剧情内容")
    mode = "rule"
    provider, model = _seg_llm_cfg()
    if provider and model:
        try:
            items = [{"key": str(sg["idx"]), "content": sg["content"]} for sg in segs]
            _ctx_seg = compose_prompt_context("segments", script=sc)
            tm = await _seg_llm_titles(items, provider, model, _ctx_seg["text"])
            n = 0
            for sg in segs:
                t = tm.get(str(sg["idx"]))
                if t:
                    sg["title"] = t
                    n += 1
            if n:
                mode = "llm(%d/%d)" % (n, len(segs))
        except Exception:
            pass
    _chk_cancel(_tid_seg)
    seg_archive.snapshot(sid, "重新解析剧本", "重新解析本集段落前自动存档", pid=sc.get("project_id") or "")
    db.execute("DELETE FROM script_segments WHERE script_id=?", (sid,))
    now_i = int(time.time())
    for sg in segs:
        db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   (db.uid(), sc["project_id"], sid, sg["idx"], str(sg["title"])[:20], sg["content"], sg["duration"], "待制作", now_i))
    _llm_done(_tid_seg, {"count": len(segs), "titles": mode, "episode": sc.get("title")})
    _seg_shot_sync(sc["project_id"])
    _seg_prune_transitions(sc["project_id"], True, script_id=sid)
    return {"count": len(segs), "titles": mode, "segments": db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx", (sid,))}


@router.post("/api/projects/{pid}/segments/generate-all")
async def gen_all_segments(pid: str, req: Request):
    _seg_ensure()
    try:
        b = await req.json()
    except Exception:
        b = {}
    force = bool(b.get("force"))
    _tid_sa = _llm_task(pid, "segments_all", "一键全部分段" + ("（重分覆盖）" if force else ""), {"force": force})
    scripts = db.query("SELECT * FROM scripts WHERE project_id=? ORDER BY created_at, rowid", (pid,))
    plan = []
    for sc in scripts:
        if not (sc.get("content") or "").strip():
            continue
        if not force:
            cnt = db.one("SELECT COUNT(*) n FROM script_segments WHERE script_id=?", (sc["id"],))["n"]
            if cnt:
                continue
        segs = _seg_build(sc["content"])
        if segs:
            plan.append((sc, segs))
    if not plan:
        _llm_done(_tid_sa, {"episodes": 0, "count": 0, "note": "没有需要分段的剧集"})
        return {"episodes": 0, "count": 0, "titles": "rule", "note": "没有需要分段的剧集"}
    mode = "rule"
    provider, model = _seg_llm_cfg()
    if provider and model:
        try:
            items = []
            for sc, segs in plan:
                for sg in segs:
                    items.append({"key": sc["id"] + ":" + str(sg["idx"]), "content": sg["content"]})
            _ctx_seg_all = compose_prompt_context("segments")
            tm = await _seg_llm_titles(items, provider, model, _ctx_seg_all["text"])
            n = 0
            for sc, segs in plan:
                for sg in segs:
                    t = tm.get(sc["id"] + ":" + str(sg["idx"]))
                    if t:
                        sg["title"] = t
                        n += 1
            if n:
                mode = "llm(%d/%d)" % (n, len(items))
        except Exception:
            pass
    _chk_cancel(_tid_sa)
    now_i = int(time.time())
    total = 0
    for sc, segs in plan:
        seg_archive.snapshot(sc["id"], "一键全部分段", "一键全部分段（重分覆盖）前自动存档", pid=pid)
        db.execute("DELETE FROM script_segments WHERE script_id=?", (sc["id"],))
        for sg in segs:
            db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                       (db.uid(), pid, sc["id"], sg["idx"], str(sg["title"])[:20], sg["content"], sg["duration"], "待制作", now_i))
            total += 1
    _llm_done(_tid_sa, {"episodes": len(plan), "count": total, "titles": mode})
    _seg_shot_sync(pid)
    _seg_prune_transitions(pid, True)
    return {"episodes": len(plan), "count": total, "titles": mode}


def _seg_shot_ensure():
    try:
        db.execute("ALTER TABLE shots ADD COLUMN segment_id TEXT DEFAULT ''")
    except Exception:
        pass


def _seg_shot_sync(pid):
    """分段后每段自动对应一个分镜：补齐缺失、同步标题/顺序/时长/正文、清理孤儿。"""
    _seg_shot_ensure()
    try:
        segs = db.query("SELECT * FROM script_segments WHERE project_id=? ORDER BY script_id, idx", (pid,))
        olds = db.query("SELECT * FROM shots WHERE project_id=? AND segment_id != ''", (pid,))
        have = {r["segment_id"]: r for r in olds}
        seg_ids = set()
        for sg in segs:
            gid = sg["id"]
            seg_ids.add(gid)
            dur = str(sg.get("duration") or "")
            desc = sg.get("content") or ""
            if gid not in have:
                db.execute(
                    "INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,created_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (db.uid(), pid, sg.get("script_id") or "", gid, sg.get("idx") or 0, sg.get("title") or "",
                     "", "分段镜头", dur, desc, "", "", "", "idle", db.now()))
            else:
                sh = have[gid]
                try:
                    if not (sh.get("prompt") or "").strip():
                        db.execute("UPDATE shots SET idx=?, title=?, duration=?, description=? WHERE id=?",
                                   (sg.get("idx") or 0, sg.get("title") or "", dur, desc, sh["id"]))
                    else:
                        db.execute("UPDATE shots SET idx=?, title=?, duration=? WHERE id=?",
                                   (sg.get("idx") or 0, sg.get("title") or "", dur, sh["id"]))
                except Exception:
                    pass
        for r in olds:
            if r["segment_id"] not in seg_ids:
                try:
                    db.execute("DELETE FROM shot_prompt_versions WHERE shot_id=?", (r["id"],))
                except Exception:
                    pass
                try:
                    db.execute("DELETE FROM shot_takes WHERE shot_id=?", (r["id"],))
                except Exception:
                    pass
                db.execute("DELETE FROM shots WHERE id=?", (r["id"],))
    except Exception:
        pass
    try:
        kb_sync.sync_storyboard(pid)
    except Exception:
        pass


@router.get("/api/projects/{pid}/segments")
def list_segments(pid: str):
    return db.query("SELECT * FROM script_segments WHERE project_id=? ORDER BY script_id, idx", (pid,))


@router.post("/api/scripts/{sid}/segments")
async def add_segment(sid: str, req: Request):
    _seg_ensure()
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    b = await req.json()
    content = (b.get("content") or "").strip()
    if not content:
        raise HTTPException(400, "请填写片段内容")
    mx = db.one("SELECT COALESCE(MAX(idx), 0) n FROM script_segments WHERE script_id=?", (sid,))["n"]
    # after_id：插入到指定段之后（否则追加到末尾）；后续段落 idx 依次 +1
    after_id = str(b.get("after_id") or "").strip()
    new_idx = mx + 1
    if after_id:
        ref = db.one("SELECT * FROM script_segments WHERE id=? AND script_id=?", (after_id, sid))
        if ref:
            new_idx = int(ref.get("idx") or 0) + 1
            try:
                db.execute("UPDATE script_segments SET idx=idx+1 WHERE script_id=? AND idx>=?", (sid, new_idx))
            except Exception:
                pass
    gid = db.uid()
    title = (b.get("title") or "").strip() or ("片段 %d" % (mx + 1))
    dur = int(b.get("duration") or 0) or _seg_duration(content)
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (gid, sc["project_id"], sid, new_idx, title[:30], content, max(3, min(30, dur)), "待制作", int(time.time())))
    _seg_shot_sync(sc["project_id"])
    _seg_prune_transitions(sc["project_id"], True, script_id=sid)
    return db.one("SELECT * FROM script_segments WHERE id=?", (gid,))


@router.patch("/api/segments/{gid}")
async def update_segment(gid: str, req: Request):
    _seg_ensure()
    b = await req.json()
    old = db.one("SELECT * FROM script_segments WHERE id=?", (gid,)) or {}
    allowed = ("title", "content", "duration", "status", "idx")
    sets = [f"{k}=?" for k in allowed if k in b]
    if sets:
        db.execute(f"UPDATE script_segments SET {','.join(sets)} WHERE id=?", tuple(b[k] for k in allowed if k in b) + (gid,))
    row = db.one("SELECT * FROM script_segments WHERE id=?", (gid,))
    if row:
        try:
            _seg_shot_sync(row["project_id"])
        except Exception:
            pass
        if any(k in b for k in ("title", "content", "idx")):
            try:
                _seg_prune_transitions(row["project_id"], True, script_id=row.get("script_id") or "")
            except Exception:
                pass
        if any(k in b and str(b.get(k) if k != "duration" else b.get(k) or "") != str(old.get(k) if k != "duration" else old.get(k) or "") for k in ("title", "content", "duration")):
            try:
                stale.mark_segment_stale(gid, "本段剧本已修改，请重新生成提示词")
            except Exception:
                pass
    return row


@router.delete("/api/segments/{gid}")
def delete_segment(gid: str):
    _seg_ensure()
    _seg_shot_ensure()
    row = db.one("SELECT script_id, project_id FROM script_segments WHERE id=?", (gid,))
    sg_t = db.one("SELECT title FROM script_segments WHERE id=?", (gid,)) or {}
    if row:
        seg_archive.snapshot(row.get("script_id") or "", "删除段", "删除本段前自动存档", title=sg_t.get("title") or "", pid=row.get("project_id") or "")
    db.execute("DELETE FROM script_segments WHERE id=?", (gid,))
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE segment_id=?)", (gid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_takes WHERE shot_id IN (SELECT id FROM shots WHERE segment_id=?)", (gid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shots WHERE segment_id=?", (gid,))
    except Exception:
        pass
    if row:
        rest = db.query("SELECT id FROM script_segments WHERE script_id=? ORDER BY idx", (row["script_id"],))
        for i, r in enumerate(rest, 1):
            db.execute("UPDATE script_segments SET idx=? WHERE id=?", (i, r["id"]))
        try:
            _seg_prune_transitions(row.get("project_id") or "", True, [gid], script_id=row.get("script_id") or "")
        except Exception:
            pass
        try:
            kb_sync.sync_storyboard(row.get("project_id") or "")
        except Exception:
            pass
    return {"ok": True}


@router.post("/api/segments/{gid}/duplicate")
async def duplicate_segment(gid: str):
    """复制本段（插在原段后面）：保留正文/标题/镜头参数/资产槽/提示词；不复制锁稿、审核与已出片版本。"""
    _seg_ensure()
    _seg_shot_ensure()
    sg = db.one("SELECT * FROM script_segments WHERE id=?", (gid,))
    if not sg:
        raise HTTPException(404, "段落不存在")
    script_id = sg.get("script_id") or ""
    rows = db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    pos = next((i for i, r in enumerate(rows) if r["id"] == gid), len(rows) - 1)
    for r in rows[pos + 1:]:
        db.execute("UPDATE script_segments SET idx=? WHERE id=?", ((r.get("idx") or 0) + 1, r["id"]))
    new_id = db.uid()
    base_title = (sg.get("title") or "段落").strip()
    title = ((base_title[:16] + "（副本）")[:30])
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (new_id, sg.get("project_id") or "", script_id, (sg.get("idx") or (pos + 1)) + 1, title,
                sg.get("content") or "", sg.get("duration") or 5, "待制作", int(time.time())))
    _seg_shot_sync(sg.get("project_id") or "")
    old_sh = db.one("SELECT * FROM shots WHERE segment_id=?", (gid,))
    new_sh = db.one("SELECT * FROM shots WHERE segment_id=?", (new_id,))
    if old_sh and new_sh:
        p = db.jload(old_sh.get("params"), {}) or {}
        p.pop("lockedPrompt", None)
        p["review"] = ""
        p["reviewAt"] = 0
        p.pop("chosenTakeId", None)
        db.execute("UPDATE shots SET params=?, slots=?, prompt=?, prompt_cn=?, prompt_locked=0, prompt_stale='' WHERE id=?",
                   (json.dumps(p, ensure_ascii=False), old_sh.get("slots") or "{}", old_sh.get("prompt") or "", old_sh.get("prompt_cn") or "", new_sh["id"]))
        if str(old_sh.get("prompt") or "").strip():
            stale.mark_prompt_stale(new_sh["id"], "由复制段生成，请核对提示词")
    try:
        _seg_prune_transitions(sg.get("project_id") or "", True, script_id=sg.get("script_id") or "")
    except Exception:
        pass
    return {"ok": True, "segment_id": new_id}


@router.post("/api/segments/{gid}/split")
async def split_segment(gid: str, req: Request):
    """按字符位置拆分本段：前半保留在本段，后半新建为「本段（续）」。"""
    _seg_ensure()
    _seg_shot_ensure()
    sg = db.one("SELECT * FROM script_segments WHERE id=?", (gid,))
    if not sg:
        raise HTTPException(404, "段落不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    content = str(sg.get("content") or "")
    if len(content.strip()) < 6:
        raise HTTPException(400, "本段内容太短，无法拆分")
    try:
        off = int((b or {}).get("offset") or 0)
    except Exception:
        off = 0
    if off <= 0 or off >= len(content):
        off = len(content) // 2
    before = content[:off].rstrip()
    after = content[off:].lstrip()
    if not before or not after:
        raise HTTPException(400, "拆分点太靠前或靠后，请调整拆分位置")
    script_id = sg.get("script_id") or ""
    seg_archive.snapshot(script_id, "拆分段落", "拆分本段前自动存档", title=sg.get("title") or "", pid=sg.get("project_id") or "")
    rows = db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    pos = next((i for i, r in enumerate(rows) if r["id"] == gid), 0)
    for r in rows[pos + 1:]:
        db.execute("UPDATE script_segments SET idx=? WHERE id=?", ((r.get("idx") or 0) + 1, r["id"]))
    total = int(sg.get("duration") or 0) or 5
    ratio = len(after) / max(1, len(before) + len(after))
    d1 = max(3, min(30, int(round(total * (1 - ratio)))))
    d2 = max(3, min(30, total - d1))
    db.execute("UPDATE script_segments SET content=?, duration=? WHERE id=?", (before, d1, gid))
    new_id = db.uid()
    base_title = (sg.get("title") or "段落").strip()
    new_title = ((base_title[:14] + "（续）")[:30])
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (new_id, sg.get("project_id") or "", script_id, (sg.get("idx") or pos + 1) + 1, new_title, after, d2, "待制作", int(time.time())))
    _seg_shot_sync(sg.get("project_id") or "")
    stale.mark_segment_stale(gid, "本段已拆分，请重新生成提示词")
    stale.mark_segment_stale(new_id, "本段由拆分生成，请生成提示词")
    try:
        _seg_prune_transitions(sg.get("project_id") or "", True, script_id=script_id)
    except Exception:
        pass
    return {"ok": True, "segment_id": gid, "new_segment_id": new_id}


@router.post("/api/segments/{gid}/merge-next")
async def merge_segment_next(gid: str, req: Request):
    """把本段与紧接着的下一段合并（正文相加、时长相加）；下一段及其分镜/历史版本/视频版本删除。"""
    _seg_ensure()
    _seg_shot_ensure()
    sg = db.one("SELECT * FROM script_segments WHERE id=?", (gid,))
    if not sg:
        raise HTTPException(404, "段落不存在")
    script_id = sg.get("script_id") or ""
    rows = db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    pos = next((i for i, r in enumerate(rows) if r["id"] == gid), -1)
    if pos < 0 or pos >= len(rows) - 1:
        raise HTTPException(400, "本段后面没有可合并的下一段")
    nxt = rows[pos + 1]
    seg_archive.snapshot(script_id, "合并段落", "合并下一段前自动存档", title=sg.get("title") or "", pid=sg.get("project_id") or "")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    title = str((b or {}).get("title") or sg.get("title") or "段落")[:30]
    content = (str(sg.get("content") or "").rstrip() + "\n" + str(nxt.get("content") or "").lstrip()).strip()
    dur = int(sg.get("duration") or 0) + int(nxt.get("duration") or 0)
    db.execute("UPDATE script_segments SET title=?, content=?, duration=? WHERE id=?", (title, content, dur, gid))
    nid = nxt["id"]
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (SELECT id FROM shots WHERE segment_id=?)", (nid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shot_takes WHERE shot_id IN (SELECT id FROM shots WHERE segment_id=?)", (nid,))
    except Exception:
        pass
    try:
        db.execute("DELETE FROM shots WHERE segment_id=?", (nid,))
    except Exception:
        pass
    db.execute("DELETE FROM script_segments WHERE id=?", (nid,))
    rest = db.query("SELECT id FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    for i, r in enumerate(rest, 1):
        db.execute("UPDATE script_segments SET idx=? WHERE id=?", (i, r["id"]))
    _seg_shot_sync(sg.get("project_id") or "")
    stale.mark_segment_stale(gid, "本段已合并下一段，请重新生成提示词")
    try:
        _seg_prune_transitions(sg.get("project_id") or "", True, script_id=script_id)
        kb_sync.sync_storyboard(sg.get("project_id") or "")
    except Exception:
        pass
    return {"ok": True, "segment_id": gid}


@router.post("/api/segments/{gid}/move")
async def move_segment(gid: str, req: Request):
    """上移/下移本段：dir=-1 上移，dir=1 下移。"""
    _seg_ensure()
    _seg_shot_ensure()
    sg = db.one("SELECT * FROM script_segments WHERE id=?", (gid,))
    if not sg:
        raise HTTPException(404, "段落不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    try:
        direction = int((b or {}).get("dir") or 0)
    except Exception:
        direction = 0
    if direction not in (-1, 1):
        raise HTTPException(400, "dir 只能是 -1（上移）或 1（下移）")
    rows = db.query("SELECT * FROM script_segments WHERE script_id=? ORDER BY idx, rowid", (sg.get("script_id") or "",)) or []
    ids = [r["id"] for r in rows]
    if gid not in ids:
        raise HTTPException(404, "段落不存在")
    i = ids.index(gid)
    j = i + direction
    if j < 0 or j >= len(ids):
        raise HTTPException(400, "已经在最前/最后，无法移动")
    ids[i], ids[j] = ids[j], ids[i]
    now_i = int(time.time())
    for k, sid_ in enumerate(ids, 1):
        db.execute("UPDATE script_segments SET idx=? WHERE id=?", (k, sid_))
    _seg_shot_sync(sg.get("project_id") or "")
    try:
        _seg_prune_transitions(sg.get("project_id") or "", True, script_id=sg.get("script_id") or "")
    except Exception:
        pass
    return {"ok": True, "segment_id": gid, "moved": direction}


@router.get("/api/projects/{pid}/transitions")
def get_transitions(pid: str):
    d = _trans_load(pid)
    return _trans_public(pid, d)


@router.post("/api/projects/{pid}/transitions")
async def save_transitions(pid: str, req: Request):
    b = await req.json()
    d = _trans_load(pid)
    if "links" in b:
        d["links"] = b.get("links") or {}
    sid = str(b.get("script_id") or "").strip()
    if "confirmed" in b:
        _trans_set_confirm(pid, d, sid, bool(b.get("confirmed")))
    if "auto" in b:
        d["auto"] = bool(b.get("auto"))
    return _trans_persist(pid, d)


def _trans_scene(text):
    m = re.search(r"场景\s*\d+\s*[｜|]\s*([^\n｜|]+)", text or "")
    return m.group(1).strip() if m else ""


def _auto_links_rule(rows):
    links = {}
    prev = None
    for st in rows:
        if prev is None or prev.get("script_id") != st.get("script_id"):
            prev = st
            continue
        _, _, is_text = _trans_rule_one(prev, st)
        links[st["id"]] = is_text
        prev = st
    return links


def _trans_rule_one(prev, st):
    scene = _trans_scene(st.get("content") or "")
    title = st.get("title") or ""
    body = (st.get("content") or "").lstrip()
    if ("空镜" in title) or ("空镜" in body[:20]):
        return "空镜", "段标题/内容为空镜", None
    if body.startswith("（旁白）") or body.startswith("(旁白") or ("时间" in title) or ("转场" in title) or ("字幕" in title):
        t = "文字承接"
    else:
        t = "硬切"
    return t, "", t


async def _auto_links_llm(rows, provider, model, rule_links):
    script_order, groups = [], {}
    for r in rows:
        sid = r.get("script_id")
        if sid not in groups:
            groups[sid] = []
            script_order.append(sid)
        groups[sid].append(r)
    all_lines, idx_map, first_idx = [], {}, set()
    gi = 0
    for sid in script_order:
        last_scene = ""
        for i, r in enumerate(groups[sid]):
            if i == 0:
                first_idx.add(gi)
            idx_map[gi] = r
            content_raw = r.get("content") or ""
            sc = _trans_scene(content_raw)
            if sc:
                last_scene = sc
            content = re.sub(r"\s+", " ", content_raw)[:90]
            scene_tag = last_scene or (r.get("title") or "")[:8] or "未知"
            all_lines.append("[%d]%s 场景:%s 标题:%s｜%s" % (gi, "首段" if i == 0 else "判定", scene_tag, (r.get("title") or "")[:14], content))
            gi += 1
    sys_prompt = ("你是短剧剪辑师，判断相邻两段间的镜头衔接方式。类型只能是："
                  "硬切（同一场景、同一时间，动作或对白直接连续）、"
                  "文字承接（场景/地点变化、时间跳跃、换场，或用旁白/字幕卡过渡）、"
                  "空镜（下一段是环境/空镜/过渡景物镜头）、"
                  "尾帧承接（下一段画面从上一段最后一帧动作连续接上，如同一动作/坠落/奔跑延续）。"
                  "判断要点：优先比较两段的「场景」标签，场景不同基本选文字承接（除非是空镜）；同场景内如果只是新的对白/动作选硬切；"
                  "如果内容明显是上一段动作的直接延续选尾帧承接。不要一律硬切。"
                  "只输出 JSON：{\"links\":{\"编号\":\"类型\"}}，仅列带「判定」的编号，不要任何解释。")
    batch_size = 50
    msgs_list = []
    for bi in range(0, len(all_lines), batch_size):
        chunk = all_lines[bi:bi + batch_size]
        ctx = all_lines[max(0, bi - 1):bi] if bi > 0 else []
        msgs_list.append("为带「判定」的段逐条判定与它上一段的衔接方式：\n" + "\n".join((["[上文参考] " + ctx[-1]] if ctx else []) + chunk))
    sem = asyncio.Semaphore(6)

    async def run_one(msg):
        async with sem:
            last_err = ""
            for attempt in range(3):
                try:
                    text = await llm.chat_once(provider, model, [{"role": "system", "content": sys_prompt}, {"role": "user", "content": msg if attempt == 0 else (msg + "\n\n注意：上次回复不是合法 JSON。请严格只输出一个 JSON 对象 {\"links\":{...}}，不要任何其他文字。")}], temperature=0.1 if attempt == 0 else 0.0, max_tokens=2000)
                    if not (text or "").strip():
                        raise ValueError("empty response")
                    data = extract_json(text)
                    obj = data.get("links") or {}
                    out = {}
                    for k, v in obj.items():
                        try:
                            gi_k = int(str(k).strip().strip("[]"))
                        except Exception:
                            continue
                        row = idx_map.get(gi_k)
                        if not row or gi_k in first_idx:
                            continue
                        t = str(v).strip()
                        if t in ("硬切", "文字承接", "空镜", "尾帧承接", "待处理"):
                            out[row["id"]] = t
                    if not out and obj:
                        print("[trans_llm] sample:", list(obj.items())[:3], "idx_keys:", list(idx_map.keys())[:3])
                    print("[trans_llm] attempt=%d parsed=%d accepted=%d" % (attempt + 1, len(obj), len(out)))
                    if out:
                        return out
                    last_err = "empty links"
                except Exception as e:
                    last_err = type(e).__name__ + ": " + str(e)[:120] + " | head=" + repr(str(locals().get('text', ''))[:120])
            print("[trans_llm] chunk failed:", last_err)
            return {}

    results = await asyncio.gather(*[run_one(m) for m in msgs_list]) if msgs_list else []
    links = {}
    for d in results:
        links.update(d)
    return links


@router.post("/api/projects/{pid}/transitions/auto")
async def auto_transitions(pid: str, req: Request):
    _seg_ensure()
    try:
        b = await req.json()
    except Exception:
        b = {}
    segs = db.query("SELECT * FROM script_segments WHERE project_id=? ORDER BY script_id, idx", (pid,))
    rows = segs if segs else db.query("SELECT * FROM shots WHERE project_id=? ORDER BY script_id, idx", (pid,))
    if b.get("script_id"):
        rows = [r for r in rows if r.get("script_id") == b.get("script_id")]
    _tid_tr = _llm_task(pid, "transitions", "镜头衔接判定" + ("（单集）" if b.get("script_id") else "（全项目）"), {"script_id": b.get("script_id") or "", "count": len(rows)}) if b.get("mode", "llm") == "llm" else ""
    links = _auto_links_rule(rows)
    mode_used = "rule"
    note = ""
    if b.get("mode", "llm") == "llm" and rows:
        provider, model = None, None
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("script") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
        if not provider or not model:
            provider, model = llm.resolve_llm()
        if not provider or not model:
            note = "未配置写作模型，已用规则判定"
        else:
            try:
                llm_links = await _auto_links_llm(rows, provider, model, links)
                if llm_links:
                    links.update(llm_links)
                    mode_used = "llm"
                    note = "已由大模型判定 %d 个镜头衔接（模型：%s）" % (len(llm_links), model)
                else:
                    note = "大模型未返回有效判定，已回退规则判定"
            except Exception as e:
                note = "大模型判定失败，已回退规则判定：" + str(e)[:120]
    _chk_cancel(_tid_tr)
    valid_ids = {r["id"] for r in rows}
    d = _trans_load(pid)
    if b.get("script_id"):
        merged = {k: v for k, v in (d.get("links") or {}).items() if k not in valid_ids}
        merged.update({k: v for k, v in links.items() if k in valid_ids})
        links = merged
    else:
        links = {k: v for k, v in links.items() if k in valid_ids}
    d["links"] = links
    cs = d.setdefault("confirmed_by_script", {})
    if b.get("script_id"):
        # 只清除本集确认（按集独立确认）
        cs.pop(str(b.get("script_id")), None)
    else:
        cs.clear()
    d["auto"] = True
    d["mode"] = mode_used
    pub = _trans_persist(pid, d)
    if _tid_tr:
        if mode_used == "llm":
            _llm_done(_tid_tr, {"count": len(links), "mode": mode_used, "note": note})
        else:
            _llm_fail(_tid_tr, note or "大模型未返回有效判定")
    pub["note"] = note
    return pub


_PG_CN_SYS = (
    "你是影视提示词翻译。把给定的英文 H3 视频提示词忠实翻译成简体中文：\n"
    "1) 保留原有字段名、字段顺序与英文冒号（subject_definitions / summary / retention_analysis / detailed_description / integrated_multimodal_description / overall_soundscape / non_diegetic_music）；字段名保持英文原样，冒号后的正文译成中文；\n"
    "2) 原样保留所有标签与编号：<Subject N>、<Picture N>、<Audio N>、<Video N>、[Shot N]、At MM:SS.mmm 时间码、(S1)、(S2)、<d>[Chinese] …</d>（<d> 内的对白原文不翻译）、[reference generation]；\n"
    "3) 保留 retention_analysis 里的英文状态值（fully_preserved / partially_preserved / attribute_transfer / weak_reference / fully_copy / partially_copy / reference）；\n"
    "4) 只输出中文译文正文，不要解释、不要 Markdown 代码块、不要增删字段；non_diegetic_music 没有内容（N/A、None、No non-diegetic music.、无背景音乐 等）统一写成两行「non_diegetic_music:」换行「N/A」，不要译成句子；其他字段不要留 N/A、None 等占位符。"
)


async def _pg_translate_cn(text, provider, model):
    """把提示词译成中文对照（保留字段、标签与对白原文）；本地模型不翻译时自动改用在线写作模型。失败返回空串。"""
    return await translate_prompt_cn(text, provider, model)


@router.post("/api/shots/{sid}/prompt/generate")
async def shot_prompt_generate(sid: str, req: Request):
    """导演台：根据本段剧本/镜头信息 + 已选资产卡 + 画风设置，生成 H3 英文镜头提示词并保存。"""
    s = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "镜头不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    _override = b.get("preset_override")
    if _override is None and not b.get("model"):
        try:
            _override = json.loads(s.get("params") or "{}").get("presetOverride")
        except Exception:
            _override = None
    dry_run = bool(b.get("dry_run"))
    if not dry_run and s.get("prompt_locked"):
        raise HTTPException(400, "提示词已锁定，请先解除锁定再重新生成")
    _rules_pg, _pg_model = apply_overrides(_rules(), _override if isinstance(_override, (list, dict)) else None, b.get("model") or project_model(s.get("project_id")) or None)
    _auto_fix = b.get("auto_fix", True) is not False
    instruction = (b.get("instruction") or "").strip()[:2000]
    style_scope = (b.get("style_scope") or "EP").strip()
    style_note = (b.get("style_note") or "").strip()[:1500]
    asset_ids = b.get("asset_ids") if isinstance(b.get("asset_ids"), list) else []
    seg = db.one("SELECT * FROM script_segments WHERE id=?", (s.get("segment_id") or "",)) or {}
    sc = db.one("SELECT title, content FROM scripts WHERE id=?", (s.get("script_id") or "",)) or {}
    proj = db.one("SELECT name FROM projects WHERE id=?", (s.get("project_id") or "",)) or {}
    plan_pg = plan_store.effective(s.get("project_id") or "", s.get("script_id") or "")
    _fmt_pg = str(b.get("format") or plan_pg.get("format") or "ref2va").strip().lower()
    if _fmt_pg in ("flf", "firstlast", "first_last", "fl2va"):
        _fmt_pg = "fl2va"
    if _fmt_pg not in ("t2va", "i2va", "fl2va", "ref2va"):
        _fmt_pg = "ref2va"
    _plan_act = {"none": "不加动作指导", "auto": "按段落剧情自动判断动作强度", "R1": "R1 写实克制（动作幅度小、真实自然）", "R2": "R2 商业高燃（动作有冲击力与节奏）", "R3": "R3 玄幻大招（夸张特效与爆发力）"}.get(str(plan_pg.get("action") or "none").strip(), "")
    _plan_seam = {"auto": "智能衔接（相邻镜头注意动作/空间连续）", "hard": "全部硬切", "custom": "自定义衔接（按段落需要选择）"}.get(str(plan_pg.get("seam") or "auto").strip(), "")
    _plan_pstyle = {"auto": "按镜头自动匹配写法", "keyword": "关键句写法描述", "custom": "使用自定义写法", "import": "导入或建立写法"}.get(str(plan_pg.get("promptStyle") or "auto").strip(), "")
    _plan_lang = {"zh": "中文普通话", "en": "英语", "ja": "日语", "ko": "韩语", "yue": "粤语", "inherit": "沿用原文语言"}.get(str(plan_pg.get("language") or "inherit").strip(), "")
    _plan_work = {"domestic": "国内剧", "overseas": "海外剧", "narration": "解说故事类", "other": "其他"}.get(str(plan_pg.get("workType") or "").strip(), "")
    _plan_aspect = str(plan_pg.get("aspect") or (plan_pg.get("aspects") or [""])[0] or "").strip()
    _plan_style = str(plan_pg.get("styleNote") or "").strip()
    if _plan_style and _plan_style not in (style_note or ""):
        style_note = ((style_note + "；") if style_note else "") + _plan_style
    _plan_pref = []
    if _plan_work:
        _plan_pref.append("作品类型：" + _plan_work)
    if _plan_lang and _plan_lang != "沿用原文语言":
        _plan_pref.append("对白语言：" + _plan_lang + "（原文已有对白保持原语言）")
    if str(plan_pg.get("region") or "").strip():
        _plan_pref.append("发行地区：" + str(plan_pg.get("region")).strip())
    if _plan_aspect:
        _plan_pref.append("画幅比例：" + _plan_aspect)
    if _plan_act:
        _plan_pref.append("动作强度：" + _plan_act)
    if _plan_seam:
        _plan_pref.append("镜头衔接：" + _plan_seam)
    if _plan_pstyle:
        _plan_pref.append("提示词写法：" + _plan_pstyle + (("（" + str(plan_pg.get("promptNote") or "").strip() + "）") if str(plan_pg.get("promptNote") or "").strip() else ""))
    _plan_pref_txt = ("项目创作方案偏好（来自「创作方案」页，必须在提示词中体现）：\n- " + "\n- ".join(_plan_pref) + "\n\n") if _plan_pref else ""
    # 本段槽位 → 参考标签（与导演台一致：只有已就绪的素材才占编号）
    _pg_slots = db.jload(s.get("slots"), {}) or {}
    if not isinstance(_pg_slots, dict):
        _pg_slots = {}
    _asset_cache = {}

    def _pg_asset(_id):
        if _id not in _asset_cache:
            _asset_cache[_id] = db.one("SELECT id,name,kind,prompt,meta,path FROM assets WHERE id=?", (_id,)) or None
        return _asset_cache[_id]

    _slot_ids = []
    for _k in ("img", "aud", "vid"):
        for _x in (_pg_slots.get(_k) or []):
            if _x and _x not in _slot_ids:
                _slot_ids.append(_x)
    _ref_tag = {}
    _ref_cnt = {"img": 0, "aud": 0, "vid": 0}
    _ref_name = {"img": "Picture", "aud": "Audio", "vid": "Video"}
    for _k in ("img", "aud", "vid"):
        for _x in (_pg_slots.get(_k) or []):
            if not _x:
                continue
            _a = _pg_asset(_x)
            if not _a:
                continue
            _mk = str(_a.get("kind") or "").upper()
            if not str(_a.get("path") or "").strip():
                continue
            _ref_cnt[_k] += 1
            _ref_tag[_x] = "<%s %d>" % (_ref_name[_k], _ref_cnt[_k])
    assets = []
    _seen_pg = set()
    for _x in _slot_ids:
        _a = _pg_asset(_x)
        if _a:
            _a["_ref"] = _ref_tag.get(_x, "")
            assets.append(_a)
            _seen_pg.add(_x)
    for aid in asset_ids[:15]:
        if aid in _seen_pg:
            continue
        a = db.one("SELECT id,name,kind,prompt,meta,path FROM assets WHERE id=?", (aid,))
        if a:
            a["_ref"] = ""
            assets.append(a)
            _seen_pg.add(aid)
    provider, model = None, None
    try:
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("storyboard") or _allp.get("script") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
    except Exception:
        pass
    if not provider or not model:
        provider, model = llm.resolve_llm()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置大模型")
    _pg_title = (s.get("title") or seg.get("title") or ("第%s段" % (s.get("idx") or ""))).strip()
    _tid_pg = _llm_task(s.get("project_id"), "shot_prompt",
                        ("定向修正提示词：" if instruction else "生成本段提示词：") + _pg_title[:30],
                        {"shot_id": sid})
    scope_label = {"EP": "跟随整集统一画风", "SCN": "跟随本场景画风", "PRJ": "跟随项目统一画风"}.get(style_scope, style_scope)
    asset_txt = "\n".join(
        ((a.get("_ref") + "｜") if a.get("_ref") else "- ") + "%s｜%s｜%s" % (
            a.get("kind") or "素材",
            a.get("name") or "",
            (a.get("prompt") or "").replace("\n", " ")[:220],
        ) + ("" if a.get("_ref") else ("（未生成文件，无参考标签，仅作设定参考）" if not str(a.get("path") or "").strip() else "（未放进本段槽位，不占参考编号）"))
        for a in assets
    ) or "（未选资产卡素材）"
    _mp = get_model_profile(_pg_model)
    _non_h3 = bool(_mp and _mp.get("id") != "h3")
    if _non_h3:
        _lang_zh = str(_mp.get("lang") or "") == "zh"
        _kind_txt = "图像生成提示词（用作本段关键帧/分镜参考图）" if _mp.get("kind") == "image" else "视频生成提示词"
        sys = (
            "你是短剧导演与 AI 提示词专家。请根据给定段落与镜头信息，为「%s」写一段可直接投喂的%s。" % (_mp.get("name") or _pg_model, _kind_txt)
            + ("用中文输出；" if _lang_zh else "用英文输出；")
            + "要求：写清主体与动作、景别与运镜、场景环境、光线氛围、对白或情绪、参考素材特征；细节具体、可执行；严格遵循下方【目标模型适配】的格式与写法；直接输出提示词正文，不要解释、不要 Markdown 代码块、不要标题。"
        )
    elif _fmt_pg == "ref2va":
        sys = (
            "你是短剧导演与 MiniMax H3 视频提示词专家。本段使用 H3 Ref2VA 多参考模式，必须严格输出 H3 官方六段式："
            "六个字段名各占一行并以英文冒号结尾，顺序固定、一个都不能缺、顺序不能换：\n"
            "subject_definitions:\nsummary:\nretention_analysis:\ndetailed_description:\noverall_soundscape:\nnon_diegetic_music:\n"
            "字段要求：\n"
            "- subject_definitions：逐个定义参考实体，每个 <Subject N>（或独立的 <Picture N>/<Audio N>/<Video N>）单独占一行；角色/场景/道具参考图并入对应 <Subject N> 定义行并在行内引用图片标签（形如 \"<Subject 1> is the young woman in <Picture 1>, ...\"），只写参考图真实可见且需要保留的身份、服装、环境、材质，不把剧本新增内容说成参考图特征；场景和道具也要各自立 <Subject N>；音频素材写 \"<Audio 1> is the voice-timbre reference for <Subject 1> (S1).\"；本段没有参考图/音频时仍按剧本为主要角色、场景、道具立 <Subject N>，但不要写 <Picture>/<Audio>/<Video> 标签。\n"
            "- summary：用 2~3 句英文概述本稿；有参考素材时可用 [reference generation] 起头；只使用已定义的标签。\n"
            "- retention_analysis：严格一行一个标签，形如 \"<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved — brief English reason\"；Subject 条目必须注明实际出场镜头；画面保留值只用 fully_preserved / partially_preserved / attribute_transfer / weak_reference；音频保留值只用 fully_copy / partially_copy / reference / weak_reference；没有参考素材时用 weak_reference 并用英文说明按剧本文字描述。\n"
            "- detailed_description：先用 1~2 句英文交代整片统一的画风、色板与光线；随后必须以 [Shot 1] 开始画面叙述，点名本镜出场的 <Subject N>，写清景别、运镜、人物动作与表情、场景环境、光线氛围；后续真实切镜才写 [Shot N] At MM:SS.mmm，同一镜内的动作推进用自然语言写，不用时间区间代替 [Shot N]；对白写 <d>[Chinese] 台词</d>（台词保留原语言），同一说话人用 (S1)、(S2) 编号；只引用素材清单里实际给出的参考标签编号。\n"
            "- overall_soundscape：写环境声、动作音效、对白声场等；non_diegetic_music：写背景配乐；没有配乐时字段名单独一行「non_diegetic_music:」，下一行写 N/A。\n"
            "- 每个字段都必须写出实际内容；没有配乐时 non_diegetic_music 统一写成两行「non_diegetic_music:」换行「N/A」；其他字段禁止写 N/A、None、无、暂无、TBD、待补充 等占位符；没有额外音效时 overall_soundscape 写清自然环境声。\n"
            "- 字段内容用英文（对白、歌词、画面内文字保留原语言）；直接输出六段正文，不要解释、不要 Markdown 代码块、不要额外标题或编号。"
        )
    else:
        _fmt_zh = {"t2va": "T2VA 文生视频（零图）", "i2va": "I2VA 图生视频（首帧）", "fl2va": "FL2VA 首尾帧"}.get(_fmt_pg, _fmt_pg)
        _frame_rule = ""
        if _fmt_pg == "i2va":
            _frame_rule = "<Picture 1> 是本段首帧图：正文开场第 0 帧充分参考它，从 [Shot 1] 开始写画面如何从首帧状态自然续动。"
        elif _fmt_pg == "fl2va":
            _frame_rule = "<Picture 1> 是首帧图（开场第 0 帧状态）、<Picture 2> 是尾帧图（结尾要落到的状态）：正文从 [Shot 1] 开始写首帧状态、中间变化和末帧状态，过程用连续动作链填充。"
        sys = (
            "你是短剧导演与 MiniMax H3 视频提示词专家。本段使用 H3 官方 %s 模式，只输出三个字段，字段名各占一行并以英文冒号结尾，顺序固定、一个都不能缺：\n"
            "integrated_multimodal_description:\noverall_soundscape:\nnon_diegetic_music:\n"
            "字段要求：\n"
            "- integrated_multimodal_description：先用 1~2 句英文交代画风、色板与光线，再从 [Shot 1] 开始画面叙述，写清景别、运镜、人物动作与表情、场景环境、光线氛围；后续真实切镜才写 [Shot N] At MM:SS.mmm；对白写 <d>[Chinese] 台词</d>（台词保留原语言）；正文不使用 <Subject N>/<Audio N> 等参考素材标签。%s\n"
            "- overall_soundscape：写环境声、动作音效、对白声场等；non_diegetic_music：写背景配乐；没有配乐时字段名单独一行「non_diegetic_music:」，下一行写 N/A。\n"
            "- 每个字段都必须写出实际内容；没有配乐时 non_diegetic_music 统一写成两行「non_diegetic_music:」换行「N/A」；其他字段禁止写 N/A、None、无、暂无、TBD、待补充 等占位符；没有额外音效时 overall_soundscape 写清自然环境声。\n"
            "- 字段内容用英文（对白、歌词、画面内文字保留原语言）；直接输出三栏正文，不要解释、不要 Markdown 代码块、不要额外标题或编号。"
        ) % (_fmt_zh, (" " + _frame_rule) if _frame_rule else "")
    _ctx_pg = compose_prompt_context("prompt", rules=_rules_pg, shot=s, script=sc, model=_pg_model, extra={"text": instruction, "script_id": s.get("script_id") or ""})
    sys = sys + _ctx_pg["text"]
    _sk_user_pg = _ctx_pg.get("user_text") or ""
    _sk_pg = skill_engine.prepare("prompt", s.get("project_id"), ((seg.get("content") or s.get("description") or "")[:800] + " " + instruction))
    if _sk_pg:
        sys = sys + "\n\n" + _sk_pg["text"]
    _ms_rule = "" if _non_h3 else _h3_multishot_rule(_parse_dur_sec(s.get("duration") or seg.get("duration")))
    if _ms_rule:
        sys = sys + "\n\n" + _ms_rule
    user_txt = (
        f"项目：{proj.get('name') or '未命名项目'}\n剧集：{sc.get('title') or '未命名'}\n"
        f"段落 {seg.get('idx') or ''}：{seg.get('title') or s.get('title') or ''}\n"
        f"段落正文（稿件）：\n{(seg.get('content') or s.get('description') or '')[:3000]}\n\n"
        f"镜头信息：景别 {s.get('shot_size') or '—'}；时长 {s.get('duration') or '—'}；场景 {s.get('scene') or '—'}；画面 {s.get('description') or '—'}；台词 {s.get('dialogue') or '—'}；运镜 {s.get('camera') or '—'}\n\n"
        f"画风：{scope_label}" + (f"（{style_note}）" if style_note else "") + "\n"
        + (("生成格式：%s\n" % _fmt_pg) if not _non_h3 else "")
        + _plan_pref_txt
        + ((_sk_user_pg + "\n\n") if _sk_user_pg else "")
        + f"已选资产卡素材（带 <Picture N>/<Audio N>/<Video N> 的是本段实际投喂的参考素材，编号必须原样引用）：\n{asset_txt}\n\n"
    )
    if (s.get("prompt") or "").strip():
        _old_pg = s.get("prompt") or ""
        if _non_h3:
            user_txt += f"旧提示词（仅作剧情参考，必须按目标模型重写，不要照抄）：\n{_old_pg[:1200]}\n\n"
        elif ("subject_definitions:" in _old_pg) or ("integrated_multimodal_description:" in _old_pg):
            user_txt += f"当前已有提示词（保留原有剧情与对白，按本次要求更新并保持官方字段结构）：\n{_old_pg[:3500]}\n\n"
        else:
            user_txt += f"当前已有旧格式提示词（仅作剧情参考；必须按系统要求的 H3 官方字段格式重写，不要保留 '△'、'[Scene]'、'[Camera]' 等旧标记）：\n{_old_pg[:1800]}\n\n"
    if _non_h3:
        _lang_word = "简体中文" if _lang_zh else "英文"
        user_txt += f"【目标模型】{_mp.get('name')}：请用{_lang_word}、严格按系统提示里的【目标模型适配】格式与写法重写本段提示词；不要照抄或保留旧稿的 'Scene 1 | …'、'△'、'[Shot n]' 等标记（除非目标模型格式明确要求时间码）；直接输出提示词正文，不要解释。\n\n"
    if instruction:
        user_txt += f"本次定向修正指令：{instruction}\n\n"
    if _non_h3:
        user_txt += ("请直接输出最终「%s」提示词正文：" % (_mp.get("name") or _pg_model))
    elif _fmt_pg == "ref2va":
        user_txt += "请直接输出 H3 Ref2VA 六段式提示词正文（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music，顺序固定、栏名各起一行加英文冒号）："
    else:
        user_txt += "请直接输出 H3 三栏提示词正文（integrated_multimodal_description / overall_soundscape / non_diegetic_music，栏名各起一行加英文冒号）："
    try:
        out = await skill_engine.run_once(provider, model, [{"role": "system", "content": sys}, {"role": "user", "content": user_txt}], _sk_pg, temperature=0.5)
    except Exception as e:
        _llm_fail(_tid_pg, f"生成提示词失败：{str(e)[:200]}")
        raise HTTPException(502, f"生成提示词失败：{str(e)[:200]}")
    out = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (out or "").strip()).strip()
    if not out:
        _llm_fail(_tid_pg, "模型没有返回提示词")
        raise HTTPException(502, "模型没有返回提示词")
    out = writing_spec.clip_prompt(out)
    out = normalize_prompt_sections(out)
    _pg_issues = check_text(rules=_rules_pg, scope="prompt", text=out, ctx=shot_check_ctx(s))
    _afix = None
    if _auto_fix and any(x.get("level") == "error" for x in _pg_issues):
        try:
            _fix_sys = (
                "你是短剧视频提示词医生。下面提示词被规则检查判为错误，请只修正这些错误，保持原格式、标签编号、说话人编号与对白不变，只输出修正后的提示词正文，不要解释。\n"
                "需要修正的问题：\n" + "\n".join("- %s %s" % (x.get("code"), x.get("message")) for x in _pg_issues if x.get("level") == "error")
            ) + _ctx_pg["text"]
            _fixed = await llm.chat_once(provider, model, [{"role": "system", "content": _fix_sys}, {"role": "user", "content": out}], temperature=0.2, max_tokens=2000)
            _fixed = writing_spec.clip_prompt(re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", (_fixed or "").strip()).strip())
            _fixed = normalize_prompt_sections(_fixed)
            if _fixed and len(_fixed) >= 20:
                _new_issues = check_text(rules=_rules_pg, scope="prompt", text=_fixed, ctx=shot_check_ctx(s))
                _e0 = len([x for x in _pg_issues if x.get("level") == "error"])
                _e1 = len([x for x in _new_issues if x.get("level") == "error"])
                if _e1 < _e0:
                    out = _fixed; _pg_issues = _new_issues; _afix = {"attempted": True, "improved": True}
                else:
                    _afix = {"attempted": True, "improved": False}
            else:
                _afix = {"attempted": True, "improved": False}
        except Exception:
            _afix = {"attempted": True, "improved": False}
    _quality = score_prompt(out, _pg_issues)
    if dry_run:
        _llm_done(_tid_pg, {"shot_id": sid, "chars": len(out), "dry_run": True})
        return {"prompt": out, "shot": s, "compose": _ctx_pg["trace"], "issues": _pg_issues, "quality": _quality, "auto_fix": _afix, "dry_run": True, "skills": _ctx_pg["trace"].get("skills")}
    old_p = (s.get("prompt") or "").strip()
    try:
        if old_p and old_p != out:
            db.execute("CREATE TABLE IF NOT EXISTS shot_prompt_versions(id TEXT PRIMARY KEY, shot_id TEXT, prompt TEXT DEFAULT '', source TEXT DEFAULT '', created_at INTEGER)")
            db.execute("INSERT INTO shot_prompt_versions(id,shot_id,prompt,source,created_at) VALUES(?,?,?,?,?)",
                       (db.uid(), sid, old_p, "generate", db.now()))
            rows = db.query("SELECT id FROM shot_prompt_versions WHERE shot_id=? ORDER BY created_at DESC, rowid DESC", (sid,)) or []
            for r in rows[30:]:
                db.execute("DELETE FROM shot_prompt_versions WHERE id=?", (r["id"],))
    except Exception:
        pass
    _cn_pg = await _pg_translate_cn(out, provider, model)
    db.execute("UPDATE shots SET prompt=?, prompt_cn=? WHERE id=?", (out, _cn_pg, sid))
    try:
        from .. import write_skills as _wsk_mod
        _sf = db.one("SELECT params FROM shots WHERE id=?", (sid,)) or {}
        _sp = json.loads(_sf.get("params") or "{}")
        if not isinstance(_sp, dict):
            _sp = {}
        _sk_trace = _ctx_pg["trace"].get("skills") or {}
        _sp["skillReceipt"] = _wsk_mod.receipt({"sent": _sk_trace.get("sent") or [], "skipped": _sk_trace.get("skipped") or []})
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(_sp, ensure_ascii=False), sid))
    except Exception:
        pass
    try:
        stale.clear_prompt_stale(sid)
        if str(out) != str(old_p) and stale.has_takes(sid):
            stale.mark_video_stale(sid, "提示词已更新，现有视频需重新生成")
    except Exception:
        pass
    shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    try:
        kb_sync.sync_storyboard(s.get("project_id") or "", s.get("script_id") or "")
    except Exception:
        pass
    _llm_done(_tid_pg, {"shot_id": sid, "chars": len(out), "cn_chars": len(_cn_pg)})
    record_usage(_ctx_pg["trace"], _quality, _pg_issues)
    return {"prompt": out, "prompt_cn": _cn_pg, "shot": shot, "compose": _ctx_pg["trace"], "issues": _pg_issues, "quality": _quality, "auto_fix": _afix, "skills": _ctx_pg["trace"].get("skills")}

@router.post("/api/shots/{sid}/prompt/translate")
async def shot_prompt_translate(sid: str, req: Request):
    """导演台：把英文镜头提示词翻译成中文对照。"""
    s = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "镜头不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    text = (b.get("prompt") or s.get("prompt") or "").strip()[:6000]
    if not text:
        raise HTTPException(400, "没有可翻译的提示词")
    provider, model = None, None
    try:
        _allp = db.get_setting("purposes", {}) or {}
        pp = _allp.get("storyboard") or _allp.get("script") or {}
        if pp.get("provider_id"):
            provider, model = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
    except Exception:
        pass
    if not provider or not model:
        provider, model = llm.resolve_llm()
    if not provider or not model:
        raise HTTPException(400, "请先在「接口配置 → 写作与分镜」配置大模型")
    _tid_pt = _llm_task(s.get("project_id"), "prompt_translate",
                        "生成中文对照：" + (s.get("title") or ("第%s段" % (s.get("idx") or ""))).strip()[:30],
                        {"shot_id": sid})
    try:
        out = await _pg_translate_cn(text, provider, model)
    except Exception as e:
        out = ""
        _llm_fail(_tid_pt, f"生成中文对照失败：{str(e)[:200]}")
        raise HTTPException(502, f"生成中文对照失败：{str(e)[:200]}")
    if not out:
        _llm_fail(_tid_pt, "生成中文对照失败：模型没有返回中文译文")
        raise HTTPException(502, "生成中文对照失败：模型没有返回中文译文")
    try:
        db.execute("UPDATE shots SET prompt_cn=? WHERE id=?", (writing_spec.clip_prompt(out), sid))
    except Exception:
        pass
    _llm_done(_tid_pt, {"shot_id": sid, "chars": len(out)})
    return {"text": writing_spec.clip_prompt(out)}


@router.post("/api/shots/{sid}/generate")
async def shot_image(sid: str, req: Request):
    s = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "镜头不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    prompt = b.get("prompt") or s.get("prompt") or s.get("description") or ""
    if not prompt:
        raise HTTPException(400, "该镜头没有生图提示词")
    tid = create_task(s["project_id"], "image", {"prompt": prompt, "shot_id": sid, **b})
    db.execute("UPDATE shots SET status=? WHERE id=?", ("generating", sid))

    async def runner():
        await _run_image_task(tid, s["project_id"], prompt, {**b, "shot_id": sid})
        t = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
        res = db.jload(t["result"], {}) if t else {}
        if t and t["status"] == "done" and res.get("asset_id"):
            db.execute("UPDATE shots SET status=?, asset_id=? WHERE id=?", ("done", res["asset_id"], sid))
        else:
            db.execute("UPDATE shots SET status=? WHERE id=?", ("failed", sid))

    asyncio.create_task(runner())
    return {"task_id": tid}


# ---- 批量操作 ----
class _BatchReq:
    """供批量接口内部调用单条路由时使用的最小 Request 替身。"""
    def __init__(self, body=None):
        self._body = body or {}

    async def json(self):
        return self._body


def _batch_shots(sid, b):
    shots = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx, rowid", (sid,)) or []
    ids = b.get("shot_ids") if isinstance(b.get("shot_ids"), list) else None
    if ids is not None:
        want = {str(x) for x in ids}
        shots = [s for s in shots if s.get("id") in want]
    return shots


@router.post("/api/scripts/{sid}/batch/prompt-generate")
async def batch_prompt_generate(sid: str, req: Request):
    """批量生成提示词（后台任务）：默认只处理没有提示词或提示词待更新且未锁定的段。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    shots = _batch_shots(sid, b or {})
    scope = str((b or {}).get("scope") or "need")
    todo = []
    for s in shots:
        if s.get("prompt_locked"):
            continue
        has_p = bool((s.get("prompt") or "").strip())
        stale_flag = bool(s.get("prompt_stale"))
        if scope == "stale":
            if not stale_flag:
                continue
        elif scope == "missing":
            if has_p:
                continue
        else:
            if has_p and not stale_flag:
                continue
        todo.append(s["id"])
    if not todo:
        return {"count": 0, "task_id": "", "shot_ids": [], "note": "没有需要生成提示词的段（已锁定或已是最新）"}
    pid = sc.get("project_id") or ""
    tid = _llm_task(pid, "shot_prompt", "批量生成提示词 · %d 段" % len(todo), {"script_id": sid, "batch": True, "count": len(todo)})

    async def runner():
        ok = 0
        fail = 0
        errs = []
        total = len(todo)
        for i, sid2 in enumerate(todo, 1):
            if _is_cancelled(tid):
                break
            try:
                await shot_prompt_generate(sid2, _BatchReq({}))
                ok += 1
            except HTTPException as e:
                if e.status_code == 499:
                    break
                fail += 1
                errs.append(str(e.detail)[:100])
            except Exception as e:
                fail += 1
                errs.append(str(e)[:100])
            try:
                update_task(tid, progress=min(99, int(i * 100 / total)))
            except Exception:
                pass
        if _is_cancelled(tid):
            _llm_fail(tid, "已手动停止")
        else:
            _llm_done(tid, {"ok": ok, "fail": fail, "count": total, "errors": errs[:5]})

    asyncio.get_running_loop().create_task(runner())
    return {"count": len(todo), "task_id": tid, "shot_ids": todo}


@router.post("/api/scripts/{sid}/batch/review")
async def batch_review(sid: str, req: Request):
    """批量审核：state=accepted|pending|rework；accepted 只对已采用成片的段生效。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    state = str((b or {}).get("state") or "").strip().lower()
    if state not in ("accepted", "pending", "rework"):
        raise HTTPException(400, "state 必须是 accepted / pending / rework")
    shots = _batch_shots(sid, b or {})
    done = 0
    skipped = 0
    for s in shots:
        p = db.jload(s.get("params"), {}) or {}
        if not isinstance(p, dict):
            p = {}
        cur_state = str(p.get("review") or "pending")
        if state == "accepted" and not p.get("chosenTakeId"):
            skipped += 1
            continue
        if cur_state == state and not (state == "accepted" and not p.get("reviewAt")):
            continue
        p["review"] = state
        p["reviewAt"] = int(time.time() * 1000) if state == "accepted" else 0
        if state == "accepted":
            _tid = str(p.get("chosenTakeId") or "")
            if not _tid:
                _tr = db.query("SELECT id FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY updated_at DESC LIMIT 1", (s["id"],)) or []
                _tid = str((_tr[0] if _tr else {}).get("id") or "")
            p["reviewedTakeId"] = _tid
            p["reviewedAt"] = p["reviewAt"]
            p["reworkReason"] = ""
        else:
            if state == "pending":
                p["reviewedTakeId"] = ""
                p["reviewedAt"] = 0
            p["reworkReason"] = ""
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), s["id"]))
        done += 1
    return {"ok": True, "updated": done, "skipped": skipped}


@router.post("/api/scripts/{sid}/batch/video-generate")
async def batch_video_generate(sid: str, req: Request):
    """批量出片：对本集已有提示词、尚未采用成片且不在生成中的段提交视频生成（一次最多 12 段；云端会计费）。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b or {}
    from .director import takes_generate
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    shots = _batch_shots(sid, b)
    only_failed = bool(b.get("only_failed"))
    force = bool(b.get("force"))
    limit = max(1, min(12, int(b.get("limit") or 12)))
    targets = []
    skipped = 0
    for s in shots:
        p = db.jload(s.get("params"), {}) or {}
        if not isinstance(p, dict):
            p = {}
        if not (s.get("prompt") or "").strip():
            skipped += 1
            continue
        if p.get("chosenTakeId") and not force:
            skipped += 1
            continue
        if s.get("status") == "generating":
            skipped += 1
            continue
        if only_failed and s.get("status") != "failed":
            skipped += 1
            continue
        targets.append(s)
    overflow = max(0, len(targets) - limit)
    targets = targets[:limit]
    created = []
    errors = []
    for s in targets:
        try:
            r = await takes_generate(s["id"], _BatchReq({"count": 1, "endpoint": b.get("endpoint"), "workflowId": b.get("workflowId")}))
            items = r.get("items") or []
            created.append({"shot_id": s["id"], "take_id": (items[0].get("id") if items else ""), "task_id": ((r.get("task_ids") or [""])[0])})
        except HTTPException as e:
            errors.append({"shot_id": s["id"], "error": str(e.detail)[:120]})
        except Exception as e:
            errors.append({"shot_id": s["id"], "error": str(e)[:120]})
    try:
        kb_sync.sync_storyboard(sc.get("project_id") or "", sid)
    except Exception:
        pass
    return {"ok": True, "count": len(created), "items": created, "errors": errors[:8], "skipped": skipped + overflow, "overflow": overflow}


# ---- 旧段落存档 ----
@router.get("/api/projects/{pid}/segment-archives")
def list_segment_archives(pid: str, script_id: str = ""):
    return {"items": seg_archive.list_archives(pid, script_id or "")}


@router.post("/api/scripts/{sid}/segment-archives")
async def create_segment_archive(sid: str, req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    aid = seg_archive.snapshot(sid, "手动存档", str((b or {}).get("note") or "手动保存当前段落快照")[:80], pid=sc.get("project_id") or "")
    if not aid:
        raise HTTPException(400, "本集还没有段落，无法存档")
    return {"ok": True, "id": aid}


@router.post("/api/segment-archives/{aid}/restore")
def restore_segment_archive(aid: str):
    r, err = seg_archive.restore(aid)
    if err:
        raise HTTPException(404 if "不存在" in err else 400, err)
    return r


@router.delete("/api/segment-archives/{aid}")
def delete_segment_archive(aid: str):
    seg_archive.delete(aid)
    return {"ok": True}


