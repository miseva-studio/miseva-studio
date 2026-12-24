"""故事档案注入提示词回归：连续性台账段落（铁律/相关伏笔/上一集结尾/人物/关系/知情/物件/事件）+ 预算裁剪 + compose 注入预览。"""
import json

EP1 = "第1集 天台对峙\n场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边缘，顾少逼问玉佩来历。\n林岚：结束了。\n顾少：把玉佩交出来。\n"
EP2 = "第2集 反击\n场景1｜天台｜夜｜外\n△林岚再次来到天台，手里攥着那枚从顾家偷回的玉佩。\n林岚：你以为结束了吗？\n"
EP3 = "第3集 真相\n场景1｜客厅｜日｜内\n△顾少翻看账本。\n"


def _seed(tag="sb"):
    from app import db
    pid, s1, s2, s3, sh = "p_" + tag, "s_" + tag + "1", "s_" + tag + "2", "s_" + tag + "3", "sh_" + tag
    for tb, ids in (("projects", [pid]), ("scripts", [s1, s2, s3]), ("shots", [sh])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("bible_" + pid, "plan_" + pid))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "档案注入测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s1, pid, "第1集 天台对峙", EP1, t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s2, pid, "第2集 反击", EP2, t + 1, t + 1))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s3, pid, "第3集 真相", EP3, t + 2, t + 2))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,created_at"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh, pid, s2, "", 1, "天台再会", "天台", "中景", "4s", "林岚攥着从顾家偷回的玉佩站在天台边缘", "林岚：你以为结束了吗？", "", "", "idle", "{}", "{}", t))
    bible = {
        "people": [{"id": "p1", "name": "林岚", "role": "主角", "aliases": "岚姐", "identity": "林家独女", "state": "复仇中", "note": ""},
                   {"id": "p2", "name": "顾少", "role": "反派", "aliases": "", "identity": "豪门少爷", "state": "落魄", "note": ""}],
        "relations": [{"id": "r1", "a": "林岚", "b": "顾少", "type": "宿敌", "note": "退婚后反目"}],
        "worldRules": [{"id": "w1", "text": "鉴宝能力来自家族血脉，每次使用会消耗寿元", "pinned": True},
                       {"id": "w2", "text": "玉佩不可离身", "pinned": True}],
        "locations": [{"id": "l1", "name": "天台", "note": "决战地"}],
        "props": [{"id": "pr1", "name": "玉佩", "note": "鉴宝媒介"}],
        "threads": [{"id": "t1", "title": "玉佩的来历", "state": "open", "episode": 1, "note": "还没解释"},
                    {"id": "t2", "title": "退婚风波的幕后主使", "state": "closed", "episode": 1, "note": "第1集揭晓"},
                    {"id": "t3", "title": "账本里的秘密", "state": "open", "episode": 2, "note": ""}],
        "knows": [{"id": "k1", "who": "林岚", "kind": "character", "topic": "顾少退婚的真实原因", "episode": 1},
                  {"id": "k2", "who": "观众", "kind": "audience", "topic": "玉佩能鉴宝", "episode": 2}],
        "events": [{"id": "e1", "episode": 1, "text": "林岚在天台被顾少逼问后退婚", "major": True},
                   {"id": "e2", "episode": 2, "text": "林岚偷回玉佩重返天台", "major": True}],
    }
    db.set_setting("bible_" + pid, bible)
    return {"pid": pid, "s1": s1, "s2": s2, "s3": s3, "sh": sh}


def _clean(ids):
    from app import db
    for k in ("bible_" + ids["pid"], "plan_" + ids["pid"]):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    for tb in ("shots", "scripts", "projects"):
        for k in ("sh", "s1", "s2", "s3", "pid"):
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (ids[k],))
            except Exception:
                pass


