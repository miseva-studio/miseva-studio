"""内置写作规则 / 预设 / 检查规则目录与读取。"""
import copy
import json

from . import db

BUILTIN_WRITING_RULES = [
    {"cat": "规则适用范围", "items": [
        {"id": "conflict", "title": "规则冲突时按什么处理", "opts": ["按用户提示词优先", "按内置规则优先", "两者合并", "提醒并确认"], "default": "按用户提示词优先",
         "text": "当用户提示词与内置规则冲突时，优先执行用户提示词，同时保留安全与质量底线。"},
    ]},
    {"cat": "作品类型与赛道", "items": [
        {"id": "genre_cn", "title": "① 国内剧（剧本与提示词）", "opts": ["标准篇幅", "较长篇幅", "短剧快节奏"], "default": "标准篇幅",
         "text": "面向国内短剧市场：强冲突、快节奏、每集结尾留钩子，对白口语化，符合平台审核要求。"},
        {"id": "genre_overseas", "title": "② 海外剧（剧本与提示词·北美英语示例）", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "面向海外短剧市场：英文对白示例，节奏紧凑，人物动机清晰，避免文化歧义。"},
        {"id": "genre_narration", "title": "③ 解说叙事类（剧本与提示词·含子口径）", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "解说叙事类：旁白推动剧情，保留关键对白，画面信息密度高。"},
        {"id": "genre_other", "title": "④ 其他（广告 / 宣传 / MV 等非剧集）", "opts": ["标准", "短版"], "default": "标准",
         "text": "非剧集类内容：以传播目标为导向，结构化输出分镜与画面提示词。"},
    ]},
    {"cat": "剧本与对白", "items": [
        {"id": "dialogue_natural", "title": "对白自然化 · 去 AI 味", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "对白要像真人说话：短句、有停顿、有潜台词，避免书面语和解释性台词。"},
        {"id": "idea_story", "title": "构思故事方向", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "给出 3-5 个故事方向，说明核心卖点、主角目标、主要冲突和反转。"},
        {"id": "full_outline", "title": "写全剧大纲", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "按集输出大纲：每集一句话核心事件 + 结尾钩子。"},
        {"id": "episode_plan", "title": "规划每集剧情", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "明确每集目标、阻碍、转折与结尾悬念。"},
        {"id": "write_episode", "title": "按要求写一集", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "按给定大纲写完整一集剧本，含场景、动作、对白与情绪提示。"},
        {"id": "find_issue", "title": "找问题并改稿", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "指出节奏、逻辑、人设、对白问题，并给出修改后的文本。"},
        {"id": "idea_to_ep", "title": "把想法写成一集", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "把简短想法扩写为一集可拍摄剧本。"},
        {"id": "risk_check", "title": "检查内容风险", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "检查暴力、血腥、色情、政治敏感等内容风险，并给出合规替代写法。"},
        {"id": "two_eps", "title": "连续写两集", "opts": ["标准篇幅", "较长篇幅", "漫剧篇幅"], "default": "标准篇幅",
         "text": "保持两集之间的剧情连贯、人物动机连续与结尾衔接。"},
        {"id": "vfx_script", "title": "视觉特效 · 写剧本与拆段", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "在剧本中明确视觉特效点，并拆出可执行的镜头段落。"},
    ]},
    {"cat": "视频提示词写法", "items": [
        {"id": "h3_t2v", "title": "H3 文生、首帧与首尾帧写法", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "视频提示词包含主体动作、场景环境、镜头运动、光线氛围、时间节奏，避免抽象词。"},
        {"id": "h3_ref", "title": "H3 多参考写法", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "用 <Subject N>=<Picture N> 绑定参考图，每个镜头复述在场人物位置与朝向。"},
        {"id": "vfx_continuity", "title": "视觉特效 · 时间、空间与衔接", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "保持时间连续、空间位置一致，镜头衔接不跳轴。"},
        {"id": "shot_continuity", "title": "镜头、人物与连续性", "opts": ["标准篇幅", "较长篇幅"], "default": "标准篇幅",
         "text": "保持人物服装、发型、道具、场景和光线在同一场戏内一致。"},
    ]},
    {"cat": "提示词优化", "items": [
        {"id": "optimize", "title": "智能优化与定向修正 · 保留原稿的规则", "opts": ["标准", "较强"], "default": "标准",
         "text": "在不改变原意和关键设定的前提下优化提示词，补充画面细节与镜头语言。"},
    ]},
    {"cat": "图片与素材", "items": [
        {"id": "ref_extract", "title": "视觉特效 · 提取和生成参考图", "opts": ["标准", "精细"], "default": "标准",
         "text": "从剧本中提取需要参考图的角色、场景、道具和特效元素。"},
        {"id": "char_desc", "title": "人物描述优化", "opts": ["标准", "详细"], "default": "标准",
         "text": "描述外貌、年龄、服装、发型、神态与气质，避免空泛形容。"},
        {"id": "scene_desc", "title": "场景描述优化", "opts": ["标准", "详细"], "default": "标准",
         "text": "描述地点、时间、天气、光线、陈设与氛围。"},
        {"id": "prop_desc", "title": "道具描述优化", "opts": ["标准", "详细"], "default": "标准",
         "text": "描述道具材质、形状、颜色、磨损程度与使用方式。"},
        {"id": "asset_fill", "title": "资产描述优化 · 补全", "opts": ["标准", "详细"], "default": "标准",
         "text": "补全缺失的资产设定，使各资产描述完整一致。"},
        {"id": "asset_rebuild", "title": "资产描述优化 · 重构·稳妥写实", "opts": ["标准", "详细"], "default": "标准",
         "text": "用稳妥写实的语言重构资产描述，避免夸张与歧义。"},
        {"id": "asset_design", "title": "资产描述优化 · 重构·有设计感", "opts": ["标准", "详细"], "default": "标准",
         "text": "增加设计感与辨识度，同时保持可生成、可落地。"},
    ]},
]

