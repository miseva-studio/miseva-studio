"""短剧工作室 · 制作素材：按集提取资产清单（LLM 素材清单分析）/ 优化资产卡提示词 / 按资产出图。"""
import asyncio
import json
import os
import re
import time

from fastapi import APIRouter, HTTPException, Request

from .. import assets_lib, comfy, config as cfg, db, kb_sync, llm, skill_engine
from ..common import _llm_done, _llm_fail, _llm_task, create_task, update_task
from ..rules import _rules
from ..preset_engine import asset_preset_hint, compose_prompt_context, negative_prompts
from . import images as images_router

router = APIRouter()

ASSET_DIR = cfg.ASSET_DIR

TYPE_MAP = [
    (("人物", "角色", "人物素材", "人物卡"), "CHR"),
    (("场景", "环境", "地点"), "SCN"),
    (("道具", "物品", "物件"), "PRP"),
    (("视觉特效", "特效", "vfx", "氛围特效"), "VFX"),
    (("音色", "音色素材", "声音", "配音", "音频"), "AUD"),
]
KIND_LABEL = {"CHR": "人物", "SCN": "场景", "PRP": "道具", "VFX": "视觉特效", "AUD": "音色素材"}
DEFAULT_ASPECT = {"CHR": "3:4", "SCN": "16:9", "PRP": "1:1", "VFX": "16:9", "AUD": "1:1"}
ASPECT_SIZE = {"16:9": (1344, 768), "9:16": (768, 1344), "3:4": (896, 1152), "4:3": (1152, 896), "1:1": (1024, 1024)}

_GEN_SEM = asyncio.Semaphore(2)


def _pick_llm(keys):
    """按用途顺序取分析用的大模型（素材清单分析 → 写作 → 分镜 → AGENT → 默认）。"""
    pp = db.get_setting("purposes", {}) or {}
    for key in keys:
        sel = pp.get(key) or {}
        if sel.get("provider_id"):
            try:
                p, m = llm.resolve_llm(sel.get("provider_id"), sel.get("model"))
                if p and m:
                    return p, m
            except Exception:
                pass
    try:
        p, m = llm.resolve_llm()
        if p and m:
            return p, m
    except Exception:
        pass
    return None, None


def _parse_json(text):
    t = (text or "").strip()
    if not t:
        return None
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", t)
    if m:
        t = m.group(1).strip()
    try:
        return json.loads(t)
    except Exception:
        pass
    for a, b in (("{", "}"), ("[", "]")):
        i, j = t.find(a), t.rfind(b)
        if i >= 0 and j > i:
            try:
                return json.loads(t[i:j + 1])
            except Exception:
                pass
    return None


def _salvage_items(text):
    """输出被截断（推理模型耗尽 max_tokens）时，从残缺 JSON 中捞出已完整的对象条目。"""
    t = text or ""
    dec = json.JSONDecoder()
    out = []
    i = 0
    while True:
        j = t.find("{", i)
        if j < 0:
            break
        try:
            obj, end = dec.raw_decode(t, j)
        except Exception:
            i = j + 1
            continue
        if isinstance(obj, dict) and not any(isinstance(obj.get(k), list) for k in ("assets", "items", "list", "data")):
            out.append(obj)
        i = end
    return out

def _norm_kind(raw, name=""):
    r = str(raw or "").strip().lower()
    for keys, code in TYPE_MAP:
        for k in keys:
            if k.lower() in r:
                return code
    nm = str(name or "")
    if any(k in nm for k in ("音色", "配音", "声音")):
        return "AUD"
    if nm.endswith(("声", "音")):
        return "AUD"
    return "PRP"


def _clean_name(s):
    s = " ".join(str(s or "").split())
    return s[:40]


def _enrich_all(pid):
    rows = db.query("SELECT * FROM assets WHERE project_id=? ORDER BY created_at DESC", (pid,)) or []
    for r in rows:
        assets_lib.enrich_asset(r)
    return rows


def _save_meta(aid, meta):
    db.execute("UPDATE assets SET meta=? WHERE id=?", (json.dumps(meta or {}, ensure_ascii=False), aid))


