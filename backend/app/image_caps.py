"""图片模型能力表：按服务商 / 模型名识别参数界面（caps）与 API 参数映射。

- /api/images/models 为每个模型返回 caps，前端图片工坊据此渲染文生图 / 图生图不同的设置项；
- _api_image 用同一份 caps 把前端提交的参数换算成对应 API 的 size / 扩展参数。
"""

import re

LOCAL_ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"]
GEN_ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"]

QWEN_IMAGE_SIZES = {
    "1:1": (1328, 1328),
    "4:3": (1472, 1140),
    "3:4": (1140, 1472),
    "16:9": (1664, 928),
    "9:16": (928, 1664),
}


def _align(v):
    return max(256, int(round(float(v) / 16.0)) * 16)


def _ratio(aspect):
    try:
        a, b = [float(x) for x in str(aspect or "1:1").replace("×", ":").replace("x", ":").split(":")[:2]]
        if a > 0 and b > 0:
            return a, b
    except Exception:
        pass
    return 1.0, 1.0


def _long_side(level):
    lv = str(level or "").upper()
    if lv.startswith("4"):
        return 4096
    if lv.startswith("2"):
        return 2048
    if lv.startswith("1"):
        return 1024
    m = re.search(r"\d+", lv)
    return int(m.group(0)) if m else 1024


def dims_from_level(aspect, level):
    a, b = _ratio(aspect)
    long_side = _long_side(level)
    if a >= b:
        w, h = long_side, long_side * b / a
    else:
        w, h = long_side * a / b, long_side
    return _align(w), _align(h)


def local_caps(group="qwen", comfy_cfg=None):
    cfg = comfy_cfg or {}
    try:
        d_steps = int(cfg.get("steps") or 20)
    except Exception:
        d_steps = 20
    try:
        d_cfg = float(cfg.get("cfg") or 3.0)
    except Exception:
        d_cfg = 3.0
    is_ckpt = group == "checkpoint"
    return {
        "family": "local-ckpt" if is_ckpt else "local-qwen",
        "familyLabel": "本机 · Checkpoint" if is_ckpt else "本机 · Qwen-Image 2512",
        "local": True,
        "refsMax": 1,
        "refsNote": "本机图生图仅使用 图1 作为底图按重绘幅度重绘",
        "negative": True,
        "steps": True,
        "cfg": True,
        "denoise": True,
        "sizeKind": "aspect-mp",
        "aspects": LOCAL_ASPECTS,
        "levels": [
            {"v": 1, "label": "1 MP"},
            {"v": 2, "label": "2 MP"},
            {"v": 4, "label": "4 MP"},
            {"v": 8, "label": "8 MP"},
        ],
        "defaults": {"aspect": "1:1", "mp": 2, "steps": d_steps, "cfg": d_cfg, "denoise": 0.65},
        "stepsMin": 4,
        "stepsMax": 60,
        "cfgMin": 1,
        "cfgMax": 20,
        "items": [],
        "notes": [],
    }


def _seedream_caps():
    return {
        "family": "seedream",
        "familyLabel": "即梦 Seedream（火山方舟）",
        "refsMax": 6,
        "refsNote": "参考图通过 image 参数提交，支持单图 / 多图参考与图像编辑",
        "negative": False,
        "steps": False,
        "cfg": False,
        "denoise": False,
        "sizeKind": "aspect-level",
        "aspects": GEN_ASPECTS,
        "levels": [{"v": "2K", "label": "2K"}, {"v": "4K", "label": "4K"}],
        "defaults": {"aspect": "1:1", "level": "2K", "watermark": "off"},
        "items": [
            {"key": "watermark", "label": "水印", "options": [{"v": "off", "label": "关闭"}, {"v": "on", "label": "开启"}], "default": "off"},
        ],
        "notes": ["该模型不支持负面提示词 / 步数 / CFG，相关设置已隐藏"],
    }


def _qwen_image_caps():
    return {
        "family": "qwen-image",
        "familyLabel": "通义千问图像 Qwen-Image（阿里云百炼）",
        "refsMax": 3,
        "refsNote": "参考图作为编辑输入提交，最多 3 张",
        "negative": True,
        "steps": False,
        "cfg": False,
        "denoise": False,
        "sizeKind": "enum-aspect",
        "aspects": [
            {"v": "1:1", "label": "1:1 · 1328×1328"},
            {"v": "4:3", "label": "4:3 · 1472×1140"},
            {"v": "3:4", "label": "3:4 · 1140×1472"},
            {"v": "16:9", "label": "16:9 · 1664×928"},
            {"v": "9:16", "label": "9:16 · 928×1664"},
        ],
        "levels": [],
        "defaults": {"aspect": "1:1", "watermark": "off", "prompt_extend": "off"},
        "items": [
            {"key": "watermark", "label": "水印", "options": [{"v": "off", "label": "关闭"}, {"v": "on", "label": "开启"}], "default": "off"},
            {"key": "prompt_extend", "label": "提示词智能扩写", "options": [{"v": "off", "label": "关闭"}, {"v": "on", "label": "开启"}], "default": "off"},
        ],
        "notes": ["该模型不支持步数 / CFG，相关设置已隐藏"],
    }


