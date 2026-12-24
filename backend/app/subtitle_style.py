"""字幕样式 + 中文字体烧录（软字幕 / 硬字幕共用一套样式）。

- 样式字段（参考 CineCore 的字幕样式模型，适配本地可用字体）：preset / font / size / sizePct / position /
  posX / posY / box / boxOpacity / color / outlineColor / stroke / shadow / bold；存 settings post_<pid>.subtitleStyle。
- 字体：只从本机已存在的中文字体文件登记（黑体 SimHei、楷体 KaiTi、阿里巴巴普惠体 Heavy、杨任东竹石体 Semibold），
  首次使用时复制到 <DATA_DIR>/fonts，再通过 ffmpeg subtitles 滤镜的 fontsdir 交给 libass，无需系统级 fc-cache；
  如已复制到 /usr/share/fonts/truetype/miseva 也可被系统识别（重存镜像后固化）。
- 输出：SRT / VTT / ASS（ASS 带完整样式，用于软字幕样式文件与硬字幕烧录）。
"""
import os
import re
import shutil
import unicodedata

from . import config as cfg

# id -> 元数据与候选来源（按顺序查找；不提交字体文件到仓库）
FONTS = [
    {"id": "simhei", "label": "黑体 SimHei（推荐·对白字幕）", "family": "SimHei", "license": "随镜像内置（中易黑体）", "lang": "zh",
     "sources": ["/opt/aistudio/deploy/h3plugins/ComfyUI_StringOps/fonts/simhei.ttf", "/usr/share/fonts/truetype/miseva/simhei.ttf"]},
    {"id": "simkai", "label": "楷体 KaiTi（古风 / 文艺）", "family": "KaiTi", "license": "随镜像内置（中易楷体）", "lang": "zh",
     "sources": ["/opt/aistudio/deploy/h3plugins/ComfyUI_StringOps/fonts/simkai.ttf", "/usr/share/fonts/truetype/miseva/simkai.ttf"]},
    {"id": "alipuhui", "label": "阿里巴巴普惠体 Heavy（综艺 / 大字幕）", "family": "Alibaba PuHuiTi Heavy", "license": "阿里巴巴普惠体 免费商用", "lang": "zh",
     "sources": ["/opt/ComfyUI/custom_nodes/ComfyUI_LayerStyle/font/Alibaba-PuHuiTi-Heavy.ttf", "/usr/share/fonts/truetype/miseva/alipuhui.ttf"]},
    {"id": "yrdzst", "label": "杨任东竹石体 Semibold（标题 / 强调）", "family": "YRDZST", "license": "杨任东竹石体 免费商用", "lang": "zh",
     "sources": ["/opt/ComfyUI/custom_nodes/ComfyUI-Whisper/fonts/YRDZST Semibold.ttf", "/usr/share/fonts/truetype/miseva/yrdzst.ttf"]},
]
FONT_MAP = {f["id"]: f for f in FONTS}
FONT_IDS = tuple(f["id"] for f in FONTS) + ("system",)
FONT_TARGET = {f["id"]: f["id"] + ".ttf" for f in FONTS}

SIZE_PCT = {"small": 4.0, "medium": 5.2, "large": 6.5}
POSITIONS = ("bottom", "middle", "top")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")

# 预设：一个预设 = 字体 + 字号 + 颜色 + 描边 + 底框 + 位置；选中后仍可单项微调（存展开后的样式）
PRESETS = [
    {"id": "classic", "label": "经典白字黑边", "style": {"font": "simhei", "size": "medium", "color": "#FFFFFF", "outlineColor": "#000000", "stroke": 2, "shadow": 0, "bold": False, "box": False}},
    {"id": "cinema", "label": "电影感", "style": {"font": "simhei", "size": "medium", "color": "#F2F2F2", "outlineColor": "#000000", "stroke": 1, "shadow": 2, "bold": False, "box": False}},
    {"id": "drama", "label": "国产剧黄字", "style": {"font": "simhei", "size": "medium", "color": "#FFD84D", "outlineColor": "#000000", "stroke": 2, "shadow": 0, "bold": True, "box": False}},
    {"id": "variety", "label": "综艺描边", "style": {"font": "alipuhui", "size": "large", "color": "#FFFFFF", "outlineColor": "#E8365D", "stroke": 3, "shadow": 0, "bold": True, "box": False}},
    {"id": "box", "label": "半透明底框", "style": {"font": "simhei", "size": "medium", "color": "#FFFFFF", "outlineColor": "#000000", "stroke": 0, "shadow": 0, "bold": False, "box": True, "boxOpacity": 60}},
    {"id": "vertical", "label": "竖屏短视频", "style": {"font": "alipuhui", "size": "large", "color": "#FFFFFF", "outlineColor": "#000000", "stroke": 3, "shadow": 0, "bold": True, "box": False, "posX": 50, "posY": 78}},
    {"id": "guofeng", "label": "古风楷体", "style": {"font": "simkai", "size": "medium", "color": "#FFF4D6", "outlineColor": "#3A2412", "stroke": 2, "shadow": 0, "bold": False, "box": False}},
    {"id": "title", "label": "标题竹石体", "style": {"font": "yrdzst", "size": "large", "color": "#F5F5F5", "outlineColor": "#000000", "stroke": 1, "shadow": 2, "bold": False, "box": False}},
]
PRESET_MAP = {p["id"]: p for p in PRESETS}