# ---------------- 按集提取资产清单 ----------------
@router.post("/api/projects/{pid}/assets/extract")
async def extract_assets(pid: str, req: Request):
    b = await req.json()
    script_id = (b.get("script_id") or "").strip()
    script = db.one("SELECT * FROM scripts WHERE id=? AND project_id=?", (script_id, pid)) if script_id else None
    if not script:
        raise HTTPException(400, "请先选择当前集（剧本）")
    shots = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx, rowid", (script_id,)) or []
    content = (script.get("content") or "").strip()
    if not content and not shots:
        raise HTTPException(400, "当前集还没有剧本正文或分镜，无法提取资产清单")
    provider, model = _pick_llm(("asset_list", "script", "storyboard", "agent"))
    if not provider or not model:
        raise HTTPException(400, "还没有配置「素材清单分析」接口：请到「接口配置 → 写作与分镜 → 按用途单独指定 → 素材清单分析」选择模型并保存")
    _tid_ex = _llm_task(pid, "asset_extract", "提取资产清单（当前集）：" + (script.get("title") or "").strip()[:30], {"script_id": script_id})

    shot_txt = ""
    if shots:
        parts = []
        for s in shots[:120]:
            parts.append(
                f"{s.get('idx')}. [{s.get('shot_size') or ''}] {s.get('title') or ''} {s.get('scene') or ''} "
                f"画面：{(s.get('description') or '')[:120]} 台词：{(s.get('dialogue') or '')[:60]}"
            )
        shot_txt = "\n".join(parts)

    sys_prompt = (
        "你是影视制片与美术统筹。请阅读本集剧本与分镜，提取本集需要制作的全部素材清单（人物、场景、道具、视觉特效、音色素材）。"
        "只输出 JSON，不要任何解释。JSON 格式：\n"
        '{"assets":[{"type":"人物|场景|道具|视觉特效|音色素材","name":"简洁名称","desc":"一句话说明（外貌/用途/材质/风格）",'
        '"prompt":"用于 AI 生成该素材图的详细提示词（人物含性别年龄发型服饰气质；场景含时间天气环境氛围构图；道具含外观材质；特效含视觉风格），中文 80-160 字",'
        '"shots":[用到该素材的分镜序号整数数组，如 [1,3,5]]}]}\n'
        "规则：name 要简洁唯一（人物用角色名；场景用「地点+时间」如 出租屋清晨；道具用道具名；音色素材用「角色名音色」）；"
        "shots 必须填【本集分镜】中真正出现/需要该素材的镜号（对应分镜列表前面的数字 1、2、3…，可多个）；没提到分镜时按剧本正文推断；"
        "不要重复、不要输出镜头本身、不要输出画面里出现的小物件以外无关内容；总数不超过 40 项。"
    )
    _r_ext = _rules()
    sys_prompt = sys_prompt + compose_prompt_context("asset_extract", rules=_r_ext, script=script, extra={"pid": pid})["text"] + asset_preset_hint(_r_ext)
    _sk_ex = skill_engine.prepare("asset_extract", pid, (script.get("title") or "") + " " + content[:1500])
    if _sk_ex:
        sys_prompt += "\n\n" + _sk_ex["text"]
    user_prompt = f"剧本标题：{script.get('title') or ''}\n\n【剧本正文】\n{content[:12000]}\n"
    if shot_txt:
        user_prompt += f"\n【本集分镜（供参考）】\n{shot_txt[:6000]}\n"
    try:
        text = await skill_engine.run_once(
            provider, model,
            [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}],
            _sk_ex, temperature=0.3, max_tokens=16000,
        )
    except Exception as e:
        _llm_fail(_tid_ex, f"素材清单分析失败：{str(e)[:200]}")
        raise HTTPException(502, f"素材清单分析失败：{str(e)[:200]}")
    data = _parse_json(text)
    items = []
    if isinstance(data, dict):
        for k in ("assets", "items", "list", "data"):
            if isinstance(data.get(k), list):
                items = data[k]
                break
    elif isinstance(data, list):
        items = data
    if not items:
        # 推理模型可能把 max_tokens 耗在思考上导致 JSON 截断，捞出已完整的条目
        items = [it for it in _salvage_items(text) if it.get("name") or it.get("title")]
    if not items:
        _llm_fail(_tid_ex, "素材清单分析未返回可解析的 JSON（模型输出可能被截断）")
        raise HTTPException(502, "素材清单分析未返回可解析的 JSON（模型输出可能被截断），请重试或换一个模型")

    existing = db.query("SELECT * FROM assets WHERE project_id=?", (pid,)) or []
    by_key = {}
    for a in existing:
        by_key.setdefault((str(a.get("kind") or "").strip().upper(), _clean_name(a.get("name")).lower()), a)

    _idx_to_shot = {}
    for _s in (shots or []):
        try:
            _idx_to_shot[int(_s.get("idx") or 0)] = _s.get("id")
        except Exception:
            pass

    def _shots_used(it, name):
        """资产 → 本集用到它的镜头 id 列表：优先用模型给出的镜号，缺失时按名称在分镜文本里兜底匹配。"""
        out = []
        raw = it.get("shots") if isinstance(it.get("shots"), list) else (it.get("shot_ids") if isinstance(it.get("shot_ids"), list) else [])
        for v in raw:
            try:
                n = int(str(v).strip().lstrip("#").split(".")[0])
            except Exception:
                n = 0
            sid_ = _idx_to_shot.get(n)
            if sid_ and sid_ not in out:
                out.append(sid_)
        if not out:
            nm = _clean_name(name)
            keys = [k for k in re.split(r"[·•/,，、\s（）()]+", nm) if len(k) >= 2]
            full = str(name or "").strip()
            if len(full) >= 2 and full not in keys:
                keys.append(full)
            for _s in (shots or []):
                hay = " ".join(str(_s.get(k) or "") for k in ("title", "scene", "description", "dialogue", "camera"))
                if any(k in hay for k in keys):
                    out.append(_s.get("id"))
        return [x for x in out if x]

    added, updated = 0, 0
    seen = set()
    now = int(db.now())
    ep_title = (script.get("title") or "").strip()[:40]
    for it in items[:60]:
        if not isinstance(it, dict):
            continue
        name = _clean_name(it.get("name") or it.get("title") or "")
        if not name:
            continue
        kind = _norm_kind(it.get("type") or it.get("kind"), name)
        key = (kind, name.lower())
        if key in seen:
            continue
        seen.add(key)
        desc = " ".join(str(it.get("desc") or it.get("description") or "").split())[:300]
        prompt = " ".join(str(it.get("prompt") or "").split())[:1200] or (f"{name}，{desc}" if desc else name)
        aspect = DEFAULT_ASPECT.get(kind, "1:1")
        shot_used = _shots_used(it, name)
        old = by_key.get(key)
        if old:
            meta = db.jload(old.get("meta"), {}) or {}
            meta.update({"desc": desc or meta.get("desc") or "", "ep": ep_title, "script_id": script_id, "kind_label": KIND_LABEL.get(kind, "")})
            if shot_used:
                meta["shots"] = shot_used
            if not meta.get("aspect"):
                meta["aspect"] = aspect
            new_prompt = prompt if prompt and (not (old.get("prompt") or "").strip() or not meta.get("optimized")) else (old.get("prompt") or prompt)
            db.execute("UPDATE assets SET prompt=?, meta=? WHERE id=?", (new_prompt, json.dumps(meta, ensure_ascii=False), old["id"]))
            updated += 1
        else:
            aid = db.uid()
            meta = {
                "desc": desc, "ep": ep_title, "script_id": script_id, "kind_label": KIND_LABEL.get(kind, ""),
                "status": "pending", "version": "v1", "source": "extract", "aspect": aspect, "optimized": False,
                "shots": shot_used,
            }
            db.execute(
                "INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
                (aid, pid, kind, name, "", prompt, json.dumps(meta, ensure_ascii=False), now),
            )
            by_key[key] = {"id": aid, "kind": kind, "name": name}
            added += 1
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", (now, pid))
    try:
        kb_sync.sync_assets(pid)
    except Exception:
        pass
    _all = _enrich_all(pid)
    _llm_done(_tid_ex, {"added": added, "updated": updated, "total": len(_all)})
    return {"ok": True, "added": added, "updated": updated, "parsed": len(items), "total": len(_all), "assets": _all}


