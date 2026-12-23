"""AI 创作台 · 内置精选预设包（结构化）。

每条：id, cat, name, desc, prompt, tags（写法配方自动匹配用）, 可选 per_sec / floor_sec / negative。
本文件只提供出厂预设；用户在预设库里的修改/自定义另存于 settings.rules.presets。
"""

_ITEMS = []


def _add(cat, name, desc, prompt, tags=None, per_sec=None, floor_sec=None, negative=None):
    it = {
        "id": "bp_%03d" % (len(_ITEMS) + 1),
        "cat": cat,
        "name": name,
        "desc": desc,
        "prompt": prompt.strip(),
        "tags": list(tags or []),
        "builtin": True,
    }
    if per_sec is not None:
        it["per_sec"] = per_sec
    if floor_sec is not None:
        it["floor_sec"] = floor_sec
    if negative:
        it["negative"] = negative.strip()
    _ITEMS.append(it)


# ---------------- 内容模式 ----------------
_add("内容模式", "强冲突爽剧", "冲突前置，钩子密集", "冲突前置：开场 3 秒进入矛盾；每段结尾留强钩子或反转；爽点/打脸节点密集，节奏明快不拖沓；对白短促有力。", ["逆袭", "打脸", "爽", "冲突", "反转", "退婚"])
_add("内容模式", "悬疑反转", "线索误导与结尾反转", "每段抛出一条线索并留一处可疑细节；中段制造误导，结尾反转或揭开新疑点；避免提前解释真相。", ["悬疑", "推理", "线索", "反转", "凶手", "秘密"])
_add("内容模式", "甜宠轻喜", "高甜互动 + 轻喜节奏", "男女主互动高甜、对白俏皮，带轻喜剧反应镜头；冲突不过夜，结尾留甜点或误会钩子。", ["甜", "宠", "恋爱", "喜欢", "心跳", "搞笑"])
_add("内容模式", "复仇逆袭", "压抑—蓄力—爆发", "先压迫再蓄力最后爆发：前半段让主角处于劣势，关键节点反击打脸；情绪反差要大，结尾留更大目标。", ["复仇", "逆袭", "憋屈", "打脸", "翻身", "羞辱"])
_add("内容模式", "古风仙侠", "仙侠世界观与法术表现", "台词与称谓符合古风仙侠；法术/灵力/魂魄等特效要有明确光影与粒子形态；保持宗门、法宝、境界用词一致。", ["仙侠", "古风", "修", "仙", "灵力", "法术", "宗门", "剑"])
_add("内容模式", "都市职场", "目标清晰、对话锋利", "强目标强对手：对话带试探和锋刃，办公室/会议/饭局等场景细节真实；用行动而非旁白交代身份。", ["都市", "职场", "总裁", "公司", "会议", "合同", "老板"])
_add("内容模式", "末世生存", "资源紧张与危机递进", "突出环境危险、资源稀缺与生存抉择；每一段升级一次威胁；人物反应真实克制，避免轻浮搞笑。", ["末世", "丧尸", "生存", "灾难", "避难", "废墟", "危机"])
_add("内容模式", "解说叙事", "旁白推动 + 高信息密度", "以旁白推进信息，保留原文关键对白不改写；画面信息密度高，每句旁白都对应可拍的具体画面或动作。", ["解说", "旁白", "纪录", "历史", "科普", "故事"])
_add("内容模式", "广告种草 30s", "痛点→卖点→行动号召", "结构：前 3 秒痛点/好奇 → 产品登场 → 2–3 个卖点演示（使用动作+细节特写）→ 收尾行动号召；语气真诚不夸张。", ["广告", "产品", "种草", "带货", "品牌", "卖点", "开箱"])

