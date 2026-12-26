"""故事档案：按集增量抽取（面向几百集剧本）。

设计：
- 每集单独抽取「本集增量 delta JSON」（长集按场景/段落切块，每块 ≤ ~6000 字）；
- 本地确定性合并进现有档案（复用 _merge_bible；人物 state 允许按后续集更新，其它字段只补空）；
- 每集按内容 hash + 抽取版本缓存（bible_episodes 表）：重复点击只抽新增/变更的集，可中断续跑；
- 抽取模型默认优先本机轻量写作模型（无 API 的镜像开箱可用），其次 purposes.bible，其次写作接口；
- 后台任务化（任务中心可见、可取消），逐集落缓存，定期保存档案。
"""
import asyncio
import hashlib
import json
import re
import time

from . import db, llm
from .common import _is_cancelled, _llm_task, _llm_done, _llm_fail, extract_json, update_task, _CANCELLED
from .routers.bible import (
    _aliases, _clean_bible, _episodes, _find_person, _int, _load, _merge_bible, _norm, _record_change,
    _enrich_impact, _save, _s, _stats,
)

EXTRACT_VERSION = "delta-v1"
CHUNK_SIZE = 6000          # 每块最多字符数（约 3–4K token）
MAX_CHUNKS_PER_EP = 16     # 单集最多块数（超长集截断保护）
SAVE_EVERY = 8             # 每处理多少集保存一次中间结果

_RUNNING = {}              # project_id -> task_id


def _ensure_table():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS bible_episodes (project_id TEXT, script_id TEXT, content_hash TEXT, summary TEXT DEFAULT '', model TEXT DEFAULT '', version TEXT DEFAULT '', ok INTEGER DEFAULT 0, error TEXT DEFAULT '', chunks INTEGER DEFAULT 0, extracted_at INTEGER, PRIMARY KEY(project_id, script_id))")
    except Exception:
        pass


def content_hash(text):
    return hashlib.sha256((EXTRACT_VERSION + "\n" + str(text or "")).encode("utf-8")).hexdigest()[:32]


def extract_model_pair():
    """选抽取模型：purposes.bible → 本机轻量写作模型（跳过 Qwen4/识图）→ 写作用途/默认。返回 (provider, model, source)。"""
    try:
        allp = db.get_setting("purposes", {}) or {}
    except Exception:
        allp = {}
    pb = allp.get("bible") if isinstance(allp.get("bible"), dict) else None
    if pb and pb.get("provider_id"):
        p, m = llm.resolve_llm(pb.get("provider_id"), pb.get("model"))
        if p and m:
            return p, m, "bible-purpose"
    try:
        rows = db.query("SELECT * FROM providers WHERE COALESCE(enabled,1)=1 ORDER BY created_at") or []
    except Exception:
        rows = []
    for r in rows:
        try:
            if not llm.is_local_url(r.get("base_url") or ""):
                continue
            ms = [str(x) for x in (db.jload(r.get("models"), []) or [])]
        except Exception:
            continue
        for m in ms:
            low = m.lower()
            if "qwen4" in low or "vl" in low or "vision" in low or "embed" in low:
                continue
            if any(k in low for k in ("4b", "3b", "1.5b", "0.5b", "mini", "small", "qwen3", "qwen2.5")):
                return r, m, "local-light"
    for key in ("script", "storyboard", "agent"):
        pp = allp.get(key) if isinstance(allp.get(key), dict) else None
        if pp and pp.get("provider_id"):
            p, m = llm.resolve_llm(pp.get("provider_id"), pp.get("model"))
            if p and m:
                return p, m, "purpose:" + key
    p, m = llm.resolve_llm()
    if p and m:
        return p, m, "default"
    return None, None, ""


def model_info():
    p, m, src = extract_model_pair()
    label = {
        "bible-purpose": "故事档案抽取（指定模型）",
        "local-light": "本机轻量写作模型（自动）",
    }.get(src) or ("默认写作接口" if src else "未配置")
    return {"provider_id": (p or {}).get("id") or "", "provider": (p or {}).get("name") or "",
            "model": m or "", "source": src or "", "label": (label + (" · " + m if m else "")) if m else label,
            "configured": bool(p and m)}