_PRESET_SEED = {
    "内容模式": [
        ("强冲突爽剧", "冲突前置、打脸快", "冲突前置，每集结尾留强钩子，爽点密集，节奏明快"),
        ("悬疑反转", "信息差与反转", "铺设信息差与伏笔，每集结尾反转或抛出新疑点"),
        ("治愈日常", "温暖细腻", "生活流叙事，细节温暖，冲突温和，留有余味"),
    ],
    "美学风格": [
        ("冷峻电影感", "低饱和、硬光", "cinematic, low saturation, hard key light, film grain, moody"),
        ("霓虹都市夜", "赛博夜色", "neon-lit city night, wet streets, cyan and magenta rim light, anamorphic"),
        ("国风武侠", "水墨与实景", "Chinese wuxia aesthetic, ink-wash atmosphere, hanfu, misty mountains"),
    ],
    "资产卡模板": [
        ("角色卡标准模板", "四视图人物卡", "角色四视图：正面、侧面、背面、半身特写，中性灰背景，同一人物同一服装"),
        ("场景卡标准模板", "场景多机位", "场景母版：全景、中景、局部细节机位，同一光线氛围"),
        ("道具卡标准模板", "道具细节", "道具参考图：正面、侧面、使用状态特写，材质纹理清晰"),
    ],
    "资产图片参数": [
        ("写实人像参数", "1:1 方图", "1024x1024, photorealistic, natural skin texture, neutral gray background"),
        ("竖屏短剧参数", "9:16", "9:16 vertical, cinematic composition, shallow depth of field"),
        ("场景广角参数", "16:9", "16:9 widescreen, wide angle, atmospheric lighting, high detail"),
    ],
    "资产细节优化": [
        ("皮肤质感写实", "哑光真实皮肤", "matte realistic skin texture, visible natural pores, no plastic look"),
        ("服装纹理增强", "织物细节", "detailed fabric weave, realistic wrinkles and wear, consistent costume"),
        ("年龄与神态准确", "符合人设", "age-accurate facial features, expressive eyes, consistent character identity"),
    ],
    "镜头与连续性": [
        ("固定轴线规则", "不跳轴", "固定机位轴线，同一场戏人物朝向与位置保持一致，不过轴"),
        ("正反打对话", "过肩镜头", "over-the-shoulder shot reverse shot, consistent eyeline, 180-degree rule"),
        ("连续动作衔接", "动作接剪", "match cut on action, smooth motion continuity between shots"),
    ],
    "动作强度": [
        ("克制写实", "低动作幅度", "subtle realistic movements, natural body language"),
        ("强动作打斗", "高速武打", "dynamic martial arts fight, fast punches, strong impact, motion blur"),
        ("慢动作高光", "关键瞬间", "slow motion highlight, dramatic pose, particles in the air"),
    ],
    "武学流派": [
        ("太极柔劲", "以柔克刚", "tai chi style, circular soft movements, fluid weight shift"),
        ("少林刚猛", "硬桥硬马", "Shaolin kung fu, powerful stances, decisive strikes"),
        ("剑修飘逸", "剑意凌然", "elegant sword cultivation style, flowing robes, precise sword arcs"),
    ],
    "镜头衔接": [
        ("尾帧接首帧", "无缝衔接", "next shot starts from previous last frame, seamless spatial continuity"),
        ("同场景连续", "连贯光线", "same location continuing scene, matching light direction and color temperature"),
        ("转场黑场", "时间跳跃", "fade through black transition, time jump implied by costume and lighting change"),
    ],
    "默认写作纪律": [
        ("剧本格式统一", "场景-动作-对白", "统一格式：场景标题、时间地点、动作描述、角色对白；不写镜头术语进剧本正文"),
        ("人物称呼一致", "不换名", "角色姓名、称呼全剧一致，动作与对白归属清晰"),
        ("钩子结尾", "每集留悬念", "每集结尾保留悬念或反转钩子，禁止平淡收尾"),
    ],
    "局部色调": [
        ("冷蓝夜景", "青蓝", "cool blue night tone, cyan highlights, low saturation shadows"),
        ("暖金黄昏", "金色时刻", "warm golden hour tone, soft amber light, long shadows"),
        ("高对比黑白", "硬朗", "high contrast monochrome, stark lighting, deep blacks"),
    ],
}