# ---------------- 美学风格（结构化：光学/色彩/布光/材质/声景/构图 + 英文关键词） ----------------
_add("美学风格", "冷冽悬疑", "冷调低饱和 · 雨夜霓虹", "光学胶片：35mm 变形宽银幕压缩感，细腻胶片颗粒，浅景深\n色彩影调：青蓝低饱和，冷白高光，暗部偏墨绿\n布光光源：以路灯/窗光/霓虹作侧逆光，勾出轮廓，保留自然阴影\n材质细节：湿润地面反光、玻璃水痕、金属冷光\n声景设计：雨声、远处车流、低频环境嗡鸣；不强行加配乐\n构图景别：克制居中或三分法，留白与遮挡制造压迫\n英文关键词：cold teal-and-blue palette, low saturation, rain-slick streets, neon rim light, film grain, anamorphic flare, moody shadows", ["悬疑", "冷", "雨", "夜", "暗", "紧张", "凶案"])
_add("美学风格", "暖调治愈", "暖金阳光 · 柔焦柔光", "光学胶片：柔和浅景深，轻微柔焦与暖色光晕\n色彩影调：暖金、奶油白、浅木色，低对比高通透\n布光光源：清晨/黄昏自然侧逆光，柔和阴影\n材质细节：棉麻、木纹、热饮蒸汽、植物细节\n声景设计：鸟鸣、风声、轻环境音；轻柔配乐可留白\n构图景别：中景/近景为主，舒展留白，缓慢推镜\n英文关键词：warm golden hour light, soft haze, pastel cream tones, gentle backlight, shallow depth of field, cozy healing atmosphere", ["温暖", "治愈", "阳光", "黄昏", "清晨", "家", "校园", "甜"])
_add("美学风格", "史诗玄幻", "宏大场景 · 体积光 · 粒子", "光学胶片：广角大景深与仰拍透视，宏阔空间感\n色彩影调：高对比、金青撞色、暗部厚重\n布光光源：体积光束、逆光剪影、天光透射\n材质细节：云尘粒子、衣袂翻飞、石质/金属纹理\n声景设计：风雷、低频震动、合唱氛围音\n构图景别：大全景+仰拍+环绕运镜，主体压小显气势\n英文关键词：epic fantasy scale, volumetric god rays, dramatic low-angle wide shot, floating particles, high contrast, cinematic grandeur", ["玄幻", "仙", "史诗", "大战", "宏", "能量", "法术", "神"])
_add("美学风格", "赛博霓虹", "青紫霓虹 · 雨夜科技", "光学胶片：广角轻微畸变，镜面反射多层次\n色彩影调：青紫/洋红霓虹，高饱和，高光溢出\n布光光源：霓虹招牌、全息屏、雨夜反光地面\n材质细节：湿润金属、玻璃幕墙、电路与广告字幕元素\n声景设计：合成低频、电流声、城市回声\n构图景别：低机位仰拍、纵深街景、框架构图\n英文关键词：cyberpunk neon palette, magenta and cyan glow, rainy reflective streets, holographic signage, futuristic city, cinematic blade-runner mood", ["赛博", "未来", "科技", "霓虹", "城市", "机械", "AI"])
_add("美学风格", "东方诗意写实", "胶片写实 · 青墨留白", "光学胶片：35mm 胶片颗粒，中长焦压缩，克制光晕\n色彩影调：青墨低饱和，暖金点缀，层次含蓄\n布光光源：原场景自然光形成柔和明暗与侧逆轮廓\n材质细节：自然肤质、布料织纹、木质竹帘、雨雾水汽\n声景设计：安静环境、衣袂细响、远处水声，留白优先\n构图景别：中远景留白、侧影层次、缓慢横移或轻推\n英文关键词：eastern poetic realism, 35mm film grain, ink-wash muted teal palette, soft natural backlight, restrained composition, atmospheric mist", ["古风", "诗意", "东方", "江湖", "山水", "雨", "书院"])
_add("美学风格", "民国冷灰", "冷灰低反差纪实", "光学胶片：50mm 纪实视角，深景深，历史照片质感\n色彩影调：冷灰低反差，棕黑与米白\n布光光源：阴天散射光/昏黄汽灯，层次克制\n材质细节：旧砖墙、木质门窗、旗袍呢料、泛黄纸张\n声景设计：风声、旧城环境声、留声机质感配乐\n构图景别：平视中景、对称街景、群像站位讲究\n英文关键词：republic-era China, desaturated cold gray tones, documentary photography, overcast soft light, vintage textures, historical realism", ["民国", "旧上海", "复古", "年代", "旗袍", "老街"])
_add("美学风格", "黑色电影硬光", "高对比黑白 · 硬阴影", "光学胶片：黑白高反差，35mm 颗粒，广角压迫\n色彩影调：黑白为主，深黑与银灰高光\n布光光源：单一硬光切出脸部明暗，长阴影，百叶窗光条\n材质细节：烟雾、湿风衣、镜面反光\n声景设计：低沉爵士、雨声、脚步回声\n构图景别：低机位斜构图、门框剪影、特写眼神\n英文关键词：film noir, high contrast black and white, hard key light, venetian blind shadows, smoke-filled room, low angle silhouette", ["黑色电影", "黑白", "侦探", " noir", "阴影", "硬汉"])
_add("美学风格", "清新日系", "高明度 · 淡雅通透", "光学胶片：高通透柔光，浅景深，细腻干净\n色彩影调：高明度低饱和，青白、米色、淡蓝\n布光光源：窗边自然光、逆光发丝光、柔和阴影\n材质细节：白衬衫、木地板、玻璃杯水光、绿植\n声景设计：蝉鸣、风铃、街道环境声，安静清澈\n构图景别：平视中近景、留白构图、轻微手持呼吸感\n英文关键词：Japanese fresh style, airy high-key light, pastel cyan and cream tones, soft window light, clean minimal composition, gentle film look", ["日系", "清新", "校园", "夏天", "初恋", "白衬衫"])
_add("美学风格", "国漫赛璐璐", "动画赛璐璐 · 干净线条", "渲染方式：二维国漫赛璐璐上色，干净线稿，色块明快\n光影：轮廓光+两段式阴影，高光简洁\n色彩影调：高明度、清爽撞色，人物肤色通透\n材质细节：布料褶皱线条利落，特效用清晰色块与速度线\n声景设计：动画感环境音与干净对白\n构图景别：动感斜构图、夸张透视、人物表情清晰\n英文关键词：Chinese donghua cel-shaded style, clean lineart, flat vivid colors, two-tone shading, dynamic anime composition, crisp rim light", ["国漫", "动画", "二次元", "赛璐璐", "漫画"])
_add("美学风格", "暗黑哥特", "低照度 · 烛光 · 华丽暗调", "光学胶片：大光圈浅景深，暗角压迫\n色彩影调：墨黑、暗红、古金，低明度\n布光光源：烛火/壁灯局部暖光，大片冷暗阴影\n材质细节：丝绒、雕花木、铁艺、灰尘与蛛网\n声景设计：远处钟声、木头吱呀、低声回响\n构图景别：仰拍建筑感、门廊纵深、对称压迫\n英文关键词：dark gothic aesthetic, candlelit low-key lighting, deep crimson and black palette, ornate textures, eerie shadow play, baroque atmosphere", ["暗黑", "哥特", "古堡", "恐怖", "神秘", "吸血鬼"])
_add("美学风格", "复古胶片 90s", "90 年代胶片 · 暖黄颗粒", "光学胶片：90 年代 35mm 胶片质感，明显颗粒，轻微漏光\n色彩影调：暖黄、橘红、青绿阴影，褪色感\n布光光源：自然光+白炽灯，高光柔和不刺眼\n材质细节：旧电视、磁带、花衬衫、街边招牌\n声景设计：环境底噪、模拟收音机质感\n构图景别：手持纪实构图、中景为主、生活化\n英文关键词：90s vintage film look, warm amber tones, heavy grain, light leaks, retro nostalgic street, soft halation", ["复古", "90年代", "怀旧", "胶片", "老照片"])
_add("美学风格", "纪实手持", "真实跟拍 · 现场光", "光学胶片：手持跟拍轻微晃动，广角现场感\n色彩影调：自然真实，不过度调色\n布光光源：现场现有光，允许高光溢出与暗部噪点\n材质细节：真实皮肤纹理、汗渍、灰尘、运动模糊\n声景设计：现场同期声、呼吸声、人群环境声\n构图景别：跟随中景+反应特写，快速摇镜\n英文关键词：documentary handheld camera, natural available light, raw realistic texture, slight motion blur, candid framing, gritty realism", ["纪实", "真实", "跟拍", "新闻", "现场", "纪录"])

