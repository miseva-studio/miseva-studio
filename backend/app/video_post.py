"""视频工坊后处理：
- ffprobe_info / strip_audio / upscale_video（FlashVSR 2× 成片超分，ComfyUI）
- splice_partial（局部补拍：按时间范围用新片段替换原片片段，ffmpeg 重编码+拼接）
"""
import asyncio
import json
import os
import shutil
import subprocess
import time

import httpx


def _ff(args, timeout=900):
    pr = subprocess.run(args, capture_output=True, timeout=timeout)
    if pr.returncode != 0:
        err = (pr.stderr or b"").decode("utf-8", "ignore")[-400:]
        raise RuntimeError("ffmpeg 失败：" + err.replace("\n", " ")[:300])
    return pr


def _fps_of(v):
    s = str(v or "").strip()
    if "/" in s:
        a, b = s.split("/", 1)
        try:
            a, b = float(a), float(b)
            return a / b if b else 0.0
        except Exception:
            return 0.0
    try:
        return float(s)
    except Exception:
        return 0.0


def ffprobe_info(path):
    pr = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", path],
                        capture_output=True, timeout=30)
    if pr.returncode != 0:
        raise RuntimeError("ffprobe 读取失败：" + (pr.stderr or b"").decode("utf-8", "ignore")[:160])
    d = json.loads(pr.stdout.decode("utf-8", "ignore") or "{}")
    streams = d.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v:
        raise RuntimeError("文件没有视频流")
    fps = _fps_of(v.get("avg_frame_rate")) or _fps_of(v.get("r_frame_rate")) or 24.0
    try:
        dur = float((d.get("format") or {}).get("duration") or v.get("duration") or 0)
    except Exception:
        dur = 0.0
    return {
        "width": int(v.get("width") or 0), "height": int(v.get("height") or 0),
        "fps": round(fps, 3) or 24.0, "duration": dur, "has_audio": bool(a),
        "audio_rate": int(a.get("sample_rate") or 48000) if a else 0,
        "audio_channels": int(a.get("channels") or 2) if a else 0,
        "codec": v.get("codec_name") or "",
    }