def split_chunks(text):
    """按段落/场景边界把正文切成 ≤ CHUNK_SIZE 的块；超长段落硬切。"""
    text = str(text or "").strip()
    if not text:
        return []
    if len(text) <= CHUNK_SIZE:
        return [text]
    paras = re.split(r"(?=\n\s*(?:第[一二三四五六七八九十百千0-9]+[场章集]|场景\s*\d|内景|外景|INT\.|EXT\.))", text)
    chunks, cur = [], ""
    for p in paras:
        p = (p or "").strip("\n")
        if not p:
            continue
        if len(p) > CHUNK_SIZE:
            if cur:
                chunks.append(cur.strip())
                cur = ""
            for i in range(0, len(p), CHUNK_SIZE - 200):
                seg = p[i:i + CHUNK_SIZE].strip()
                if seg:
                    chunks.append(seg)
            continue
        if cur and len(cur) + len(p) + 2 > CHUNK_SIZE:
            chunks.append(cur.strip())
            cur = p
        else:
            cur = (cur + "\n" + p) if cur else p
    if cur.strip():
        chunks.append(cur.strip())
    return chunks[:MAX_CHUNKS_PER_EP] if chunks else [text[:CHUNK_SIZE]]


DELTA_SYS = """你是影视项目的剧本统筹。现在只处理【当前这一集（或其中一块）】的剧本文本，输出这一集/这一块给故事档案带来的「增量」JSON。
只输出 JSON（不要解释、不要 markdown 代码块），结构：
{"people":[{"name":"角色名","role":"主角/反派/配角/其他","aliases":"别名或称呼","identity":"身份与性格(<=50字)","state":"截至本集的当前状态：在世/受伤/死亡/去向/当前目标(<=60字)","note":"补充(<=60字)"}],
"relations":[{"a":"角色A","b":"角色B","type":"关系","note":"变化或张力(<=40字)"}],
"worldRules":[{"text":"世界设定或铁律(<=60字)"}],
"locations":[{"name":"地点","note":"特征或用途(<=40字)"}],
"props":[{"name":"关键道具","note":"作用(<=40字)"}],
"threads":[{"title":"未解决/新埋的悬念(<=40字)","state":"open 或 closed","episode":集数数字,"note":"说明(<=60字)"}],
"knows":[{"who":"角色名或观众","topic":"知道了什么事(<=40字)","kind":"character 或 audience","episode":集数数字}],
"events":[{"episode":集数数字,"text":"关键事件(<=60字)","major":true或false}],
"summary":"本集剧情摘要(80~160字)"}
要求：
- 只根据当前文本，不要编造；不要重复「已知实体」里已经写明的旧信息，但角色状态有变化（受伤/死亡/目标改变等）必须用 state 更新；关系/线索/知情/事件只写本集新增或变化的。
- 已有角色/地点/道具尽量沿用「已知实体」中的名称（可写别名）。
- threads：未揭晓/未回收放 open，本集回收/揭晓的写 closed；episode 填当前集数。
- 全部用中文（专有名词除外）。没有的类别用空数组。"""


def _known_hint(bible):
    b = bible if isinstance(bible, dict) else {}
    ppl = []
    for p in (b.get("people") or [])[:100]:
        if not isinstance(p, dict):
            continue
        nm = str(p.get("name") or "").strip()
        if not nm:
            continue
        bits = nm
        if p.get("role"):
            bits += "(" + str(p["role"])[:6] + ")"
        if p.get("aliases"):
            bits += "[" + str(p["aliases"])[:20] + "]"
        ppl.append(bits)
    locs = [str(x.get("name") or "") for x in (b.get("locations") or []) if isinstance(x, dict) and x.get("name")][:30]
    props = [str(x.get("name") or "") for x in (b.get("props") or []) if isinstance(x, dict) and x.get("name")][:30]
    parts = []
    if ppl:
        parts.append("人物：" + "、".join(ppl))
    if locs:
        parts.append("地点：" + "、".join(locs))
    if props:
        parts.append("道具：" + "、".join(props))
    return "；".join(parts)[:1100]


def _fill_episode(inc, ep_n):
    if not isinstance(inc, dict):
        return inc
    for key in ("threads", "knows", "events"):
        for x in inc.get(key) or []:
            if isinstance(x, dict) and not x.get("episode"):
                x["episode"] = ep_n
    return inc


def merge_delta(base, inc):
    """把一集的增量合并进档案：复用 _merge_bible（新条目/补空），并允许人物 state 按最新集覆盖。"""
    merged, counts = _merge_bible(base, inc)
    try:
        for p in inc.get("people") or []:
            if not isinstance(p, dict):
                continue
            nm = _s(p.get("name"), 30)
            if not nm:
                continue
            cur = _find_person(merged.get("people") or [], nm)
            if cur is None:
                continue
            st = _s(p.get("state"), 160)
            if st and _norm(st) != _norm(cur.get("state") or ""):
                cur["state"] = st
                counts["people"] = int(counts.get("people") or 0) + 1
    except Exception:
        pass
    return _clean_bible(merged), counts