# ---------------- 提示词预设 ----------------
_add("提示词预设", "短剧钩子开头", "首 3 秒抓人", "开头 3 秒内必须给强冲突、异常画面或悬念动作，不要用空镜/风景慢开场；第一句就写清主体与正在发生的事。", ["短剧", "开场", "钩子"])
_add("提示词预设", "镜头语言强化", "构图与运镜写具体", "每个镜头写清景别、机位角度与一种主要运镜（推/拉/摇/移/跟/环绕/固定）；用前景-中景-背景层次与引导线构图，避免抽象形容词。", ["镜头", "运镜", "构图"])
_add("提示词预设", "情绪氛围强化", "光影与色彩服务情绪", "用光线方向、色温、明暗对比与空气介质（雨雾烟尘）表达情绪；情绪变化时给对应特写与节奏变化。", ["情绪", "氛围", "悲伤", "愤怒", "紧张"])
_add("提示词预设", "英文电影感写法", "词数适中 · 画面具体", "英文为主，句子短、动词具体；按时间顺序写镜头与动作，使用电影摄影术语（wide shot, close-up, dolly, pan, rack focus, backlight）而不是空洞形容词。", ["电影", "英文"], per_sec=22, floor_sec=16)
_add("提示词预设", "精简快节奏", "短句快切 · 控制词数", "把提示词写得紧凑：短句、强动词、每个镜头只保留 1 个主要动作和 1 个运镜；优先保证信息完整而不是堆词。", ["快", "节奏", "短"], per_sec=15, floor_sec=11)
_add("提示词预设", "丰沛细节写法", "细节与质感丰富", "在不新增剧情事实的前提下，补充材质、光影、声音、微表情与动作细节，让每个镜头画面饱满可执行。", ["细节", "质感"], per_sec=28, floor_sec=20)
_add("提示词预设", "对白正反打", "说话人清晰 · 反应镜头", "有对白时写清谁在说（说话人编号/名称）、口型与表情、听话人的反应镜头；正反打保持视线方向一致，不跳轴。", ["对白", "台词", "说", "对话", "喊", "问", "回答"])
_add("提示词预设", "空镜留白", "无人环境镜头写全", "空镜只写环境、天气、光线与细微动态（风、雨、灰尘、灯光闪烁），不添加人物与对白，用于情绪停顿或转场。", ["空镜", "无人", "环境", "夜", "清晨", "雪", "雨"])
_add("提示词预设", "动作打斗高燃", "动作分解 + 冲击感", "打斗按动作分解：起势—出手—命中—收势，写清身体朝向、受力反应、镜头跟随与速度感；可用慢动作强调关键一击，但不写血腥细节。", ["打", "斗", "战", "拳", "踢", "剑", "追", "冲", "摔"])
_add("提示词预设", "产品广告特写", "产品细节与使用演示", "产品出场要有清晰完整外观，随后给卖点细节特写（材质、按键、出水/出光/使用动作）；画面干净，背景不抢主体。", ["产品", "广告", "品牌", "买", "喝", "用", "展示"])
_add("提示词预设", "慢镜头高光", "关键瞬间慢放", "只在关键情绪或动作命中瞬间使用慢动作，并写清慢放时的环境细节（粒子、衣摆、水花、发丝）与镜头推进。", ["慢动作", "高光", "瞬间", "击"])

# ---------------- 镜头编排 ----------------
_add("镜头编排", "推拉摇移组合", "一镜内运镜编排", "一个镜头内最多组合两种运镜：如先缓慢推近再轻微横摇，起止都要有画面落点（落在人物表情或关键道具上）。", ["推进", "推", "特写"])
_add("镜头编排", "一镜到底衔接", "长镜头跟随", "连续长镜头跟随主体移动，保持人物在画面中的位置与运动连贯，避免无动机切镜；用前景遮挡自然过渡。", ["跟", "走", "跑", "走廊", "长镜头"])
_add("镜头编排", "快切节奏", "短镜头高密度", "每个镜头 1–2 秒，按动作/对白节拍快速切换景别；关键台词或打脸瞬间给特写停顿半拍再切走。", ["快", "切", "节奏", "紧张"])
_add("镜头编排", "正反打对话", "过肩正反打", "对话用双人过肩正反打，保持 180 度轴线；先给关系双人镜头，再进单人近景，插入听话人微表情。", ["对话", "说", "谈", "问"])
_add("镜头编排", "升降跟拍", "高度变化表达权力", "用升降镜头或低机位仰拍/高机位俯拍表现人物地位与压迫感；升降速度与情绪变化同步。", ["高", "低", "压迫", "气势", "站起"])
_add("镜头编排", "环绕运镜", "环绕主体强调情绪", "镜头围绕主体缓慢环绕半圈，背景随运动产生视差；适合对峙、顿悟或高光时刻，不全程使用。", ["环绕", "对峙", "转身", "觉醒", "高光"])

# ---------------- 镜头与连续性 ----------------
_add("镜头与连续性", "固定轴线规则", "不跳轴", "同一场戏保持人物朝向与视线方向一致，遵守 180 度轴线；位置变化用可见动作或过渡镜头交代。", ["对话", "对峙", "一起", "两个人"])
_add("镜头与连续性", "连续动作衔接", "动作接剪", "相邻镜头用同一动作切（抬手、转身、推门、落座），动作方向与速度匹配，保证运动连续。", ["动作", "接", "连续", "转身", "推门"])
_add("镜头与连续性", "服化道一致", "同一场戏造型不变", "同一场戏内人物服装、发型、配饰、手持道具、场景陈设与光线方向保持一致；特写前先给交代镜头。", ["衣服", "穿", "服装", "场景"])
_add("镜头与连续性", "视线匹配", "看的方向要对", "A 看 B 的镜头与 B 的反应镜头视线高度和方向要匹配；插入主观视角时位置与前一镜头建立的空间关系一致。", ["看", "望", "盯", "眼神", "视线"])
_add("镜头与连续性", "光线时间一致", "同一场时间不跳", "同一场戏保持时间与光源一致（白天/夜晚/室内灯光色温不跳变）；跨时间用可见转场或字幕交代。", ["夜", "白天", "黄昏", "灯", "光"])