DEFAULT_STYLE = {
    "preset": "classic", "font": "simhei", "size": "medium", "sizePct": 5.2,
    "position": "bottom", "posX": None, "posY": None,
    "box": False, "boxOpacity": 60, "color": "#FFFFFF", "outlineColor": "#000000",
    "stroke": 2, "shadow": 0, "bold": False,
}


# ---------------- 字体登记 ----------------
def fonts_dir():
    d = os.path.join(cfg.DATA_DIR, "fonts")
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:
        pass
    return d


def fonts_ready():
    out = {}
    d = fonts_dir()
    for f in FONTS:
        tgt = os.path.join(d, FONT_TARGET[f["id"]])
        out[f["id"]] = os.path.isfile(tgt) and os.path.getsize(tgt) > 100000
    return out


def ensure_fonts():
    """把本机已有中文字体复制到 DATA_DIR/fonts（libass fontsdir 用）；返回 {id: 就绪}。"""
    d = fonts_dir()
    ready = {}
    for f in FONTS:
        tgt = os.path.join(d, FONT_TARGET[f["id"]])
        if not (os.path.isfile(tgt) and os.path.getsize(tgt) > 100000):
            for src in f["sources"]:
                try:
                    if os.path.isfile(src) and os.path.getsize(src) > 100000:
                        tmp = tgt + ".part"
                        shutil.copyfile(src, tmp)
                        os.replace(tmp, tgt)
                        break
                except Exception:
                    try:
                        if os.path.isfile(tgt + ".part"):
                            os.remove(tgt + ".part")
                    except Exception:
                        pass
        ready[f["id"]] = os.path.isfile(tgt) and os.path.getsize(tgt) > 100000
    return ready


def fonts_list():
    ready = fonts_ready()
    out = [{"id": "system", "label": "系统默认（黑体优先）", "family": "", "license": "", "lang": "zh", "available": True}]
    for f in FONTS:
        out.append({"id": f["id"], "label": f["label"], "family": f["family"], "license": f["license"], "lang": f["lang"], "available": bool(ready.get(f["id"]))})
    return out


# ---------------- 样式校验 ----------------
def _num(v, lo, hi, label, integer=False):
    try:
        n = float(v)
    except Exception:
        raise ValueError("字幕%s必须是数字" % label)
    if not (lo <= n <= hi):
        raise ValueError("字幕%s必须在 %s～%s 之间" % (label, lo, hi))
    return int(round(n)) if integer else round(n, 1)


