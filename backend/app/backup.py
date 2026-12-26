"""觅映运维：数据自动备份 / 恢复、升级前程序快照与一键回滚。

- 数据备份：「轻包」只含数据库一致快照 + 密钥 + 顶层配置 json（很小、很快）；勾选「含成片/素材」时另打 media 包；
- 自动备份：默认开启、每 24 小时检查一次、保留 5 份（可在「服务与接口 → 备份 · 回滚 · 清理」里改）；
- 升级回滚：升级前把程序文件（backend/app、frontend/dist、deploy 脚本/配置、VERSION 等）打成快照，
  `rollback()` 只还原程序文件，不动 data/ 下的数据库/素材/成片。
"""
import fnmatch
import io
import json
import os
import shutil
import sqlite3
import tarfile
import tempfile
import threading
import time
import uuid

from . import config as cfg, db

BACKUP_DIR = os.path.join(db.DATA_DIR, "backups")
DATA_PKG_DIR = os.path.join(BACKUP_DIR, "data")
UPGRADE_DIR = os.path.join(BACKUP_DIR, "upgrade")

BACKUP_DEFAULTS = {"auto": True, "intervalH": 24, "keep": 5, "includeMedia": False, "lastAt": 0, "lastFiles": [], "lastError": ""}

# 升级时纳入快照 / 回滚的程序文件范围（与 deploy/make_release.py 的 INCLUDE 保持一致）
_PROGRAM_INCLUDE = [
    ("backend/app", None),
    ("backend/requirements.txt", ()),
    ("backend/pytest.ini", ()),
    ("deploy", ("*.py", "*.sh", "*.ini")),
    ("frontend/dist", None),
    ("VERSION", ()),
]
_SKIP_DIRS = {"__pycache__", ".pytest_cache", ".git", "node_modules"}
_SKIP_FILES = {".DS_Store"}


def _ensure_dirs():
    for d in (BACKUP_DIR, DATA_PKG_DIR, UPGRADE_DIR):
        try:
            os.makedirs(d, exist_ok=True)
        except Exception:
            pass


def _ts():
    return time.strftime("%Y%m%d-%H%M%S")


# ---------------- 备份设置 ----------------
def get_settings():
    cur = db.get_setting("backup", {}) or {}
    if not isinstance(cur, dict):
        cur = {}
    out = {**BACKUP_DEFAULTS, **{k: cur.get(k) for k in BACKUP_DEFAULTS if k in cur}}
    if not out.get("lastAt"):
        # 首次使用：从现在开始计时（不立刻抢占磁盘/IO）
        out["lastAt"] = int(time.time() * 1000)
        try:
            db.set_setting("backup", out)
        except Exception:
            pass
    return out


def save_settings(patch):
    cur = db.get_setting("backup", {}) or {}
    if not isinstance(cur, dict):
        cur = {}
    patch = patch if isinstance(patch, dict) else {}
    for k in ("auto", "includeMedia"):
        if k in patch:
            cur[k] = bool(patch[k])
    for k in ("intervalH", "keep"):
        if k in patch:
            try:
                v = int(patch[k])
            except Exception:
                v = BACKUP_DEFAULTS[k]
            cur[k] = max(1, min(24 * 30 if k == "intervalH" else 50, v))
    db.set_setting("backup", {**BACKUP_DEFAULTS, **cur})
    return get_settings()


# ---------------- 数据备份 ----------------
def _snapshot_db_to(dest):
    """用 sqlite backup API 导出一致的数据库快照（WAL 下安全）。"""
    src = sqlite3.connect(db.DB_PATH)
    try:
        dst = sqlite3.connect(dest)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()


def _data_pkg_path(name):
    return os.path.join(DATA_PKG_DIR, name)


def _list_pkgs(kind=""):
    _ensure_dirs()
    out = []
    try:
        for fn in os.listdir(DATA_PKG_DIR):
            if not fn.endswith(".tgz"):
                continue
            k = "data" if fn.startswith("miseva-data-") else ("media" if fn.startswith("miseva-media-") else "")
            if not k or (kind and k != kind):
                continue
            fp = os.path.join(DATA_PKG_DIR, fn)
            try:
                st = os.stat(fp)
            except Exception:
                continue
            out.append({"name": fn, "kind": k, "bytes": int(st.st_size), "created_at": int(st.st_mtime * 1000)})
    except Exception:
        pass
    out.sort(key=lambda x: x.get("created_at") or 0, reverse=True)
    return out