# ---------------- 优化资产卡提示词 ----------------
@router.post("/api/projects/{pid}/assets/optimize")
async def optimize_assets(pid: str, req: Request):
    b = await req.json()
    ids = [x for x in (b.get("ids") or []) if isinstance(x, str)]
    script_id = (b.get("script_id") or "").strip()
    rows = db.query("SELECT * FROM assets WHERE project_id=?", (pid,)) or []
    if ids:
        want = set(ids)
        targets = [a for a in rows if a["id"] in want]
    elif script_id:
        targets = []
        for a in rows:
            m = db.jload(a.get("meta"), {}) or {}
            if (m.get("script_id") or "") == script_id and (a.get("kind") or "").upper() in ("CHR", "SCN", "PRP", "VFX"):
                targets.append(a)
    else:
        targets = [a for a in rows if (a.get("kind") or "").upper() in ("CHR", "SCN", "PRP", "VFX")]
    targets = [a for a in targets if (a.get("kind") or "").upper() in ("CHR", "SCN", "PRP", "VFX")][:30]
    if not targets:
        raise HTTPException(400, "没有需要优化提示词的资产（人物 / 场景 / 道具 / 视觉特效）")
    provider, model = _pick_llm(("optimize", "asset_list", "script", "agent"))
    if not provider or not model:
        raise HTTPException(400, "还没有可用的文本模型：请到「接口配置 → 写作与分镜」配置模型")
    _tid_opt = _llm_task(pid, "asset_optimize", "优化资产卡提示词：%d 项" % len(targets), {"count": len(targets)})

    updated = 0
    sys_prompt = (
        "你是 AI 影视美术指导，擅长为出图写高质量提示词。请为每个资产写一段可直接用于生图的中文提示词（80-160 字）："
        "具体描述主体外观、服饰、材质、光线、构图景别与画风；不要出现「参考」「如图」「保持」等字眼，不要解释。"
        '只输出 JSON：{"items":[{"id":"资产id","prompt":"提示词"}]}'
    )
    _r_opt = _rules()
    sys_prompt = sys_prompt + compose_prompt_context("asset_optimize", rules=_r_opt, extra={"pid": pid, "text": " ".join(((a.get("name") or "") + " " + ((db.jload(a.get("meta"), {}) or {}).get("desc") or "")) for a in targets)})["text"] + asset_preset_hint(_r_opt)
    _sk_opt = skill_engine.prepare("asset_optimize", pid, " ".join(((a.get("name") or "") + " " + ((db.jload(a.get("meta"), {}) or {}).get("desc") or "")) for a in targets)[:1500])
    if _sk_opt:
        sys_prompt += "\n\n" + _sk_opt["text"]
    for i in range(0, len(targets), 12):
        batch = targets[i:i + 12]
        arr = []
        for a in batch:
            m = db.jload(a.get("meta"), {}) or {}
            arr.append({
                "id": a["id"], "type": KIND_LABEL.get((a.get("kind") or "").upper(), a.get("kind") or ""),
                "name": a.get("name") or "", "desc": m.get("desc") or "", "prompt": a.get("prompt") or "",
            })
        try:
            text = await skill_engine.run_once(
                provider, model,
                [{"role": "system", "content": sys_prompt}, {"role": "user", "content": json.dumps(arr, ensure_ascii=False)}],
                _sk_opt, temperature=0.4, max_tokens=10000,
            )
            data = _parse_json(text)
        except Exception as e:
            _llm_fail(_tid_opt, f"提示词优化失败：{str(e)[:200]}")
            raise HTTPException(502, f"提示词优化失败：{str(e)[:200]}")
        items = []
        if isinstance(data, dict):
            for k in ("items", "assets", "list", "data"):
                if isinstance(data.get(k), list):
                    items = data[k]
                    break
        elif isinstance(data, list):
            items = data
        if not items:
            items = _salvage_items(text)
        byid = {a["id"]: a for a in batch}
        byname = {_clean_name(a.get("name")).lower(): a for a in batch}
        for it in items:
            if not isinstance(it, dict):
                continue
            p = " ".join(str(it.get("prompt") or "").split())[:1200]
            if not p:
                continue
            a = byid.get(str(it.get("id") or "")) or byname.get(_clean_name(it.get("name")).lower())
            if not a:
                continue
            meta = db.jload(a.get("meta"), {}) or {}
            meta["optimized"] = True
            if it.get("desc"):
                meta["desc"] = " ".join(str(it.get("desc") or "").split())[:300]
            db.execute("UPDATE assets SET prompt=?, meta=? WHERE id=?", (p, json.dumps(meta, ensure_ascii=False), a["id"]))
            updated += 1
    if updated:
        try:
            kb_sync.sync_assets(pid)
        except Exception:
            pass
    _llm_done(_tid_opt, {"updated": updated, "targets": len(targets)})
    return {"ok": True, "updated": updated, "targets": len(targets)}