def clean_style(raw):
    """校验并展开字幕样式；不合法抛 ValueError（路由层转 400）。"""
    raw = raw if isinstance(raw, dict) else {}
    preset = raw.get("preset")
    if preset in (None, ""):
        preset = "classic"
    if str(preset) not in PRESET_MAP:
        raise ValueError("字幕样式预设不存在：%s" % preset)
    base = dict(DEFAULT_STYLE)
    pstyle = PRESET_MAP[str(preset)]["style"]
    base.update(pstyle)
    base["preset"] = str(preset)
    base["sizePct"] = SIZE_PCT.get(base.get("size") or "medium", 5.2)
    for k in ("font", "size", "position", "box", "color", "outlineColor", "stroke", "shadow", "bold", "boxOpacity", "sizePct", "posX", "posY"):
        if k in raw:
            base[k] = raw[k]
    # 显式传 size（未传 sizePct）时按 size 换算百分比
    if "size" in raw and "sizePct" not in raw and raw.get("size") in SIZE_PCT:
        base["sizePct"] = SIZE_PCT[raw["size"]]
    if "posX" in raw and "posY" in raw and raw.get("posX") is None and raw.get("posY") is None:
        base["posX"] = base["posY"] = None
    if base.get("size") not in SIZE_PCT:
        raise ValueError("字幕字号只支持 small / medium / large")
    base["sizePct"] = _num(base.get("sizePct"), 2, 15, "字号")
    if base.get("position") not in POSITIONS:
        raise ValueError("字幕位置只支持 bottom / middle / top")
    if not isinstance(base.get("box"), bool):
        raise ValueError("字幕底框必须为布尔值")
    if not isinstance(base.get("bold"), bool):
        raise ValueError("字幕粗体必须为布尔值")
    for k, lb in (("color", "颜色"), ("outlineColor", "描边色")):
        v = str(base.get(k) or "")
        if not _HEX.match(v):
            raise ValueError("字幕%s必须是 #RRGGBB" % lb)
        base[k] = v.upper()
    base["boxOpacity"] = _num(base.get("boxOpacity"), 0, 100, "底框不透明度", integer=True)
    base["stroke"] = _num(base.get("stroke"), 0, 3, "描边", integer=True)
    base["shadow"] = _num(base.get("shadow"), 0, 4, "阴影", integer=True)
    font = str(base.get("font") or "simhei")
    if font not in FONT_IDS:
        raise ValueError("字幕字体不在可选清单里：%s" % font)
    base["font"] = font
    if (base.get("posX") is None) != (base.get("posY") is None):
        raise ValueError("字幕位置要同时给横向和纵向")
    if base.get("posX") is not None:
        base["posX"] = _num(base.get("posX"), 0, 100, "横向位置")
        base["posY"] = _num(base.get("posY"), 0, 100, "纵向位置")
    return {
        "preset": base["preset"], "font": base["font"], "size": base["size"], "sizePct": base["sizePct"],
        "position": base["position"], "posX": base.get("posX"), "posY": base.get("posY"),
        "box": base["box"], "boxOpacity": base["boxOpacity"], "color": base["color"], "outlineColor": base["outlineColor"],
        "stroke": base["stroke"], "shadow": base["shadow"], "bold": base["bold"],
    }


def presets_view():
    out = []
    for p in PRESETS:
        try:
            st = clean_style({"preset": p["id"], **p["style"]})
        except Exception:
            st = None
        out.append({"id": p["id"], "label": p["label"], "style": st})
    return out


# ---------------- 时间与文本 ----------------
def _ms(t):
    return max(0, int(round(float(t) * 1000)))


def fmt_srt(t):
    m = _ms(t)
    h, m2, s, x = m // 3600000, (m % 3600000) // 60000, (m % 60000) // 1000, m % 1000
    return "%02d:%02d:%02d,%03d" % (h, m2, s, x)


def fmt_vtt(t):
    return fmt_srt(t).replace(",", ".")


def fmt_ass(t):
    c = _ms(t) // 10
    h, m, s = c // 360000, (c % 360000) // 6000, (c % 6000) // 100
    return "%d:%02d:%02d.%02d" % (h, m, s, c % 100)


def _char_w(ch):
    return 1.0 if unicodedata.east_asian_width(ch) in ("W", "F") else 0.55


def wrap_text(text, max_units, max_lines=2):
    """按显示宽度折行（中文 1、西文 0.55），最多 max_lines 行；超出行合并到末行，绝不丢字。"""
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not raw:
        return []
    lines = []
    for seg in raw.split("\n"):
        seg = seg.strip()
        if not seg:
            continue
        cur, w = "", 0.0
        for ch in seg:
            cw = _char_w(ch)
            if cur and w + cw > max_units:
                lines.append(cur)
                cur, w = ch, cw
            else:
                cur += ch
                w += cw
        if cur:
            lines.append(cur)
    if len(lines) > max_lines:
        head = lines[:max_lines - 1]
        tail = "".join(lines[max_lines - 1:])
        lines = head + [tail]
    return lines


def to_srt(cues):
    out = []
    for i, c in enumerate(cues or []):
        txt = str(c.get("text") or "").strip()
        if not txt:
            continue
        out += [str(i + 1), "%s --> %s" % (fmt_srt(c["start"]), fmt_srt(c["end"])), txt, ""]
    return "\n".join(out)


