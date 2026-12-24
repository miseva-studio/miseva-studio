"""写法 SKILL：按段 / 按镜自动匹配的写作纪律（内置 + 用户自建），可分层开关与注入预览。

与「专家 Skill」（skill_engine，给专家当大脑/工具）不同，写法 SKILL 是直接注入提示词写稿
系统提示的规则条目：base/resident/auto/scene 四类，支持触发器自动匹配、项目→集→段分层覆盖，
生成/修正提示词时注入并在 shots.params.skillReceipt 记录回执。
"""
import json
import re
import time

from . import db, plan_store

SPEC_VERSION = "1.0.0"

KINDS = [
    ("base", "格式底座", "按创作方案的生成格式（T2VA / I2VA / FL2VA / REF2VA）自动挂载的写法底座"),
    ("resident", "常驻增强", "启用后每段都注入（可关）"),
    ("author", "AI 编剧", "AI 编剧 / 大纲 / 写剧本 / 剧本医生时按阶段注入"),
    ("auto", "按需自动", "按本段文字/格式命中触发条件才注入"),
    ("scene", "场景写法", "按场景类型（对话/空镜/旁白/动作/产品…）自动匹配"),
    ("mv", "MV SKILL", "整曲 MV 项目专用写法：按歌词与场景自动选一套（默认叙事 MV）"),
]
KIND_LABELS = {k: lb for k, lb, _ in KINDS}
INJECT_AT = [("system_addon", "系统附加（默认）"), ("user_guidance", "用户指令附加"), ("checklist", "检查清单")]
MODES = [("on", "始终开启"), ("auto", "按需自动"), ("off", "关闭")]
TRIGGER_KEYS = ("anyKeywords", "allKeywords", "excludeKeywords", "hasDialogue", "minSpeakers", "formats", "minDuration", "maxDuration", "stages")
SKILL_MAX_CHARS = 2600
DEFAULT_MV_SKILL_ID = "builtin:mv:story"
_PROMPT_TASKS = ("prompt", "prompt_fix", "storyboard")

# ---------------- 内置写法 SKILL（原创简短条目） ----------------
BUILTIN_SKILLS = [
    # ===== 常驻增强 =====
    {"id": "builtin:continuity", "kind": "resident", "mode": "on", "priority": 90, "name": "镜头连续性自检",
     "summary": "跨镜保持服装、发型、道具、站位、光线与动作承接",
     "body": "同一场戏内，人物服装、发型、妆造、道具、站位与左右朝向必须承接上一镜；上一镜结束时的动作、手里拿的东西、伤势与光线方向，下一镜开头要能对上。需要变化时写清变化过程。",
     "triggers": {}},
    {"id": "builtin:visible-action", "kind": "resident", "mode": "on", "priority": 88, "name": "可拍叙事与动作链",
     "summary": "只写拍得到的东西：起始状态→行动→可见结果→反应",
     "body": "按「起始状态 → 行动 → 可见结果 → 反应」写每个镜头，只写摄影机拍得到的东西；心理活动转成表情、动作或声音；区分画内对白、画外音与旁白，不虚构剧本里没有的道具或人物。",
     "triggers": {}},
    {"id": "builtin:dialogue-craft", "kind": "resident", "mode": "on", "priority": 86, "name": "文戏与对白微动作",
     "summary": "说话时看向谁、停顿吸气、听者反应",
     "body": "写对白时补上说话时看向谁、停顿、吸气、攥手等微动作，以及听者的反应；台词保持原句与原说话人，不新增旁白，不改写剧情。",
     "triggers": {}},
    {"id": "builtin:speech-pace", "kind": "resident", "mode": "on", "priority": 84, "name": "对白与旁白语速",
     "summary": "按说话人与语言安排时长，不挤掉台词",
     "body": "按说话人和语言安排时长：常规对白约每秒 4~5 个字，语速快时不超过 6 个字；旁白比本人说话略慢；已有配音或参考音频按实际长度排，不因画面挤掉台词。",
     "triggers": {}},
    {"id": "builtin:compliance", "kind": "resident", "mode": "on", "priority": 82, "name": "过审与高危画面转译",
     "summary": "高危内容用影子、声音、道具、反应镜头交代",
     "body": "遇到血腥、暴力、危险特写等不适合直接呈现的画面，用影子、声音、道具、旁观者反应或镜外留白来交代结果，不写具体伤口、喷血、凶器特写等细节。",
     "triggers": {}},
    {"id": "builtin:audio-layers", "kind": "resident", "mode": "on", "priority": 80, "name": "声音分层纪律",
     "summary": "对白入 <d>，环境声与配乐分开写，画外音给依据",
     "body": "对白只写在 <d>…</d> 内并保留原语言；overall_soundscape 写环境声、动作音效与对白声场；non_diegetic_music 写配乐，不复述台词。画外音或旁白要给出闭口、背对或不在画面内的依据。",
     "triggers": {}},
    # ===== 按需自动 =====
    {"id": "builtin:auto:combat", "kind": "auto", "mode": "auto", "priority": 70, "name": "打戏交锋动作导演",
     "summary": "写清攻防顺序、受力反应与环境联动",
     "body": "打斗镜头写清攻防顺序：谁先出手、如何格挡或闪避、击中后的受力与反应、环境道具被带动的结果；动作短促连贯，招式不重复，不用大段抽象形容。",
     "triggers": {"anyKeywords": ["打斗", "搏斗", "交手", "挥拳", "出拳", "厮杀", "格斗", "战斗", "拳脚", "刀光", "剑气", "对打"]}},
    {"id": "builtin:auto:spatial-scale", "kind": "auto", "mode": "auto", "priority": 68, "name": "体型差与站位锁",
     "summary": "固定高低左右与视线，用构图衬出尺度",
     "body": "体型或位置悬殊时固定相对关系：谁高谁低、谁在画面左/右、视线朝哪里；用低角度或前景小物衬托尺度，切换镜头后保持同一站位与朝向。",
     "triggers": {"anyKeywords": ["身高差", "体型差", "对峙", "俯视", "仰视", "巨人", "巨兽", "巨舰", "高楼", "庞然大物", "居高临下"]}},
    {"id": "builtin:auto:projectile", "kind": "auto", "mode": "auto", "priority": 66, "name": "高速抛射与飞溅轨迹",
     "summary": "写清起点、方向、落点与撞击结果",
     "body": "写清高速物体从哪来、朝哪飞、经过哪里、落在哪里：起点、方向、弧线或直线、落点与撞击结果按时间顺序写，碎片与烟尘随后出现，不凭空改变方向。",
     "triggers": {"anyKeywords": ["飞溅", "碎片", "抛", "扔", "掷", "踢飞", "箭", "子弹", "火星", "砸", "爆裂", "飞出"]}},
    {"id": "builtin:auto:vfx-lock", "kind": "auto", "mode": "auto", "priority": 64, "name": "视觉特效位置与持续态",
     "summary": "锁定特效位置、形态、持续时间与消失方式",
     "body": "特效要写明出现位置（贴在哪个人物/物品上）、颜色形态、持续时间与消失方式；跨镜保持同一位置与形态，特效不遮挡人物关键表情与台词口型。",
     "triggers": {"anyKeywords": ["特效", "光效", "法术", "能量", "火焰", "烟雾", "闪电", "粒子", "冲击波", "光柱", "幻象", "灵光"]}},
    {"id": "builtin:auto:flf", "kind": "auto", "mode": "auto", "priority": 72, "name": "首尾帧过渡运镜",
     "summary": "从首帧状态连续过渡到尾帧状态",
     "body": "首尾帧模式：开头从首帧画面状态出发，结尾落到尾帧画面状态，中间用连续动作链过渡；人物姿势、视线与镜头方向从第一张图自然过渡到最后一张，不突然跳变。",
     "triggers": {"formats": ["fl2va"]}},
    {"id": "builtin:auto:chase", "kind": "auto", "mode": "auto", "priority": 62, "name": "追逐与空间调度",
     "summary": "交代谁追谁、距离变化与路线",
     "body": "追逐段落交代清楚谁追谁、距离变化与路线：用跟拍或侧向移动镜头表现速度，定期给出追赶双方相对位置，环境障碍成为动作的一部分，保持同一空间方向。",
     "triggers": {"anyKeywords": ["追逐", "逃跑", "追赶", "狂奔", "追捕", "追逃", "逃窜", "躲藏"]}},
    {"id": "builtin:auto:closeup", "kind": "auto", "mode": "auto", "priority": 60, "name": "单人特写与情绪表演",
     "summary": "眼神、呼吸、细微动作，镜头稳定或慢推",
     "body": "特写镜头把注意力放在表情与细微动作：眼神看向哪里、呼吸与嘴唇的细小变化、泪光或手部动作；镜头稳定或缓慢推近，背景虚化，不堆叠多余动作。",
     "triggers": {"anyKeywords": ["特写", "近景", "眼泪", "泪光", "凝视", "颤抖", "低语", "哽咽", "崩溃", "眼眶"]}},
    # ===== 场景写法 =====
    {"id": "builtin:scene:two-person-dialogue", "kind": "scene", "mode": "auto", "priority": 56, "name": "双人对白正反打",
     "summary": "过肩正反打、守轴线、带听者反应",
     "body": "两人对话按过肩正反打或中近景交替：保持 180° 轴线和视线方向，说话人开口时给近景或反应镜头，听者反应不可省；每句台词标明说话人。",
     "triggers": {"hasDialogue": True, "anyKeywords": ["对话", "对白", "说", "问", "回答", "告诉", "争吵", "质问", "开口", "低声"]}},
    {"id": "builtin:scene:empty-shot", "kind": "scene", "mode": "auto", "priority": 54, "name": "空镜叙事",
     "summary": "光线、天气、环境细节与镜头运动",
     "body": "空镜先交代空间与气氛：写清光线、天气、环境细节与镜头运动，用静物或环境变化表达情绪，不出现人物；用于铺垫、转场或收尾时说清它承接的情绪。",
     "triggers": {"anyKeywords": ["空镜", "空无一人", "寂静", "无人", "环境", "天空", "雨夜", "清晨", "黄昏"]}},
    {"id": "builtin:scene:voiceover", "kind": "scene", "mode": "auto", "priority": 52, "name": "旁白画面",
     "summary": "旁白/内心独白要交代是否在画面内",
     "body": "旁白/内心独白段落要写清说话人是否在画面内：画外音写明闭口、背对或不在画面内；画面内容与旁白信息互相补充，不逐字复述台词。",
     "triggers": {"anyKeywords": ["旁白", "画外音", "内心独白", "解说", "心声"]}},
    {"id": "builtin:scene:ending-hold", "kind": "scene", "mode": "auto", "priority": 50, "name": "收尾定格",
     "summary": "写清定格姿态、表情、视线与构图",
     "body": "收尾镜头给出明确的结束姿态或定格瞬间：写清人物被定格时的表情、视线与构图，镜头保持稳定或缓慢停住，不再引入新动作。",
     "triggers": {"anyKeywords": ["定格", "停格", "收尾", "最后一镜", "定格画面", "画面定格"]}},
    {"id": "builtin:scene:transition", "kind": "scene", "mode": "auto", "priority": 48, "name": "转场衔接",
     "summary": "动作/视线/光影衔接，闪回标明色差",
     "body": "转场写清承接方式：同场景用动作或视线衔接；时间跳跃用光线、服装或环境变化暗示；闪回/回忆写明与现实场景的色差或画质区分；不凭空新增场景。",
     "triggers": {"anyKeywords": ["转场", "闪回", "回忆", "时间流逝", "淡入", "淡出", "叠化", "切换"]}},
    {"id": "builtin:scene:ensemble", "kind": "scene", "mode": "auto", "priority": 46, "name": "群像与多人物调度",
     "summary": "先整体站位，再逐个点关键反应",
     "body": "多人场景先交代整体站位与人物关系（谁在前、谁在后、看向谁），再用中景到近景逐个点出关键人物反应，避免所有人同时做同一个动作。",
     "triggers": {"anyKeywords": ["群像", "众人", "人群", "围观", "一众人", "队伍", "士兵", "观众"]}},
]