# ---------------- 动作强度 ----------------
_add("动作强度", "克制写实", "低动作幅度", "动作克制写实：小幅手势、真实呼吸与重心变化，打斗以推搡/擒拿/卸力为主，不夸张飞天。", ["克制", "写实"])
_add("动作强度", "强动作打斗", "高速武打", "动作幅度大、速度感强：连续进攻、格挡、翻身、踢击，镜头跟随快速移动，扬尘与衣摆动感明显。", ["打", "斗", "战", "拳", "追"])
_add("动作强度", "慢动作高光", "关键瞬间", "关键瞬间慢动作定格：动作定格在命中前/瞬间，粒子与衣摆缓慢飘动，镜头缓慢推进突出表情。", ["高光", "瞬间", "慢"])
_add("动作强度", "玄幻大招", "法术/能量爆发", "玄幻大招：蓄力（光纹/气流）→ 释放（能量冲击波/粒子放射）→ 余波（烟雾与光线回弹），动作与特效节奏同步。", ["法术", "灵力", "大招", "仙", "神", "能量", "技能"])
_add("动作强度", "追逐奔跑", "移动与呼吸感", "追逐镜头用手持侧跟与前后跟拍，突出喘息、脚步与障碍穿越；切换景别保持奔跑方向一致。", ["追", "跑", "逃", "奔"])

# ---------------- 武学流派 ----------------
_add("武学流派", "太极柔劲", "以柔克刚", "动作圆融缓慢，借力卸力、四两拨千斤；招式走弧线，重心低稳，衣袖随动作流畅摆动。", ["太极", "柔", "掌"])
_add("武学流派", "少林刚猛", "硬桥硬马", "拳脚刚猛直接，马步扎实，出招有破风声与落点震动感；动作短促有力，节奏干脆。", ["拳", "少林", "刚"])
_add("武学流派", "剑修飘逸", "剑意凌然", "身法轻盈，剑招走直线与弧线结合，剑光/剑气拖尾清晰；衣袂发丝随风而动，姿态挺拔。", ["剑", "修", "仙", "御剑"])
_add("武学流派", "刺客轻盈", "无声贴近与爆发", "潜行时重心压低、脚步无声；出手瞬间爆发，动作简洁直取要害，镜头贴近跟随。", ["刺", "杀", "潜", "暗"])
_add("武学流派", "拳击格斗", "现代格斗", "现代拳击/格斗动作：步法灵活、出拳组合、闪避与格挡有真实受力反馈，呼吸与汗水细节明显。", ["拳击", "格斗", "拳", "现代"])

# ---------------- 镜头衔接 ----------------
_add("镜头衔接", "尾帧接首帧", "无缝衔接", "新镜头起始画面承接上一镜头最后一帧：人物位置、朝向、动作阶段与光线方向保持连续，再开始新动作。", ["接", "连续", "续"])
_add("镜头衔接", "同场景连续", "连贯光线", "同一场景延续：保持陈设、光源色温与人物站位一致；用景别变化推进节奏而不是换场景。", ["同场景", "房间", "室内"])
_add("镜头衔接", "动作接剪", "动作延续切镜", "在动作进行中切镜：下一镜头从同一动作的中后段开始，速度方向匹配，形成流畅动作流。", ["动作", "接"])
_add("镜头衔接", "空镜过渡", "用环境镜头换场", "用 1 个无人环境空镜做时间/空间过渡（天色、天气、光线变化暗示时间流逝），再接新场景人物。", ["转场", "换", "空镜", "时间"])
_add("镜头衔接", "转场黑场", "时间跳跃", "用短暂黑场/淡出淡入表达时间跳跃；前后两镜服装、光线与状态有明显合理变化。", ["黑场", "时间", "之后", "后来"])

# ---------------- 默认写作纪律 ----------------
_add("默认写作纪律", "剧本格式统一", "场景-动作-对白", "剧本格式统一：场景标题、时间地点、动作描述、角色对白分段清晰；不把摄影参数写进剧本正文。", ["格式"])
_add("默认写作纪律", "人物称呼一致", "不换名", "角色姓名与称呼全剧一致，动作与对白归属清晰；不使用「他/她」造成歧义。", ["称呼", "人物"])
_add("默认写作纪律", "钩子结尾", "每集留悬念", "每集结尾保留悬念、反转或未完成动作作为钩子；禁止平淡总结式收尾。", ["钩子", "结尾"])
_add("默认写作纪律", "对白口语化", "短句有潜台词", "对白像真人说话：短句、有停顿和情绪，避免解释性书面语；用潜台词与动作代替直白说明。", ["对白", "台词"])
_add("默认写作纪律", "画面可拍", "不要写不可拍内容", "只写可被镜头拍出来的动作、表情、环境与声音；不写内心分析、背景设定旁白或无法视觉化的抽象概念。", ["画面", "拍"])

# ---------------- 局部色调 ----------------
_add("局部色调", "冷蓝夜景", "青蓝冷调", "夜景统一冷蓝青调，高光偏青白，暗部偏深蓝，肤色保留自然不泛灰。", ["夜", "冷", "蓝"])
_add("局部色调", "暖金黄昏", "金色时刻", "黄昏统一暖金色侧逆光，长阴影，高光柔和不刺眼，空气带轻微暖雾。", ["黄昏", "夕阳", "暖", "金"])
_add("局部色调", "高对比黑白", "硬朗", "高对比黑白影调，深黑与亮白分明，硬光塑形，保留皮肤与布料纹理。", ["黑白", "硬"])
_add("局部色调", "青绿冷调", "医院/实验室冷感", "青绿色冷调，冷白顶光，金属与玻璃反光偏绿，氛围专业冷静。", ["医院", "实验", "办公", "冷"])
_add("局部色调", "霓虹洋红", "夜店/赛博洋红", "洋红与青紫霓虹主导，高饱和，雨夜反光地面倒映灯牌色彩。", ["霓虹", "夜店", "赛博"])

# ---------------- 资产卡模板 ----------------
_add("资产卡模板", "人物四视图", "角色设定四视图", "人物设定图：同一角色的正面、侧面、背面、四分之三侧全身站姿四视图并排，统一中性浅灰背景，中景全身，服装发型配饰一致，写实电影质感，不带文字与边框。", ["人物", "角色", "CHR"])
_add("资产卡模板", "场景母版", "场景空镜母版图", "场景母版图：该地点无人空镜，广角展示完整空间结构、主要陈设、时间天气与光线方向，画面干净无人物、无文字、无水印。", ["场景", "SCN"])
_add("资产卡模板", "道具卡", "道具单件展示", "道具设定图：单件道具居中摆放，正面略俯视，浅灰纯色背景，柔和棚拍光，材质与细节清晰，无人物、无文字。", ["道具", "PRP"])
_add("资产卡模板", "视觉特效卡", "特效形态参考", "视觉特效参考图：纯黑/深色背景上展示该特效的形态、颜色、粒子与光效层次，中心单主体，无人物无文字，便于合成参考。", ["特效", "VFX"])
_add("资产卡模板", "音色卡", "音色说明卡", "音色素材卡：描述该角色声线特征（年龄感、音色冷暖、语速、口音、情绪基线），无需生成图片。", ["音色", "AUD"])

