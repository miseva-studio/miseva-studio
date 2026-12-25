"""服务注册表（GET /api/services）：统一说明本机 / 在线服务能做什么、当前怎么配、边界与状态。

- guides：给人与助手看的使用说明（写作 / 图片 / 视频 / 音频 / 本机 / 密钥）；
- uses：当前用途映射（AGENT 模式、分镜、图片、视频等默认指向哪个服务）；
- services：每个服务 {id: {name, use, preset, compute, wired, fields, inputs, outputs, limits, supports, state, lastTest}}；
  * 本机 Local AI 6010（Qwen3-4B / Qwen3-VL-4B + 受管 Qwen4 写作脑）→ 带 qwen4Status（同时顶层也给一份）；
  * 本机 ComfyUI 6008 → comfy-qwen / comfy-video / comfy-audio 三类（按工作流目录统计可用数量）；
  * 所有已保存的服务商（providers 表，含 LLM / 图片 / 视频 / 音频）→ 每个一个服务条目；
- 只读、密钥零回显（仅报已配置 / 未配置）；probe=0 时跳过网络与显卡探测（测试 / 快速视图用）。
"""
import re
import socket
import time

import httpx

from . import config as cfg, db, workflows

USE_LABEL = {"write": "写作", "image": "图片", "video": "视频", "audio": "音频", "system": "系统"}
# 导出清单时的密钥脱敏：敏感字段名直接替换为隐藏标记；字符串里的常见密钥 / Bearer 令牌也替换
_SECRET_KEYS = {"api_key", "apikey", "api-key", "secret", "secret_key", "token", "access_token", "refresh_token", "password", "authorization", "auth", "cookie"}
_SECRET_VALUE_RE = re.compile(r"(sk-[A-Za-z0-9_\-]{6,}|Bearer\s+[A-Za-z0-9._\-]{6,})")


def scrub(obj):
    """递归脱敏：密钥零回显（字段名命中直接隐藏，字符串中的 sk-xxx / Bearer xxx 也隐藏）。"""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if str(k).strip().lower() in _SECRET_KEYS:
                out[k] = "[已隐藏]"
            else:
                out[k] = scrub(v)
        return out
    if isinstance(obj, (list, tuple)):
        return [scrub(x) for x in obj]
    if isinstance(obj, str):
        return _SECRET_VALUE_RE.sub("[已隐藏]", obj)
    return obj
QWEN4_STATUS_KEYS = ("enrolled", "enabled", "available", "phase", "active", "warmResident", "reason", "version", "quant",
                     "installedQuants", "hasInstalledWeights", "visionReady", "loraReady", "hasUncensored", "uncensoredQuants",
                     "cardProfile", "zeroRamPolicy")


def _is_local_url(url):
    u = str(url or "").lower()
    return any(h in u for h in ("127.0.0.1", "localhost", "0.0.0.0", "::1"))


def _models_of(p):
    m = db.jload((p or {}).get("models"), []) if isinstance((p or {}).get("models"), str) else ((p or {}).get("models") or [])
    if isinstance(m, str):
        m = [m]
    return [str(x) for x in (m or []) if str(x).strip()]


async def _local_ai_health():
    try:
        async with httpx.AsyncClient(timeout=1.8) as client:
            r = await client.get(cfg.LOCAL_AI_BASE + "/health")
            if r.status_code == 200:
                j = r.json()
                if isinstance(j, dict):
                    j.setdefault("ok", True)
                    return j
            return {"ok": False, "error": "HTTP %s" % r.status_code}
    except Exception as e:
        return {"ok": False, "error": str(e)[:120]}


