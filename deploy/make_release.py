#!/usr/bin/env python3
"""构建发布包与更新清单（release tarball + update-manifest.json）。

用法示例：
  python3 deploy/make_release.py --version 0.2.0 --notes "修复若干问题" \
      --base-url https://example.com/aistudio/releases --out /opt/aistudio/release

可选：
  --title "标题"              清单标题（默认「觅映 Miseva <version>」）
  --with-workflows            同时打包 workflows/workflow-pack（体积较大，默认不打包）
  --source /opt/aistudio      源目录（默认 /opt/aistudio）

产物：
  <out>/aistudio-<version>.tgz    解压到 /opt/aistudio（不含 data/、logs/，升级不覆盖数据库/素材）
  <out>/update-manifest.json      供「接口配置 → 应用与更新 → 检查更新」读取
"""
import argparse
import fnmatch
import hashlib
import json
import os
import sys
import tarfile
import time

SKIP_DIRS = {"__pycache__", ".pytest_cache", ".git", "node_modules"}
SKIP_FILES = {".DS_Store"}

# (相对目录, 顶层文件名通配符或 None=递归全部)
INCLUDE = [
    ("backend/app", None),
    ("backend/tests", None),
    ("backend/requirements.txt", ()),
    ("backend/pytest.ini", ()),
    ("deploy", ("*.py", "*.sh", "*.ini")),
    ("frontend/dist", None),
    ("seed", None),
]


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
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for fn in sorted(files):
            if fn in SKIP_FILES or fn.endswith((".pyc", ".pyo")):
                continue
            p = os.path.join(cur, fn)
            yield os.path.relpath(p, root).replace("\\", "/")


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def build(source, out_dir, version, title="", notes="", base_url="", with_workflows=False, write_version=True, sign_key=""):
    source = os.path.abspath(source)
    out_dir = os.path.abspath(out_dir)
    os.makedirs(out_dir, exist_ok=True)
    pkg_name = "aistudio-%s.tgz" % version
    pkg = os.path.join(out_dir, pkg_name)
    entries = []
    for rel, pats in INCLUDE:
        entries.extend(_iter_files(source, rel, pats))
    if with_workflows:
        entries.extend(_iter_files(source, "workflows/workflow-pack", None))
    entries = sorted(set(entries))
    tmp = pkg + ".part"
    with tarfile.open(tmp, "w:gz") as tf:
        for rel in entries:
            tf.add(os.path.join(source, rel), arcname=rel, recursive=False)
    os.replace(tmp, pkg)
    sha = _sha256(pkg)
    manifest = {
        "version": version,
        "title": title or ("觅映 Miseva " + version),
        "notes": notes or "",
        "url": (base_url.rstrip("/") + "/" + pkg_name) if base_url else pkg_name,
        "sha256": sha,
        "size": os.path.getsize(pkg),
        "published_at": int(time.time() * 1000),
    }
    if sign_key:
        # 可选：用 Ed25519 私钥对清单签名（客户端若配置了公钥会验签；不签名则沿用 sha256 校验）
        try:
            import base64
            from cryptography.hazmat.primitives.serialization import load_pem_private_key
            canon = json.dumps({k: v for k, v in manifest.items() if k not in ("signature", "signature_alg")},
                               ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
            key = load_pem_private_key(open(sign_key, "rb").read(), password=None)
            manifest["signature"] = base64.b64encode(key.sign(canon)).decode("ascii")
            manifest["signature_alg"] = "ed25519"
        except Exception as e:
            raise SystemExit("清单签名失败：%s" % e)
    try:
        if write_version:
            with open(os.path.join(source, "VERSION"), "w", encoding="utf-8") as vf:
                vf.write(version + "\n")
    except Exception:
        pass
    mpath = os.path.join(out_dir, "update-manifest.json")
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return {"package": pkg, "manifest_path": mpath, "manifest": manifest, "files": len(entries)}


def main(argv=None):
    ap = argparse.ArgumentParser(description="构建觅映 Miseva 发布包与更新清单")
    ap.add_argument("--version", required=True)
    ap.add_argument("--title", default="")
    ap.add_argument("--notes", default="")
    ap.add_argument("--base-url", default="")
    ap.add_argument("--out", default="/opt/aistudio/release")
    ap.add_argument("--source", default="/opt/aistudio")
    ap.add_argument("--with-workflows", action="store_true")
    ap.add_argument("--sign-key", default="", help="可选：Ed25519 私钥 PEM 路径，对 update-manifest.json 签名")
    ap.add_argument("--no-write-version", action="store_true", help="不写回 source/VERSION（测试或外部已管理版本时用）")
    a = ap.parse_args(argv)
    r = build(a.source, a.out, a.version, a.title, a.notes, a.base_url, a.with_workflows, not a.no_write_version, a.sign_key)
    print(json.dumps(r, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