# ---------------- 资产图片参数 ----------------
_add("资产图片参数", "人物半身设定", "正面半身 · 干净背景", "出图参数建议：人物正面半身、中性浅灰背景、柔光、3:4 竖构图，保留完整发型与肩部服饰细节。", ["人物"])
_add("资产图片参数", "场景空镜 16:9", "横屏空镜 · 广角", "出图参数建议：16:9 横屏、广角空镜、无人物、展示主要空间区域与光线方向。", ["场景"])
_add("资产图片参数", "道具居中白底", "居中 · 白底 · 细节清晰", "出图参数建议：1:1 方形、道具居中、浅色纯背景、柔和棚拍光、边缘完整不裁切。", ["道具"])
_add("资产图片参数", "特效黑底", "深黑底 · 高对比", "出图参数建议：16:9 或 1:1、纯黑背景、高对比发光、粒子清晰，主体居中。", ["特效"])

# ---------------- 资产细节优化 ----------------
_add("资产细节优化", "人物外貌细节", "固定年龄发型服饰", "人物描述补充：年龄段、脸型、发型发色、服装款式与颜色、配饰、体型气质；保持原设定数字与颜色不变。", ["人物", "角色"])
_add("资产细节优化", "服装材质", "布料与磨损质感", "补充服装材质（棉麻/丝绸/皮革/盔甲）、褶皱与磨损细节，颜色描述具体，便于跨镜头保持一致。", ["服装", "衣"])
_add("资产细节优化", "场景环境细节", "时间天气+陈设+光源", "场景描述补充：时间、天气、季节、地面材质、主要陈设、光源方向与色温、空气介质（雾/尘/雨）。", ["场景", "环境"])
_add("资产细节优化", "道具材质", "材质尺寸与磨损", "道具描述补充：材质、尺寸比例、颜色、表面纹理与使用痕迹，避免与其他道具混淆。", ["道具"])
_add("资产细节优化", "特效形态", "颜色形态与运动", "特效描述补充：颜色、形态（火焰/流光/裂纹/粒子）、发光层次、运动方向与消散方式。", ["特效"])

# ---------------- 资产卡负面词 ----------------
_add("资产卡负面词", "人物负面", "避免畸形与塑料感", "deformed hands, extra fingers, fused limbs, plastic skin, waxy face, blurry face, asymmetric eyes, inconsistent identity, text, watermark, logo", [], negative="deformed hands, extra fingers, fused limbs, plastic skin, waxy face, blurry face, inconsistent identity, text, watermark, logo")
_add("资产卡负面词", "场景负面", "避免杂乱与变形", "distorted architecture, warped lines, melting walls, cluttered composition, overexposed, low quality, people, text, watermark", [], negative="distorted architecture, warped lines, melting walls, cluttered composition, overexposed, low quality, people, text, watermark")
_add("资产卡负面词", "道具负面", "避免融化与失真", "melting object, broken geometry, wrong scale, floating object, low detail, duplicate object, text, watermark", [], negative="melting object, broken geometry, wrong scale, floating object, low detail, duplicate object, text, watermark")
_add("资产卡负面词", "特效负面", "避免脏乱与遮挡", "muddy colors, over-bloomed glow, noisy particles, cropped effect, random objects, text, watermark", [], negative="muddy colors, over-bloomed glow, noisy particles, cropped effect, random objects, text, watermark")
_add("资产卡负面词", "通用质量负面", "清晰度与结构", "lowres, blurry, jpeg artifacts, bad anatomy, bad proportions, extra limbs, cropped, worst quality, low quality, text, watermark, logo", [], negative="lowres, blurry, jpeg artifacts, bad anatomy, bad proportions, extra limbs, cropped, worst quality, low quality, text, watermark, logo")