def qwen4_status(la):
    """把 Local AI /health 里的 qwen4 块整理成与参考一致的 qwen4Status 字段（并附模型 / 端口 / ctx 等扩展）。"""
    la = la if isinstance(la, dict) else {}
    q4 = la.get("qwen4") if isinstance(la.get("qwen4"), dict) else {}
    la_ok = bool(la.get("ok"))
    model_file = str(q4.get("model_file") or "")
    phase = str(q4.get("phase") or ("stopped" if la_ok else "offline"))
    running = bool(q4.get("running"))
    reason = str(q4.get("error") or ("" if la_ok else (la.get("error") or "本机 Local AI 不可达")))
    return {
        "enrolled": bool(q4) or bool(model_file),
        "enabled": la_ok,
        "available": la_ok,
        "phase": phase,
        "active": running,
        "warmResident": bool(q4.get("warmResident")) if q4.get("warmResident") is not None else running,
        "reason": reason[:160],
        "version": "",
        "quant": "",
        "installedQuants": [model_file] if model_file else [],
        "hasInstalledWeights": bool(model_file),
        "visionReady": bool(q4.get("vision")),
        "loraReady": False,
        "hasUncensored": any(x in model_file.lower() for x in ("abliterated", "uncensored")),
        "uncensoredQuants": [],
        "cardProfile": None,
        "zeroRamPolicy": True,
        # 扩展字段（Miseva 本机信息）
        "model": str(q4.get("model") or "qwen4-local"),
        "port": q4.get("port") or 0,
        "ctx": q4.get("ctx") or 0,
        "modelFile": model_file,
        "textModel": str(la.get("text_model") or ""),
        "textLoaded": bool(la.get("text_loaded")),
        "visionModel": str(la.get("vision_model") or ""),
        "visionLoaded": bool(la.get("vision_loaded")),
        "vramGb": float(la.get("vram_gb") or 0),
    }


GUIDES = [
    {"id": "overview", "title": "服务注册表怎么用",
     "text": "汇总本机与在线服务：写作 / 图片 / 视频 / 音频分别有哪些可用，怎么配、边界在哪。fields 是当前配置摘要，limits 是能力边界与注意，state.configured / up 表示已配置 / 当前可用，lastTest 是最近一次连通性测试。只读，密钥零回显。"},
    {"id": "write", "title": "写作模型（AI 编剧 / 剧本医生 / 提示词）",
     "text": "到「模型服务商与密钥」新增 OpenAI 兼容服务商，再到「写作与分镜」指定用途映射；「AGENT 模式通用接口」只能选择 API 服务商（本机模型不可用于 AGENT）。本机 6010 的 Qwen3-4B / Qwen3-VL-4B 与受管 Qwen4 写作脑无需密钥，可用于写作与分镜，按需加载，显存紧张时自动让出。"},
    {"id": "image", "title": "图片生成与编辑",
     "text": "本机 ComfyUI（Qwen-Image 2512 + 本地 checkpoint）或在线图片服务商。参考图编辑需模型或链路支持；本机工作流能否运行由 required 素材与模型是否齐全决定。"},
    {"id": "video", "title": "视频生成",
     "text": "本机 ComfyUI 视频工作流（HyperFlow H3 等，支持文生 / 图生 / 首尾帧 / 多参考）或在线视频服务商。时长、画幅分辨率与所需素材以各工作流 required 字段为准；单卡任务由智能调度闸门顺序提交。"},
    {"id": "audio", "title": "音频与配乐",
     "text": "配音（TTS 工作流，支持参考音色克隆）× 配乐 / 音效（music / sfx 工作流）。产物绑定到导演台资产卡或后期工作台，后期可导出软字幕轨或烧录硬字幕。"},
    {"id": "local", "title": "本机能力与智能调度",
     "text": "ComfyUI（6008）负责图片 / 视频 / 音频工作流；Local AI（6010）负责写作与识图；GPU 任务提交前须经过智能调度闸门（暂停 / 并发槽位 / 优先级），智能调度中心还可跑自动走查与一键修复。"},
    {"id": "keys", "title": "密钥与连通性测试",
     "text": "服务注册表只返回「口令已配置 / 未配置」（零回显），不输出密钥明文。lastTest 记录最近一次测试结果；需要重测请到「模型服务商与密钥」点测试。"},
]


def _purpose_view(v, providers):
    v = v if isinstance(v, dict) else {}
    pid = str(v.get("provider_id") or "")
    model = str(v.get("model") or "")
    p = next((x for x in providers if str(x.get("id")) == pid), None)
    label = ""
    if pid:
        label = ((p or {}).get("name") or pid) + (" / " + model if model else "")
    else:
        pname = str(v.get("model") or "")
        label = pname or "未选"
    return {"service_id": pid, "provider": (p or {}).get("name") or "", "model": model, "label": label,
            "configured": bool(pid and model)}