# ---------------- 第二批内置写法 SKILL（6 类 53 条：base / resident / author / auto / scene / mv） ----------------
BUILTIN_SKILLS += [
    # ===== 格式底座（base，按创作方案 format 自动挂载） =====
    {"id": "builtin:base:t2va", "kind": "base", "mode": "auto", "priority": 96, "name": "T2VA 文生视频 · 三段底座",
     "summary": "纯文字生成：integrated_multimodal_description / overall_soundscape / non_diegetic_music 三段",
     "body": "严格输出 integrated_multimodal_description / overall_soundscape / non_diegetic_music 三段结构；纯文字生成，不引入 <Subject N> / <Audio N> 参考编号；画面从 [Shot 1] 起按时间推进。",
     "triggers": {"formats": ["t2va"]}},
    {"id": "builtin:base:i2va", "kind": "base", "mode": "auto", "priority": 95, "name": "I2VA 图生视频 · 三段底座",
     "summary": "从首图已确认的画面状态起笔，只写后续连续变化",
     "body": "严格输出 integrated_multimodal_description / overall_soundscape / non_diegetic_music 三段结构；从首图已确认的画面状态起笔，只写后续连续变化，不重新描述首图已有构图；不引入 <Subject N> / <Audio N> 参考编号。",
     "triggers": {"formats": ["i2va"]}},
    {"id": "builtin:base:fl2va", "kind": "base", "mode": "auto", "priority": 94, "name": "FL2VA 首尾帧 · 三段底座",
     "summary": "动作从首帧连续过渡到尾帧，写清中间过程",
     "body": "严格输出 integrated_multimodal_description / overall_soundscape / non_diegetic_music 三段结构；动作从首帧状态连续过渡到尾帧，写清中间过程、运动方向与速度变化，不跳切、不凭空改变主体；不引入参考编号。",
     "triggers": {"formats": ["fl2va"]}},
    {"id": "builtin:base:ref2va", "kind": "base", "mode": "auto", "priority": 93, "name": "REF2VA 多参考 · 六段底座",
     "summary": "subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music",
     "body": "严格输出 subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music 六段结构；逐个定义 <Subject N> 与参考映射，retention_analysis 按出场镜头写保留程度，detailed_description 从 [Shot 1] 起笔。",
     "triggers": {"formats": ["ref2va"]}},

    # ===== 常驻增强（新增 2 条） =====
    {"id": "builtin:resident:cinematic", "kind": "resident", "mode": "on", "priority": 78, "name": "电影化镜头表达",
     "summary": "先定事件与起止状态，再分配动作/对白/反应/切点；参考图只作外观依据",
     "body": "先在内部确定本段主要事件、起始状态、可见变化与结束状态，再分配动作、对白、反应与切点，不用抽象「电影感」代替画面。参考图只提供已绑定的人物/场景/道具外观，不凭文字声称看过图；同一只手不要同时做冲突动作，受伤、持物与衣装跨镜连续；段落之间只承接可见结束状态，不强制复制上一段构图。",
     "triggers": {}},
    {"id": "builtin:resident:colossal-scale", "kind": "resident", "mode": "auto", "priority": 76, "name": "巨物尺度与压迫感构图",
     "summary": "拍巨兽/巨舰/高楼时仰拍并借前景小物衬大小",
     "body": "拍巨兽、巨舰、高楼等巨物时，从低处仰拍或借前景小物与人物衬托尺度；固定巨物在画面中的方向与距离，镜头移动平稳缓慢，让观众感到压迫与渺小，避免把巨物拍成普通大小。",
     "triggers": {"anyKeywords": ["巨兽", "巨舰", "巨人", "巨型", "庞然大物", "摩天", "遮天蔽日", "万丈", "巨大身影", "巨物", "高楼"]}},

    # ===== AI 编剧（author，按阶段注入：大纲 / 写剧本 / 剧本医生） =====
    {"id": "builtin:author:premise", "kind": "author", "mode": "auto", "priority": 790, "name": "故事方向与人物选择",
     "summary": "从人物最想保住的东西出发，改变选择与后果",
     "body": "从人物此刻最想保住的东西出发，用世界里已经成立的限制让他作出有代价的选择。若要求多个方向，改变选择和后果，保留已定身份、关系和结局；允许平静的选择。",
     "triggers": {"stages": ["premise", "outline"]}},
    {"id": "builtin:author:outline", "kind": "author", "mode": "auto", "priority": 789, "name": "分集因果与场次交接",
     "summary": "每场接住上一步难题，场尾交代谁的选择改变了什么",
     "body": "每个转折都能回答「为什么偏偏现在」。场首接住上一步留下的难题，场尾交代谁的选择改变了谁能做的事；合并重复功能的场次；伏笔要有可回看的依据，作者没要求揭晓就留着。",
     "triggers": {"stages": ["outline"]}},
    {"id": "builtin:author:knowledge", "kind": "author", "mode": "auto", "priority": 788, "name": "人物关系与知情边界",
     "summary": "分清谁亲眼见到、谁听说、谁只在猜；称呼符合关系与场合",
     "body": "依已确认的世界规则判断哪些办法行得通；按当时的关系、辈分和场合写称呼。分清谁亲眼见到、谁听说、谁只在猜；知情必须有来路，观众看见不代表人物知道；后文安排不能倒灌到当下。",
     "triggers": {"stages": ["outline", "script", "revision"]}},
    {"id": "builtin:author:handoff", "kind": "author", "mode": "auto", "priority": 787, "name": "人物动作与持物交接",
     "summary": "核对物品去向、动作是否完成与伤势连续性",
     "body": "默查每件关键物品从谁手里到了哪里，区分打算做、尝试过和已完成；交出后原持有人不能又拿来用，未交代取回就保持去向未明；已做完的动作不重复；以同一时间线最近的确证为准，短时姿势和情绪随场景变化。",
     "triggers": {"stages": ["script", "revision"]}},
    {"id": "builtin:author:scene", "kind": "author", "mode": "auto", "priority": 786, "name": "场内选择与结果",
     "summary": "让观众看清谁做了什么、结果如何；不加旁白解释心情",
     "body": "无声心理只写原稿支持的动作或停顿；旁白只补画面没说出的事，人物听不见就不回应；写清对方如何接住或避开这个选择，保留静场和微小变化；作者指定做成的事，写到结果落地，不能以伸手、打算或想象代替；不为解释心情添加道具，也不在收尾后补感悟。",
     "triggers": {"stages": ["script"]}},
    {"id": "builtin:author:dialogue", "kind": "author", "mode": "auto", "priority": 785, "name": "人物声口与潜台词",
     "summary": "按关系与顾忌区分用词停顿；回答接住对方刚说的话",
     "body": "按关系和顾忌区分称呼、用词与停顿；让回答接住对方刚说或做的事，可避答或沉默，不轮流解释背景；保留原句与归属，情绪动作放在台词外；按需用「人名：对白」「人名（OS）：画外说话」「旁白：解说」区分，不把心理描写擅自念出。",
     "triggers": {"stages": ["script"]}},
    {"id": "builtin:author:prose", "kind": "author", "mode": "auto", "priority": 784, "name": "小说视角与叙事距离",
     "summary": "跟随选定人称与视角人物在意的细节推进",
     "body": "从上章留下的变化往前写，不复述收尾；按指定视角选择人物此刻会注意到的细节，让判断随见闻改变；区分心里想的和说出口的，旁人只能回应听见或看见的事，转述保留不确定性；略去无变化的过程，把篇幅留给犹豫、取舍或后果，抵达指定收笔处即停。",
     "triggers": {"stages": ["prose"]}},
    {"id": "builtin:author:revision", "kind": "author", "mode": "auto", "priority": 783, "name": "按证据诊断与局部修订",
     "summary": "先找影响理解的原因，用原句说明影响与最小改法",
     "body": "只处理原文能定位的问题：先核对因果、知情和人物选择，再看表达；区分有意隐瞒和缺少依据；诊断时用原句说明影响和最小改法；改稿时只动授权范围，保留原有留白、事实、原句和收尾，不顺手续写。",
     "triggers": {"stages": ["revision"]}},

    # ===== 场景写法（新增 10 条） =====
    {"id": "builtin:scene:stage-axis-reaction", "kind": "scene", "mode": "auto", "priority": 44, "name": "非接触对峙与空间连续",
     "summary": "共享景别定左右与锚点，动作只做一次，反应不抢先",
     "body": "非接触对峙：先用共享景别交代双方左右方位、纵深、朝向与一个固定背景锚点，两人区域保持分开；促发动作只做一次，先让观众看见动作，再给对方可观察的反应，最后留一个可辨的下一步选择；切近景沿用脚位、朝向、视线对象、手上物与动作进度；换拍摄方向前先用含双方与锚点的画面重新定位。",
     "triggers": {"anyKeywords": ["对峙", "僵持", "隔空", "对视", "冷场", "无言", "沉默地看"]}},
    {"id": "builtin:scene:stage-reaction-music", "kind": "scene", "mode": "auto", "priority": 43, "name": "乐句与表演反应",
     "summary": "表演变化落在乐句/换气上，重复乐句不重复换反应",
     "body": "有音轨或歌词时，先标出乐句、换气与重音，选择一次表情或动作变化与乐句含义对应；重复乐句沿用同一表演者与画面位置，只有剧情状态变化才更换反应；静场保留一个完整气口；切镜接入同一乐句位置与身体动作进度，不逐拍乱切。",
     "triggers": {"anyKeywords": ["乐句", "配乐", "歌声", "旋律", "副歌", "前奏", "间奏", "尾奏", "音乐起"]}},
    {"id": "builtin:scene:vfx-light-anchor", "kind": "scene", "mode": "auto", "priority": 42, "name": "虚构光效四态",
     "summary": "写清起光、最亮、消退与残留位置；跨镜续写不重新触发",
     "body": "仅当剧本已有虚构光效时使用：写清触发前无光、触发后出现、覆盖范围达到峰值、收束后残留四态，原文只给部分状态时保留有依据的状态；用已有地面图形或物件作固定中心，写清边缘、方向、大小、透明度与亮度变化；同一效果跨镜从上镜末态续写，不重新触发；光止后照明回到同场基线。",
     "triggers": {"anyKeywords": ["法术", "光效", "光阵", "符文", "结界", "灵力", "金光", "剑气", "光柱", "能量", "圣光"]}},
    {"id": "builtin:scene:stage-continuity-seam", "kind": "scene", "mode": "auto", "priority": 41, "name": "双镜尾首验收",
     "summary": "前镜尾帧给可辨姿态，后镜首帧接同一动作进度",
     "body": "前镜保持可辨的人物位置、朝向、视线、手上物与光源方向；要求动作继续时，在正在进行的可辨阶段出镜；要求停下时，静止时长放在完整原句与原动作之后；后镜先承接同一个动作进度，用一项公共场景锚点复核屏幕方向，并记录持续效果剩余范围与亮度；场景确变时显式提示时间或地点。",
     "triggers": {"anyKeywords": ["衔接", "接上", "续接", "承上", "连贯", "上镜", "下一镜"]}},
    {"id": "builtin:scene:performance-transfer-cue", "kind": "scene", "mode": "auto", "priority": 40, "name": "表演参考与口型一致",
     "summary": "参考只借表演节奏与口型，身份/服装/画风来自目标图",
     "body": "有表演参考或口型要求时：参考只提供口型、下颌、表情、视线、眨眼与停顿节奏；角色身份、服装、画风与场景一律来自目标参考图；只在对应人物说话时开口，其余在场人物闭口并保留聆听反应；有参考音频时按音频归属与停顿时序，不跟随别人的口型；插画或动漫角色保持原画风表现。",
     "triggers": {"anyKeywords": ["口型", "表演参考", "表演迁移", "对口型", "唱句", "对唱"]}},
    {"id": "builtin:scene:combat-action-choreography", "kind": "scene", "mode": "auto", "priority": 39, "name": "动作打斗",
     "summary": "共享景别定轴线与距离，动作落在意图与反应上",
     "body": "采用虚构非接触的动作与镜头调度：先以共享景别和场景锚点交代双方左右方位、轴线与距离，换轴前用含双方的画面过渡，不左右瞬移互换；动作围绕可辨意图与可读反应展开，短镜落清一个起势与应对节拍，长镜再分段推进；明确道具的交接、脱手与落地去向，镜尾保留清晰朝向、重心与跨镜末态；不写伤害细节，不新增未授权的特效或物件。",
     "triggers": {"anyKeywords": ["打斗", "交手", "挥拳", "出拳", "厮杀", "格斗", "搏斗", "对决", "过招", "出招"]}},
    {"id": "builtin:scene:chase-spatial-pursuit", "kind": "scene", "mode": "auto", "priority": 38, "name": "追逐与立体空间调度",
     "summary": "定行进方向与间距，借前景遮挡与高低落差制造速度",
     "body": "追逐/追车/跑酷：开场用含追者、逃者与路径参照的共享景别建立行进方向、前后间距与高低落差；全程保持同一屏幕运动方向，换向或越轴前先给转弯或折返过渡；用走廊拐角、阶梯、门框、栏杆或车流等前景遮挡制造速度与纵深，交代跨跃、急停转弯的脚步落点与重心缓冲；短镜只写一次加速、受阻或拉开/缩短间距的变化；保留呼吸、衣摆与发丝惯性，镜尾停在可承接下一镜的朝向与间距。",
     "triggers": {"anyKeywords": ["追逐", "追赶", "追车", "逃跑", "逃离", "跑酷", "翻墙", "跨跃", "天台追", "楼道追", "走廊追"]}},
    {"id": "builtin:scene:solo-closeup-expression", "kind": "scene", "mode": "auto", "priority": 37, "name": "单人特写与情绪表演",
     "summary": "先起态再写到最终表情，微推或稳定凝视，不夸张摆头",
     "body": "单人特写：先交代角色起初神情，再写眼神、眉眼或嘴角如何变到最后状态，一次表情变化只演一遍；保持面部皮肤肌理、发丝与领口细节清晰，不磨皮、不改已确认外貌；机位以缓慢微推或稳定凝视为主，不加无因果剧烈晃动或强广角畸变；有短句对白时明确口型起落与收尾微停顿，避免开口后视线飘忽或连续大幅摆头。",
     "triggers": {"anyKeywords": ["特写", "近景", "面部", "神情", "微表情", "眼眶", "嘴角"]}},
    {"id": "builtin:scene:product-showcase", "kind": "scene", "mode": "auto", "priority": 36, "name": "产品展示",
     "summary": "实物比例与材质不变形，高光跟随光源，不加漂浮文字",
     "body": "产品展示：主体结构、外形比例与材质质感（金属纹理、哑光涂层、透明玻璃、织物肌理）保持与设定及画风一致，全程不变形不闪烁；高光与反光顺着现有光源方位平滑扫过表面，突出结构转折与做工，不让无关粒子或强眩光遮挡商品；画面不生成漂浮促销文字、图标角标或拼贴对比框；运镜跟随展示重点，声音只取原文交代的环境或动作声。",
     "triggers": {"anyKeywords": ["产品", "卖点", "功能演示", "实物展示", "商品", "开箱", "展示台"]}},
    {"id": "builtin:scene:multishot-breakdown", "kind": "scene", "mode": "auto", "priority": 35, "name": "段内多镜拆解",
     "summary": "按时间切分每一拍的核心变化，景别/机位形成阶梯反差",
     "body": "段内含多拍或多镜拆解时，严格按时间段切分每一拍的主体动作、景别递进与构图重点，每拍聚焦 1 个明确核心变化；跨拍只推进新的姿态与视角切换，不重复抄写人物基础身份与固定长背景；相邻两拍景别、机位角度形成清晰阶梯反差，单首帧/首尾帧未明确切镜时仍从一镜连续变化；按总时长分配各镜，原文指定的镜数、动作顺序与结束状态逐一落实，结束动作之后不另加新动作。",
     "triggers": {"anyKeywords": ["分镜", "多镜", "拆解", "连续切镜", "多拍", "镜头切换"]}},

    # ===== MV SKILL（整曲 MV 项目：按歌词/场景自动选一套，默认叙事 MV） =====
    {"id": "builtin:mv:story", "kind": "mv", "mode": "auto", "priority": 500, "name": "叙事 MV",
     "summary": "有完整故事时用：按剧情接着拍，位置、持物与动作能接上",
     "body": "按已给剧情写本镜发生的一件事，接上前镜的动作、视线和物品去向，结尾留下下一镜能接住的姿态或方向；没有前情时从本镜可见事实起笔。反应镜头写人物看见什么后有何变化；空镜用原场景已出现的细节提示时间或情绪，不提前展示后文才揭示的结果。若是正面演唱唱句的画面，把剧情动作放在句间，唱句中保持面部清楚，歌词时间以项目原曲时间轴为准。",
     "triggers": {}},
    {"id": "builtin:mv:phrase", "kind": "mv", "mode": "auto", "priority": 500, "name": "按乐句讲故事",
     "summary": "一句歌词对应一个可见变化，重复乐句再往前走一步",
     "body": "按本镜给出的唱句和主题安排一个可见动作：句初交代对象，句末留出反应；歌词里的比喻可用人物的选择表达，不逐字画成特效；重复的乐句沿用熟悉的构图，只改变人物距离、视线或物件状态；已标明尾奏时可回到先前地点收尾；只用已给的时间与乐段，不自行划分主副歌或改切点。",
     "triggers": {"anyKeywords": ["乐句", "歌词", "副歌", "主歌", "句末"]}},
    {"id": "builtin:mv:stage", "kind": "mv", "mode": "auto", "priority": 500, "name": "演唱会与舞台现场",
     "summary": "全景交代台口站位，正面拍歌手，间奏切乐手或观众",
     "body": "按本镜景别选一个重点：全景交代台口、主角与背景的相对位置，换机位仍沿用站位、灯光方向与服装；歌手正面或轻侧面的胸像为主，话筒低于嘴唇，唱句内避开背身、强逆光和切走；纯画面镜头可沿舞台边缘移动展示空间层次；间奏只切到素材里已有的乐手、观众反应或舞台细节，没有观众就留在台上，不凭空加人、灯牌、烟火或欢呼声。",
     "triggers": {"anyKeywords": ["演唱会", "舞台", "现场", "灯光", "观众", "欢呼", "安可"]}},
    {"id": "builtin:mv:performance", "kind": "mv", "mode": "auto", "priority": 500, "name": "歌手特写与演唱",
     "summary": "唱句内正面胸像保持嘴部可见，换气只写小变化",
     "body": "以指定歌手为唯一主角：开口前先稳住视线，唱句内以正面或轻侧面的胸像为主，嘴部不被话筒、发丝或前景遮住；换气时只写可见的小变化，如目光抬起、肩膀放松；长句保持自然连续，不逐字点头；没有句间空隙就不插入停顿；纯画面按本镜剧情写可见动作，不安排开口，不补呼吸音。",
     "triggers": {"anyKeywords": ["特写", "歌手", "演唱", "唱句", "镜头前"]}},
    {"id": "builtin:mv:band", "kind": "mv", "mode": "auto", "priority": 500, "name": "乐队与乐器演奏",
     "summary": "只拍已给的乐手与乐器，保持持握方向与演奏动作",
     "body": "只拍已给出的乐手和乐器：先让身体、双手和乐器在同一画面里对上位置，跨镜保持持握方向、站位与外观；按已有演奏动作选一处细节，如手指离开琴键、鼓槌回弹，保留动作前后的接触与回落，不在动作中途换手或更换乐器；没有谱面不编具体音符或指法；指定歌手演唱时以歌手的脸为主，乐手只作背景；纯画面可跟随视线转到其他已给乐手。",
     "triggers": {"anyKeywords": ["乐队", "吉他", "鼓手", "贝斯", "键盘", "钢琴", "演奏", "乐器", "架子鼓"]}},
    {"id": "builtin:mv:dance", "kind": "mv", "mode": "auto", "priority": 500, "name": "舞蹈与走位",
     "summary": "手脚完整入画，写清起势、重心转移与落脚姿态",
     "body": "纯画面尽量让手脚完整入画，留出移动方向的空间；每镜写清起势、一次重心转移和落脚后的姿态，镜头跟随移动，不抢在动作前转向；多人时用已有领舞、排位和朝向说明队形变化，保持人数、左右关系与服装，单人不添伴舞；无节拍标记时按动作收束，不自编拍数；演唱镜头优先面部和上身节奏，背转与大幅走位只放在已给的空隙里。",
     "triggers": {"anyKeywords": ["舞蹈", "齐舞", "独舞", "队形", "走位", "转身", "舞步"]}},
    {"id": "builtin:mv:duet", "kind": "mv", "mode": "auto", "priority": 500, "name": "双人对唱与合唱",
     "summary": "用站位与视线区分人物，谁唱哪句按标注",
     "body": "沿用人物身份与左右站位：轮到谁就把焦点交给谁，句末用目光或身体朝向把注意力交给下一人，听者用反应接住；仅在明确分工时按标注安排演唱者，未标明分工就保留本镜主角，不猜声部、不拆歌词、不承诺多人逐声部同步；纯画面可拍两人的距离和视线变化；只有一人时沿用单人表演，不补第二人或复制角色。",
     "triggers": {"anyKeywords": ["对唱", "合唱", "双人", "轮流唱", "和声"]}},
    {"id": "builtin:mv:rhythm", "kind": "mv", "mode": "auto", "priority": 500, "name": "节奏卡点与转场",
     "summary": "在重拍或原切点完成一次干净动作，每切点只用一种衔接",
     "body": "只用本镜已有节奏提示，让一次干净的动作在重拍或原切点完成；未给拍点时按现有镜长安排起落，不虚构精确秒数；相邻镜头可用相同运动方向、形状或遮挡接续，每个切点选一种衔接方式，不把多次转场塞进一个连续镜头；演唱时保持嘴部连续可见，节奏交给肩部动作或背景变化；没有实际切镜不增加分镜编号。",
     "triggers": {"anyKeywords": ["卡点", "节奏", "重拍", "鼓点", "快歌", "混剪", "踩点"]}},
    {"id": "builtin:mv:travel", "kind": "mv", "mode": "auto", "priority": 500, "name": "旅行与生活纪实",
     "summary": "围绕地点选观察位置，保留天气时段与随身物品连续性",
     "body": "围绕已给地点和人物选一个观察位置：远景交代行进路线，近景抓一个正在发生的细节，如车窗倒影移过脸侧，只选符合本镜素材的一项；用走向、视线或沿途相似形状衔接；保留天气、时段和随身物品的连续性，不添加陌生地标、字幕或虚构行程；演唱时保持人物面部稳定，让沿途环境在背景中移动；空镜延续前一镜的运动方向。",
     "triggers": {"anyKeywords": ["旅拍", "旅行", "街景", "旅途", "在路上", "公路", "海边", "城市漫步"]}},
    {"id": "builtin:mv:instrumental", "kind": "mv", "mode": "auto", "priority": 500, "name": "纯音乐与氛围空镜",
     "summary": "前奏/间奏用光影、风、水面或镜头移动表现音乐起伏",
     "body": "沿用已有空间和主体：开场给观众一个定位点，中段从距离、方向、光线中选一项推进，结尾停在能接下一镜的画面；依据实际段落或已给重拍设计变化，长音保持连续运动，停顿允许镜头静下来，重复旋律用同一主体换景别，缺节拍时不编秒数；纯画面不增加台词、字幕、乐手、演唱或音效；已有演唱镜头仍遵循原曲歌词窗口，不静音或删词。",
     "triggers": {"anyKeywords": ["纯音乐", "前奏", "间奏", "尾奏", "器乐", "无歌词", "氛围", "空镜"]}},
]

