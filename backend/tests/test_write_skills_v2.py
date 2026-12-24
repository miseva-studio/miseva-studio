"""写法 SKILL 6 类 53 条扩充回归：目录结构 / 格式底座 / AI 编剧阶段注入 / MV 选择 / 场景与常驻新增 / 向导与预览。"""
import json


def _seed(pid="p_wv", sid="sc_wv", shot_id="sh_wv"):
    from app import db
    t = db.now()
    for tb, i in (("shots", shot_id), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    for k in ("plan_" + pid, "mv_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "写法扩充测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "林岚在雨夜天台对峙黑衣人。", t, t))
    cols = "id, project_id, script_id, segment_id, idx, title, scene, shot_size, duration, description, dialogue, camera, prompt, status, params, slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot_id, pid, sid, "", 1, "天台对峙", "雨夜天台", "中景", "9s", "林岚与黑衣人在天台对峙。", "", "跟拍", "", "idle", "{}", "{}"))
    return pid, sid, shot_id


def _cleanup(pid="p_wv", sid="sc_wv", shot_id="sh_wv"):
    from app import db
    for tb, i in (("shots", shot_id), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    for k in ("plan_" + pid, "mv_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))


def test_catalog_six_kinds_53_builtin(client):
    r = client.get("/api/write-skills").json()
    assert [k["key"] for k in r["kinds"]] == ["base", "resident", "author", "auto", "scene", "mv"]
    builtin = [s for s in r["skills"] if s["builtin"]]
    assert len(builtin) == 53
    by_kind = {}
    for s in builtin:
        by_kind.setdefault(s["kind"], []).append(s)
        assert s["body"] and len(s["body"]) <= 800
        assert s["summary"] and s["name"]
        assert s["kind_label"]
    counts = {k: len(v) for k, v in by_kind.items()}
    assert counts == {"base": 4, "resident": 8, "author": 8, "auto": 7, "scene": 16, "mv": 10}
    # 新类 id 抽查
    ids = {s["id"] for s in builtin}
    for want in ("builtin:base:t2va", "builtin:base:ref2va", "builtin:resident:cinematic", "builtin:resident:colossal-scale",
                 "builtin:author:premise", "builtin:author:revision", "builtin:scene:combat-action-choreography",
                 "builtin:scene:product-showcase", "builtin:scene:multishot-breakdown", "builtin:mv:story",
                 "builtin:mv:stage", "builtin:mv:instrumental"):
        assert want in ids
    # 触发条件：base 绑格式、author 绑阶段、mv:story 无触发（默认）
    base = next(s for s in builtin if s["id"] == "builtin:base:fl2va")
    assert base["triggers"] == {"formats": ["fl2va"]}
    au = next(s for s in builtin if s["id"] == "builtin:author:outline")
    assert au["triggers"] == {"stages": ["outline"]}
    mv_story = next(s for s in builtin if s["id"] == "builtin:mv:story")
    assert mv_story["triggers"] == {}
    # 按优先级降序（author 阶段规则优先级最高，排前面便于面板查看；手动开启只在注入时优先）
    assert r["skills"][0]["kind"] == "author" and r["skills"][0]["priority"] == 790
    pr = [s["priority"] for s in r["skills"]]
    assert pr == sorted(pr, reverse=True)


def test_resolve_prompt_base_resident_scene_and_no_author(client):
    from app import write_skills as ws, plan_store
    pid, sid, shot_id = _seed("p_wv1", "sc_wv1", "sh_wv1")
    try:
        plan_store.save(pid, {"format": "fl2va", "aspect": "9:16", "aesthetic": "冷冽悬疑"})
        res = ws.resolve(pid=pid, script_id=sid, shot_id=shot_id,
                         text="天台对峙 打斗 交手 雨水飞溅 定格 最后一镜 巨兽 高楼 法术 光阵",
                         shot={"id": shot_id, "project_id": pid, "script_id": sid, "title": "天台对峙",
                               "description": "林岚与黑衣人在天台打斗交手，远处巨兽与高楼，法术光阵爆发，尾声定格最后一镜。",
                               "duration": "9s"})
        ids = {x["id"] for x in res["sent"]}
        # 格式底座 + 常驻（含新增电影化）+ 触发自动/场景
        assert "builtin:base:fl2va" in ids and "builtin:base:ref2va" not in ids
        assert "builtin:resident:cinematic" in ids and "builtin:continuity" in ids
        assert "builtin:resident:colossal-scale" in ids
        assert "builtin:auto:combat" in ids and "builtin:auto:flf" in ids
        assert "builtin:auto:vfx-lock" in ids
        assert "builtin:scene:combat-action-choreography" in ids and "builtin:scene:ending-hold" in ids
        assert "builtin:scene:empty-shot" not in ids
        # author / mv 不进入提示词任务
        assert not any(x.startswith("builtin:author:") or x.startswith("builtin:mv:") for x in ids)
        assert any(x["id"] == "builtin:author:premise" and x["reason"] == "不适用于当前任务" for x in res["skipped"])
        # 注入文本与预算
        assert res["text"].startswith("【写法 SKILL")
        assert "电影化镜头表达" in res["text"] and "T2VA" not in res["text"]
        assert 800 < res["chars"] <= ws.SKILL_MAX_CHARS == 2600
        assert not any(x.get("reason") == "超出本次注入预算，未发送" for x in res["skipped"])
        # 新场景触发：产品 / 多镜 / 特写 / 追逐
        for text, want in (("产品 卖点 实物展示", "builtin:scene:product-showcase"),
                           ("段内多镜拆解 镜头切换", "builtin:scene:multishot-breakdown"),
                           ("单人特写 面部 微表情", "builtin:scene:solo-closeup-expression"),
                           ("追逐 追车 跑酷 翻墙", "builtin:scene:chase-spatial-pursuit"),
                           ("乐句 副歌 间奏 旋律", "builtin:scene:stage-reaction-music")):
            r = ws.resolve(pid=pid, script_id=sid, shot_id="", text=text, shot={"id": "", "project_id": pid, "script_id": sid, "description": text}, plan={"format": "t2va"})
            got = {x["id"] for x in r["sent"]}
            assert want in got, (text, want, got)
        # t2va 只挂 T2VA 底座，不挂 FL2VA
        r_t = ws.resolve(pid=pid, script_id=sid, shot_id="", text="空旷的街道，一个人走过。", plan={"format": "t2va"})
        got = {x["id"] for x in r_t["sent"]}
        assert "builtin:base:t2va" in got and "builtin:base:fl2va" not in got
    finally:
        _cleanup("p_wv1", "sc_wv1", "sh_wv1")


def test_resolve_author_stages(client):
    from app import write_skills as ws
    res = ws.resolve_author(pid="", stage="outline", text="赛博朋克悬疑短剧，12 集")
    ids = {x["id"] for x in res["sent"]}
    assert ids == {"builtin:author:premise", "builtin:author:outline", "builtin:author:knowledge"}
    assert res["text"].startswith("【编剧 SKILL")
    assert "故事方向与人物选择" in res["text"] and "分集因果与场次交接" in res["text"]
    assert res["facts"]["stage"] == "outline"
    # 写剧本阶段
    r2 = ws.resolve_author(pid="", stage="script", text="第1集：雨夜重逢")
    ids2 = {x["id"] for x in r2["sent"]}
    assert ids2 == {"builtin:author:knowledge", "builtin:author:handoff", "builtin:author:scene", "builtin:author:dialogue"}
    # 诊断修订阶段
    r3 = ws.resolve_author(pid="", stage="revision", text="请诊断这段戏的问题")
    ids3 = {x["id"] for x in r3["sent"]}
    assert ids3 == {"builtin:author:knowledge", "builtin:author:handoff", "builtin:author:revision"}
    # 未实现的阶段（prose）只挂 prose
    r4 = ws.resolve_author(pid="", stage="prose", text="第一章")
    assert {x["id"] for x in r4["sent"]} == {"builtin:author:prose"}
    # author 任务不注入常驻/格式/场景类
    assert not any(x["id"].startswith(("builtin:continuity", "builtin:base:", "builtin:scene:")) for x in res["sent"])
    assert any(x["id"] == "builtin:continuity" and x["reason"] == "不适用于当前任务" for x in res["skipped"])
    # 预览接口支持 stage
    pv = client.post("/api/write-skills/preview", json={"task": "author", "stage": "revision", "text": "诊断一下"}).json()
    assert pv["task"] == "author" and pv["stage"] == "revision"
    assert "builtin:author:revision" in {x["id"] for x in pv["sent"]} and pv["text"].startswith("【编剧 SKILL")
    # 不传 stage 时默认按写剧本阶段预览
    pv2 = client.post("/api/write-skills/preview", json={"task": "author", "text": "写第一场"}).json()
    assert pv2["stage"] == "script" and "builtin:author:dialogue" in {x["id"] for x in pv2["sent"]}


def test_resolve_mv_projects(client):
    from app import db, write_skills as ws
    pid, sid, shot_id = _seed("p_wvmv", "sc_wvmv", "sh_wvmv")
    try:
        # 普通项目：不注入 mv（被任务过滤）
        r0 = ws.resolve(pid=pid, script_id=sid, shot_id="", text="舞台灯光下演唱会", shot={"id": "", "project_id": pid, "script_id": sid, "description": "舞台演唱会"}, plan={"format": "ref2va"})
        assert not any(x["id"].startswith("builtin:mv:") for x in r0["sent"])
        # 标记为 MV 项目（settings mv_<pid>）
        db.set_setting("mv_" + pid, {"audio": "/media/uploads/a.mp3", "lines": []})
        r1 = ws.resolve(pid=pid, script_id=sid, shot_id="", text="安静的雨夜重逢", shot={"id": "", "project_id": pid, "script_id": sid, "description": "安静的雨夜重逢"}, plan={"format": "ref2va"})
        mv = [x for x in r1["sent"] if x["id"].startswith("builtin:mv:")]
        assert len(mv) == 1 and mv[0]["id"] == "builtin:mv:story" and mv[0]["reason"] == "默认 MV 写法"
        assert "叙事 MV" in r1["text"]
        # 关键词命中 → 只选一套
        r2 = ws.resolve(pid=pid, script_id=sid, shot_id="", text="舞台灯光 演唱会 观众欢呼", shot={"id": "", "project_id": pid, "script_id": sid, "description": "舞台灯光 演唱会 观众欢呼"}, plan={"format": "ref2va"})
        mv2 = [x for x in r2["sent"] if x["id"].startswith("builtin:mv:")]
        assert len(mv2) == 1 and mv2[0]["id"] == "builtin:mv:stage"
        r3 = ws.resolve(pid=pid, script_id=sid, shot_id="", text="吉他 鼓手 乐队 演奏", shot={"id": "", "project_id": pid, "script_id": sid, "description": "吉他 鼓手 乐队 演奏"}, plan={"format": "ref2va"})
        assert [x["id"] for x in r3["sent"] if x["id"].startswith("builtin:mv:")] == ["builtin:mv:band"]
        # 项目层关闭默认 mv:story 且没有关键词命中 → 不注入任何 mv
        ws.save_override(pid=pid, scope="project", modes={"builtin:mv:story": "off"})
        r4 = ws.resolve(pid=pid, script_id=sid, shot_id="", text="安静的雨夜", shot={"id": "", "project_id": pid, "script_id": sid, "description": "安静的雨夜"}, plan={"format": "ref2va"})
        assert not any(x["id"].startswith("builtin:mv:") for x in r4["sent"])
        assert any(x["id"] == "builtin:mv:story" and x["reason"] == "已关闭" for x in r4["skipped"])
        # 未命中时其余 mv 标为「只选一套」；但仍可命中关键词 stage
        assert [x["id"] for x in r4["skipped"] if x.get("reason") == "MV 项目按歌词/场景只选一套 MV 写法"]
    finally:
        _cleanup("p_wvmv", "sc_wvmv", "sh_wvmv")


def test_wizard_outline_injects_author_skills(client, monkeypatch):
    from app.routers import wizard as wz
    seen = {}

    async def fake_ask(msgs, temperature=0.5, max_tokens=4096):
        seen["msgs"] = msgs
        return json.dumps({"title": "雨夜重逢", "logline": "重逢", "synopsis": "梗概",
                           "characters": [{"name": "林岚", "role": "主角", "desc": "女主"}],
                           "episodes": [{"no": 1, "title": "雨夜", "summary": "天台对峙"}]}, ensure_ascii=False)

    monkeypatch.setattr(wz, "_ask", fake_ask)
    r = client.post("/api/wizard/outline", json={"idea": "雨夜重逢的悬疑短剧", "episodes": 2, "genre": "悬疑"})
    assert r.status_code == 200 and r.json()["ok"], r.text
    sys_txt = seen["msgs"][0]["content"]
    assert "【编剧 SKILL" in sys_txt and "故事方向与人物选择" in sys_txt and "分集因果与场次交接" in sys_txt
    assert "分集因果与场次交接" in sys_txt and "AI 编剧" not in seen["msgs"][1]["content"]
    # 写剧本接口同样挂 author（写剧本阶段）
    async def fake_script(msgs, temperature=0.5, max_tokens=4096):
        seen["script_msgs"] = msgs
        return "第1集 雨夜\n场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边缘。\n林岚：结束了。\n" * 3
    monkeypatch.setattr(wz, "_ask", fake_script)
    r2 = client.post("/api/wizard/script", json={"idea": "雨夜重逢", "outline": {"title": "雨夜重逢", "characters": [{"name": "林岚", "role": "主角", "desc": "女主"}],
                                                                                "episodes": [{"no": 1, "title": "雨夜", "summary": "天台对峙"}]},
                                                  "episode_index": 1, "scope": "scene"}).json()
    assert r2["ok"] == 200 or r2.get("ok")
    s_txt = seen["script_msgs"][0]["content"]
    assert "【编剧 SKILL" in s_txt and "人物声口与潜台词" in s_txt and "场内选择与结果" in s_txt