# ---------------- 编辑资产（名称 / 提示词 / 描述） ----------------
@router.patch("/api/assets/{aid}")
async def patch_asset(aid: str, req: Request):
    b = await req.json()
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "资产不存在")
    meta = db.jload(a.get("meta"), {}) or {}
    name = (b.get("name", a.get("name")) or a.get("name") or "").strip()[:60] or a.get("name") or "未命名"
    prompt = b.get("prompt", a.get("prompt") or "")
    if prompt is not None:
        prompt = str(prompt)[:2000]
    if "desc" in b:
        meta["desc"] = str(b.get("desc") or "")[:400]
    if "aspect" in b and b.get("aspect") in ASPECT_SIZE:
        meta["aspect"] = b.get("aspect")
    if "locked" in b:
        meta["locked"] = bool(b.get("locked"))
    if "voice" in b:
        meta["voice"] = str(b.get("voice") or "")[:80]
    if "voiceId" in b:
        meta["voiceId"] = str(b.get("voiceId") or "")[:80]
    if "layout" in b:
        meta["layout"] = str(b.get("layout") or "")[:20]
    if "negative" in b:
        meta["negative"] = str(b.get("negative") or "")[:600]
    db.execute("UPDATE assets SET name=?, prompt=?, meta=? WHERE id=?", (name, prompt or "", json.dumps(meta, ensure_ascii=False), aid))
    try:
        _changed_card = (a.get("name") != name) or ((a.get("prompt") or "") != (prompt or "")) or ("desc" in b)
        if _changed_card:
            from .. import stale as _stale
            _stale.mark_asset_stale(aid, "资产卡设定已更新，请重新生成提示词")
    except Exception:
        pass
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    assets_lib.enrich_asset(row)
    try:
        kb_sync.sync_assets(a.get("project_id") or "")
    except Exception:
        pass
    return row


