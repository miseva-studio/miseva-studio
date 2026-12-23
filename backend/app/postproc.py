"""视频后处理：按「接口配置 → 视频生成 → 后期默认补帧」设置，调用本机 ComfyUI 帧插值。

支持 RIFE / FILM / GMFSS Fortuna（ComfyUI-Frame-Interpolation），倍率 2–4。
补帧失败不影响原视频：错误写入任务结果 postproc_error，原始素材保留。
"""
import asyncio
import logging
import os
import subprocess
import time

import httpx

from . import config as cfg, db, workflows
from .common import add_asset

LOG = logging.getLogger("aistudio")

ALGOS = {
    "rife": ("RIFE VFI", "rife49.pth"),
    "film": ("FILM VFI", "film_net_fp32.pt"),
    "gmfss": ("GMFSS Fortuna VFI", "GMFSS_fortuna"),
}


def _comfy_base():
    return ((db.get_setting("comfyui", {}) or {}).get("url") or cfg.COMFY_URL).rstrip("/")


def probe_fps(path):
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=15).stdout.strip()
        if "/" in out:
            a, b = out.split("/", 1)
            v = float(a) / float(b or 1)
        else:
            v = float(out or 0)
        return v if 1 <= v <= 240 else 24.0
    except Exception:
        return 24.0


def build_graph(src_path, algo, mult, fps, prefix):
    node, ckpt = ALGOS[algo]
    inputs = {"ckpt_name": ckpt, "frames": ["1", 0], "clear_cache_after_n_frames": 10, "multiplier": int(mult)}
    if algo == "rife":
        inputs.update({"fast_mode": True, "ensemble": True, "scale_factor": 1.0, "dtype": "float32", "torch_compile": False, "batch_size": 1})
    return {
        "1": {"class_type": "VHS_LoadVideoPath", "inputs": {
            "video": src_path, "force_rate": 0, "custom_width": 0, "custom_height": 0,
            "frame_load_cap": 0, "skip_first_frames": 0, "select_every_nth": 1}},
        "2": {"class_type": node, "inputs": inputs},
        "3": {"class_type": "VHS_VideoCombine", "inputs": {
            "images": ["2", 0], "frame_rate": round(fps * int(mult), 3), "loop_count": 0,
            "filename_prefix": prefix, "format": "video/h264-mp4", "pingpong": False,
            "save_output": True, "audio": ["1", 2]}},
    }


async def _interp_one(task_id, project_id, asset, algo, mult, prompt):
    url = asset.get("url") or ""
    if not url.startswith("/media/"):
        raise RuntimeError("素材地址无效")
    rel = url[len("/media/"):]
    src = os.path.join(cfg.ASSET_DIR, rel)
    if not os.path.isfile(src):
        raise RuntimeError("源视频文件不存在")
    fps = probe_fps(src)
    base = _comfy_base()
    g = build_graph(src, algo, mult, fps, "interp/" + str(task_id))
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.post(base + "/prompt", json={"prompt": g, "client_id": "aistudio-interp"})
        if r.status_code >= 400:
            raise RuntimeError("ComfyUI 拒绝补帧任务: " + r.text[:200])
        pid = r.json().get("prompt_id")
    deadline = time.time() + 1500
    entry = None
    while time.time() < deadline:
        await asyncio.sleep(2)
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.get(f"{base}/history/{pid}")
            h = r.json() if r.status_code == 200 else {}
        if pid not in h:
            continue
        entry = h[pid]
        break
    if entry is None:
        raise RuntimeError("补帧超时")
    st = entry.get("status", {})
    if st.get("status_str") == "error":
        raise RuntimeError("ComfyUI 补帧执行失败")
    outs = workflows._classify_outputs(entry.get("outputs") or {})
    vids = [o for o in outs if o[0] == "video"] or outs
    if not vids:
        raise RuntimeError("补帧没有输出文件")
    _kind, fn, sub, typ = vids[0]
    async with httpx.AsyncClient(timeout=120) as client:
        rr = await client.get(base + "/view", params={"filename": fn, "subfolder": sub, "type": typ})
        if rr.status_code != 200:
            raise RuntimeError("下载补帧结果失败")
        data = rr.content
    ext = os.path.splitext(fn)[1].lstrip(".") or "mp4"
    rel_out = os.path.join(project_id or "common", f"{task_id}_interp.{ext}")
    full = os.path.join(cfg.ASSET_DIR, rel_out)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as f:
        f.write(data)
    row = db.one("SELECT name FROM assets WHERE id=?", (asset.get("id"),)) or {}
    base_name = row.get("name") or "视频"
    name = (base_name + f" · {algo.upper()}×{int(mult)}")[:120]
    aid = add_asset(project_id, "video", name, rel_out, prompt or "",
                    {"interp": algo, "interp_x": int(mult), "src_asset": asset.get("id"), "task_id": task_id})
    return {"id": aid, "kind": "video", "url": "/media/" + rel_out, "name": name, "interp": algo, "interp_x": int(mult)}


async def interpolate_assets(task_id, project_id, assets, prompt=""):
    """对任务产出的视频素材做补帧；返回 {"assets":[...], "algo":..., "x":..., "error"?:...}。"""
    v = db.get_setting("video", {}) or {}
    algo = str(v.get("interp") or "off").lower()
    if algo not in ALGOS:
        return {"assets": [], "algo": "off", "x": 0}
    try:
        mult = max(2, min(4, int(v.get("interp_x") or 2)))
    except Exception:
        mult = 2
    out = []
    errs = []
    for a in assets or []:
        if a.get("kind") != "video":
            continue
        try:
            na = await _interp_one(task_id, project_id, a, algo, mult, prompt)
            if na:
                out.append(na)
        except Exception as ex:
            msg = str(ex)[:200]
            LOG.warning("postproc interpolate failed: %s", msg, extra={"task_id": task_id, "algo": algo})
            errs.append(msg)
    res = {"assets": out, "algo": algo, "x": mult}
    if errs:
        res["error"] = errs[0]
    return res
