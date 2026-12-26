"""资产洞察（素材库二期）：变体家族 / 母版采用 / 原文语义证据 / 母版视觉描述 / 引用归属。

不新增表结构：全部信息写在 assets.meta（variantOf / adopted / evidence / masterDesc），
与已有资产卡版本（meta.versions）、资产卡槽位、成片 take、关键帧、画布节点完全联动。
"""
import json
import os
import re
import time

from fastapi import APIRouter, HTTPException, Request

from .. import assets_lib, config as cfg, db

router = APIRouter()
_KIND = {"CHR": "人物", "SCN": "场景", "PRP": "道具", "VFX": "特效", "image": "图片", "video": "视频", "audio": "音频"}


def _meta(a):
    m = (a or {}).get("meta")
    if isinstance(m, dict):
        return m
    try:
        m = json.loads(m) if m else {}
    except Exception:
        m = {}
    return m if isinstance(m, dict) else {}


def _base_name(name):
    return re.split(r"\s*[·・]\s*变体\s*\d+", str(name or ""))[0].strip() or str(name or "")


def _asset(aid):
    a = db.one("SELECT * FROM assets WHERE id=?", (aid,))
    if not a:
        raise HTTPException(404, "资产不存在")
    try:
        assets_lib.enrich_asset(a)
    except Exception:
        pass
    return a


def _variant_members(root, project_id=None):
    """按 meta.variantOf 找同族变体（解析 JSON，兼容有无空格两种序列化）。"""
    out = []
    try:
        rows = db.query("SELECT * FROM assets WHERE project_id=? AND meta LIKE ?", (project_id or "", "%variantOf%")) or []
    except Exception:
        rows = []
    for r in rows:
        m = _meta(r)
        if str(m.get("variantOf") or "").strip() == root:
            out.append(r)
    return out


def _family(aid, project_id=""):
    """资产家族：meta.variantOf 指向的主资产（为空即自己），及所有同族成员。"""
    a = db.one("SELECT id, project_id, meta FROM assets WHERE id=?", (aid,)) or {}
    m = _meta(a)
    root = str(m.get("variantOf") or "").strip() or aid
    if root != aid:
        ra = db.one("SELECT id, project_id, meta FROM assets WHERE id=?", (root,))
        if not ra:
            root = aid
        else:
            rm = _meta(ra)
            if rm.get("variantOf"):
                root = str(rm.get("variantOf")) or aid
    rows = db.query("SELECT * FROM assets WHERE id=?", (root,)) or []
    rows += _variant_members(root, project_id or a.get("project_id") or "")
    out, seen = [], set()
    for r in rows:
        if r["id"] in seen:
            continue
        try:
            assets_lib.enrich_asset(r)
        except Exception:
            pass
        seen.add(r["id"])
        m2 = _meta(r)
        r["is_root"] = r["id"] == root
        r["adopted"] = bool(m2.get("adopted")) or (r["id"] == root and not any(_meta(x).get("adopted") for x in rows if x["id"] != root))
        out.append(r)
    return root, out


def _usage(aid, project_id=""):
    out = {"shots": [], "keyframes": 0, "takes": 0, "canvases": 0, "variants": 0, "total": 0}
    try:
        like = '%"' + str(aid) + '"%'
        rows = db.query("SELECT id, idx, title, slots FROM shots WHERE project_id=? AND slots LIKE ?", (project_id or "", like)) or []
        for r in rows:
            sl = db.jload(r.get("slots"), {}) or {}
            kinds = []
            for k, lb in (("img", "图片卡"), ("aud", "音频卡"), ("vid", "视频卡")):
                if aid in (sl.get(k) or []):
                    kinds.append(lb)
            out["shots"].append({"shot_id": r["id"], "idx": r.get("idx"), "title": r.get("title") or "", "kinds": kinds})
    except Exception:
        pass
    try:
        out["keyframes"] = int((db.one("SELECT COUNT(*) c FROM shot_keyframes WHERE asset_id=?", (aid,)) or {}).get("c") or 0)
    except Exception:
        pass
    try:
        out["takes"] = int((db.one("SELECT COUNT(*) c FROM shot_takes WHERE asset_id=?", (aid,)) or {}).get("c") or 0)
    except Exception:
        pass
    try:
        out["canvases"] = int((db.one("SELECT COUNT(*) c FROM canvases WHERE data LIKE ?", ('%' + str(aid) + '%',)) or {}).get("c") or 0)
    except Exception:
        pass
    try:
        out["variants"] = len(_variant_members(str(aid), project_id or ""))
    except Exception:
        pass
    out["total"] = len(out["shots"]) + out["keyframes"] + out["takes"] + out["canvases"]
    return out


