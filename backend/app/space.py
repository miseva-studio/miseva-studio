"""存储空间：统计 / 扫描可清理项 / 安全清理（孤儿文件、临时文件、缩略图缓存）。

安全约束：只清理 data/assets 与 data/thumbs 内的文件；不碰数据库、备份、字体；
孤儿文件必须不在 assets 表、不在 shot_takes.file、且不是刚生成（10 分钟内）的文件。
"""
import os
import re
import shutil
import time

from . import config as cfg, db

ASSET_DIR = os.path.realpath(cfg.ASSET_DIR)
THUMB_DIR = os.path.realpath(os.path.join(cfg.DATA_DIR, "thumbs"))
BACKUP_DIR = os.path.realpath(os.path.join(cfg.DATA_DIR, "backups"))
_TMP_RE = re.compile(r"(\.tmp(\.jpg)?|\.part|\.bak|~)$", re.I)
_GRACE_SEC = 600


def _dir_size(path, limit=None):
    total = 0
    try:
        for cur, dirs, files in os.walk(path):
            for fn in files:
                try:
                    total += os.path.getsize(os.path.join(cur, fn))
                except Exception:
                    pass
    except Exception:
        pass
    return total


def _top_sizes():
    out = []
    try:
        for fn in os.listdir(db.DATA_DIR):
            fp = os.path.join(db.DATA_DIR, fn)
            try:
                if os.path.isdir(fp):
                    out.append({"name": fn, "kind": "dir", "bytes": _dir_size(fp)})
                elif os.path.isfile(fp):
                    out.append({"name": fn, "kind": "file", "bytes": os.path.getsize(fp)})
            except Exception:
                pass
    except Exception:
        pass
    out.sort(key=lambda x: x.get("bytes") or 0, reverse=True)
    return out


def status():
    du = None
    try:
        du = shutil.disk_usage(db.DATA_DIR)
    except Exception:
        pass
    return {
        "data_dir": db.DATA_DIR,
        "asset_dir": ASSET_DIR,
        "total_bytes": _dir_size(db.DATA_DIR),
        "tops": _top_sizes()[:14],
        "disk": ({"total": du.total, "used": du.used, "free": du.free} if du else None),
    }


def _registered_paths():
    """已登记 / 被引用的文件相对路径集合（相对 ASSET_DIR）。"""
    reg = set()
    def norm(p):
        s = str(p or "").strip().replace("\\", "/").lstrip("/")
        if s.startswith("/media/"):
            s = s[len("/media/"):]
        return s
    try:
        for r in db.query("SELECT path FROM assets") or []:
            p = norm(r.get("path"))
            if p:
                reg.add(p)
    except Exception:
        pass
    try:
        for r in db.query("SELECT file, url FROM shot_takes") or []:
            for v in (r.get("file"), r.get("url")):
                s = str(v or "").strip()
                if not s:
                    continue
                if os.path.isabs(s):
                    try:
                        rp = os.path.realpath(s)
                        if rp.startswith(ASSET_DIR + os.sep):
                            reg.add(os.path.relpath(rp, ASSET_DIR).replace("\\", "/"))
                    except Exception:
                        pass
                else:
                    reg.add(norm(s))
    except Exception:
        pass
    try:
        for r in db.query("SELECT slots FROM shots") or []:
            import json
            sl = json.loads(r.get("slots") or "{}") if isinstance(r.get("slots"), str) else (r.get("slots") or {})
            ids = []
            if isinstance(sl, dict):
                for k in ("img", "aud", "vid"):
                    ids.extend([x for x in (sl.get(k) or []) if x])
            if ids:
                q = ",".join("?" for _ in ids)
                for a in db.query("SELECT path FROM assets WHERE id IN (%s)" % q, tuple(ids)) or []:
                    p = norm(a.get("path"))
                    if p:
                        reg.add(p)
    except Exception:
        pass
    return reg