# ---------------- 写法配方（按镜头文本关键词自动挑 top3 注入） ----------------
_SNIPS = [
    ("慢推聚焦", "人物情绪特写时用", "slow dolly-in toward the subject's face, shallow depth of field, subtle breathing motion, soft key light on the eyes", ["特写", "情绪", "脸", "眼神", "哭", "笑"]),
    ("手持跟拍", "走动/追逐时用", "handheld tracking shot following the subject from behind, slight camera shake, natural motion blur, steady rhythm", ["走", "跑", "追", "跟", "逃"]),
    ("低机位仰拍", "突出气势/压迫", "low-angle shot looking up at the subject, strong vertical lines, dramatic backlight, imposing presence", ["站起", "压迫", "气势", "俯视", "高位", "王者"]),
    ("过肩正反打", "双人对话用", "over-the-shoulder shot reverse shot, consistent eyeline, shallow focus on the speaker, listener reaction in foreground", ["说", "问", "对话", "谈", "回答"]),
    ("缓慢横移", "展示空间/氛围", "slow lateral tracking shot revealing the space, foreground parallax, layered depth, steady framing", ["房间", "大厅", "街道", "走廊", "场景"]),
    ("环绕半圈", "对峙/高光时刻", "camera orbits slowly around the subject, background parallax, rim light tracing the silhouette, dramatic focus", ["对峙", "转身", "觉醒", "高光", "包围"]),
    ("雨夜反光", "雨夜氛围", "rain-slick pavement reflecting neon light, wet hair and clothing, droplets in backlight, cool teal shadows", ["雨", "夜", "湿", "霓虹"]),
    ("逆光剪影", "出场/神秘感", "backlit silhouette with rim light, soft haze, slow reveal of facial details as the subject steps forward", ["出场", "出现", "背影", "光"]),
    ("烟雾层次", "玄幻/战斗余波", "layered smoke and dust drifting through volumetric light, particles catching the backlight, slow atmospheric movement", ["烟", "雾", "尘", "能量", "爆"]),
    ("闪电冷暖对比", "高潮/ thunder", "dramatic lightning flash cutting through dark sky, cold blue shadows with warm practical lights, high contrast", ["雷", "闪电", "天", "变天", "雨"]),
    ("动作冲击定格", "命中瞬间", "impact freeze frame at the moment of contact, slight camera shake, debris and fabric particles suspended in air", ["打", "击", "拳", "踢", "撞", "摔"]),
    ("剑光拖尾", "剑修/武器特写", "glowing sword arc with clean motion trail, sparks at the edge, crisp metallic glint, dynamic diagonal composition", ["剑", "刀", "斩", "劈"]),
    ("水花飞溅", "水边/酒水", "water splashing in slow motion, droplets frozen in backlight, ripples and reflections on the surface", ["水", "酒", "杯", "河", "海", "泼"]),
    ("火焰升腾", "火/炉/燃烧", "flames rising with ember particles, warm flickering light on faces, thick smoke curling upward", ["火", "烧", "炉", "燃"]),
    ("风吹衣袂", "风/古风出场", "wind lifting robes and hair, fabric rippling slowly in the frame, dust drifting across the ground, heroic stillness", ["风", "衣", "袍", "袖", "站"]),
    ("电梯密闭", "电梯戏", "tight framing inside a small elevator, overhead fluorescent light, reflective metal walls, subtle tension in micro-expressions", ["电梯", "密闭"]),
    ("车河俯瞰", "城市夜景", "high aerial shot over the city, streams of car lights forming glowing rivers, dark buildings with scattered windows", ["城市", "夜景", "楼", "俯瞰", "车"]),
    ("天台远眺", "天台/高处", "wide shot on a rooftop at night, city lights far below, wind moving clothing, lone subject near the parapet", ["天台", "楼顶", "高处", "边缘"]),
    ("镜面倒影", "镜子/身份翻转", "subject facing a mirror, dual reflection framing, cold light separating real and reflected image, slow rack focus", ["镜", "倒影", "审视", "脸"]),
    ("门缝光线", "偷听/推门", "thin beam of light through a half-open door, silhouetted figure peeking, shallow focus on the door gap", ["门", "推", "缝", "偷"]),
    ("冷暖对切", "情绪转折", "cut between warm interior close-up and cold exterior wide shot, strong color contrast to mark emotional turn", ["转身", "离开", "决定", "变"]),
    ("指尖特写", "细节/紧张", "extreme close-up of fingertips tapping, hovering or gripping, shallow focus, subtle shadow rhythm", ["手", "指", "握", "手机", "短信"]),
    ("酒杯碰响", "酒局/对峙", "close-up glasses clinking, amber liquid swirling, reflections of faces in the glass, shallow depth", ["酒", "杯", "干杯", "碰"]),
    ("人群穿行", "街头/大厅", "subject walking through a moving crowd, shallow focus keeping the subject sharp, background blur of people", ["人群", "大厅", "街", "走"]),
    ("落日剪影", "黄昏收尾", "wide silhouette against a golden sunset sky, long shadows stretching on the ground, warm haze", ["黄昏", "落日", "夕阳", "晚"]),
    ("清晨窗光", "清晨/醒来", "soft morning light through window curtains, dust motes floating, slow pan across a quiet room", ["清晨", "醒", "窗", "阳光"]),
    ("镜头虚焦转实", "顿悟/揭晓", "rack focus from blurred foreground to sharp subject, revealing a key detail or expression", ["发现", "明白", "震惊", "揭"]),
    ("速度线冲刺", "高速移动", "speed lines and motion blur streaking across the frame as the subject rushes forward, dynamic low angle", ["冲", "奔", "疾", "闪"]),
    ("战斗余波", "大招之后", "aftermath of a powerful strike: floating dust, drifting robes, cracked ground, slow settling motion, lingering glow", ["余波", "散", "裂", "震"]),
    ("凝视定格", "结尾定帧", "held close-up on the subject's eyes, micro-expression shift, background softly falling out of focus", ["盯", "凝视", "眼神", "定"]),
]

for _name, _desc, _prompt, _tags in _SNIPS:
    _add("写法配方", _name, _desc, _prompt, _tags)

# ---------------- 模型专用写法预设（按目标模型自动过滤） ----------------
def _addm(cat, name, desc, prompt, models, tags=None, negative=None, per_sec=None):
    _add(cat, name, desc, prompt, tags, per_sec=per_sec, negative=negative)
    _ITEMS[-1]["models"] = list(models or [])

