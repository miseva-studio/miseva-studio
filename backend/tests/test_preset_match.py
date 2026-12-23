def test_preset_match_ignores_single_char_and_generic_tags():
    from app.preset_engine import _preset_hay_match
    # 单字标签不再命中（此前“暗”“接”“慢”会把无关预设带进来）
    assert _preset_hay_match({"name": "刺客轻盈", "tags": ["刺", "杀", "潜", "暗"]}, "他转身走进黑暗的走廊") == 0
    assert _preset_hay_match({"name": "尾帧接首帧", "tags": ["接", "连续", "续"]}, "他接着往前走") == 0
    assert _preset_hay_match({"name": "慢动作高光", "tags": ["高光", "瞬间", "慢"]}, "他慢慢站起来") == 0
    # 通用/泛词标签不再保底
    assert _preset_hay_match({"name": "随便预设", "tags": ["通用"]}, "任何文本") == 0
    assert _preset_hay_match({"name": "赛博霓虹", "tags": ["城市", "赛博"]}, "夜晚的城市天台") == 0
    # 2 字实词仍然命中
    assert _preset_hay_match({"name": "冷冽悬疑", "tags": ["悬疑", "夜"]}, "这是一个悬疑故事") == 2
    assert _preset_hay_match({"name": "强冲突爽剧", "tags": ["退婚", "逆袭"]}, "郑家退婚之后") == 2
    assert _preset_hay_match({"name": "冷冽悬疑", "tags": ["悬疑"]}, "冷冽悬疑的夜") == 5  # 名称 3 + 标签 2


def test_pick_presets_no_false_positive_on_rooftop_scene():
    from app.preset_engine import _pick_presets
    hay = "叶筱哲站在天台黑暗里，接着慢慢往前走，城市灯火在脚下。".lower()
    rules = {"presets": []}
    assert _pick_presets(rules, "武学流派", hay, limit=1) == []
    assert _pick_presets(rules, "动作强度", hay, limit=1) == []
    assert _pick_presets(rules, "镜头衔接", hay, limit=1) == []
    assert _pick_presets(rules, "美学风格", hay, limit=1) == []  # 城市是泛词，不自动配赛博霓虹
