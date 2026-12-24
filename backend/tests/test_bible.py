"""故事档案 / 连续性体检 / 续卷交接 / 剧本版本差异 回归。"""
import json

EP1 = ("第1集 天台对峙\n"
       "场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边缘。\n林岚：结束了。\n顾少：你把话说清楚！\n\n"
       "场景2｜街道｜日｜外\n△雨夜追车，霓虹灯闪过。\n\n"
       "次日清晨。\n场景3｜客厅｜夜｜内\n△林岚翻看旧相册。\n")

EP2 = ("第2集 反击\n"
       "场景1｜天台｜夜｜外\n△林岚再次来到天台。\n林岚：你以为结束了吗？\n王伯：小姐，该回去了。\n")


def _seed(tag):
    from app import db
    pid, s1, s2 = "p_b" + tag, "s_b" + tag + "1", "s_b" + tag + "2"
    a1, a2, a3 = "a_b" + tag + "1", "a_b" + tag + "2", "a_b" + tag + "3"
    for tb, ids in (("projects", [pid]), ("scripts", [s1, s2]), ("assets", [a1, a2, a3])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    try:
        db.execute("DELETE FROM settings WHERE key IN (?,?)", ("bible_" + pid, "handoff_" + pid))
    except Exception:
        pass
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, "故事档案测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (s1, pid, "第1集 天台对峙", EP1, t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (s2, pid, "第2集 反击", EP2, t + 1, t + 1))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a1, pid, "character", "林岚", "library/a.png", "冷冽干练的女主", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a2, pid, "prop", "玉佩", "library/b.png", "", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a3, pid, "scene", "城堡", "library/c.png", "", "{}", t))
    return pid, s1, s2


def _bible(pid):
    from app import db
    return {
        "people": [
            {"name": "林岚", "role": "主角", "aliases": "岚姐", "identity": "女主", "state": "第1集死亡", "note": "人工填写"},
            {"name": "顾少", "role": "反派", "aliases": "", "identity": "", "state": "", "note": ""},
        ],
        "relations": [{"a": "林岚", "b": "顾少", "type": "宿敌", "note": ""}],
        "worldRules": [{"text": "鉴宝能力来自家族血脉", "pinned": True}],
        "locations": [{"name": "天台", "note": "决战地"}],
        "props": [],
        "threads": [
            {"title": "玉佩的来历", "state": "open", "episode": 1, "note": "还没解释"},
            {"title": "没有集数的伏笔", "state": "open", "episode": 0, "note": ""},
            {"title": "已回收的线", "state": "closed", "episode": 1, "note": ""},
        ],
        "knows": [{"who": "林岚", "topic": "顾少退婚的真实原因", "kind": "character", "episode": 1},
                  {"who": "观众", "topic": "玉佩能鉴宝", "kind": "audience", "episode": 2}],
        "events": [{"episode": 1, "text": "林岚在天台被顾少逼问后退婚", "major": True}],
    }


def test_bible_get_save_and_stats(client):
    from app import db
    pid, s1, s2 = _seed("gd")
    r = client.get("/api/projects/%s/bible" % pid)
    assert r.status_code == 200
    j = r.json()
    assert j["ok"] and j["bible"]["people"] == [] and j["stats"]["people"] == 0
    assert [e["title"] for e in j["episodes"]] == ["第1集 天台对峙", "第2集 反击"]
    body = _bible(pid)
    body["people"].append({"name": "", "role": "x"})  # 空名应被丢弃
    r = client.post("/api/projects/%s/bible" % pid, json=body)
    assert r.status_code == 200
    j = r.json()
    assert j["stats"]["people"] == 2 and j["stats"]["openThreads"] == 2 and j["stats"]["events"] == 1
    assert j["bible"]["people"][0]["note"] == "人工填写"
    saved = db.get_setting("bible_" + pid, {})
    assert len(saved["people"]) == 2 and saved["worldRules"][0]["pinned"] is True
    # 不存在的项目 404
    assert client.get("/api/projects/nope/bible").status_code == 404


def test_scan_rule_adds_speakers_locations_assets(client):
    pid, s1, s2 = _seed("sr")
    r = client.post("/api/projects/%s/bible/scan" % pid, json={"use_llm": False})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["engine"] == "rule"
    names = [p["name"] for p in j["bible"]["people"]]
    for n in ("林岚", "顾少", "王伯"):
        assert n in names
    assert next(p for p in j["bible"]["people"] if p["name"] == "林岚")["identity"] == "冷冽干练的女主"
    locs = [x["name"] for x in j["bible"]["locations"]]
    for loc in ("天台", "街道", "客厅", "城堡"):
        assert loc in locs
    assert any(x["name"] == "玉佩" for x in j["bible"]["props"])
    # 再扫一次不重复
    j2 = client.post("/api/projects/%s/bible/scan" % pid, json={"use_llm": False}).json()
    assert j2["added"]["people"] == 0 and len(j2["bible"]["people"]) == len(j["bible"]["people"])


def test_scan_llm_merge_preserves_manual(client, monkeypatch):
    from app import db
    from app.routers import bible
    pid, s1, s2 = _seed("sl")
    client.post("/api/projects/%s/bible" % pid, json=_bible(pid))
    fake_out = {
        "people": [
            {"name": "林岚", "role": "主角", "aliases": "岚姐, 小岚", "identity": "女主", "state": "复仇中", "note": "AI 补充"},
            {"name": "顾少", "role": "反派", "aliases": "顾总", "identity": "豪门少爷", "state": "落魄", "note": ""},
            {"name": "王伯", "role": "配角", "aliases": "", "identity": "管家", "state": "在世", "note": ""},
        ],
        "relations": [{"a": "林岚", "b": "顾少", "type": "宿敌", "note": "退婚"}, {"a": "林岚", "b": "王伯", "type": "主仆", "note": ""}],
        "worldRules": [{"text": "鉴宝能力来自家族血脉"}, {"text": "玉佩不可离身"}],
        "locations": [{"name": "天台", "note": "决战地"}, {"name": "街道", "note": "追车"}],
        "props": [{"name": "玉佩", "note": "鉴宝媒介"}],
        "threads": [
            {"title": "玉佩的来历", "state": "closed", "episode": 2, "note": "第2集揭晓"},
            {"title": "顾少的真正身份", "state": "open", "episode": 2, "note": ""},
        ],
        "knows": [{"who": "王伯", "topic": "林岚会鉴宝", "kind": "character", "episode": 2}],
        "events": [{"episode": 1, "text": "林岚在天台被顾少逼问后退婚", "major": True}, {"episode": 2, "text": "王伯接林岚回家", "major": False}],
    }

    async def fake_once(provider, model, msgs, temperature=0.4, max_tokens=4096):
        return "```json\n" + json.dumps(fake_out, ensure_ascii=False) + "\n```"

    monkeypatch.setattr(bible, "_llm_pair", lambda: ({"id": "p", "name": "F", "base_url": "http://f", "api_key": "k"}, "m"))
    monkeypatch.setattr(bible.llm, "chat_once", fake_once)
    r = client.post("/api/projects/%s/bible/scan" % pid, json={"use_llm": True})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["engine"] == "llm"
    b = j["bible"]
    lh = next(p for p in b["people"] if p["name"] == "林岚")
    assert lh["state"] == "第1集死亡"  # 人工填写不被覆盖
    assert lh["note"] == "人工填写"
    assert "小岚" in lh["aliases"]
    gu = next(p for p in b["people"] if p["name"] == "顾少")
    assert gu["identity"] == "豪门少爷" and gu["aliases"] == "顾总"
    assert any(p["name"] == "王伯" for p in b["people"])
    assert len(b["relations"]) == 2 and len(b["worldRules"]) == 2
    assert any(x["name"] == "街道" for x in b["locations"]) and any(x["name"] == "玉佩" for x in b["props"])
    t = next(x for x in b["threads"] if x["title"] == "玉佩的来历")
    assert t["state"] == "closed" and t["note"] == "还没解释"  # 人工备注不被覆盖，回收状态会更新
    assert any(x["title"] == "顾少的真正身份" for x in b["threads"])
    assert any(k["who"] == "王伯" for k in b["knows"]) and len(b["knows"]) == 3
    assert len(b["events"]) == 2  # 重复事件不重复追加
    saved = db.get_setting("bible_" + pid, {})
    assert len(saved["people"]) == 3


def test_continuity_check(client):
    pid, s1, s2 = _seed("ck")
    client.post("/api/projects/%s/bible" % pid, json=_bible(pid))
    r = client.post("/api/projects/%s/bible/check" % pid, json={"stale_episodes": 1})
    assert r.status_code == 200, r.text
    j = r.json()
    msgs = [x["message"] for x in j["issues"]]
    kinds = [x["kind"] for x in j["issues"]]
    # 未登记角色：王伯
    assert any("未登记角色" in m and "王伯" in m for m in msgs)
    # 已退场（第1集死亡）但第2集仍出现
    assert any("林岚" in m and "已退场" in m for m in msgs)
    # 场次时间跳变（夜→日 无过渡）
    assert any("时间跳变" in m and "第1集" in m for m in msgs)
    # 未登记地点：街道 / 客厅（天台已登记）
    assert any("场景地点「街道」未登记" in m for m in msgs)
    assert not any("场景地点「天台」未登记" in m for m in msgs)
    # 伏笔超期（埋设第1集，最新第2集，stale=1 → 2-1>=1）
    assert any("伏笔「玉佩的来历」" in m and "未回收" in m for m in msgs)
    # 无集数的伏笔提示
    assert any("没有填写埋设集数" in m for m in msgs)
    # 次日场景不误报：第1集只有 1 条时间跳变 warn
    jumps = [x for x in j["issues"] if "时间跳变" in x["message"]]
    assert len(jumps) == 1
    assert "people" in kinds and "scene" in kinds and "thread" in kinds
    assert j["stats"]["total"] == len(j["issues"])


def test_handoff_local_llm_and_edit(client, monkeypatch):
    from app import db
    from app.routers import bible
    pid, s1, s2 = _seed("ho")
    client.post("/api/projects/%s/bible" % pid, json=_bible(pid))
    monkeypatch.setattr(bible, "_llm_pair", lambda: (None, None))
    r = client.post("/api/projects/%s/bible/handoff" % pid, json={"note": "下一卷换新反派", "actual_ending": "门被推开，顾少站在雨里。"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["engine"] == "local"
    text = j["text"]
    for kw in ("续卷交接单", "## 一、上卷结尾", "## 二、人物现状与关系", "玉佩的来历", "下一卷开篇建议", "下一卷换新反派", "门被推开，顾少站在雨里", "林岚"):
        assert kw in text, kw
    # 已保存
    g = client.get("/api/projects/%s/bible/handoff" % pid).json()
    assert g["handoff"]["text"] == text and g["handoff"]["source"]["title"] == "故事档案测试项目"
    # 编辑保存
    r = client.put("/api/projects/%s/bible/handoff" % pid, json={"text": text + "\n人工补充一行。"})
    assert r.json()["handoff"]["edited"] is True and "人工补充一行" in r.json()["handoff"]["text"]

    # LLM 润色
    async def fake_once(provider, model, msgs, temperature=0.5, max_tokens=4000):
        return "# 《故事档案测试项目》续卷交接单\n\n## 一、前情摘要\n" + "林岚被退婚。" * 20 + "\n\n## 二、人物现状与关系\n- 林岚：复仇中\n"

    monkeypatch.setattr(bible, "_llm_pair", lambda: ({"id": "p", "name": "F", "base_url": "http://f", "api_key": "k"}, "m"))
    monkeypatch.setattr(bible.llm, "chat_once", fake_once)
    r = client.post("/api/projects/%s/bible/handoff" % pid, json={"note": "补充说明"})
    j = r.json()
    assert j["engine"] == "llm" and "前情摘要" in j["text"] and "补充说明" in j["text"]

    # LLM 失败回退本地
    async def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(bible.llm, "chat_once", boom)
    r = client.post("/api/projects/%s/bible/handoff" % pid, json={})
    assert r.json()["engine"] == "local" and "续卷交接单" in r.json()["text"]
    # 无项目 404 / 未生成就 PUT 404
    assert client.get("/api/projects/nope/bible/handoff").status_code == 404


def test_script_diff(client):
    from app import db
    pid, s1, s2 = _seed("df")
    db.execute("CREATE TABLE IF NOT EXISTS script_history(id TEXT PRIMARY KEY, script_id TEXT, project_id TEXT, title TEXT, content TEXT, created_at INTEGER)")
    db.execute("DELETE FROM script_history WHERE script_id=?", (s1,))
    t = db.now()
    old1 = "第1集 旧标题\n场景1｜天台｜夜｜外\n△旧的第一行。\n林岚：结束了。\n"
    old2 = "第1集 天台对峙\n场景1｜天台｜夜｜外\n△旧的第二版。\n林岚：结束了。\n顾少：等等。\n"
    db.execute("INSERT INTO script_history(id,script_id,project_id,title,content,created_at) VALUES(?,?,?,?,?,?)",
               ("h_" + pid + "1", s1, pid, "第1集 旧标题", old1, t - 20))
    db.execute("INSERT INTO script_history(id,script_id,project_id,title,content,created_at) VALUES(?,?,?,?,?,?)",
               ("h_" + pid + "2", s1, pid, "第1集 天台对峙", old2, t - 10))
    # 最新历史 vs 当前
    r = client.get("/api/scripts/%s/diff" % s1)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["from"]["id"] == "h_" + pid + "2" and j["to"]["id"] == "current"
    assert j["stat"]["added"] > 0 or j["stat"]["removed"] > 0
    assert any(b["tag"] in ("replace", "insert", "delete") for b in j["blocks"])
    assert len(j["versions"]) == 3 and j["versions"][-1]["id"] == "current"
    # 指定两个版本
    r = client.get("/api/scripts/%s/diff?from=h_%s1&to=h_%s2" % (s1, pid, pid)).json()
    assert r["from"]["id"] == "h_%s1" % pid and r["to"]["id"] == "h_%s2" % pid
    assert r["stat"]["added"] >= 1
    # 完全相同
    same = client.get("/api/scripts/%s/diff?from=current&to=current" % s1).json()
    assert same["same"] is True and same["blocks"] == []
    # 不存在的版本
    assert client.get("/api/scripts/%s/diff?from=nope" % s1).status_code == 404
    # 无历史版本
    db.execute("DELETE FROM script_history WHERE script_id=?", (s2,))
    r = client.get("/api/scripts/%s/diff" % s2)
    assert r.status_code == 400
    assert client.get("/api/scripts/nope/diff").status_code == 404