_addm("模型专用", "HappyWan 时间轴多镜写法", "阿里 HappyWan：中文时间轴多镜头（约 45s）", "按时间轴分段写多镜头（如 0-3 秒 / 3-7 秒 / 7-12 秒…），每段写清：景别与运镜、主体及连续动作、环境与光线、声音或对白；镜头之间动作与空间连续，总时长不超过 45 秒。", ["happywan"], ["多镜", "长视频", "分镜"])
_addm("模型专用", "影视级中文画面描述", "通用中文模型：具体画面与镜头", "用中文具体描写画面：主体外貌服饰、动作细节、景别角度、运镜、光线方向与色温、环境材质与氛围；每个镜头只写一个主要动作，避免“震撼”“大片感”等抽象词。", ["happywan", "wan", "seedance", "kling", "hailuo", "vidu", "jimeng"])
_addm("模型专用", "万相中文电影描述", "通义万相：电影化中文描述", "用通义万相偏好的电影化中文描述：主体与动作在前，随后是镜头景别/运动、环境、光线与质感；语句通顺连贯，避免英文标签与平台参数。", ["wan"])
_addm("模型专用", "即梦分时镜头", "即梦 Seedance：中文分时镜头句", "按镜头时间点逐句写：`镜头1（0-3s）：…`；明确主体连续动作、景别与运镜、环境光影；动作过程写完整，避免抽象词、英文参数与 Markdown。", ["seedance"])
_addm("模型专用", "可灵简洁结构", "可灵 Kling：主体+动作+镜头+光影", "用简洁中文结构化描述：主体（外貌服装）+ 动作（连续具体）+ 镜头（景别/运镜）+ 环境 + 光影氛围；直接一段可投喂文本，控制篇幅，不写平台参数。", ["kling"])
_addm("模型专用", "海螺口语镜头", "海螺：中文自然语言电影感", "中文自然语言描述，突出主体动作、表情、运镜与光影变化；句子简洁连贯，像分镜说明一样可执行，避免标签堆砌。", ["hailuo"])
_addm("模型专用", "Veo 英文电影段落", "Veo：英文电影段落 + 镜头声音", "Write a vivid English cinematic prompt: subject, continuous action, shot size, camera movement and lens, lighting, environment, mood, and audio/dialogue cues; natural language paragraph or short timestamped shots; no markdown, no tag soup.", ["veo"])
_addm("模型专用", "Sora 场景叙事", "Sora：英文详细场景叙事", "Write detailed natural English prose describing the scene, subject, continuous action across time, camera behavior, lighting, atmosphere and sound; maintain temporal and spatial continuity; no tags, no markdown.", ["sora"])
_addm("模型专用", "Runway 运镜指令", "Runway：英文精炼镜头 + 运镜", "Concise English prompt: subject + action + camera movement (slow dolly-in / tracking / pan / orbit) + scene and lighting + style; one paragraph, no tags or markdown.", ["runway"])
_addm("模型专用", "Pika 短句运动", "Pika：英文短句 + 运动感", "Short vivid English prompt focused on motion and camera: subject, action, scene, lighting, style; 1-3 sentences; no parameters or tag lists.", ["pika"])
_addm("模型专用", "Vidu 主体一致描述", "Vidu：自然语言 + 主体一致性", "用清晰自然的中文或英文描述主体、动作、镜头与场景光线；参考图存在时明确写同一主体外观（服装发型配饰）保持一致；不写平台参数。", ["vidu"])
_addm("模型专用", "Luma 平滑运镜", "Luma：英文平滑镜头运动", "English prompt emphasizing smooth camera motion and scene dynamics: subject, action, camera move, environment, lighting, cinematic style; natural sentences.", ["luma"])
_addm("模型专用", "SD 标签式画质词", "SD/SDXL：标签式提示词 + 质量词", "输出英文逗号分隔标签（不要长句）：主体外貌与服饰、动作、场景、构图景别、光线、画风、质量词（masterpiece, best quality, ultra-detailed, sharp focus）；控制在 40-75 个标签；如适用另起一行 negative prompt。", ["sd"], ["sd", "标签", "画质"], negative="lowres, bad anatomy, bad hands, extra fingers, blurry, watermark, text, logo")
_addm("模型专用", "SD 通用负面词", "SD 出图负面词", "lowres, bad anatomy, bad hands, extra fingers, fused limbs, blurry, jpeg artifacts, watermark, text, logo, worst quality, low quality", ["sd"], [], negative="lowres, bad anatomy, bad hands, extra fingers, fused limbs, blurry, jpeg artifacts, watermark, text, logo, worst quality, low quality")
_addm("模型专用", "SDXL 电影写实风格", "SDXL：写实电影质感标签", "cinematic film still, photorealistic, 35mm lens, shallow depth of field, natural skin texture, film grain, dramatic rim lighting, highly detailed, sharp focus", ["sd"], ["写实", "电影"])
_addm("模型专用", "Flux 自然语言长描述", "Flux：英文长段落自然语言", "Write one detailed natural-language English paragraph: subject appearance, action, composition, camera/lens, lighting, materials, color palette and rendering style; no tag lists or weight syntax.", ["flux"])
_addm("模型专用", "Flux 材质光影细节", "Flux：强调材质与光影", "Emphasize tactile materials, surface texture, atmospheric light, volumetric haze, reflections and micro-details in natural English sentences; keep composition clear.", ["flux"])
_addm("模型专用", "Midjourney 参数与风格", "Midjourney：词组 + 末尾参数", "Use concise comma-separated English phrases: subject, style, lighting, composition, medium; end with parameters such as --ar 9:16 --style raw --v 7 (adjust aspect per request). No markdown.", ["mj"])
_addm("模型专用", "Midjourney 风格关键词", "Midjourney：风格方向词", "Add a clear art-direction tail: e.g. cinematic still, anamorphic lens, Kodak Portra 400, soft rim light, volumetric fog, highly detailed, editorial photography", ["mj"])
_addm("模型专用", "即梦图片中文描述", "即梦图片：中文自然语言画面", "用中文自然语言描述主体、外貌服饰、动作、场景、构图景别、光线色调与画风质感；具体清晰，不堆砌英文标签或平台参数。", ["jimeng"])
_addm("模型专用", "GPT 图像详细场景", "GPT-Image：英文自然语言场景", "Write a clear detailed English prompt: scene, subject appearance, action, composition, camera angle, lighting, color palette, rendering style; natural language, no tags or markdown.", ["gptimg"])