def _build_evidence(a, meta):
    """从所属项目的最新剧本与分镜提示词里定位该资产（按名称）首次出现句，作为原文依据；并汇总母版视觉描述。
    只读现有文本，不重新写稿、不猜设定。"""
    name = _base_name(a.get("name"))
    pid = a.get("project_id") or ""
    quotes = []
    if name:
        for sc in (db.query("SELECT id, title, content FROM scripts WHERE project_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 2", (pid,)) or []):
            content = str(sc.get("content") or "")
            for m in re.finditer(re.escape(name), content):
                s = max(0, m.start() - 40)
                e = min(len(content), m.end() + 80)
                frag = content[s:e]
                # 取包含名字的完整句
                sl = re.split(r"[。！？!?；;\r\n]", frag)
                sent = max(sl, key=lambda x: 1 if name in x else 0) if sl else frag
                sent = re.sub(r"\s+", " ", sent).strip()
                if sent and all(q["quote"] != sent for q in quotes):
                    quotes.append({"source": "script", "ref": sc.get("id") or "", "title": sc.get("title") or "", "quote": sent[:160]})
                break
        if not quotes:
            for sh in (db.query("SELECT id, idx, title, prompt, description, dialogue FROM shots WHERE project_id=? AND (prompt LIKE ? OR description LIKE ?) ORDER BY idx LIMIT 30",
                                (pid, "%" + name + "%", "%" + name + "%")) or []):
                txt = " ".join(str(sh.get(x) or "") for x in ("description", "prompt", "dialogue"))
                m = re.search(re.escape(name), txt)
                if not m:
                    continue
                frag = txt[max(0, m.start() - 30): m.end() + 70]
                quotes.append({"source": "shot", "ref": sh.get("id") or "", "title": ("片段 %s · %s" % (sh.get("idx") or "", sh.get("title") or "")).strip(), "quote": re.sub(r"\s+", " ", frag).strip()[:160]})
                if len(quotes) >= 2:
                    break
    kind = _KIND.get(str(a.get("kind") or ""), str(a.get("kind") or "资产"))
    desc = str(a.get("prompt") or "").strip()
    base_desc = desc[:120] if desc else (str(a.get("description") or "").strip()[:120] or "（暂无外观 / 设定描述，可在资产卡里补充）")
    master = "%s「%s」：%s" % (kind, name or a.get("id"), base_desc)
    if quotes:
        master += "｜原文依据：「%s」" % quotes[0]["quote"][:100]
    return quotes, master


@router.get("/api/assets/{aid}/insight")
def asset_insight(aid: str):
    a = _asset(aid)
    meta = _meta(a)
    root, fam = _family(aid, a.get("project_id") or "")
    adopted = next((x for x in fam if x.get("adopted")), None)
    return {
        "asset": {"id": a.get("id"), "name": a.get("name"), "kind": a.get("kind"), "path": a.get("path"),
                  "url": a.get("url") or ("/media/" + str(a.get("path") or "").lstrip("/")), "prompt": a.get("prompt") or "",
                  "project_id": a.get("project_id") or ""},
        "family_root": root, "variants": fam, "adopted_id": (adopted or {}).get("id") or root,
        "evidence": meta.get("evidence") if isinstance(meta.get("evidence"), list) else [],
        "master_desc": str(meta.get("masterDesc") or ""),
        "usage": _usage(aid, a.get("project_id") or ""),
        "related_usage": _usage(root, a.get("project_id") or "") if root != aid else None,
    }


@router.post("/api/assets/{aid}/evidence")
async def asset_evidence_build(aid: str, req: Request):
    """重新定位资产在剧本 / 分镜中的原文依据并生成母版视觉描述（只读现有文本）。"""
    a = _asset(aid)
    meta = _meta(a)
    quotes, master = _build_evidence(a, meta)
    meta["evidence"] = quotes
    meta["masterDesc"] = master
    meta["evidenceAt"] = int(time.time() * 1000)
    db.execute("UPDATE assets SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), aid))
    return {"ok": True, "evidence": quotes, "master_desc": master}


@router.post("/api/assets/{aid}/adopt")
async def asset_adopt(aid: str, req: Request):
    """把该资产（或其变体）设为同族母版：其它成员取消母版标记。"""
    a = _asset(aid)
    root, fam = _family(aid, a.get("project_id") or "")
    for x in fam:
        m = _meta(x)
        m["adopted"] = (x["id"] == aid)
        db.execute("UPDATE assets SET meta=? WHERE id=?", (json.dumps(m, ensure_ascii=False), x["id"]))
    return {"ok": True, "adopted_id": aid}


@router.post("/api/assets/{aid}/link-variant")
async def asset_link_variant(aid: str, req: Request):
    """把资产归入某主资产家族（master_id 为空则脱离家族成为独立主资产）。"""
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    master = str((b or {}).get("master_id") or "").strip()
    a = _asset(aid)
    if master:
        if master == aid:
            raise HTTPException(400, "不能把自己设为自己的变体")
        ma = db.one("SELECT id FROM assets WHERE id=?", (master,))
        if not ma:
            raise HTTPException(404, "目标主资产不存在")
        # 防止环：目标不能已在当前家族中（除自身外）
        root, fam = _family(master)
        if any(x["id"] == aid for x in fam):
            raise HTTPException(400, "目标资产已在当前家族中")
    meta = _meta(a)
    if master:
        meta["variantOf"] = master
        meta["adopted"] = False
    else:
        meta.pop("variantOf", None)
    db.execute("UPDATE assets SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), aid))
    return {"ok": True, "id": aid, "variant_of": master}


@router.get("/api/assets/{aid}/usage")
def asset_usage(aid: str):
    a = _asset(aid)
    return _usage(aid, a.get("project_id") or "")
