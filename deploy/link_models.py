#!/usr/bin/env python3
"""把 AutoDL 公共模型库里的权重软链接进 ComfyUI（零下载）。
映射表 public-model-links.tsv：每行 "ComfyUI/models 下的相对路径<TAB>公共库绝对路径"
可重复执行；源文件不存在会跳过并报告。
"""
import os
import sys

M = os.environ.get("COMFY_MODELS", "/opt/ComfyUI/models")
TSV = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public-model-links.tsv")

ok = miss = skip = 0
missing = []
with open(TSV, encoding="utf-8") as f:
    for line in f:
        line = line.rstrip("\n")
        if not line or "\t" not in line:
            continue
        rel, target = line.split("\t", 1)
        if not target.startswith("/"):
            target = "/.autodl-model/data/" + target
        dst = os.path.join(M, rel)
        if not os.path.exists(target):
            miss += 1
            missing.append(rel)
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if os.path.islink(dst) or os.path.exists(dst):
            try:
                if os.path.islink(dst) and os.readlink(dst) == target:
                    skip += 1
                    continue
            except OSError:
                pass
        try:
            if os.path.islink(dst) or os.path.isfile(dst):
                os.remove(dst)
            elif os.path.isdir(dst):
                pass
            os.symlink(target, dst)
            ok += 1
        except Exception as e:
            print("ERR", rel, e)
            miss += 1

print(f"linked={ok} unchanged={skip} missing={miss}")
for m in missing[:20]:
    print("MISS", m)