def strip_audio(path):
    """去掉视频文件的音轨（成片静音）；没有音轨时直接返回 False。"""
    info = ffprobe_info(path)
    if not info.get("has_audio"):
        return False
    tmp = path + ".noaudio.mp4"
    try:
        _ff(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", path, "-c:v", "copy", "-an", "-movflags", "+faststart", tmp], timeout=300)
        if not os.path.isfile(tmp) or os.path.getsize(tmp) < 1000:
            raise RuntimeError("输出为空")
        os.replace(tmp, path)
        return True
    finally:
        try:
            if os.path.isfile(tmp):
                os.remove(tmp)
        except Exception:
            pass


def upscale_available():
    root_candidates = [os.environ.get("COMFYUI_DIR") or "/opt/ComfyUI-0.50.0", "/opt/ComfyUI-0.50.0", "/opt/ComfyUI"]
    models = os.environ.get("COMFY_MODELS") or "/opt/ComfyUI/models"
    miss = []
    d = os.path.join(models, "SEEDVR2")
    for f in ("seedvr2_ema_3b_fp8_e4m3fn.safetensors", "ema_vae_fp16.safetensors"):
        if not os.path.exists(os.path.join(d, f)):
            miss.append("SEEDVR2/" + f)
    node_ok = any(os.path.isfile(os.path.join(r, "comfy_extras", "nodes_seedvr.py")) for r in root_candidates)
    if not node_ok:
        miss.append("ComfyUI SeedVR2 节点（comfy_extras/nodes_seedvr.py）")
    return {"available": not miss, "engine": "SeedVR2-3B", "label": "2× 超分（SeedVR2 3B）", "missing": miss[:6]}


def _build_upscale_graph(uploaded, info, scale, task_id):
    fps = float(info.get("fps") or 24.0)
    w, h = int(info.get("width") or 0), int(info.get("height") or 0)
    short = max(64, int(round(min(w, h) * float(scale or 2))))
    if short % 2:
        short += 1
    prefix = "video_studio/up_" + (str(task_id or "x")[:12])
    g = {
        "1": {"class_type": "VHS_LoadVideo", "inputs": {
            "video": uploaded, "force_rate": 0, "custom_width": 0, "custom_height": 0,
            "frame_load_cap": 0, "skip_first_frames": 0, "select_every_nth": 1}},
        "2": {"class_type": "SeedVR2LoadDiTModel", "inputs": {
            "model": "seedvr2_ema_3b_fp8_e4m3fn.safetensors", "device": "cuda:0", "blocks_to_swap": 32,
            "swap_io_components": True, "offload_device": "cpu", "cache_model": False, "attention_mode": "sdpa"}},
        "3": {"class_type": "SeedVR2LoadVAEModel", "inputs": {
            "model": "ema_vae_fp16.safetensors", "device": "cuda:0", "encode_tiled": True, "encode_tile_size": 1024,
            "encode_tile_overlap": 128, "decode_tiled": True, "decode_tile_size": 1024, "decode_tile_overlap": 128,
            "offload_device": "cpu", "cache_model": False}},
        "4": {"class_type": "SeedVR2VideoUpscaler", "inputs": {
            "image": ["1", 0], "dit": ["2", 0], "vae": ["3", 0], "seed": 42, "resolution": short,
            "max_resolution": 0, "batch_size": 5, "uniform_batch_size": False, "color_correction": "lab",
            "temporal_overlap": 0, "prepend_frames": 0, "input_noise_scale": 0, "latent_noise_scale": 0,
            "offload_device": "cpu", "enable_debug": False}},
        "5": {"class_type": "VHS_VideoCombine", "inputs": {
            "images": ["4", 0], "frame_rate": fps, "loop_count": 0, "filename_prefix": prefix,
            "format": "video/h264-mp4", "pix_fmt": "yuv420p", "crf": 19, "save_metadata": False,
            "trim_to_audio": False, "pingpong": False, "save_output": True}},
    }
    if info.get("has_audio"):
        g["5"]["inputs"]["audio"] = ["1", 2]
    return g


async def upscale_video(src_path, base_url, task_id="", scale=2, timeout=1800):
    """调用本机 ComfyUI FlashVSR 对成片做 2× 超分；返回 {"content": bytes, "ext": str, "meta": {...}}。"""
    base = (base_url or "http://127.0.0.1:6008").rstrip("/")
    info = ffprobe_info(src_path)
    with open(src_path, "rb") as f:
        raw = f.read()
    ext = (os.path.splitext(src_path)[1].lstrip(".").lower() or "mp4")[:8]
    fname = "vs_up_%s.%s" % (str(task_id or int(time.time()))[:16], ext)
    async with httpx.AsyncClient(timeout=180) as client:
        r = await client.post(base + "/upload/image", data={"overwrite": "true", "type": "input"},
                              files={"image": (fname, raw, "application/octet-stream")})
        if r.status_code >= 400:
            raise RuntimeError("上传成片到 ComfyUI 失败 HTTP %d" % r.status_code)
        uploaded = (r.json() or {}).get("name") or fname
        g = _build_upscale_graph(uploaded, info, scale, task_id)
        r2 = await client.post(base + "/prompt", json={"prompt": g, "client_id": "aistudio"})
        if r2.status_code >= 400:
            raise RuntimeError("ComfyUI 拒绝超分任务：" + r2.text[:300])
        pid = (r2.json() or {}).get("prompt_id")
    if not pid:
        raise RuntimeError("超分任务未返回 prompt_id")
    deadline = time.time() + timeout
    while time.time() < deadline:
        await asyncio.sleep(3)
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.get(f"{base}/history/{pid}")
            h = r.json() if r.status_code == 200 else {}
        if pid not in h:
            continue
        entry = h[pid] or {}
        st = entry.get("status") or {}
        if st.get("status_str") == "error":
            raise RuntimeError("SeedVR2 超分执行失败（看 /opt/aistudio/logs/comfy.log）")
        fn = sub = typ = ""
        for node_out in (entry.get("outputs") or {}).values():
            if not isinstance(node_out, dict):
                continue
            for _k, lst in node_out.items():
                if not isinstance(lst, list):
                    continue
                for it in lst:
                    if isinstance(it, dict) and str(it.get("filename") or "").lower().endswith((".mp4", ".webm", ".mov", ".mkv")):
                        fn, sub, typ = it["filename"], it.get("subfolder") or "", it.get("type") or "output"
        if not fn:
            raise RuntimeError("超分完成但没有视频输出")
        async with httpx.AsyncClient(timeout=300, follow_redirects=True) as client:
            rr = await client.get(base + "/view", params={"filename": fn, "subfolder": sub, "type": typ})
            if rr.status_code != 200:
                raise RuntimeError("下载超分视频失败 HTTP %d" % rr.status_code)
            return {"content": rr.content, "ext": (os.path.splitext(fn)[1].lstrip(".").lower() or "mp4"),
                    "meta": {"scale": scale, "engine": "SeedVR2-3B", "source": info}}
    raise RuntimeError("视频超分超时（30 分钟）")


def _encode_part(src, out, start, dur, w, h, fps, want_audio, src_has_audio):
    vf = ("scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=%s"
          % (w, h, w, h, fps))
    args = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]
    if start and start > 0.001:
        args += ["-ss", "%.3f" % start]
    args += ["-i", src]
    if dur and dur > 0.001:
        args += ["-t", "%.3f" % dur]
    if want_audio:
        if src_has_audio:
            args += ["-map", "0:v:0", "-map", "0:a:0", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2"]
        else:
            args += ["-f", "lavfi", "-t", "%.3f" % (dur or 1), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
                     "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-shortest"]
    else:
        args += ["-an"]
    args += ["-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
             "-movflags", "+faststart", out]
    _ff(args, timeout=600)


def splice_partial(base_path, clip_path, start, end, out_path):
    """局部补拍拼接：把原片 [start, end] 秒替换成新 clip（自动统一分辨率/帧率/音轨并重编码）。"""
    bi = ffprobe_info(base_path)
    ci = ffprobe_info(clip_path)
    w, h = int(bi.get("width") or 0), int(bi.get("height") or 0)
    if w <= 0 or h <= 0:
        raise RuntimeError("原片分辨率无效")
    if w % 2:
        w -= 1
    if h % 2:
        h -= 1
    fps = float(bi.get("fps") or 24.0)
    bd = float(bi.get("duration") or 0)
    start = max(0.0, float(start or 0))
    end = float(end) if end is not None else bd
    if bd > 0:
        end = min(end, bd)
    if end <= start + 0.05:
        raise RuntimeError("补拍时间范围无效（start=%.2fs end=%.2fs）" % (start, end))
    need = end - start
    want_audio = bool(bi.get("has_audio"))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmpdir = os.path.join(os.path.dirname(out_path), ".patch_%d" % int(time.time() * 1000))
    os.makedirs(tmpdir, exist_ok=True)
    parts = []
    try:
        if start > 0.05:
            p0 = os.path.join(tmpdir, "p0.mp4")
            _encode_part(base_path, p0, 0.0, start, w, h, fps, want_audio, bi.get("has_audio"))
            parts.append(p0)
        pm = os.path.join(tmpdir, "pm.mp4")
        _encode_part(clip_path, pm, 0.0, need, w, h, fps, want_audio, ci.get("has_audio"))
        parts.append(pm)
        if bd > 0 and end < bd - 0.05:
            p2 = os.path.join(tmpdir, "p2.mp4")
            _encode_part(base_path, p2, end, bd - end, w, h, fps, want_audio, bi.get("has_audio"))
            parts.append(p2)
        if len(parts) == 1:
            shutil.move(parts[0], out_path)
        else:
            lst = os.path.join(tmpdir, "list.txt")
            with open(lst, "w", encoding="utf-8") as f:
                for p in parts:
                    f.write("file '%s'\n" % p.replace("'", "'\\''"))
            _ff(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst,
                 "-c", "copy", "-movflags", "+faststart", out_path], timeout=600)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    return out_path