def to_vtt(cues):
    out = ["WEBVTT", ""]
    for i, c in enumerate(cues or []):
        txt = str(c.get("text") or "").strip()
        if not txt:
            continue
        out += [str(i + 1), "%s --> %s" % (fmt_vtt(c["start"]), fmt_vtt(c["end"])), txt, ""]
    return "\n".join(out)


# ---------------- ASS 生成（样式 + 烧录） ----------------
def _ass_color(hex_color):
    h = str(hex_color or "#FFFFFF").lstrip("#")
    return "&H00%s%s%s" % (h[4:6], h[2:4], h[0:2])


def _ass_color_alpha(hex_color, opacity):
    """盒底颜色：opacity 0–100（100=不透明），ASS alpha 00=不透明、FF=全透明。"""
    h = str(hex_color or "#000000").lstrip("#")
    a = max(0, min(255, int(round((100 - max(0, min(100, float(opacity or 0)))) * 2.55))))
    return "&H%02X%s%s%s" % (a, h[4:6], h[2:4], h[0:2])


def _font_family(style):
    fid = str((style or {}).get("font") or "simhei")
    if fid == "system":
        return "SimHei" if os.path.isfile(os.path.join(fonts_dir(), FONT_TARGET["simhei"])) else "DejaVu Sans"
    f = FONT_MAP.get(fid)
    return (f or FONT_MAP["simhei"])["family"]


def _ass_text(txt, max_units, max_lines, positioning):
    clean = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(txt or ""))
    clean = clean.replace("{", "（").replace("}", "）").replace("\\", "＼")
    lines = wrap_text(clean, max_units, max_lines)
    if not lines:
        return ""
    body = "\\N".join(lines)
    return positioning + body if positioning else body


def to_ass(cues, style, width=1280, height=720, title="觅映字幕"):
    """按样式输出完整 ASS（含 [V4+ Styles]）。width/height 用成片分辨率以保证字号/定位比例正确。"""
    st = clean_style(style)
    width = int(width or 1280)
    height = int(height or 720)
    size = max(12, int(round(height * (float(st["sizePct"]) / 100.0))))
    box = bool(st["box"])
    pos = st["position"]
    family = _font_family(st)
    primary = _ass_color(st["color"])
    outline = _ass_color_alpha(st["outlineColor"], st["boxOpacity"]) if box else _ass_color(st["outlineColor"])
    back = "&H80000000" if (not box and st["shadow"] > 0) else "&H00000000"
    if st.get("posX") is not None and st.get("posY") is not None:
        align = 5
        ml = mr = mv = 0
        positioning = "{\\an5\\pos(%d,%d)}" % (int(round(width * st["posX"] / 100.0)), int(round(height * st["posY"] / 100.0)))
    else:
        positioning = ""
        align = {"bottom": 2, "middle": 5, "top": 8}.get(pos, 2)
        ml = mr = max(20, int(round(width * 0.03)))
        if pos == "bottom":
            mv = int(round(height * (0.17 if height > width * 1.05 else 0.055)))
        elif pos == "top":
            mv = int(round(height * 0.05))
        else:
            mv = 0
    border_style = 3 if box else 1
    outline_w = max(2, int(round(size * 0.25))) if box else int(st["stroke"])
    max_units = max(8, min(22, int(width / max(1.0, size * 1.85))))
    header = [
        "[Script Info]",
        "Title: " + str(title or "觅映字幕")[:80],
        "ScriptType: v4.00+",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "PlayResX: %d" % width,
        "PlayResY: %d" % height,
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        "Style: Default,%s,%d,%s,%s,%s,%s,%d,0,0,0,100,100,0,0,%d,%d,%d,%d,%d,%d,%d,1" % (
            family, size, primary, primary, outline, back, -1 if st["bold"] else 0,
            border_style, outline_w, int(st["shadow"]), align, ml, mr, mv),
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    events = []
    for c in sorted(cues or [], key=lambda x: float(x.get("start") or 0)):
        st_t, en_t = float(c.get("start") or 0), float(c.get("end") or 0)
        if en_t <= st_t:
            continue
        txt = _ass_text(c.get("text"), max_units, 2, positioning)
        if not txt:
            continue
        events.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s" % (fmt_ass(st_t), fmt_ass(en_t), txt))
    return "\n".join(header + events) + "\n"