async def catalog(include_probe=True):
    sys_mod = None
    try:
        from .routers import system as sys_mod  # 复用实时 ComfyUI / GPU 探测
    except Exception:
        sys_mod = None
    comfy_cfg = db.get_setting("comfyui", {}) or {}
    comfy_url = str(comfy_cfg.get("url") or cfg.COMFY_URL).rstrip("/")
    comfy_online, gpu, public_url = False, None, ""
    if include_probe:
        if sys_mod is not None:
            try:
                comfy_online, comfy_url = await sys_mod._comfy_online()
            except Exception:
                comfy_online = False
            try:
                gpu = sys_mod._gpu_info()
            except Exception:
                gpu = None
            try:
                public_url = sys_mod._public_url() or ""
            except Exception:
                public_url = ""
        la = await _local_ai_health()
    else:
        la = {"ok": False, "error": "未探测（probe=0）"}

    try:
        host = socket.gethostname() or ""
    except Exception:
        host = ""
    host_label = "本机" + (" " + host if host else "")
    gpu_txt = "未探测到 NVIDIA 显卡"
    if isinstance(gpu, dict) and gpu.get("name") and gpu.get("name") != "无 GPU":
        total = float(gpu.get("total_gb") or 0)
        used = float(gpu.get("used_gb") or 0)
        gpu_txt = "显卡 %s · 总显存 %.0fGB · 当前空闲 %.1fGB" % (gpu.get("name"), total, max(0.0, total - used))

    # 工作流目录（本地读文件，不联网）：按用途统计可运行数量
    wfs = []
    try:
        wfs = await workflows.catalog() or []
        if isinstance(wfs, dict):
            wfs = wfs.get("workflows") or []
    except Exception:
        wfs = []
    wf_img = [w for w in wfs if isinstance(w, dict) and w.get("use") == "image"]
    wf_vid = [w for w in wfs if isinstance(w, dict) and w.get("use") == "video"]
    wf_aud = [w for w in wfs if isinstance(w, dict) and w.get("use") == "audio"]
    run_img = len([w for w in wf_img if w.get("runnable")])
    run_vid = len([w for w in wf_vid if w.get("runnable")])
    run_aud = len([w for w in wf_aud if w.get("runnable")])

    providers = db.query("SELECT * FROM providers ORDER BY COALESCE(enabled,1) DESC, created_at ASC") or []
    purposes = db.get_setting("purposes", {}) or {}
    purposes = purposes if isinstance(purposes, dict) else {}

    services = {}

    # ---------- 1) 本机 Local AI（Qwen3-4B / Qwen3-VL-4B / Qwen4 写作脑） ----------
    q4 = qwen4_status(la)
    la_ok = bool(isinstance(la, dict) and la.get("ok"))
    services["local-ai"] = {
        "name": "本机写作 / 识图（Local AI 6010 + Qwen4 写作脑）",
        "use": "write", "preset": "本机服务", "compute": "local", "wired": True, "managed": True,
        "fields": " · ".join([x for x in [
            "地址 " + cfg.LOCAL_AI_BASE + ("（在线）" if la_ok else "（离线）"),
            "文本 " + (q4.get("textModel") or qwen4_text(q4, "qwen3-4b")) + ("（已加载）" if q4.get("textLoaded") else "（按需加载）"),
            "识图 " + (q4.get("visionModel") or "qwen3-vl-4b") + ("（已加载）" if q4.get("visionLoaded") else "（按需加载）"),
            "Qwen4 %s · 端口 %s · %s" % (q4.get("model") or "qwen4-local", q4.get("port") or "-", q4.get("phase") or "-"),
        ] if x]),
        "inputs": ["文本", "图片（识图模型 / Qwen4 vision 可用时）"],
        "outputs": ["文本 / JSON / 数组"],
        "limits": "按需加载，显存紧张时自动让出 · Qwen4 ctx %s tokens · %s · %s" % (
            q4.get("ctx") or 0, "含视觉" if q4.get("visionReady") else "仅文本",
            "模型文件已就绪" if q4.get("hasInstalledWeights") else "未找到模型文件"),
        "supports": {"vision": bool(q4.get("visionReady")), "structuredJson": True, "tools": True, "local": True},
        "qwen4Status": q4,
        "state": {"configured": la_ok, "up": la_ok, "online": la_ok, "enabled": la_ok,
                  "textLoaded": bool(q4.get("textLoaded")), "visionLoaded": bool(q4.get("visionLoaded")),
                  "qwen4Running": bool(q4.get("active"))},
        "lastTest": None,
    }

    # ---------- 2) 已保存的服务商（LLM / 图片 / 视频 / 音频） ----------
    use_by_kind = {"llm": "write", "image": "image", "img": "image", "video": "video", "vid": "video",
                   "audio": "audio", "tts": "audio", "music": "audio", "sfx": "audio"}
    for p in providers:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        pid = str(p.get("id"))
        kind = str(p.get("kind") or "llm").lower()
        use = use_by_kind.get(kind, kind or "write")
        base = str(p.get("base_url") or "")
        models = _models_of(p)
        has_key = bool(str(p.get("api_key") or "").strip())
        local = _is_local_url(base)
        roles = [str(k) for k, v in purposes.items() if isinstance(v, dict) and str(v.get("provider_id") or "") == pid]
        ok_test = str(p.get("test_ok") or "") == "ok"
        test_at = int(p.get("test_at") or 0)
        vision = any(("vl" in m.lower() or "vision" in m.lower() or "omni" in m.lower()) for m in models)
        services[pid] = {
            "name": str(p.get("name") or pid), "use": use, "kind": kind,
            "preset": ("本机服务" if local else "OpenAI 兼容格式"), "compute": ("local" if local else "online"),
            "wired": True, "provider": True, "enabled": bool(p.get("enabled", 1)), "roles": roles,
            "fields": " · ".join([x for x in [
                base or "地址未填",
                ("模型 " + ", ".join(models[:6]) + ("…" if len(models) > 6 else "")) if models else "模型未填",
                "口令 " + ("已配置（零回显）" if has_key else "未配置"),
                ("思考 " + str(p.get("thinking") or "关")) if kind == "llm" else "",
                ("用途 " + "、".join(roles)) if roles else "",
            ] if x]),
            "inputs": (["文本", "图片（模型支持视觉时）"] if kind == "llm" else ["按模型 / 接口能力"]),
            "outputs": (["文本 / JSON"] if kind == "llm" else (["图片"] if use == "image" else (["视频"] if use == "video" else (["音频"] if use == "audio" else ["按接口返回"])))),
            "limits": ("本机 OpenAI 兼容服务：按需加载、按卡排队；流式 / 工具调用以服务能力为准" if local
                       else "在线接口：调用由服务商计费；上下文长度、速率与可用模型以服务商为准；密钥零回显"),
            "supports": {"vision": bool(vision), "structuredJson": kind == "llm", "tools": kind == "llm", "local": local},
            "state": {"configured": bool(base and models and (has_key or local)), "up": bool(p.get("enabled", 1) and ok_test),
                      "enabled": bool(p.get("enabled", 1)), "test_ok": str(p.get("test_ok") or "")},
            "lastTest": ({"at": test_at * 1000 if test_at < 1e12 else test_at, "ok": ok_test and bool(test_at), "msg": str(p.get("test_ok") or "")} if test_at else None),
        }

    # ---------- 3) 本机 ComfyUI（图片 / 视频 / 音频工作流） ----------
    comfy_state_base = {"up": bool(comfy_online), "online": bool(comfy_online)}
    services["comfy-qwen"] = {
        "name": "Qwen-Image（本机 ComfyUI 生图 / 编辑）", "use": "image", "preset": "本机服务", "compute": "local", "wired": True,
        "fields": " · ".join([x for x in [
            host_label, "ComfyUI " + comfy_url + ("（在线）" if comfy_online else "（离线）"),
            "当前模型 %s / %s" % (comfy_cfg.get("mode") or "qwen_image", comfy_cfg.get("unet") or "-"),
            "本地出图工作流 %d 套（可运行 %d）" % (len(wf_img), run_img),
            ("公网 " + public_url) if public_url else "",
        ] if x]),
        "inputs": ["文本", "参考图（图生图 / 编辑链）"], "outputs": ["PNG"],
        "limits": gpu_txt + "；单卡建议智能调度并发 1；步数 %s · CFG %s；任务提交前经智能调度闸门排队" % (
            comfy_cfg.get("steps") or 30, comfy_cfg.get("cfg") or 3.0),
        "supports": {"refImage": True, "refAudio": False, "local": True},
        "state": {**comfy_state_base, "configured": bool(comfy_url) and run_img > 0, "workflows": len(wf_img), "runnable": run_img},
        "lastTest": None,
    }
    services["comfy-video"] = {
        "name": "本机视频工作流（HyperFlow / H3 · ComfyUI）", "use": "video", "preset": "本机服务", "compute": "local", "wired": True,
        "fields": " · ".join([x for x in [
            host_label, "ComfyUI " + comfy_url + ("（在线）" if comfy_online else "（离线）"),
            "可运行视频工作流 %d / %d 套" % (run_vid, len(wf_vid)),
            "按创作方案 / 导演台所选工作流出片",
        ] if x]),
        "inputs": ["文本", "参考图", "首帧 / 首尾帧", "音频"], "outputs": ["MP4（含原生音轨）"],
        "limits": gpu_txt + "；分辨率、时长与所需素材以各工作流 required 字段为准；同一时间由智能调度顺序提交，长视频建议分段",
        "supports": {"refImage": True, "refAudio": True, "firstLastFrame": True, "local": True},
        "state": {**comfy_state_base, "configured": bool(comfy_url) and len(wf_vid) > 0, "workflows": len(wf_vid), "runnable": run_vid},
        "lastTest": None,
    }
    services["comfy-audio"] = {
        "name": "本机音频工作流（配音 / 配乐 / 音效 · ComfyUI）", "use": "audio", "preset": "本机服务", "compute": "local", "wired": True,
        "fields": " · ".join([x for x in [
            host_label, "ComfyUI " + comfy_url + ("（在线）" if comfy_online else "（离线）"),
            "可运行音频工作流 %d / %d 套" % (run_aud, len(wf_aud)),
            "配音 TTS / 整集配乐 / 环境音效",
        ] if x]),
        "inputs": ["文本", "参考音频（音色克隆）"], "outputs": ["MP3 / WAV"],
        "limits": gpu_txt + "；配音与配乐时长以各工作流 duration 限制为准；产物绑定到导演台资产卡或后期工作台",
        "supports": {"refImage": False, "refAudio": True, "local": True},
        "state": {**comfy_state_base, "configured": bool(comfy_url) and len(wf_aud) > 0, "workflows": len(wf_aud), "runnable": run_aud},
        "lastTest": None,
    }

    # ---------- 用途映射 ----------
    active_image = db.get_setting("active_image", {}) or {}
    active_video = db.get_setting("active_video", {}) or {}
    uses = {
        "write": _purpose_view(purposes.get("agent"), providers),
        "storyboard": _purpose_view(purposes.get("storyboard"), providers),
        "purposes": {str(k): _purpose_view(v, providers) for k, v in purposes.items()},
        "image": {"service_id": str(active_image.get("provider_id") or ""), "model": str(active_image.get("model") or ""),
                  "label": (str(active_image.get("model") or "") or ("本机 Qwen-Image（ComfyUI）" if comfy_online else "未选"))},
        "video": {"service_id": str(active_video.get("provider_id") or ""), "model": str(active_video.get("model") or ""),
                  "label": (str(active_video.get("model") or "") or ("本机视频工作流（ComfyUI）" if comfy_online else "未选"))},
        "audio": {"label": ("本机音频工作流（ComfyUI）" if comfy_online else "未选")},
    }

    counts = {"total": len(services),
              "configured": len([s for s in services.values() if (s.get("state") or {}).get("configured")]),
              "up": len([s for s in services.values() if (s.get("state") or {}).get("up")])}
    out = {
        "ok": True, "at": int(time.time() * 1000), "probe": bool(include_probe),
        "guides": GUIDES, "uses": uses, "services": services, "counts": counts,
        "qwen4Status": q4, "custom": [], "use_labels": USE_LABEL,
        "host": host_label,
    }
    return out


def qwen4_text(q4, default=""):
    return str((q4 or {}).get("textModel") or default)