# ---------------- 模型档案（选模型 → 写法/格式/推荐预设/负面词） ----------------
_BY_NAME = {p["name"]: p["id"] for p in _ITEMS}
MODEL_PROFILES = [
    {"id": "h3", "name": "MiniMax H3（默认）", "short": "H3", "kind": "video", "lang": "en",
     "desc": "本机 H3 工作流：英文为主、时间码分镜、参考标签",
     "format": "输出英文镜头提示词，按镜头时间顺序写：时间点/时长、景别、运镜、人物动作与表情、场景、光线氛围、台词（保留中文并用引号）、参考素材 <Picture N>/<Audio N>/<Video N>（只引用给定素材）；不要解释、不要 Markdown、不要中文标题。",
     "rec_names": ["冷冽悬疑", "镜头语言强化", "英文电影感写法"]},
    {"id": "happywan", "name": "阿里 HappyWan / HappyHorse", "short": "HappyWan", "kind": "video", "lang": "zh",
     "desc": "阿里视频模型：中文自然语言、时间轴多镜头，最长约 45 秒",
     "format": "用流畅的中文自然语言描述，优先按时间轴分段（如 0-3 秒：…；3-6 秒：…），每段写清主体、连续动作、景别与运镜、环境光线、声音或台词；可写多镜头长片段；不要堆砌英文标签，不要解释或 Markdown。",
     "rec_names": ["HappyWan 时间轴多镜写法", "影视级中文画面描述", "镜头语言强化"]},
    {"id": "wan", "name": "通义万相 Wan 3.0", "short": "Wan", "kind": "video", "lang": "zh",
     "desc": "万相：中文电影化描述，主体动作+镜头光影",
     "format": "用具体的中文电影化语言描述：主体外观与动作、镜头景别与运动、环境与光线、氛围与质感；语句连贯精炼，避免英文参数与平台术语。",
     "rec_names": ["万相中文电影描述", "影视级中文画面描述", "冷冽悬疑"]},
    {"id": "seedance", "name": "即梦 Seedance", "short": "Seedance", "kind": "video", "lang": "zh",
     "desc": "即梦视频：中文分时镜头、动作完整",
     "format": "用中文按镜头时间点分句描述（如 镜头1（0-3s）：…），明确主体、连续动作、景别与运镜、环境光影与氛围；动作过程写完整，避免抽象词与平台参数。",
     "rec_names": ["即梦分时镜头", "影视级中文画面描述", "镜头语言强化"]},
    {"id": "kling", "name": "可灵 Kling", "short": "Kling", "kind": "video", "lang": "zh",
     "desc": "可灵：简洁结构化的主体+动作+镜头+光影",
     "format": "用简洁中文结构化描述：主体（外貌服装）+ 动作（连续具体）+ 镜头（景别/运镜）+ 环境 + 光影氛围；直接一段可投喂文本，控制篇幅，不写平台参数。",
     "rec_names": ["可灵简洁结构", "镜头语言强化"]},
    {"id": "hailuo", "name": "MiniMax 海螺", "short": "海螺", "kind": "video", "lang": "zh",
     "desc": "海螺视频：中文自然语言，电影镜头感",
     "format": "中文自然语言描述，突出主体动作、表情、运镜与光影变化；句子简洁连贯，像分镜说明一样可执行，避免标签堆砌。",
     "rec_names": ["海螺口语镜头", "影视级中文画面描述"]},
    {"id": "veo", "name": "Google Veo", "short": "Veo", "kind": "video", "lang": "en",
     "desc": "Veo：英文电影段落 + 镜头与声音",
     "format": "Write a single vivid English cinematic prompt (paragraph or short timestamped shots): subject, continuous action, shot size, camera movement and lens, lighting, environment, mood, and audio/dialogue cues; natural language, no tag soup, no markdown.",
     "rec_names": ["Veo 英文电影段落", "镜头语言强化", "情绪氛围强化"]},
    {"id": "sora", "name": "OpenAI Sora", "short": "Sora", "kind": "video", "lang": "en",
     "desc": "Sora：英文详细场景叙事，镜头连贯",
     "format": "Write detailed natural English prose describing the scene, subject, continuous action across time, camera behavior, lighting, atmosphere and sound; keep temporal and spatial continuity; no tags, no markdown.",
     "rec_names": ["Sora 场景叙事", "镜头语言强化"]},
    {"id": "runway", "name": "Runway Gen-3", "short": "Runway", "kind": "video", "lang": "en",
     "desc": "Runway：英文精炼镜头指令 + 运镜",
     "format": "Concise English prompt: subject + action + camera movement (slow dolly-in / tracking / pan / orbit) + scene and lighting + style; one paragraph; no tags or markdown.",
     "rec_names": ["Runway 运镜指令", "镜头编排"]},
    {"id": "pika", "name": "Pika", "short": "Pika", "kind": "video", "lang": "en",
     "desc": "Pika：英文短句 + 运动描述",
     "format": "Short vivid English prompt focused on motion and camera: subject, action, scene, lighting, style; 1-3 sentences; no parameters or tag lists.",
     "rec_names": ["Pika 短句运动", "精简快节奏"]},
    {"id": "vidu", "name": "Vidu", "short": "Vidu", "kind": "video", "lang": "zh",
     "desc": "Vidu：自然语言，多镜头/参考一致",
     "format": "用清晰自然的中文或英文（按输入语言一致）描述主体、动作、镜头与场景光线；参考图存在时明确同一主体外观保持一致；不写平台参数。",
     "rec_names": ["Vidu 主体一致描述", "镜头语言强化"]},
    {"id": "luma", "name": "Luma Dream Machine", "short": "Luma", "kind": "video", "lang": "en",
     "desc": "Luma：英文平滑镜头运动描述",
     "format": "English prompt emphasizing smooth camera motion and scene dynamics: subject, action, camera move, environment, lighting, cinematic style; natural sentences.",
     "rec_names": ["Luma 平滑运镜", "镜头编排"]},
    {"id": "sd", "name": "Stable Diffusion（SD/SDXL）", "short": "SD", "kind": "image", "lang": "en",
     "desc": "SD/SDXL：英文标签式提示词 + 负面词",
     "format": "Output English comma-separated tags (not long sentences): subject, detailed appearance, clothing, action, environment, composition/shot, lighting, style, quality tags (masterpiece, best quality, ultra-detailed, sharp focus). Add a separate negative prompt line when useful. No markdown.",
     "negative": "lowres, bad anatomy, bad hands, extra fingers, blurry, watermark, text, logo",
     "rec_names": ["SD 标签式画质词", "SD 通用负面词", "SDXL 电影写实风格"]},
    {"id": "flux", "name": "Flux.1", "short": "Flux", "kind": "image", "lang": "en",
     "desc": "Flux：英文自然语言长描述，构图细节",
     "format": "Write one detailed natural-language English paragraph describing subject, appearance, action, composition, camera/lens, lighting, materials, color palette and style; no tag lists or weights; precise and visually specific.",
     "rec_names": ["Flux 自然语言长描述", "Flux 材质光影细节"]},
    {"id": "mj", "name": "Midjourney", "short": "MJ", "kind": "image", "lang": "en",
     "desc": "Midjourney：英文描述 + 参数（--ar 等）",
     "format": "Concise comma-separated English phrases: subject, style, lighting, composition, medium/art direction; end with parameters like --ar 9:16 --style raw --v 7 (adjust aspect per request); no markdown.",
     "rec_names": ["Midjourney 参数与风格", "Midjourney 风格关键词"]},
    {"id": "jimeng", "name": "即梦图片", "short": "即梦图", "kind": "image", "lang": "zh",
     "desc": "即梦图片：中文自然语言画面描述",
     "format": "用中文自然语言描述主体、外貌服饰、动作、场景、构图景别、光线色调与画风质感；具体清晰，不堆砌英文标签或平台参数。",
     "rec_names": ["即梦图片中文描述", "影视级中文画面描述"]},
    {"id": "gptimg", "name": "GPT-Image / DALL·E", "short": "GPT图", "kind": "image", "lang": "en",
     "desc": "GPT 图像：自然语言场景与构图",
     "format": "Write a clear detailed English prompt describing the scene, subject appearance, action, composition, camera angle, lighting, color palette and rendering style; natural language, no tags, no markdown.",
     "rec_names": ["GPT 图像详细场景", "影视级中文画面描述"]},
]
for _p in MODEL_PROFILES:
    _p["rec_presets"] = [_BY_NAME[n] for n in _p.get("rec_names", []) if n in _BY_NAME]

BUILTIN_PRESETS_PACK = _ITEMS
