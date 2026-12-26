#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""觅映 Miseva 升级回滚（独立脚本，不加载工作台）。

面板或升级出问题时，在终端用它把程序文件退回升级前：
  python3 /opt/aistudio/deploy/app-rollback.py --list
  python3 /opt/aistudio/deploy/app-rollback.py --latest --yes
  python3 /opt/aistudio/deploy/app-rollback.py --id <快照目录名> --yes
  python3 /opt/aistudio/deploy/app-rollback.py --latest --yes --no-restart

数据（data/、模型、成片）一概不动；只还原升级前快照里的程序文件。
"""
import argparse
import json
import os
import sys
import tarfile
import time

APP_DIR = os.environ.get("AISTUDIO_HOME", "/opt/aistudio")
DATA_DIR = os.environ.get("AISTUDIO_DATA", os.path.join(APP_DIR, "data"))
UP_DIR = os.path.join(DATA_DIR, "backups", "upgrade")
SUP = os.environ.get("SUPERVISORCTL", "/root/miniconda3/bin/supervisorctl")
SUP_INI = os.environ.get("SUPERVISOR_INI", os.path.join(APP_DIR, "deploy", "supervisor.ini"))


def list_backups():
    out = []
    if not os.path.isdir(UP_DIR):
        return out
    for d in os.listdir(UP_DIR):
        mp = os.path.join(UP_DIR, d, "meta.json")
        if not os.path.isfile(mp):
            continue
        try:
            meta = json.load(open(mp, encoding="utf-8"))
        except Exception:
            continue
        out.append({"id": d, "from": meta.get("from") or "", "to": meta.get("to") or "",
                    "at": int(meta.get("at") or 0), "files": int(meta.get("files") or 0), "title": meta.get("title") or ""})
    out.sort(key=lambda x: x.get("at") or 0, reverse=True)
    return out


def restore(bid, apply=True):
    rows = list_backups()
    hit = next((r for r in rows if r["id"] == bid or r["id"].startswith(bid)), None)
    if not hit:
        raise SystemExit("找不到快照：%s" % bid)
    pkg = os.path.join(UP_DIR, hit["id"], "files.tgz")
    if not os.path.isfile(pkg):
        raise SystemExit("快照文件缺失：%s" % pkg)
    n = 0
    if apply:
        with tarfile.open(pkg, "r:gz") as tf:
            for m in tf.getmembers():
                nm = m.name.lstrip("./")
                if not nm or nm.startswith("/") or ".." in nm.split("/"):
                    raise SystemExit("快照包含非法路径：%s" % m.name)
                if not (m.isfile() or m.isdir()):
                    continue
                dst = os.path.join(APP_DIR, nm)
                if m.isdir():
                    os.makedirs(dst, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                f = tf.extractfile(m)
                if f is not None:
                    with open(dst, "wb") as w:
                        w.write(f.read())
                    n += 1
        # 同步 VERSION 文件与设置里的 app.version
        try:
            with open(os.path.join(APP_DIR, "VERSION"), "w", encoding="utf-8") as f:
                f.write((hit.get("from") or "") + "\n")
        except Exception:
            pass
        try:
            import sqlite3
            c = sqlite3.connect(os.path.join(DATA_DIR, "app.db"))
            row = c.execute("SELECT value FROM settings WHERE key='app'").fetchone()
            if row:
                try:
                    a = json.loads(row[0])
                except Exception:
                    a = {}
                a["version"] = hit.get("from") or a.get("version") or ""
                c.execute("INSERT INTO settings(key,value) VALUES('app',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                          (json.dumps(a, ensure_ascii=False),))
                c.commit()
            c.close()
        except Exception as e:
            print("（提示：同步设置版本号失败：%s，不影响程序文件回滚）" % e)
    return hit, n


def restart_service():
    if not os.path.exists(SUP):
        print("未找到 supervisorctl，请手动重启：supervisord -c %s" % SUP_INI)
        return
    import subprocess
    print("正在重启 aistudio（stop → 等待 8s → start）…")
    subprocess.run([SUP, "-c", SUP_INI, "stop", "aistudio"], timeout=30)
    time.sleep(8)
    subprocess.run([SUP, "-c", SUP_INI, "start", "aistudio"], timeout=30)
    time.sleep(3)
    subprocess.run([SUP, "-c", SUP_INI, "status", "aistudio"], timeout=30)


def main():
    ap = argparse.ArgumentParser(description="觅映 Miseva 升级回滚（只还原程序文件）")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--id", default="")
    ap.add_argument("--latest", action="store_true")
    ap.add_argument("--yes", action="store_true")
    ap.add_argument("--no-restart", action="store_true")
    a = ap.parse_args()
    rows = list_backups()
    if a.list or (not a.id and not a.latest):
        print("可回滚的升级快照（最新在前）：")
        for r in rows:
            print("  %s  %s -> %s  %s  %d 个文件  %s" % (
                r["id"], r["from"] or "?", r["to"] or "?", r["title"], r["files"],
                time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(r["at"] / 1000)) if r["at"] else ""))
        if not rows:
            print("  （暂无升级快照：只有通过「应用与更新」升级过才会生成）")
        return 0
    target = a.id or (rows[0]["id"] if rows else "")
    if not target:
        raise SystemExit("没有可回滚的快照")
    hit = next((r for r in rows if r["id"] == target or r["id"].startswith(target)), None)
    if not hit:
        raise SystemExit("找不到快照：%s" % target)
    print("将回滚到升级前版本 %s（撤销 %s → %s，%s）" % (hit["from"] or "?", hit["from"] or "?", hit["to"] or "?", hit["id"]))
    print("只还原程序文件；data/ 数据库、素材、成片、备份一概不动。")
    if not a.yes:
        print("确认请加 --yes 再次执行。")
        return 2
    _, n = restore(hit["id"], apply=True)
    print("已还原 %d 个程序文件。" % n)
    if not a.no_restart:
        restart_service()
    else:
        print("已跳过重启（--no-restart）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