def _prune(keep):
    for kind in ("data", "media"):
        rows = _list_pkgs(kind)
        for r in rows[max(1, int(keep or 5)):]:
            try:
                os.remove(_data_pkg_path(r["name"]))
            except Exception:
                pass


def run_backup(include_media=None, note="", auto=False):
    """创建数据备份包（轻包；include_media=True 时另打素材/成片 media 包）。"""
    _ensure_dirs()
    s = get_settings()
    if include_media is None:
        include_media = bool(s.get("includeMedia")) and not auto
    stamp = _ts()
    created = []
    tmpdir = tempfile.mkdtemp(prefix="miseva_bk_")
    try:
        snap = os.path.join(tmpdir, "app.db")
        _snapshot_db_to(snap)
        data_name = "miseva-data-%s.tgz" % stamp
        data_path = _data_pkg_path(data_name)
        part = data_path + ".part"
        with tarfile.open(part, "w:gz") as tf:
            tf.add(snap, arcname="app.db", recursive=False)
            keyf = os.path.join(db.DATA_DIR, ".enc_key")
            if os.path.isfile(keyf):
                tf.add(keyf, arcname=".enc_key", recursive=False)
            # 顶层配置类 json / jsonl（gpu-last 等），不含数据库与目录
            try:
                for fn in sorted(os.listdir(db.DATA_DIR)):
                    fp = os.path.join(db.DATA_DIR, fn)
                    if os.path.isfile(fp) and fn.endswith((".json", ".jsonl")) and fn not in ("gpu-last.json",):
                        tf.add(fp, arcname=fn, recursive=False)
            except Exception:
                pass
            meta = {"kind": "data", "created_at": int(time.time() * 1000), "note": note or "", "auto": bool(auto),
                    "version": (db.get_setting("app", {}) or {}).get("version") or "", "db_bytes": os.path.getsize(snap)}
            raw = json.dumps(meta, ensure_ascii=False, indent=1).encode("utf-8")
            ti = tarfile.TarInfo("meta.json")
            ti.size = len(raw)
            ti.mtime = int(time.time())
            tf.addfile(ti, io.BytesIO(raw))
        os.replace(part, data_path)
        created.append({"name": data_name, "kind": "data", "bytes": os.path.getsize(data_path)})
        media_name = ""
        if include_media and os.path.isdir(cfg.ASSET_DIR):
            media_name = "miseva-media-%s.tgz" % stamp
            media_path = _data_pkg_path(media_name)
            mpart = media_path + ".part"
            with tarfile.open(mpart, "w:gz", compresslevel=1) as tf:
                tf.add(cfg.ASSET_DIR, arcname="assets", recursive=True)
                meta = {"kind": "media", "created_at": int(time.time() * 1000), "note": note or "", "version": (db.get_setting("app", {}) or {}).get("version") or ""}
                raw = json.dumps(meta, ensure_ascii=False).encode("utf-8")
                ti = tarfile.TarInfo("meta.json")
                ti.size = len(raw)
                ti.mtime = int(time.time())
                tf.addfile(ti, io.BytesIO(raw))
            os.replace(mpart, media_path)
            created.append({"name": media_name, "kind": "media", "bytes": os.path.getsize(media_path)})
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    _prune(s.get("keep") or 5)
    cur = get_settings()
    cur["lastAt"] = int(time.time() * 1000)
    cur["lastFiles"] = [c["name"] for c in created]
    cur["lastError"] = ""
    db.set_setting("backup", cur)
    return {"ok": True, "created": created, "settings": cur}


def list_backups():
    data = _list_pkgs("data")
    media = _list_pkgs("media")
    snaps = _list_db_snapshots()
    return {"items": data + media, "data": data, "media": media, "db_snapshots": snaps, "upgrade": list_upgrade_backups(), "settings": get_settings()}


def _list_db_snapshots():
    """系统每日数据库快照（main._db_backup_once 生成：app-YYYYMMDD-HHMMSS.db，保留最近 7 份）。"""
    _ensure_dirs()
    out = []
    try:
        for fn in os.listdir(BACKUP_DIR):
            if fn.startswith("app-") and fn.endswith(".db"):
                fp = os.path.join(BACKUP_DIR, fn)
                try:
                    st = os.stat(fp)
                except Exception:
                    continue
                out.append({"name": fn, "kind": "db", "bytes": int(st.st_size), "created_at": int(st.st_mtime * 1000)})
    except Exception:
        pass
    out.sort(key=lambda x: x.get("created_at") or 0, reverse=True)
    return out


