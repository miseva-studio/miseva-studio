#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Miseva environment self-check (used by AutoDL image review).

Usage:
    python3 /root/miseva-studio/scripts/simple_check.py

Exit code 0 = environment is ready.
"""
import os
import sys

HARD = True


def check(name, fn, hard=True):
    global HARD
    try:
        msg = fn()
        print("[OK]   %-14s %s" % (name, msg))
    except Exception as e:
        if hard:
            HARD = False
            print("[FAIL] %-14s %s" % (name, e))
        else:
            print("[WARN] %-14s %s" % (name, e))


def _py():
    return sys.version.split()[0]


def _imports():
    mods = ["fastapi", "uvicorn", "httpx", "PIL", "cryptography"]
    for m in mods:
        __import__(m)
    return "fastapi, uvicorn, httpx, PIL, cryptography"


def _dirs():
    missing = [p for p in ("/opt/aistudio", "/opt/ComfyUI") if not os.path.isdir(p)]
    if missing:
        raise RuntimeError("missing " + ", ".join(missing))
    return "/opt/aistudio, /opt/ComfyUI"


def _app():
    need = [
        "/opt/aistudio/backend/app/main.py",
        "/opt/aistudio/frontend/dist/index.html",
        "/opt/aistudio/deploy/start.sh",
        "/opt/aistudio/deploy/supervisor.ini",
    ]
    bad = [p for p in need if not os.path.exists(p)]
    if bad:
        raise RuntimeError("missing " + ", ".join(bad))
    return "app files present"


def _torch():
    import torch
    dev = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "-"
    return "torch %s, cuda=%s, gpu=%s" % (torch.__version__, torch.cuda.is_available(), dev)


def _models():
    links = [
        "/opt/ComfyUI/models/diffusion_models/qwen_image_2512_fp8_e4m3fn.safetensors",
        "/opt/ComfyUI/models/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
        "/opt/ComfyUI/models/vae/qwen_image_vae.safetensors",
    ]
    bad = [p for p in links if not os.path.exists(p)]
    if bad:
        raise RuntimeError("missing links: " + ", ".join(bad))
    return "%d model links via AutoDL public model dir" % len(links)


def _reexec_conda():
    """If system python3 lacks the app deps, re-exec with the bundled miniconda python."""
    try:
        import fastapi  # noqa: F401
        return
    except Exception:
        pass
    cand = "/root/miniconda3/bin/python"
    if os.path.exists(cand) and os.path.realpath(sys.executable) != os.path.realpath(cand):
        os.execv(cand, [cand, os.path.abspath(__file__)])


def main():
    _reexec_conda()
    check("python", _py)
    check("python deps", _imports)
    check("app dirs", _dirs)
    check("app files", _app)
    check("gpu / torch", _torch, hard=False)
    check("model links", _models, hard=False)
    print("")
    print("RESULT:", "OK" if HARD else "FAILED")
    return 0 if HARD else 1


if __name__ == "__main__":
    sys.exit(main())