async def _call_delta(provider, model, ep, chunk, ci, nchunks, known):
    user = ("【当前集】第%d集《%s》（第 %d/%d 块）\n%s\n\n【本集正文】\n%s\n\n请只输出这一块给故事档案带来的增量 JSON。" % (
        ep.get("n") or 0, ep.get("title") or "", ci + 1, nchunks,
        ("【已知实体（供沿用，不要重复输出旧信息）】\n" + known + "\n\n") if known else "",
        chunk))
    msgs = [{"role": "system", "content": DELTA_SYS}, {"role": "user", "content": user}]
    last = None
    for attempt in range(2):
        try:
            text = await llm.chat_once(provider, model, msgs, temperature=0.25, max_tokens=1600)
            data = extract_json((text or "").strip())
            if not isinstance(data, dict):
                raise ValueError("返回不是 JSON 对象")
            return data
        except Exception as e:
            last = e
            await asyncio.sleep(0.6 * (attempt + 1))
    raise RuntimeError(str(last)[:160])


async def run_extract(pid, tid, mode="incremental", script_ids=None):
    """后台任务：按集抽取增量 → 合并 → 缓存；支持增量/全量/指定集；可取消、可续跑。"""
    _ensure_table()
    provider, model, _src = extract_model_pair()
    eps = _episodes(pid)
    total = len(eps)
    existing = _load(pid)
    bible = existing
    selected = set(str(x) for x in (script_ids or []) if str(x or "").strip())
    if selected:
        eps_run = [e for e in eps if e.get("id") in selected]
    else:
        eps_run = eps
    cached = {}
    try:
        for r in db.query("SELECT * FROM bible_episodes WHERE project_id=?", (pid,)) or []:
            cached[r.get("script_id")] = r
    except Exception:
        cached = {}
    total_added = {"people": 0, "relations": 0, "worldRules": 0, "locations": 0, "props": 0, "threads": 0, "knows": 0, "events": 0}
    processed = reused = 0
    failed = []
    stopped = False
    saved_version = model or ""

    def _save_cache(ep, h, ok, summary="", error="", chunks=0):
        try:
            db.execute("INSERT OR REPLACE INTO bible_episodes(project_id,script_id,content_hash,summary,model,version,ok,error,chunks,extracted_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (pid, ep.get("id") or "", h, summary[:400], saved_version, EXTRACT_VERSION, 1 if ok else 0, error[:300], int(chunks), db.now()))
        except Exception:
            pass

    def _pct():
        return min(99, int(round(100.0 * (processed + reused + len(failed)) / max(1, len(eps_run)))))

    try:
        for idx, ep in enumerate(eps_run):
            if _is_cancelled(tid):
                stopped = True
                break
            content = str(ep.get("content") or "")
            h = content_hash(content)
            crow = cached.get(ep.get("id"))
            if mode != "full" and crow and crow.get("ok") and crow.get("content_hash") == h and crow.get("version") == EXTRACT_VERSION:
                reused += 1
                if not selected and idx % 5 == 0:
                    update_task(tid, progress=max(15, _pct()))
                continue
            if not content.strip():
                _save_cache(ep, h, True, summary="", chunks=0)
                reused += 1
                continue
            chunks = split_chunks(content)
            ep_bible = bible
            summaries = []
            chunk_ok, chunk_err = 0, ""
            for ci, ch in enumerate(chunks):
                if _is_cancelled(tid):
                    stopped = True
                    break
                try:
                    inc = await _call_delta(provider, model, ep, ch, ci, len(chunks), _known_hint(ep_bible))
                    _fill_episode(inc, ep.get("n") or (idx + 1))
                    ep_bible, c = merge_delta(ep_bible, inc)
                    for k in total_added:
                        total_added[k] += int(c.get(k) or 0)
                    if str(inc.get("summary") or "").strip():
                        summaries.append(str(inc.get("summary")).strip()[:200])
                    chunk_ok += 1
                except Exception as e:
                    chunk_err = str(e)[:160]
                    break
            if stopped:
                # 中途取消：保留已完成块合并结果
                bible = ep_bible
                break
            bible = ep_bible
            if chunk_err and chunk_ok == 0:
                failed.append({"idx": ep.get("n"), "title": ep.get("title") or "", "error": chunk_err})
                _save_cache(ep, h, False, error=chunk_err, chunks=len(chunks))
            else:
                processed += 1
                summary = " ".join(summaries)[:360]
                _save_cache(ep, h, True, summary=summary, error=chunk_err, chunks=len(chunks))
                if chunk_err:
                    failed.append({"idx": ep.get("n"), "title": ep.get("title") or "", "error": "部分块失败：" + chunk_err})
            if not _is_cancelled(tid):
                try:
                    update_task(tid, progress=max(15, _pct()), result=json.dumps({"phase": "extract", "processed": processed, "reused": reused, "failed": len(failed), "total": len(eps_run)}, ensure_ascii=False))
                except Exception:
                    pass
            if (processed + len(failed)) and (processed + len(failed)) % SAVE_EVERY == 0:
                try:
                    _save(pid, _clean_bible(bible))
                except Exception:
                    pass
    except Exception as e:
        # 兜底：保存已合并内容并标记失败
        try:
            _save(pid, _clean_bible(bible))
        except Exception:
            pass
        _RUNNING.pop(pid, None)
        _llm_fail(tid, "故事档案抽取异常：%s" % str(e)[:160])
        return
    finally:
        _RUNNING.pop(pid, None)

    # 收尾保存 + 变更历史/影响（只记一次）
    saved = existing
    rec = None
    try:
        saved = _save(pid, _clean_bible(bible))
        rec = _record_change(pid, existing, saved, by="llm", note=("AI 分集抽取（已停止）" if stopped else "AI 分集抽取"))
    except Exception:
        rec = None
    if stopped:
        try:
            update_task(tid, status="cancelled", progress=100, result=json.dumps({"ok": False, "cancelled": True, "processed": processed, "reused": reused, "failed": failed, "total": len(eps_run)}, ensure_ascii=False))
        except Exception:
            pass
        return
    res = {"ok": True, "processed": processed, "reused": reused, "failed": failed, "total": len(eps_run),
           "added": total_added, "stats": _stats(saved), "rev": (rec or {}).get("rev")}
    try:
        if rec and rec.get("impact"):
            res["impact"] = _enrich_impact(pid, rec.get("impact"))
    except Exception:
        pass
    _llm_done(tid, res)


def extract_info(pid):
    _ensure_table()
    eps = _episodes(pid)
    try:
        rows = db.query("SELECT * FROM bible_episodes WHERE project_id=?", (pid,)) or []
    except Exception:
        rows = []
    by = {r.get("script_id"): r for r in rows}
    cached = changed = 0
    for e in eps:
        h = content_hash(e.get("content") or "")
        r = by.get(e.get("id"))
        if r and r.get("ok") and r.get("content_hash") == h and r.get("version") == EXTRACT_VERSION:
            cached += 1
        else:
            changed += 1
    # 最近一次抽取任务
    task = None
    try:
        rows_t = db.query("SELECT id, status, progress, payload, result, error, created_at, updated_at FROM tasks WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT 40", (pid,)) or []
        for t in rows_t:
            pl = t.get("payload")
            if isinstance(pl, str) and "bible_extract" in pl:
                task = t
                break
    except Exception:
        task = None
    running = pid in _RUNNING
    if task and task.get("status") == "running" and not running:
        # 服务重启/进程中断留下的 running 任务：标为失败（缓存仍在，重跑不会重抽已完成集）
        try:
            update_task(task.get("id"), status="failed", progress=100, error="抽取任务已中断（服务重启或异常），可重新点击继续（已完成的集已缓存）")
        except Exception:
            pass
        task["status"] = "failed"
        task["error"] = "抽取任务已中断（服务重启或异常），可重新点击继续（已完成的集已缓存）"
    if task and isinstance(task.get("result"), str):
        try:
            task["result"] = json.loads(task.get("result") or "{}")
        except Exception:
            task["result"] = {}
    return {"total": len(eps), "cached": cached, "changed": changed, "version": EXTRACT_VERSION,
            "model": model_info(), "running": running, "running_task_id": _RUNNING.get(pid) or "",
            "task": task, "summaries": sum(1 for r in rows if str(r.get("summary") or "").strip())}


def stop_extract(pid):
    tid = _RUNNING.get(pid) or ""
    if not tid:
        return {"ok": True, "stopped": False}
    try:
        _CANCELLED.add(tid)
        update_task(tid, status="cancelled", progress=100, error="已手动停止")
    except Exception:
        pass
    return {"ok": True, "stopped": True, "task_id": tid}
