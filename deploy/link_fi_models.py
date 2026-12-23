#!/usr/bin/env python3
"""把公共模型库里的帧插值模型软链接到 ComfyUI-Frame-Interpolation 插件的 ckpts/ 目录（零下载、幂等）。

- FILM / GMFSS Fortuna / RIFE flownet：来自 /opt/ComfyUI/models/{frame_interpolation,rife}
- RIFE rife49.pth：放在 deploy/fi_models/rife49.pth（随镜像携带；缺失则跳过，首次用到时插件会自行下载）
- GMFSS Fortuna 节点依赖 Python 包 cupy-cuda12x（已随镜像安装）
由 deploy/run_app.sh 在启动应用前调用，可重复执行。
"""
import glob
import os

HERE = os.path.dirname(os.path.abspath(__file__))
COMFY_MODELS = os.environ.get("COMFY_MODELS", "/opt/ComfyUI/models")

LINKS = [
    ("film/film_net_fp32.pt", os.path.join(COMFY_MODELS, "frame_interpolation/film/film_net_fp32.pt")),
    ("gmfss_fortuna/GMFSS_fortuna_feat.pkl", os.path.join(COMFY_MODELS, "frame_interpolation/gmfss_fortuna/GMFSS_fortuna_feat.pkl")),
    ("gmfss_fortuna/GMFSS_fortuna_flownet.pkl", os.path.join(COMFY_MODELS, "frame_interpolation/gmfss_fortuna/GMFSS_fortuna_flownet.pkl")),
    ("gmfss_fortuna/GMFSS_fortuna_fusionnet.pkl", os.path.join(COMFY_MODELS, "frame_interpolation/gmfss_fortuna/GMFSS_fortuna_fusionnet.pkl")),
    ("gmfss_fortuna/GMFSS_fortuna_metric.pkl", os.path.join(COMFY_MODELS, "frame_interpolation/gmfss_fortuna/GMFSS_fortuna_metric.pkl")),
    ("rife/flownet.pkl", os.path.join(COMFY_MODELS, "rife/flownet.pkl")),
    ("rife/rife49.pth", os.path.join(HERE, "fi_models", "rife49.pth")),
]


def _plugins():
    out, seen = [], set()
    cands = sorted(glob.glob(os.path.join(HERE, "env-*", "plugins", "ComfyUI-Frame-Interpolation")))
    cands.append("/opt/ComfyUI/custom_nodes/ComfyUI-Frame-Interpolation")
    for d in cands:
        if not os.path.exists(d):
            continue
        rp = os.path.realpath(d)
        if rp not in seen:
            seen.add(rp)
            out.append(rp)
    return out


def main():
    linked = skipped = miss = 0
    for plugin in _plugins():
        ck = os.path.join(plugin, "ckpts")
        for rel, src in LINKS:
            dst = os.path.join(ck, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.isfile(dst) and not os.path.islink(dst):
                skipped += 1  # 已有真实模型文件，保留
                continue
            if not os.path.isfile(src):
                miss += 1
                continue
            try:
                if os.path.islink(dst):
                    if os.readlink(dst) == src:
                        skipped += 1
                        continue
                    os.remove(dst)
                os.symlink(src, dst)
                linked += 1
            except Exception as e:
                print("ERR", dst, e)
                miss += 1
    print("fi_linked=%d unchanged=%d missing=%d" % (linked, skipped, miss))


if __name__ == "__main__":
    main()