def _safe_pkg(name):
    n = os.path.basename(str(name or ""))
    if not n or n != name:
        raise RuntimeError("备份文件名不合法")
    if n.endswith(".tgz") and (n.startswith("miseva-data-") or n.startswith("miseva-media-")):
        fp = _data_pkg_path(n)
    elif n.startswith("app-") and n.endswith(".db"):
        fp = os.path.join(BACKUP_DIR, n)
    else:
        raise RuntimeError("备份文件名不合法")
    if not os.path.isfile(fp):
        raise RuntimeError("备份包不存在")
    return fp


def restore_data_backup(name, no_restart=False):
    """恢复数据库（data 轻包或系统每日 app-*.db 快照）：先保存当前库为 pre-restore，再覆盖并重启服务。"""
    fp = _safe_pkg(name)
    base = os.path.basename(name)
    is_tgz = base.startswith("miseva-data-")
    if not is_tgz and not (base.startswith("app-") and base.endswith(".db")):
        raise RuntimeError("只能恢复 data 备份包或数据库快照（media 包只含素材/成片文件，不参与数据库恢复）")
    _ensure_dirs()
    tmpdir = tempfile.mkdtemp(prefix="miseva_restore_")
    try:
        db_tmp = ""
        key_tmp = ""
        if is_tgz:
            with tarfile.open(fp, "r:gz") as tf:
                for m in tf.getmembers():
                    if not m.isfile():
                        continue
                    if m.name == "app.db":
                        f = tf.extractfile(m)
                        db_tmp = os.path.join(tmpdir, "app.db")
                        with open(db_tmp, "wb") as out:
                            shutil.copyfileobj(f, out)
                    elif m.name == ".enc_key":
                        f = tf.extractfile(m)
                        key_tmp = os.path.join(tmpdir, ".enc_key")
                        with open(key_tmp, "wb") as out:
                            shutil.copyfileobj(f, out)
        else:
            db_tmp = fp
        if not db_tmp or not os.path.isfile(db_tmp):
            raise RuntimeError("备份包里没有 app.db")
        c = sqlite3.connect(db_tmp)
        try:
            ok = c.execute("PRAGMA integrity_check").fetchone()
            if not ok or str(ok[0]).lower() != "ok":
                raise RuntimeError("备份数据库完整性校验失败")
        finally:
            c.close()
        # 当前库先存一份以防恢复错包
        pre = os.path.join(BACKUP_DIR, "pre-restore-%s.db" % _ts())
        try:
            _snapshot_db_to(pre)
        except Exception:
            pre = ""
        # 恢复数据库（sqlite backup API 写入主库文件）
        src = sqlite3.connect(db_tmp)
        dst = sqlite3.connect(db.DB_PATH)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        if key_tmp and os.path.isfile(key_tmp):
            shutil.copyfile(key_tmp, os.path.join(db.DATA_DIR, ".enc_key"))
            try:
                os.chmod(os.path.join(db.DATA_DIR, ".enc_key"), 0o600)
            except Exception:
                pass
        if not no_restart:
            threading.Timer(1.2, lambda: os._exit(0)).start()
        return {"ok": True, "restored": name, "pre_restore": os.path.basename(pre) if pre else "", "restarting": not no_restart}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def auto_tick():
    """定时检查：到点就自动做一次轻包备份。"""
    try:
        s = get_settings()
        if not s.get("auto"):
            return {"ok": True, "skipped": "auto off"}
        last = float(s.get("lastAt") or 0) / 1000.0
        if time.time() - last < max(1, int(s.get("intervalH") or 24)) * 3600:
            return {"ok": True, "skipped": "not due"}
        return run_backup(include_media=False, note="自动备份", auto=True)
    except Exception as e:
        try:
            cur = get_settings()
            cur["lastError"] = str(e)[:200]
            db.set_setting("backup", cur)
        except Exception:
            pass
        return {"ok": False, "error": str(e)[:200]}


# ---------------- 升级快照 / 回滚 ----------------
def _iter_files(root, rel, patterns):
    full = os.path.join(root, rel)
    if os.path.isfile(full):
        yield rel
        return
    if not os.path.isdir(full):
        return
    if patterns is not None:
        for name in sorted(os.listdir(full)):
            if os.path.isfile(os.path.join(full, name)) and any(fnmatch.fnmatch(name, p) for p in patterns):
                yield os.path.join(rel, name).replace("\\", "/")
        return
    for cur, dirs, files in os.walk(full):
        dirs[:] = sorted(d for d in dirs if d not in _SKIP_DIRS)
        for fn in sorted(files):
            if fn in _SKIP_FILES or fn.endswith((".pyc", ".pyo")):
                continue
            yield os.path.relpath(os.path.join(cur, fn), root).replace("\\", "/")