_PRESET_SEED.update({
    "提示词预设": [
        ("短剧钩子开头", "前 3 秒抓人", "open with a strong hook in first 3 seconds, immediate conflict or mystery"),
        ("镜头语言强化", "构图与运镜", "clear cinematic composition, motivated camera movement, foreground-background depth"),
        ("情绪氛围强化", "光影与色彩", "emotion-driven lighting and color palette, atmospheric particles, strong mood"),
    ],
    "资产卡负面词": [
        ("人物卡负面", "避免畸形与塑料感", "deformed hands, extra fingers, plastic skin, blurry face, inconsistent identity, watermark, text"),
        ("场景卡负面", "避免杂乱与变形", "distorted architecture, warped lines, cluttered composition, overexposed, low quality"),
        ("道具卡负面", "避免融化与失真", "melting object, broken geometry, wrong scale, floating object, low detail"),
    ],
    "镜头编排": [
        ("推拉摇移组合", "运镜编排", "start wide, slow push in, gentle pan follow, end on close-up"),
        ("一镜到底衔接", "长镜头", "continuous long take, smooth transition following the subject"),
        ("快切节奏", "短镜头", "fast cuts every 1-2 seconds, rhythmic editing, impact frames"),
    ],
})

BUILTIN_PRESETS = []
_pn = 1
for _cat, _items in _PRESET_SEED.items():
    for _name, _desc, _prompt in _items:
        BUILTIN_PRESETS.append({"id": "bp_%02d" % _pn, "cat": _cat, "name": _name, "desc": _desc, "prompt": _prompt, "builtin": True})
        _pn += 1