def scan():
    """扫描可清理项（只读）。返回 candidates: [{rel, kind, bytes, reason}]。"""
    now = time.time()
    cands = []
    seen = set()
    reg = _registered_paths()

    def add(base, fp, kind, reason):
        try:
            rp = os.path.realpath(fp)
        except Exception:
            return
        if not os.path.isfile(rp):
            return
        try:
            st = os.stat(rp)
        except Exception:
            return
        rel = os.path.relpath(rp, os.path.realpath(db.DATA_DIR)).replace("\\", "/")
        if rel in seen:
            return
        seen.add(rel)
        cands.append({"rel": rel, "kind": kind, "bytes": int(st.st_size), "reason": reason,
                      "mtime": int(st.st_mtime * 1000)})

    # 1) assets 下的临时文件 + 孤儿文件
    if os.path.isdir(ASSET_DIR):
        for cur, dirs, files in os.walk(ASSET_DIR):
            for fn in files:
                fp = os.path.join(cur, fn)
                if _TMP_RE.search(fn):
                    add(ASSET_DIR, fp, "tmp", "遗留的临时文件")
                    continue
                try:
                    if now - os.path.getmtime(fp) < _GRACE_SEC:
                        continue
                except Exception:
                    continue
                rel_asset = os.path.relpath(os.path.realpath(fp), ASSET_DIR).replace("\\", "/")
                if rel_asset not in reg:
                    add(ASSET_DIR, fp, "orphan", "未被素材库 / 采用成片 / 资产卡引用的孤儿文件")
    # 2) 缩略图缓存（可重建，1 分钟以前）
    if os.path.isdir(THUMB_DIR):
        for fn in os.listdir(THUMB_DIR):
            fp = os.path.join(THUMB_DIR, fn)
            try:
                if os.path.isfile(fp) and now - os.path.getmtime(fp) >= 60:
                    add(THUMB_DIR, fp, "thumb", "成片缩略图缓存（清理后按需重新抽帧）")
            except Exception:
                pass
        for cur, dirs, files in os.walk(THUMB_DIR):
            for fn in files:
                fp = os.path.join(cur, fn)
                if _TMP_RE.search(fn):
                    add(THUMB_DIR, fp, "tmp", "遗留的临时文件")
    cands.sort(key=lambda x: x["bytes"], reverse=True)
    total = sum(c["bytes"] for c in cands)
    by_kind = {}
    for c in cands:
        by_kind[c["kind"]] = by_kind.get(c["kind"], 0) + c["bytes"]
    return {"candidates": cands, "count": len(cands), "total_bytes": total, "by_kind": by_kind,
            "asset_dir": ASSET_DIR, "thumb_dir": THUMB_DIR}


def clean(kinds=None, items=None):
    """安全清理：kinds 限定 ['orphan','tmp','thumb']；items 指定 rel 清单（也可同时用）。"""
    allow = set(k for k in (kinds or ["orphan", "tmp", "thumb"]) if k in ("orphan", "tmp", "thumb"))
    sc = scan()
    wanted = None
    if items is not None:
        wanted = set(str(x) for x in items if x)
    removed, skipped = [], []
    freed = 0
    for c in sc["candidates"]:
        if c["kind"] not in allow:
            continue
        if wanted is not None and c["rel"] not in wanted:
            continue
        rp = os.path.realpath(os.path.join(db.DATA_DIR, c["rel"]))
        inside_ok = rp.startswith(ASSET_DIR + os.sep) or rp.startswith(THUMB_DIR + os.sep)
        if not inside_ok or not os.path.isfile(rp):
            skipped.append({"rel": c["rel"], "reason": "路径不在可清理范围"})
            continue
        try:
            sz = os.path.getsize(rp)
            os.remove(rp)
            freed += sz
            removed.append(c["rel"])
        except Exception as e:
            skipped.append({"rel": c["rel"], "reason": str(e)[:80]})
    # 清理空目录（assets 内）
    if os.path.isdir(ASSET_DIR):
        for cur, dirs, files in os.walk(ASSET_DIR, topdown=False):
            if os.path.realpath(cur) == ASSET_DIR:
                continue
            try:
                if not os.listdir(cur):
                    os.rmdir(cur)
            except Exception:
                pass
    return {"ok": True, "removed": len(removed), "freed_bytes": freed, "items": removed[:200], "skipped": skipped[:100]}