@router.post("/api/assets/{aid}/clear-image")
async def clear_asset_image(aid: str):
    """清空资产卡图片：卡片、名称与描述保留，只清掉图片文件引用（之后可重新生成或上传）。"""
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "资产不存在")
    meta = db.jload(a.get("meta"), {}) or {}
    if meta.get("locked"):
        raise HTTPException(400, "这张资产卡已锁定（版本固定），请先到制作素材解除锁定后再清空")
    for k in ("width", "height", "model", "task_id", "error"):
        meta.pop(k, None)
    meta.update({"status": "pending", "generated": False, "cleared_at": db.now()})
    db.execute("UPDATE assets SET path='', meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), aid))
    try:
        from .. import stale as _stale
        _stale.mark_asset_stale(aid, "资产卡图片已清空，请重新生成提示词")
    except Exception:
        pass
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    assets_lib.enrich_asset(row)
    try:
        kb_sync.sync_assets(a.get("project_id") or "")
    except Exception:
        pass
    return row


# ---------------- 为资产卡生成 / 重新生成图片 ----------------
async def _run_asset_image(tid, aid, pid, prompt, opts):
    asset = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    meta = (db.jload(asset.get("meta"), {}) if asset else {}) or {}
    old_path = str((asset or {}).get("path") or "").strip()
    try:
        async with _GEN_SEM:
            update_task(tid, status="running", progress=10)
            w, h = images_router._calc_dims(opts)
            mode = opts.get("mode") or ""
            provider, model = llm.resolve_image(opts.get("provider_id"), opts.get("model"))
            comfy_cfg = db.get_setting("comfyui", {}) or {}
            use_api = mode == "api" or (mode != "local" and bool(provider and model))
            if use_api:
                if not provider or not model:
                    raise RuntimeError("未配置 API 图片模型：请到「接口配置 → 图片生成与编辑」配置图片接口，或启用本地 ComfyUI")
                img_bytes, ext = await images_router._api_image(provider, model, prompt, {**opts, "size": opts.get("size") or f"{w}x{h}"}, [])
                used = "api:" + str(model)
            else:
                if not comfy_cfg.get("enabled"):
                    raise RuntimeError("没有可用的出图通道：请在「接口配置 → 图片生成与编辑」配置 API 图片模型，或启用本地 ComfyUI")
                img_bytes = await comfy.txt2img(prompt, negative=opts.get("negative") or "", width=w, height=h)
                ext = "png"
                used = "comfyui"
            update_task(tid, progress=70)
            rel = os.path.join(pid or "common", f"asset_{aid}_{tid}.{ext}")
            full = os.path.join(ASSET_DIR, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as f:
                f.write(img_bytes)
            fresh = db.one("SELECT meta FROM assets WHERE id=?", (aid,))
            meta = (db.jload(fresh.get("meta"), {}) if fresh else meta) or meta
            vers = list(meta.get("versions") or [])
            if old_path and old_path != rel:
                vers.insert(0, {"path": old_path, "model": meta.get("model") or "", "at": db.now()})
            meta["versions"] = vers[:6]
            meta.update({"status": "ready", "generated": True, "task_id": tid, "model": used, "width": w, "height": h,
                         "generated_at": db.now(), "error": ""})
            db.execute("UPDATE assets SET path=?, meta=? WHERE id=?", (rel, json.dumps(meta, ensure_ascii=False), aid))
            try:
                from .. import stale as _stale
                _stale.mark_asset_stale(aid, "资产卡图片已更新，请重新生成提示词")
            except Exception:
                pass
            update_task(tid, status="done", progress=100, result=json.dumps({"asset_id": aid, "path": rel}, ensure_ascii=False))
            try:
                kb_sync.sync_assets(pid)
            except Exception:
                pass
    except Exception as e:
        try:
            fresh = db.one("SELECT meta FROM assets WHERE id=?", (aid,))
            meta = (db.jload(fresh.get("meta"), {}) if fresh else meta) or meta
            meta.update({"status": "failed", "error": str(e)[:300]})
            db.execute("UPDATE assets SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), aid))
        except Exception:
            pass
        update_task(tid, status="failed", error=str(e)[:500])


@router.post("/api/assets/{aid}/switch-version")
async def switch_asset_version(aid: str, req: Request):
    """切换资产卡图片版本（从 meta.versions 里恢复一个历史版本为当前图）。"""
    b = await req.json()
    target = str((b or {}).get("path") or "").strip()
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "资产不存在")
    meta = db.jload(a.get("meta"), {}) or {}
    if meta.get("locked"):
        raise HTTPException(400, "这张资产卡已锁定（版本固定），请先解除锁定再切换版本")
    vers = list(meta.get("versions") or [])
    entry = next((v for v in vers if isinstance(v, dict) and v.get("path") == target), None)
    if not entry:
        raise HTTPException(404, "该历史版本不存在")
    old_path = str(a.get("path") or "").strip()
    new_vers = [v for v in vers if not (isinstance(v, dict) and v.get("path") == target)]
    if old_path and old_path != target:
        new_vers.insert(0, {"path": old_path, "model": meta.get("model") or "", "at": db.now()})
    meta["versions"] = new_vers[:6]
    meta["model"] = entry.get("model") or meta.get("model") or ""
    meta["status"] = "ready"
    meta["generated"] = True
    meta["error"] = ""
    db.execute("UPDATE assets SET path=?, meta=? WHERE id=?", (target, json.dumps(meta, ensure_ascii=False), aid))
    try:
        from .. import stale as _stale
        _stale.mark_asset_stale(aid, "资产卡图片版本已切换，请重新生成提示词")
    except Exception:
        pass
    try:
        kb_sync.sync_assets(a.get("project_id") or "")
    except Exception:
        pass
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    assets_lib.enrich_asset(row)
    return row


@router.post("/api/assets/{aid}/variant")
async def create_asset_variant(aid: str):
    """基于现有资产卡创建叙事变体（独立资产行，沿用当前图片/描述/提示词，可单独修改）。"""
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "资产不存在")
    meta = db.jload(a.get("meta"), {}) or {}
    base = str(a.get("name") or "未命名")
    n = 2
    try:
        cnt = db.one("SELECT COUNT(*) c FROM assets WHERE project_id=? AND name LIKE ?", (a.get("project_id") or "", base.split("·")[0].strip() + "%")) or {}
        n = int(cnt.get("c") or 1) + 1
    except Exception:
        pass
    new_meta = dict(meta)
    new_meta["variantOf"] = aid
    new_meta.pop("variants", None)
    nm = (base.split("·")[0].strip() or base) + " · 变体" + str(n)
    nid = db.uid()
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (nid, a.get("project_id"), a.get("kind") or "CHR", nm[:60], a.get("path") or "", a.get("prompt") or "", json.dumps(new_meta, ensure_ascii=False), db.now()))
    try:
        kb_sync.sync_assets(a.get("project_id") or "")
    except Exception:
        pass
    row = db.one("SELECT * FROM assets WHERE id=?", (nid,))
    assets_lib.enrich_asset(row)
    return row


