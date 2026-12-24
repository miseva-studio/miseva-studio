"""统一写作规格（单一来源）：提示词长度上限、H3 字段、长镜拆镜规则。

所有写稿/修正/检查口都引用这里的常量与函数，避免各路由各写一份导致
截断不一致、拆镜阈值不一致、字段检查与生成口径不一致。
"""
import hashlib
import re

SPEC_VERSION = "1.0.0"

# 提示词落库/返回的最大字符数（旧值 4000 会截断带参考图的多镜 H3 提示词）
MAX_PROMPT_CHARS = 12000

# 长镜头强制内部拆镜阈值（秒）
MULTISHOT_THRESHOLD_SEC = 8.0
# 8s <= 时长 < 12s → 2~3 个内部镜头；>= 12s → 3~4 个
MULTISHOT_SHOTS_MID = (2, 3)
MULTISHOT_SHOTS_LONG = (3, 4)
MULTISHOT_EACH_MIN_SEC = 2.5
MULTISHOT_EACH_MAX_SEC = 4.5

H3_SIX_FIELDS = (
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
)
H3_THREE_FIELDS = (
    "integrated_multimodal_description",
    "overall_soundscape",
    "non_diegetic_music",
)

_RULES_FINGERPRINT = "|".join([
    SPEC_VERSION,
    str(MAX_PROMPT_CHARS),
    str(MULTISHOT_THRESHOLD_SEC),
    str(MULTISHOT_SHOTS_MID),
    str(MULTISHOT_SHOTS_LONG),
    ",".join(H3_SIX_FIELDS),
    ",".join(H3_THREE_FIELDS),
])
SPEC_BUILD = "writing-spec-" + hashlib.sha1(_RULES_FINGERPRINT.encode("utf-8")).hexdigest()[:12]


def parse_duration_sec(v):
    """镜头时长解析（'10s'/'10 秒'/'00:10' → 10.0）；无法解析返回 0。"""
    if isinstance(v, (int, float)):
        return float(v)
    t = str(v or "").strip().lower()
    if not t:
        return 0.0
    m = re.search(r"(\d+(?:\.\d+)?)", t)
    return float(m.group(1)) if m else 0.0


def multishot_rule(dur):
    """H3 长镜头强制内部拆镜规则：≥8s 拆 2~4 个 [Shot]，带递增时间码。"""
    try:
        d = float(dur or 0)
    except Exception:
        d = 0.0
    if d < MULTISHOT_THRESHOLD_SEC:
        return ""
    if d >= 12:
        lo, hi = MULTISHOT_SHOTS_LONG
    else:
        lo, hi = MULTISHOT_SHOTS_MID
    return (
        f"【长镜头内部拆镜 · 强制】本镜总时长 {d:g} 秒（≥{MULTISHOT_THRESHOLD_SEC:g} 秒），必须在同一提示词内拆成 {lo}~{hi} 个 [Shot]：\n"
        "1) detailed_description（或 integrated_multimodal_description）从 [Shot 1] 开始；从第 2 镜起，每镜必须以 [Shot N] At MM:SS.mmm 开头（例如 [Shot 2] At 00:03.500），时间码严格递增且小于总时长；\n"
        f"2) 每个内部镜头约 {MULTISHOT_EACH_MIN_SEC:g}~{MULTISHOT_EACH_MAX_SEC:g} 秒，{lo}~{hi} 镜时长之和等于 {d:g} 秒；\n"
        "3) 拆镜必须有明确的景别/机位/职责变化（如建立空间 → 推进人物 → 细节或情绪特写），相邻镜头保持轴线、人物站位与左右方向、服装道具、光线和动作连续；\n"
        "4) 不得新增人物、道具或对白，不得改变剧情；对白仍保持原语言与规定格式；\n"
        "5) 即使原镜头只有一个动作，也要用景别推进或反应镜头完成切分，不能只写 [Shot 1] 一条。"
    )


def clip_prompt(text, limit=None):
    """按统一长度上限裁剪提示词。"""
    lim = MAX_PROMPT_CHARS if limit is None else int(limit)
    return (text or "")[:lim]


def spec_info():
    """供接口/UI 展示的规格版本信息。"""
    return {
        "version": SPEC_VERSION,
        "build": SPEC_BUILD,
        "max_prompt_chars": MAX_PROMPT_CHARS,
        "multishot_threshold_sec": MULTISHOT_THRESHOLD_SEC,
        "multishot_shots_mid": list(MULTISHOT_SHOTS_MID),
        "multishot_shots_long": list(MULTISHOT_SHOTS_LONG),
        "h3_six_fields": list(H3_SIX_FIELDS),
        "h3_three_fields": list(H3_THREE_FIELDS),
    }