try:
    from .preset_pack import BUILTIN_PRESETS_PACK
    if BUILTIN_PRESETS_PACK:
        BUILTIN_PRESETS = [dict(p) for p in BUILTIN_PRESETS_PACK]
except Exception:
    pass

BUILTIN_CHECKS = [
    {"id": "h1", "code": "H1", "cat": "视频提示词", "level": "FAIL", "title": "字段段六段齐全且顺序正确；基础模式三字段齐全", "desc": "检查视频提示词模板字段是否完整、顺序是否正确。"},
    {"id": "h2", "code": "H2", "cat": "视频提示词", "level": "FAIL", "title": "镜号/切点：[Shot 1] 不得带时间戳；[Shot N] 切点 MM:SS.mmm 严格递增", "desc": "检查分镜切点时间格式与递增顺序。"},
    {"id": "h3", "code": "H3", "cat": "视频提示词", "level": "WARN", "title": "时长：声明时长落在 12-15s；最后切点 ≤15s", "desc": "检查声明时长与最后切点是否超出模型时长限制。"},
    {"id": "h4", "code": "H4", "cat": "视频提示词", "level": "WARN", "title": "语言标签 <d> 内按原句标语言（如 <d>[English]...</d>）", "desc": "台词必须在 <d> 标签内并标注语言。"},
    {"id": "h5", "code": "H5", "cat": "视频提示词", "level": "WARN", "title": "参考标签：标签先定义后引用；summary 不引新标签", "desc": "参考图/角色标签需先定义再引用，避免悬空引用。"},
    {"id": "h6", "code": "H6", "cat": "视频提示词", "level": "WARN", "title": "保留度标记：只用合法英文固定值", "desc": "保留度标记必须使用模板允许的固定值。"},
    {"id": "h7", "code": "H7", "cat": "视频提示词", "level": "WARN", "title": "说话人 (Sx) 按首现顺序从 (S1) 递增编号", "desc": "同一说话人在全片使用同一编号，按首次出现递增。"},
    {"id": "h8", "code": "H8", "cat": "视频提示词", "level": "FAIL", "title": "泄漏：七段式栏名/@ 资产锚点 → FAIL；工作流规则词/内部术语 → WARN", "desc": "检查提示词中是否泄漏模板栏名、内部术语或资产锚点。"},
    {"id": "h9", "code": "H9", "cat": "视频提示词", "level": "WARN", "title": "画外音：画外声必须紧跟闭口证据；禁用 [] 台词字符", "desc": "画外音/旁白需要明确的画面或动作依据。"},
    {"id": "h10", "code": "H10", "cat": "声音分层", "level": "WARN", "title": "soundscape/music 段不得含 <d>；BGM 段不得复述台词", "desc": "检查声音分层段落的内容边界。"},
    {"id": "h11", "code": "H11", "cat": "声音分层", "level": "WARN", "title": "语气位继承：发言人首次出场缺语气/音色/语速描述 → WARN", "desc": "首次出场的说话人应有声音特征描述。"},
    {"id": "h12", "code": "H12", "cat": "镜头衔接", "level": "WARN", "title": "首镜锚定：[Shot 1] 无具名主体 / 并列主体句式 / 悬空指代词 → WARN", "desc": "首镜必须明确主体，避免悬空代词。"},
    {"id": "h13", "code": "H13", "cat": "镜头衔接", "level": "WARN", "title": "Picture 锚表：单列 <Picture N> 条目正文须承担帧/构图/分镜锚", "desc": "参考图条目需要说明用途。"},
    {"id": "h14", "code": "H14", "cat": "镜头衔接", "level": "WARN", "title": "跨切标记 <scenetrans> 须成对（≥2）；<cutoff> 至多 1 处且在正文最末", "desc": "检查跨场景/跨度衔接标记是否成对或位置错误。"},
    {"id": "h15", "code": "H15", "cat": "任务与交付", "level": "WARN", "title": "任务前缀：summary 按实际素材类型写任务类型前缀", "desc": "摘要前缀应与实际素材类型一致。"},
    {"id": "h16", "code": "H16", "cat": "声音分层", "level": "WARN", "title": "多说话人：同段同性别多说话人 / A→B→A 声音回退 / 非对白人声混入 → WARN", "desc": "检查多说话人段落的声线与分布。"},
    {"id": "c1", "code": "C1", "cat": "剧本与内容", "level": "WARN", "title": "内容风险用词提醒", "desc": "检查可能引起接口拒绝的内容用词，建议使用不含血腥或自伤细节的表达。"},
    {"id": "c4", "code": "C4", "cat": "剧本与内容", "level": "WARN", "title": "提示词长度建议", "desc": "检查提示词是否过短或过长；过长可能挤占画面信息。"},
    {"id": "c9", "code": "C9", "cat": "剧本与内容", "level": "WARN", "title": "分集编号连续、不重复、标题规范", "desc": "检查分集编号是否连续、有无重复与缺号。"},
    {"id": "c10", "code": "C10", "cat": "剧本与内容", "level": "INFO", "title": "分集标题规范（含「第N集」便于自动分集）", "desc": "建议每集带统一「第N集」标题，便于自动拆分。"},
    {"id": "c11", "code": "C11", "cat": "剧本与内容", "level": "WARN", "title": "正文重复段落提示", "desc": "检查同一段落是否重复出现，可能是重复粘贴或混入重复分集。"},
    {"id": "c12", "code": "C12", "cat": "剧本与内容", "level": "WARN", "title": "与已有分集高度重复提示", "desc": "检查上传内容是否与项目已有分集高度重复。"},
    {"id": "p0", "code": "P0", "cat": "剧集与素材一致性", "level": "WARN", "title": "提示词是否与素材、对白和时长一致", "desc": "检查提示词是否写全、图片编号是否正确、对白是否遗漏、动作时间是否超过视频时长。"},
    {"id": "style", "code": "STYLE", "cat": "剧集与素材一致性", "level": "WARN", "title": "提示词和参考图是否符合所选画风", "desc": "检查提示词是否写出了所选画风的特点，并提醒参考图是否来自另一套画风。"},
]