@router.post("/api/projects/{pid}/assets/{aid}/generate")
async def generate_asset_image(pid: str, aid: str, req: Request):
    b = await req.json()
    a = db.one("SELECT * FROM assets WHERE id=? AND project_id=?", (aid, pid))
    if not a:
        raise HTTPException(404, "资产不存在")
    meta = db.jload(a.get("meta"), {}) or {}
    if meta.get("locked"):
        raise HTTPException(400, "这张资产卡已锁定（版本固定），请先到制作素材解除锁定后再生成")
    prompt = " ".join(str(a.get("prompt") or "").split()).strip()
    if not prompt:
        desc = " ".join(str(meta.get("desc") or "").split()).strip()
        prompt = f"{a.get('name') or ''}，{desc}" if desc else (a.get("name") or "")
    if not prompt:
        raise HTTPException(400, "该资产还没有提示词，请先「提取资产清单」或编辑提示词")
    _layout = str(meta.get("layout") or "").strip()
    if _layout and (a.get("kind") or "").upper() == "CHR":
        _lh = {"三视图": "character turnaround sheet: front / side / back views, full body",
               "多视图": "character multi-view sheet with expressions and detail views",
               "半身像": "character half-body portrait, upper body",
               "表情组": "character expression sheet: happy / angry / sad / surprised"}.get(_layout, _layout)
        if _lh and _lh.lower() not in prompt.lower():
            prompt = prompt + "；版式要求：" + _lh
    aspect = b.get("aspect") or meta.get("aspect") or DEFAULT_ASPECT.get((a.get("kind") or "").upper(), "1:1")
    if aspect not in ASPECT_SIZE:
        aspect = "1:1"
    w, h = ASPECT_SIZE[aspect]
    opts = {
        "size": f"{w}x{h}", "aspect": aspect, "mode": b.get("mode") or "",
        "provider_id": b.get("provider_id"), "model": b.get("model"), "negative": b.get("negative") or "",
    }
    if not opts.get("negative"):
        opts["negative"] = str(meta.get("negative") or "").strip()
    if not opts.get("negative"):
        try:
            opts["negative"] = negative_prompts()
        except Exception:
            pass
    meta["status"] = "generating"
    meta["error"] = ""
    meta["aspect"] = aspect
    _save_meta(aid, meta)
    tid = create_task(pid, "image", {"asset_id": aid, "name": a.get("name") or "", "prompt": prompt[:80]})
    asyncio.create_task(_run_asset_image(tid, aid, pid, prompt, opts))
    row = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    assets_lib.enrich_asset(row)
    return {"ok": True, "task_id": tid, "asset": row}