def test_format_for_prompt_sections_and_targets(client):
    from app import db, story_bible
    ids = _seed("f1")
    sh = db.one("SELECT * FROM shots WHERE id=?", (ids["sh"],))
    res, tr = story_bible.format_for_prompt(ids["pid"], ids["s2"], shot=sh, text="玉佩")
    assert res.startswith("【故事档案 · 连续性台账")
    assert "▍全剧铁律（不可违背）" in res and "鉴宝能力来自家族血脉" in res and "玉佩不可离身" in res
    # 本集相关伏笔：玉佩的来历（标题关键词「玉佩」命中描述）在「本集建议推动或回收的伏笔」；其他未收伏笔单列
    assert "▍本集建议推动或回收的伏笔" in res and "玉佩的来历（第1集埋设）：还没解释" in res
    assert tr["targetThreads"] == ["玉佩的来历"]
    assert "▍其他未回收伏笔" in res and "账本里的秘密" in res
    # 上一集结尾：ep2 的上一集是 ep1
    assert "▍上一集结尾（第1集《第1集 天台对峙》" in res and "把玉佩交出来" in res
    assert "▍人物状态（截至第2集）" in res and "林岚｜主角；林家独女；状态：复仇中" in res
    assert "▍人物关系" in res and "林岚 ↔ 顾少：宿敌（退婚后反目）" in res
    assert "▍知情边界（角色所知 / 观众所知）" in res and "观众知道：玉佩能鉴宝" in res and "林岚已知：顾少退婚的真实原因" in res
    assert "▍物件与地点" in res and "关键道具：玉佩（鉴宝媒介）" in res and "地点：天台（决战地）" in res
    assert "▍已回收伏笔（请勿重复埋设）" in res and "退婚风波的幕后主使" in res
    assert "▍已确认的重要事件" in res and "第2集 林岚偷回玉佩重返天台（关键）" in res
    assert tr["chars"] == len(res) and tr["chars"] <= 1800 and tr["budget"] == 1800
    keys = [s["key"] for s in tr["sections"]]
    assert keys[0] == "rules" and "threads" in keys and "prev" in keys and "people" in keys
    assert tr["counts"]["rules"] == 2 and tr["counts"]["threadsOpen"] == 2 and tr["counts"]["threadsClosed"] == 1
    # 第 1 集没有上一集：不出现上一集结尾；本集正文提到玉佩 → 仍命中「玉佩的来历」
    res1, tr1 = story_bible.format_for_prompt(ids["pid"], ids["s1"], shot=None)
    assert "▍上一集结尾" not in res1 and tr1["targetThreads"] == ["玉佩的来历"]
    # 预算裁剪：很小预算仍只保留前几节，且总长不超预算
    small, trs = story_bible.format_for_prompt(ids["pid"], ids["s2"], shot=sh, text="玉佩", budget=260)
    assert 0 < len(small) <= 265
    assert "全剧铁律" in small
    assert len(trs["sections"]) < len(tr["sections"])
    # 无档案 / 空档案 → 空串
    _clean(ids)
    empty, tre = story_bible.format_for_prompt(ids["pid"], ids["s2"])
    assert empty == "" and tre["chars"] == 0


def test_compose_preview_injects_bible(client):
    from app import db
    from app.preset_engine import compose_prompt_context
    ids = _seed("c1")
    try:
        pv = client.get("/api/rules/preview?task=prompt&shot_id=%s" % ids["sh"]).json()
        tr = pv["trace"]
        assert "bible" in tr and tr["bible"]["chars"] > 0 and tr["bible"]["targetThreads"] == ["玉佩的来历"]
        assert "【故事档案 · 连续性台账" in pv["text"]
        for kw in ("全剧铁律", "本集建议推动或回收的伏笔", "上一集结尾", "人物状态（截至第2集）", "知情边界", "物件与地点"):
            assert kw in pv["text"], kw
        # 档案块不挤掉后面的检查/模型段（整体预算已放宽）
        assert "【目标模型适配】" in pv["text"]
        # 分镜任务同样注入；段落切分任务不注入
        script = db.one("SELECT * FROM scripts WHERE id=?", (ids["s2"],))
        shot = db.one("SELECT * FROM shots WHERE id=?", (ids["sh"],))
        sb = compose_prompt_context("storyboard", shot=shot, script=script, extra={"pid": ids["pid"]})
        assert sb["trace"].get("bible", {}).get("chars", 0) > 0 and "故事档案" in sb["text"]
        seg = compose_prompt_context("segments", shot=shot, script=script, extra={"pid": ids["pid"]})
        assert "bible" not in seg["trace"] and "故事档案 · 连续性台账" not in seg["text"]
        # 关闭/无档案：trace.bible 仍返回空而不报错
        db.execute("DELETE FROM settings WHERE key=?", ("bible_" + ids["pid"],))
        pv2 = client.get("/api/rules/preview?task=prompt&shot_id=%s" % ids["sh"]).json()
        assert pv2["trace"]["bible"]["chars"] == 0 and "故事档案 · 连续性台账" not in pv2["text"]
    finally:
        _clean(ids)