def snapshot_before_upgrade(from_version, to_version, title=""):
    """升级前把当前程序文件打成快照（用于一键回滚），返回备份 id。"""
    _ensure_dirs()
    app_dir = cfg.APP_DIR
    stamp = _ts()
    bid = "%s__%s-to-%s" % (stamp, from_version or "unknown", to_version or "unknown")
    bid = "".join(ch if (ch.isalnum() or ch in "-_.") else "_" for ch in bid)
    bdir = os.path.join(UPGRADE_DIR, bid)
    os.makedirs(bdir, exist_ok=True)
    entries = []
    for rel, pats in _PROGRAM_INCLUDE:
        entries.extend(_iter_files(app_dir, rel, pats))
    entries = sorted(set(entries))
    pkg = os.path.join(bdir, "files.tgz")
    part = pkg + ".part"
    with tarfile.open(part, "w:gz") as tf:
        for rel in entries:
            fp = os.path.join(app_dir, rel)
            if os.path.isfile(fp):
                tf.add(fp, arcname=rel, recursive=False)
    os.replace(part, pkg)
    meta = {"id": bid, "from": from_version or "", "to": to_version or "", "title": title or "",
            "at": int(time.time() * 1000), "files": len(entries), "bytes": os.path.getsize(pkg), "kind": "upgrade"}
    with open(os.path.join(bdir, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    # 只保留最近 6 份升级快照
    rows = list_upgrade_backups()
    for r in rows[6:]:
        shutil.rmtree(os.path.join(UPGRADE_DIR, r["id"]), ignore_errors=True)
    return bid


def list_upgrade_backups():
    _ensure_dirs()
    out = []
    try:
        for d in os.listdir(UPGRADE_DIR):
            mp = os.path.join(UPGRADE_DIR, d, "meta.json")
            if not os.path.isfile(mp):
                continue
            try:
                meta = json.load(open(mp, encoding="utf-8"))
            except Exception:
                continue
            out.append({"id": d, "from": meta.get("from") or "", "to": meta.get("to") or "", "title": meta.get("title") or "",
                        "at": int(meta.get("at") or 0), "files": int(meta.get("files") or 0), "bytes": int(meta.get("bytes") or 0)})
    except Exception:
        pass
    out.sort(key=lambda x: x.get("at") or 0, reverse=True)
    return out


def rollback(id="", apply=True, no_restart=False, root=None):
    """回滚程序文件到某次升级前（不动 data/）。id 为空取最近一份。"""
    rows = list_upgrade_backups()
    if not rows:
        raise RuntimeError("没有可回滚的升级快照")
    hit = None
    if id:
        for r in rows:
            if r["id"] == id or r["id"].startswith(id):
                hit = r
                break
    hit = hit or rows[0]
    bdir = os.path.join(UPGRADE_DIR, hit["id"])
    pkg = os.path.join(bdir, "files.tgz")
    if not os.path.isfile(pkg):
        raise RuntimeError("升级快照文件缺失")
    target = os.path.abspath(root or cfg.APP_DIR)
    restored = 0
    if apply:
        with tarfile.open(pkg, "r:gz") as tf:
            for m in tf.getmembers():
                nm = m.name.lstrip("./")
                if not nm or nm.startswith("/") or ".." in nm.split("/"):
                    raise RuntimeError("升级快照包含非法路径")
                if not (m.isfile() or m.isdir()):
                    continue
                out = os.path.join(target, nm)
                if m.isdir():
                    os.makedirs(out, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(out), exist_ok=True)
                src = tf.extractfile(m)
                if src is not None:
                    with open(out, "wb") as f:
                        shutil.copyfileobj(src, f)
                    restored += 1
        # 版本号与升级历史：回到 from 版本
        a = db.get_setting("app", {}) or {}
        a["version"] = hit.get("from") or a.get("version") or ""
        hist = a.get("update_history") or []
        hist.insert(0, {"from": hit.get("to") or "", "to": hit.get("from") or "", "at": int(time.time() * 1000), "ok": True,
                        "title": "回滚到 " + (hit.get("from") or ""), "source": "rollback", "backup": hit["id"]})
        a["update_history"] = hist[:30]
        db.set_setting("app", a)
        if not no_restart and root is None:
            threading.Timer(1.2, lambda: os._exit(0)).start()
    return {"ok": True, "id": hit["id"], "from": hit.get("from"), "to": hit.get("to"), "restored_files": restored,
            "applied": bool(apply), "restarting": bool(apply and not no_restart and root is None)}