_TRIGGER_STR_LIST = ("anyKeywords", "allKeywords", "excludeKeywords", "formats", "stages")
FORMATS = ("t2va", "i2va", "fl2va", "ref2va")


def _ensure():
    try:
        db.execute(
            "CREATE TABLE IF NOT EXISTS write_skills(id TEXT PRIMARY KEY, kind TEXT DEFAULT 'auto', name TEXT DEFAULT '', "
            "summary TEXT DEFAULT '', body TEXT DEFAULT '', triggers TEXT DEFAULT '{}', inject_at TEXT DEFAULT 'system_addon', "
            "mode TEXT DEFAULT 'auto', applies_to TEXT DEFAULT 'all', priority INTEGER DEFAULT 50, builtin INTEGER DEFAULT 0, "
            "enabled INTEGER DEFAULT 1, created_at INTEGER, updated_at INTEGER)"
        )
    except Exception:
        pass


def _now():
    try:
        return int(time.time())
    except Exception:
        return 0


def _clean_triggers(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except Exception:
            raw = {}
    if not isinstance(raw, dict):
        return {}
    out = {}
    for k in TRIGGER_KEYS:
        if k not in raw:
            continue
        v = raw[k]
        if k in _TRIGGER_STR_LIST:
            if isinstance(v, str):
                v = [x.strip() for x in re.split(r"[,，、\n]", v) if x.strip()]
            if isinstance(v, list):
                arr = [str(x).strip()[:40] for x in v if str(x).strip()][:40]
                if arr:
                    out[k] = arr
        elif k == "hasDialogue":
            if isinstance(v, bool):
                out[k] = v
            elif isinstance(v, str) and v in ("true", "1", "yes", "是"):
                out[k] = True
            elif isinstance(v, str) and v in ("false", "0", "no", "否"):
                out[k] = False
        elif k == "minSpeakers":
            try:
                n = int(v)
                if n > 0:
                    out[k] = n
            except Exception:
                pass
        elif k in ("minDuration", "maxDuration"):
            try:
                n = float(v)
                if n > 0:
                    out[k] = n
            except Exception:
                pass
    return out


def _public(d):
    t = d.get("triggers")
    if isinstance(t, str):
        try:
            t = json.loads(t or "{}")
        except Exception:
            t = {}
    return {
        "id": d.get("id"), "kind": d.get("kind") or "auto", "kind_label": KIND_LABELS.get(d.get("kind") or "auto", ""),
        "name": d.get("name") or "", "summary": d.get("summary") or "", "body": d.get("body") or "",
        "triggers": t if isinstance(t, dict) else {},
        "inject_at": d.get("inject_at") or "system_addon", "mode": d.get("mode") or "auto",
        "applies_to": d.get("applies_to") or "all", "priority": int(d.get("priority") or 50),
        "builtin": bool(d.get("builtin")), "enabled": bool(d.get("enabled", 1)),
        "created_at": d.get("created_at"), "updated_at": d.get("updated_at"),
    }


def all_skills():
    """内置 + 用户自建（按优先级降序）。"""
    _ensure()
    out = []
    builtin_ids = set()
    for s in BUILTIN_SKILLS:
        d = dict(s)
        d["builtin"] = True
        d["enabled"] = 1
        d["inject_at"] = d.get("inject_at") or "system_addon"
        d["applies_to"] = d.get("applies_to") or "all"
        out.append(_public(d))
        builtin_ids.add(d["id"])
    try:
        rows = db.query("SELECT * FROM write_skills ORDER BY created_at ASC") or []
    except Exception:
        rows = []
    for r in rows:
        d = dict(r)
        if d.get("id") in builtin_ids:
            continue
        out.append(_public(d))
    out.sort(key=lambda x: (-int(x.get("priority") or 50), 0 if x.get("builtin") else 1, x.get("id") or ""))
    return out


def catalog_public():
    return {"spec_version": SPEC_VERSION, "kinds": [{"key": k, "label": lb, "desc": ds} for k, lb, ds in KINDS],
            "inject_at": [{"key": k, "label": lb} for k, lb in INJECT_AT],
            "modes": [{"key": k, "label": lb} for k, lb in MODES],
            "trigger_keys": list(TRIGGER_KEYS), "skills": all_skills()}


def save_user_skill(body):
    _ensure()
    b = body if isinstance(body, dict) else {}
    sid = str(b.get("id") or "").strip()
    if sid and not sid.startswith("u:"):
        raise ValueError("内置写法 SKILL 不可改写，请另建一条用户写法")
    if not sid:
        sid = "u:" + db.uid()
    kind = str(b.get("kind") or "auto").strip()
    if kind not in [k for k, _, _ in KINDS]:
        kind = "auto"
    name = str(b.get("name") or "").strip()[:40]
    if not name:
        raise ValueError("请填写名称")
    summary = str(b.get("summary") or "").strip()[:160]
    body_txt = str(b.get("body") or "").strip()[:4000]
    if not body_txt:
        raise ValueError("请填写写法正文")
    triggers = _clean_triggers(b.get("triggers"))
    inject_at = str(b.get("inject_at") or "system_addon")
    if inject_at not in [k for k, _ in INJECT_AT]:
        inject_at = "system_addon"
    mode = str(b.get("mode") or "auto")
    if mode not in [k for k, _ in MODES]:
        mode = "auto"
    applies_to = str(b.get("applies_to") or "all").strip()[:40] or "all"
    try:
        priority = max(0, min(100, int(b.get("priority") or 50)))
    except Exception:
        priority = 50
    enabled = 0 if b.get("enabled") is False else 1
    ts = _now()
    exists = db.one("SELECT id, created_at FROM write_skills WHERE id=?", (sid,))
    if exists:
        db.execute("UPDATE write_skills SET kind=?, name=?, summary=?, body=?, triggers=?, inject_at=?, mode=?, applies_to=?, priority=?, enabled=?, updated_at=? WHERE id=?",
                   (kind, name, summary, body_txt, json.dumps(triggers, ensure_ascii=False), inject_at, mode, applies_to, priority, enabled, ts, sid))
    else:
        db.execute("INSERT INTO write_skills(id,kind,name,summary,body,triggers,inject_at,mode,applies_to,priority,builtin,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (sid, kind, name, summary, body_txt, json.dumps(triggers, ensure_ascii=False), inject_at, mode, applies_to, priority, 0, enabled, ts, ts))
    return _public(db.one("SELECT * FROM write_skills WHERE id=?", (sid,)) or {})


def delete_user_skill(sid):
    _ensure()
    sid = str(sid or "")
    if not sid.startswith("u:"):
        raise ValueError("内置写法 SKILL 不可删除（可关闭或改为按需）")
    db.execute("DELETE FROM write_skills WHERE id=?", (sid,))
    return {"ok": True}


# ---------------- 分层设置（项目 → 本集 → 本段） ----------------
def _clean_modes(modes, valid_ids=None):
    out = {}
    if not isinstance(modes, dict):
        return out
    for k, v in modes.items():
        k = str(k)[:80]
        v = str(v)
        if v not in ("on", "off", "auto", "inherit"):
            continue
        if valid_ids is not None and k not in valid_ids:
            continue
        out[k] = v
    return out


def get_layers(pid="", script_id="", shot_id=""):
    raw = plan_store.load(pid) if pid else {}
    proj = raw.get("skillSettings") if isinstance(raw.get("skillSettings"), dict) else {}
    eps = raw.get("epSkillSettings") if isinstance(raw.get("epSkillSettings"), dict) else {}
    ep = eps.get(str(script_id)) if script_id and isinstance(eps.get(str(script_id)), dict) else {}
    seg = {}
    if shot_id:
        try:
            shot = db.one("SELECT params FROM shots WHERE id=?", (shot_id,))
            p = json.loads((shot or {}).get("params") or "{}")
            seg = p.get("skillOverride") if isinstance(p.get("skillOverride"), dict) else {}
        except Exception:
            seg = {}
    return {"project": proj if isinstance(proj, dict) else {}, "episode": ep if isinstance(ep, dict) else {}, "segment": seg if isinstance(seg, dict) else {}}


def save_override(pid="", scope="project", script_id="", shot_id="", modes=None):
    """把本层开关写入：project/episode → plan_<pid>；segment → shots.params.skillOverride。"""
    _ensure()
    valid = {s["id"] for s in all_skills()}
    modes = _clean_modes(modes, valid)
    if scope == "segment":
        if not shot_id:
            raise ValueError("缺少 shot_id")
        shot = db.one("SELECT params FROM shots WHERE id=?", (shot_id,))
        if not shot:
            raise ValueError("镜头不存在")
        try:
            p = json.loads(shot.get("params") or "{}")
        except Exception:
            p = {}
        if not isinstance(p, dict):
            p = {}
        cur = p.get("skillOverride") if isinstance(p.get("skillOverride"), dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v == "inherit":
                continue
            cur[k] = v
        p["skillOverride"] = cur
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), shot_id))
        return {"ok": True, "scope": "segment", "layers": get_layers(pid, script_id, shot_id)}
    raw = plan_store.load(pid)
    if scope == "episode":
        if not script_id:
            raise ValueError("缺少 script_id")
        eps = raw.get("epSkillSettings") if isinstance(raw.get("epSkillSettings"), dict) else {}
        eps = dict(eps)
        cur = eps.get(script_id) if isinstance(eps.get(script_id), dict) else {}
        cur = cur if isinstance(cur, dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v != "inherit":
                cur[k] = v
        eps[script_id] = cur
        raw["epSkillSettings"] = eps
    else:
        cur = raw.get("skillSettings") if isinstance(raw.get("skillSettings"), dict) else {}
        cur = dict(cur)
        for k, v in modes.items():
            cur.pop(k, None)
            if v != "inherit":
                cur[k] = v
        raw["skillSettings"] = cur
    db.set_setting("plan_" + str(pid or ""), raw)
    return {"ok": True, "scope": scope, "layers": get_layers(pid, script_id, shot_id)}


def merged_modes(layers, skills):
    out = {}
    p, e, s = layers.get("project") or {}, layers.get("episode") or {}, layers.get("segment") or {}
    for sk in skills:
        sid = sk["id"]
        m = s.get(sid) or e.get(sid) or p.get(sid) or sk.get("mode") or "auto"
        out[sid] = m if m in ("on", "off", "auto") else "auto"
    return out


def effective_settings(pid="", script_id="", shot_id=""):
    layers = get_layers(pid, script_id, shot_id)
    skills = all_skills()
    return {"modes": merged_modes(layers, skills), "layers": layers, "skills": [{"id": s["id"], "mode": merged_modes(layers, [s])[s["id"]], "default_mode": s["mode"]} for s in skills]}


# ---------------- 触发匹配 ----------------
_DIALOGUE_LINE = re.compile(r"^\s*[^\n：:]{1,12}(?:（[^）]*）|\([^)]*\))?[:：]", re.M)
_SPEAKER_TAG = re.compile(r"\((S\d+)\)")
_DUR_RE = re.compile(r"(\d+(?:\.\d+)?)")


def _dur(text):
    m = _DUR_RE.search(str(text or ""))
    try:
        return float(m.group(1)) if m else 0.0
    except Exception:
        return 0.0


def build_facts(text="", shot=None, segment=None, script=None, plan=None, task="", stage="", is_mv=False):
    shot = shot if isinstance(shot, dict) else {}
    segment = segment if isinstance(segment, dict) else {}
    parts = [str(text or "")]
    for k in ("title", "scene", "description", "dialogue", "camera", "prompt"):
        if shot.get(k):
            parts.append(str(shot.get(k)))
    if segment.get("content"):
        parts.append(str(segment.get("content"))[:4000])
    full = " ".join(parts)
    dialogue = str(shot.get("dialogue") or "")
    if not dialogue and segment.get("content"):
        # 粗判：剧本里出现对白行
        dialogue = "\n".join(_DIALOGUE_LINE.findall(segment.get("content") or "")[:6]) if _DIALOGUE_LINE.search(segment.get("content") or "") else ""
    tags = set(_SPEAKER_TAG.findall(full))
    speakers = len(tags)
    if not speakers:
        lines = [x for x in _DIALOGUE_LINE.findall(dialogue or "") if x]
        speakers = len(set(lines))
    has_dialogue = bool(dialogue.strip()) or bool(tags) or ("<d>" in full)
    fmt = str((plan or {}).get("format") or "").strip().lower()
    dur = _dur(shot.get("duration")) or _dur(segment.get("duration"))
    return {"text": full, "text_l": full.lower(), "hasDialogue": has_dialogue, "speakers": speakers,
            "format": fmt, "duration": dur, "task": str(task or ""), "stage": str(stage or "").lower(), "isMv": bool(is_mv)}


def trigger_match(skill, facts):
    trig = skill.get("triggers") or {}
    if not isinstance(trig, dict) or not trig:
        return True, ["无触发条件（启用即生效）"]
    hits = []
    low = facts.get("text_l") or ""
    if trig.get("anyKeywords"):
        h = [k for k in trig["anyKeywords"] if str(k).lower() in low]
        if not h:
            return False, []
        hits.append("命中关键词：" + "、".join(h[:4]))
    if trig.get("allKeywords"):
        miss = [k for k in trig["allKeywords"] if str(k).lower() not in low]
        if miss:
            return False, []
        hits.append("全部关键词命中")
    if trig.get("excludeKeywords"):
        bad = [k for k in trig["excludeKeywords"] if str(k).lower() in low]
        if bad:
            return False, []
    if "hasDialogue" in trig and bool(trig.get("hasDialogue")) != bool(facts.get("hasDialogue")):
        return False, []
    if trig.get("hasDialogue") is True:
        hits.append("本段有对白")
    if trig.get("minSpeakers"):
        try:
            if int(facts.get("speakers") or 0) < int(trig["minSpeakers"]):
                return False, []
            hits.append("说话人≥%d" % int(trig["minSpeakers"]))
        except Exception:
            pass
    if trig.get("formats"):
        if str(facts.get("format") or "") not in [str(x).lower() for x in trig["formats"]]:
            return False, []
        hits.append("格式=" + str(facts.get("format")))
    if trig.get("stages"):
        want = [str(x).lower() for x in trig["stages"]]
        cur = str(facts.get("stage") or "").lower()
        if not cur or cur not in want:
            return False, []
        hits.append("阶段=" + cur)
    if trig.get("minDuration"):
        if float(facts.get("duration") or 0) < float(trig["minDuration"]):
            return False, []
    if trig.get("maxDuration"):
        d = float(facts.get("duration") or 0)
        if d and d > float(trig["maxDuration"]):
            return False, []
    return True, (hits or ["触发条件满足"])


def describe_triggers(trig):
    if not isinstance(trig, dict) or not trig:
        return "无触发条件（启用即生效）"
    parts = []
    if trig.get("anyKeywords"):
        parts.append("任一关键词：" + "、".join(trig["anyKeywords"][:10]))
    if trig.get("allKeywords"):
        parts.append("全部关键词：" + "、".join(trig["allKeywords"][:10]))
    if trig.get("excludeKeywords"):
        parts.append("排除：" + "、".join(trig["excludeKeywords"][:10]))
    if "hasDialogue" in trig:
        parts.append("有对白" if trig.get("hasDialogue") else "无对白")
    if trig.get("minSpeakers"):
        parts.append("说话人≥%s" % trig["minSpeakers"])
    if trig.get("formats"):
        parts.append("格式：" + "/".join(str(x) for x in trig["formats"]))
    if trig.get("stages"):
        parts.append("编剧阶段：" + "/".join(str(x) for x in trig["stages"]))
    if trig.get("minDuration"):
        parts.append("时长≥%ss" % trig["minDuration"])
    if trig.get("maxDuration"):
        parts.append("时长≤%ss" % trig["maxDuration"])
    return "；".join(parts) or "无触发条件"


def _task_kinds(task, is_mv=False):
    """按任务决定本次可注入的 SKILL 类：prompt 类挂 base/resident/auto/scene（MV 项目加 mv）；author 只挂 author。"""
    t = str(task or "prompt").strip().lower()
    if t == "author":
        return ("author",)
    if t in _PROMPT_TASKS:
        ks = ["base", "resident", "auto", "scene"]
        if is_mv:
            ks.append("mv")
        return tuple(ks)
    return None


def _is_mv(pid="", plan=None):
    p = plan if isinstance(plan, dict) else {}
    if str(p.get("mode") or "").lower() == "mv" or str(p.get("source") or "").lower() == "mv":
        return True
    if pid:
        try:
            return bool(db.get_setting("mv_" + str(pid), None))
        except Exception:
            pass
    return False


def resolve_author(pid="", stage="script", text="", task="author"):
    """AI 编剧 / 大纲 / 写剧本 / 剧本医生：按阶段挂载 author 类 SKILL，返回 resolve 结果。"""
    return resolve(pid=pid or "", script_id="", shot_id="", text=text, task=task, stage=stage, plan={}, use_layers=bool(pid))


def resolve(pid="", script_id="", shot_id="", text="", task="prompt", stage="", shot=None, segment=None, script=None, plan=None, use_layers=True):
    """计算当前段生效的写法 SKILL：返回 sent/skipped/渲染文本/trace。
    task=prompt/prompt_fix/storyboard → base/resident/auto/scene（MV 项目额外按歌词/场景选一套 mv）；
    task=author（配合 stage=outline/script/revision…）→ 只挂 author 类。"""
    try:
        skills = all_skills()
    except Exception:
        skills = []
    layers = get_layers(pid, script_id, shot_id) if use_layers else {}
    modes = merged_modes(layers, skills)
    if plan is None and pid:
        try:
            plan = plan_store.effective(pid, script_id)
        except Exception:
            plan = {}
    is_mv = _is_mv(pid, plan)
    allowed = _task_kinds(task, is_mv)
    facts = build_facts(text=text, shot=shot, segment=segment, script=script, plan=plan, task=task, stage=stage, is_mv=is_mv)
    sent, skipped = [], []
    mv_deferred = []
    for sk in skills:
        sid = sk["id"]
        kind = sk.get("kind") or "auto"
        if allowed is not None and kind not in allowed:
            skipped.append({"id": sid, "name": sk["name"], "kind": kind, "reason": "不适用于当前任务"})
            continue
        if not sk.get("enabled", True):
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": "已停用"})
            continue
        mode = modes.get(sid) or sk.get("mode") or "auto"
        if mode == "off":
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": "已关闭"})
            continue
        if mode == "on":
            sent.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "mode": "on", "reason": "手动开启", "priority": sk.get("priority", 50), "body": sk.get("body") or "", "inject_at": sk.get("inject_at") or "system_addon"})
            continue
        if kind == "mv":
            mv_deferred.append((sk, mode))
            continue
        ok, hits = trigger_match(sk, facts)
        if ok:
            sent.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "mode": "auto", "reason": "；".join(hits), "priority": sk.get("priority", 50), "body": sk.get("body") or "", "inject_at": sk.get("inject_at") or "system_addon"})
        else:
            skipped.append({"id": sid, "name": sk["name"], "kind": sk["kind"], "reason": trigger_fail_reason(sk, facts)})
    # MV SKILL：按歌词/场景命中一套（命中词最多者优先）；都不命中时用默认叙事 MV（若未被关闭）
    if mv_deferred:
        chosen = None
        low_txt = facts.get("text_l") or ""
        for sk, _mode in mv_deferred:
            trig = sk.get("triggers") or {}
            if not trig:
                continue
            ok, hits = trigger_match(sk, facts)
            if not ok:
                continue
            score = len([k for k in (trig.get("anyKeywords") or []) if str(k).lower() in low_txt])
            if chosen is None or score > chosen[2]:
                chosen = (sk, hits, score)
        if chosen is None:
            default = next(((sk, m) for sk, m in mv_deferred if sk["id"] == DEFAULT_MV_SKILL_ID), None)
            if default:
                chosen = (default[0], ["默认 MV 写法"], 0)
        for sk, _mode in mv_deferred:
            if chosen and sk["id"] == chosen[0]["id"]:
                sent.append({"id": sk["id"], "name": sk["name"], "kind": sk["kind"], "mode": "auto", "reason": "；".join(chosen[1]), "priority": sk.get("priority", 50), "body": sk.get("body") or "", "inject_at": sk.get("inject_at") or "system_addon"})
            else:
                skipped.append({"id": sk["id"], "name": sk["name"], "kind": sk["kind"], "reason": "MV 项目按歌词/场景只选一套 MV 写法"})
    # 排序：手动开启优先，其次按优先级
    sent.sort(key=lambda x: (0 if x.get("mode") == "on" else 1, -int(x.get("priority") or 50)))
    sys_lines, user_lines, check_lines = [], [], []
    total = 0
    kept = []
    for x in sent:
        line = "- %s：%s" % (x["name"], x["body"])
        if kept and total + len(line) > SKILL_MAX_CHARS:
            skipped.append({"id": x["id"], "name": x["name"], "kind": x["kind"], "reason": "超出本次注入预算，未发送"})
            continue
        total += len(line)
        kept.append(x)
        if x.get("inject_at") == "user_guidance":
            user_lines.append(line)
        elif x.get("inject_at") == "checklist":
            check_lines.append("- [写作 SKILL · %s] %s" % (x["name"], x["body"][:120]))
        else:
            sys_lines.append(line)
    text_out = ""
    if sys_lines:
        header = "【编剧 SKILL（按阶段自动挂载，写剧本 / 诊断修订时遵守）】" if str(task or "") == "author" else "【写法 SKILL（本段已启用/触发，必须遵守）】"
        text_out = header + "\n" + "\n".join(sys_lines)
    return {
        "task": task,
        "stage": str(stage or ""),
        "facts": {"hasDialogue": facts["hasDialogue"], "speakers": facts["speakers"], "format": facts["format"], "duration": facts["duration"], "stage": facts.get("stage") or "", "isMv": bool(is_mv)},
        "sent": [{k: v for k, v in x.items() if k not in ("body",)} for x in sent],
        "skipped": skipped,
        "text": text_out,
        "user_text": ("\n".join(user_lines)) if user_lines else "",
        "checklist": check_lines,
        "chars": len(text_out),
        "modes": modes,
        "layers": layers,
    }


def trigger_fail_reason(skill, facts):
    trig = skill.get("triggers") or {}
    if not isinstance(trig, dict) or not trig:
        return "未触发"
    if trig.get("anyKeywords"):
        return "未命中关键词"
    if "hasDialogue" in trig:
        return "需要%s" % ("对白" if trig.get("hasDialogue") else "无对白")
    if trig.get("formats"):
        return "仅适用格式：" + "/".join(str(x) for x in trig["formats"])
    if trig.get("stages"):
        return "仅适用阶段：" + "/".join(str(x) for x in trig["stages"])
    if trig.get("minSpeakers"):
        return "说话人数不足"
    return "触发条件未满足"


def receipt(result):
    return {
        "at": _now(),
        "version": SPEC_VERSION,
        "sent": [{"id": x.get("id"), "name": x.get("name"), "kind": x.get("kind"), "mode": x.get("mode")} for x in (result.get("sent") or [])],
        "skipped": len(result.get("skipped") or []),
    }