def _rule_catalog():
    try:
        from .preset_pack import MODEL_PROFILES as _MP
        _models = [{k: m.get(k) for k in ("id", "name", "short", "kind", "lang", "desc", "rec_presets")} for m in _MP]
    except Exception:
        _models = []
    return {"writing": BUILTIN_WRITING_RULES, "presets": BUILTIN_PRESETS, "checks": BUILTIN_CHECKS, "models": _models}


DEFAULT_RULES = {
    "split_headings": True,
    "dedupe": True,
    "duplicate_threshold": 0.72,
    "check_repeated": True,
    "repeated_min_len": 20,
    "auto_check_upload": True,
    "confirm_resplit": True,
    "warn_no_model": True,
    "self_check_on_start": False,
    "default_preset": "",
    "enabled_presets": [],
    "resplit_prompt": "",
    "storyboard_prompt": "",
    "presets": [],
    "writing_choices": {},
    "writing_texts": {},
    "check_overrides": {},
    "custom_checks": [],
}


def _rules():
    r = dict(DEFAULT_RULES)
    try:
        r.update(db.get_setting("rules", {}) or {})
    except Exception:
        pass
    return r


def _preset_prompt(rules):
    pid = rules.get("default_preset") or ""
    if not pid:
        return ""
    for p in list(rules.get("presets") or []) + BUILTIN_PRESETS:
        if isinstance(p, dict) and p.get("id") == pid:
            return (p.get("prompt") or p.get("desc") or "").strip()
    return ""