def _gpt_image_caps():
    return {
        "family": "gpt-image",
        "familyLabel": "OpenAI GPT-Image",
        "refsMax": 6,
        "refsNote": "图生图 / 编辑走 /images/edits，可传多张参考图",
        "negative": False,
        "steps": False,
        "cfg": False,
        "denoise": False,
        "sizeKind": "preset",
        "aspects": [],
        "levels": [],
        "sizes": [
            {"v": "auto", "label": "自动"},
            {"v": "1024x1024", "label": "1:1 · 1024×1024"},
            {"v": "1536x1024", "label": "3:2 · 1536×1024"},
            {"v": "1024x1536", "label": "2:3 · 1024×1536"},
        ],
        "defaults": {"size": "1024x1024", "quality": "auto", "background": "auto", "output_format": "png"},
        "items": [
            {"key": "quality", "label": "质量", "options": [{"v": "auto", "label": "自动"}, {"v": "low", "label": "低"}, {"v": "medium", "label": "中"}, {"v": "high", "label": "高"}], "default": "auto"},
            {"key": "background", "label": "背景", "options": [{"v": "auto", "label": "自动"}, {"v": "opaque", "label": "不透明"}, {"v": "transparent", "label": "透明"}], "default": "auto"},
            {"key": "output_format", "label": "格式", "options": [{"v": "png", "label": "PNG"}, {"v": "jpeg", "label": "JPEG"}, {"v": "webp", "label": "WebP"}], "default": "png"},
        ],
        "notes": ["该模型不支持负面提示词 / 步数 / CFG，相关设置已隐藏"],
    }


def _openai_compat_caps(is_gemini=False):
    return {
        "family": "openai-compat",
        "familyLabel": "Gemini 图像（OpenAI 兼容）" if is_gemini else "OpenAI 兼容图片接口",
        "refsMax": 6,
        "refsNote": "参考图先走 /images/edits，不支持编辑端点时回退 /images/generations（image 参数）",
        "negative": True,
        "steps": False,
        "cfg": False,
        "denoise": False,
        "sizeKind": "aspect-level",
        "aspects": GEN_ASPECTS,
        "levels": [{"v": "1K", "label": "1K（1024）"}, {"v": "2K", "label": "2K（2048）"}],
        "defaults": {"aspect": "1:1", "level": "1K"},
        "items": [],
        "notes": ["该模型不支持步数 / CFG，相关设置已隐藏"],
    }


def detect_family(provider, model):
    base = str((provider or {}).get("base_url") or "").lower()
    m = str(model or "").lower()
    if "autodl.art" in base or "siliconflow" in base:
        # 聚合网关（AutoDL 大模型广场 / 硅基流动）参数不固定，统一走通用 OpenAI 兼容尺寸
        return "openai-compat"
    if "seedream" in m:
        return "seedream"
    if "qwen-image" in m or "dashscope.aliyuncs.com" in base:
        return "qwen-image"
    if "gpt-image" in m:
        return "gpt-image"
    return "openai-compat"


def caps_for(provider, model):
    fam = detect_family(provider, model)
    if fam == "seedream":
        return _seedream_caps()
    if fam == "qwen-image":
        return _qwen_image_caps()
    if fam == "gpt-image":
        return _gpt_image_caps()
    m = str(model or "").lower()
    base = str((provider or {}).get("base_url") or "").lower()
    is_gemini = ("gemini" in m) or ("nano-banana" in m) or ("generativelanguage.googleapis.com" in base)
    return _openai_compat_caps(is_gemini)


def api_size(provider, model, opts):
    """按模型把前端提交的比例 / 档位 / 预设尺寸换算成该 API 需要的 size 字符串。"""
    opts = opts or {}
    caps = caps_for(provider, model)
    kind = caps["sizeKind"]
    if kind == "preset":
        v = str(opts.get("size") or "").strip().lower().replace("*", "x").replace("×", "x")
        allowed = [s["v"] for s in caps["sizes"]]
        if v in allowed:
            return v
        # 兼容旧调用（首页 / 画布直接传 WxH）：按比例匹配最接近的预设
        try:
            w, h = [float(x) for x in v.split("x")[:2]]
            r = w / h if h else 1.0
            cands = [s for s in caps["sizes"] if "x" in s["v"]]

            def _diff(s):
                a, b = [float(x) for x in s["v"].split("x")[:2]]
                return abs((a / b if b else 1.0) - r)

            if cands:
                return min(cands, key=_diff)["v"]
        except Exception:
            pass
        return caps["defaults"].get("size") or allowed[0]
    aspect = str(opts.get("aspect") or caps["defaults"].get("aspect") or "1:1")
    if kind == "enum-aspect":
        valid = [a["v"] for a in caps["aspects"]]
        if aspect not in valid:
            ra, rb = _ratio(aspect)
            r = ra / rb
            best = None
            for a in caps["aspects"]:
                qa, qb = _ratio(a["v"])
                diff = abs(qa / qb - r)
                if best is None or diff < best[0]:
                    best = (diff, a["v"])
            aspect = best[1] if best else "1:1"
        w, h = QWEN_IMAGE_SIZES.get(aspect, (1328, 1328))
        return f"{w}*{h}"
    levels = caps.get("levels") or []
    level = opts.get("level") or caps["defaults"].get("level") or (levels[0]["v"] if levels else "1K")
    w, h = dims_from_level(aspect, level)
    if caps["family"] == "seedream":
        # 火山方舟要求宽高均在 [1280, 4096]
        if min(w, h) < 1280:
            k = 1280.0 / min(w, h)
            w, h = _align(w * k), _align(h * k)
        w, h = max(1280, min(4096, w)), max(1280, min(4096, h))
    return f"{w}x{h}"
