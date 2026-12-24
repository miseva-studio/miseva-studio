"""续卷交接 → 新建项目向导：交接单列表 / 用交接单建项（带入档案·方案·第一场 AI 或占位稿 / 上传 JSON）。"""
import json

TEXT = """# 《上卷项目》续卷交接单

## 一、上卷结尾（前情衔接）
雨夜，顾少浑身湿透站在门口，手里捏着那枚玉佩。

## 二、人物现状与关系
- 林岚｜状态：第1集死亡
- 顾少｜状态：在世；第1集在天台追问林岚，后续未出现

## 四、未回收伏笔
- 玉佩的来历（第1集埋设）：还没解释

## 七、下一卷开篇建议
- 优先接住未回收伏笔：玉佩的来历
- 开篇第 1 集前 3 秒承接第 2 集结尾的悬念，再抛出新冲突。
"""


def _seed_src(tag="ho"):
    from app import db
    pid = "p_hw" + tag
    db.execute("DELETE FROM settings WHERE key IN (?,?,?)", ("bible_" + pid, "handoff_" + pid, "plan_" + pid))
    try:
        db.execute("DELETE FROM projects WHERE id=?", (pid,))
    except Exception:
        pass
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "上卷项目", "", "", t, t))
    bible = {
        "people": [{"id": "p1", "name": "林岚", "role": "主角", "aliases": "岚姐", "identity": "女主", "state": "第1集死亡", "note": ""},
                   {"id": "p2", "name": "顾少", "role": "反派", "aliases": "", "identity": "豪门少爷", "state": "在世", "note": ""}],
        "relations": [{"id": "r1", "a": "林岚", "b": "顾少", "type": "宿敌", "note": ""}],
        "worldRules": [{"id": "w1", "text": "鉴宝能力来自家族血脉", "pinned": True}],
        "locations": [{"id": "l1", "name": "天台", "note": ""}], "props": [{"id": "pr1", "name": "玉佩", "note": "鉴宝媒介"}],
        "threads": [{"id": "t1", "title": "玉佩的来历", "state": "open", "episode": 1, "note": "还没解释"}],
        "knows": [], "events": [{"id": "e1", "episode": 2, "text": "顾少雨夜持玉登门", "major": True}],
    }
    db.set_setting("bible_" + pid, bible)
    handoff = {
        "format": "miseva-series-handoff", "version": 1,
        "source": {"title": "上卷项目", "episode": 2, "episodeTitle": "第2集 反击", "totalEpisodes": 2, "at": t},
        "story": {"continuity": "雨夜，顾少浑身湿透站在门口。", "actualEnding": "", "note": "下一卷换新反派", "ledger": "人物现状：..."},
        "production": {"aspect": "16:9", "visualBrief": "冷冽悬疑，雨夜霓虹", "styleNote": "写实电影感", "workType": "", "output": {"resolution": "720p"}},
        "references": [], "text": TEXT, "engine": "local",
    }
    db.set_setting("handoff_" + pid, handoff)
    return pid, handoff


def _clean_project(pid):
    from app import db
    keys = [r["key"] for r in (db.query("SELECT key FROM settings") or []) if pid in r["key"]]
    for k in keys:
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    for tb in ("tasks", "scripts", "script_segments", "shots", "assets", "shot_takes", "conversations"):
        try:
            db.execute("DELETE FROM %s WHERE project_id=?" % tb, (pid,))
        except Exception:
            pass
    try:
        db.execute("DELETE FROM projects WHERE id=?", (pid,))
    except Exception:
        pass


def test_handoffs_list(client):
    pid, _ = _seed_src("l1")
    r = client.get("/api/handoffs")
    assert r.status_code == 200, r.text
    hs = r.json()["handoffs"]
    hit = next((x for x in hs if x["project_id"] == pid), None)
    assert hit
    assert hit["project_name"] == "上卷项目" and hit["episode"] == 2 and hit["totalEpisodes"] == 2
    assert hit["has_bible"] is True and hit["bible_counts"]["people"] == 2 and hit["bible_counts"]["threads"] == 1
    assert hit["chars"] == len(TEXT) and "续卷交接单" in hit["summary"]
    _clean_project(pid)


def test_from_handoff_stub_imports_bible_and_plan(client, monkeypatch):
    from app import db
    from app.routers import wizard
    pid, _ = _seed_src("s1")

    async def boom(*a, **k):
        raise wizard.HTTPException(400, "未配置写作模型")

    monkeypatch.setattr(wizard, "_ask", boom)
    r = client.post("/api/wizard/from-handoff", json={"source_pid": pid, "name": "上卷项目 · 续卷", "write_scene": True})
    assert r.status_code == 200, r.text
    j = r.json()
    npid = j["project"]["id"]
    try:
        assert j["mode"] == "handoff" and j["engine"] == "stub" and "占位稿" in (j.get("note") or "")
        assert j["project"]["name"] == "上卷项目 · 续卷" and "续卷 · 接《上卷项目》第2集" in j["project"]["description"]
        assert j["bible"]["imported"] is True and j["bible"]["stats"]["people"] == 2 and j["bible"]["stats"]["openThreads"] == 1
        # 档案是复制不是共享：改新项目不影响上卷
        nb = db.get_setting("bible_" + npid, {})
        assert [p["name"] for p in nb["people"]] == ["林岚", "顾少"]
        nb["people"][0]["state"] = "已改"
        db.set_setting("bible_" + npid, nb)
        assert db.get_setting("bible_" + pid, {})["people"][0]["state"] == "第1集死亡"
        # 方案带入：制作约定 + 交接单全文写进本集创作要求
        eff = client.get("/api/projects/%s/plan/effective" % npid).json()["plan"]
        assert eff["aspect"] == "16:9" and eff["aspects"] == ["16:9"]
        assert eff["visualBrief"] == "冷冽悬疑，雨夜霓虹" and eff["styleNote"] == "写实电影感" and eff["source"] == "handoff"
        assert "续卷交接" in eff["episodeGuide"] and "玉佩的来历" in eff["episodeGuide"]
        # 第 1 集占位稿 + 段落/分镜
        sc = j["script"]
        assert sc["title"] == "第1集 续卷开篇" and "续卷开篇" in sc["content"]
        assert j["segments"] >= 1 and j["shots"] >= 1
        segs = client.get("/api/projects/%s/segments" % npid).json()
        assert len(segs) == j["segments"]
        hin = db.get_setting("handoff_in_" + npid, {})
        assert hin.get("source_pid") == pid and hin.get("engine") == "stub"
    finally:
        _clean_project(npid)
        _clean_project(pid)


def test_from_handoff_ai_scene(client, monkeypatch):
    from app import db
    from app.routers import wizard
    pid, _ = _seed_src("s2")
    seen = {}

    async def fake_ask(msgs, temperature=0.5, max_tokens=4096):
        seen["user"] = msgs[-1]["content"]
        return ("第1集 新卷开局\n"
                "场景1｜林家老宅｜夜｜内\n△雨夜，顾少把玉佩放在桌上，林岚的遗像立在旁边。\n顾少：这玉，不是你的。\n"
                "场景2｜天台｜夜｜外\n△新反派撑伞走上天台，俯视整座城市。\n神秘人：游戏才刚开始。\n")

    monkeypatch.setattr(wizard, "_ask", fake_ask)
    r = client.post("/api/wizard/from-handoff", json={"source_pid": pid, "write_scene": True})
    assert r.status_code == 200, r.text
    j = r.json()
    npid = j["project"]["id"]
    try:
        assert j["engine"] == "ai"
        assert "玉佩的来历" in seen["user"] and "林岚" in seen["user"]  # 交接单 + 上卷人物都给到模型
        assert "场景1｜林家老宅" in j["script"]["content"]
        assert j["segments"] >= 2 and j["shots"] >= 2
        assert j["project"]["name"] == "《上卷项目》· 续卷"  # 默认项目名
    finally:
        _clean_project(npid)
        _clean_project(pid)


def test_from_handoff_options_and_upload(client, monkeypatch):
    from app import db
    from app.routers import wizard
    pid, handoff = _seed_src("s3")
    # 不带入档案 / 方案，不写 AI
    r = client.post("/api/wizard/from-handoff", json={"source_pid": pid, "name": "精简续卷", "import_bible": False, "import_plan": False, "write_scene": False})
    assert r.status_code == 200
    j = r.json()
    npid = j["project"]["id"]
    try:
        assert j["bible"]["imported"] is False and db.get_setting("bible_" + npid, None) is None
        eff = client.get("/api/projects/%s/plan/effective" % npid).json()["plan"]
        assert not eff.get("visualBrief") and not eff.get("episodeGuide")
        assert j["script"]["content"].startswith("第1集 续卷开篇")
    finally:
        _clean_project(npid)
    # 上传交接单 JSON（无 source_pid）
    r = client.post("/api/wizard/from-handoff", json={"handoff": handoff, "name": "上传交接续卷", "write_scene": False})
    assert r.status_code == 200, r.text
    j = r.json()
    npid = j["project"]["id"]
    try:
        assert j["bible"]["imported"] is False
        eff = client.get("/api/projects/%s/plan/effective" % npid).json()["plan"]
        assert eff["visualBrief"] == "冷冽悬疑，雨夜霓虹" and "续卷交接" in eff["episodeGuide"]
        assert j["source"]["project_id"] == ""
    finally:
        _clean_project(npid)
        _clean_project(pid)
    # 错误分支
    assert client.post("/api/wizard/from-handoff", json={"source_pid": "nope"}).status_code == 404
    assert client.post("/api/wizard/from-handoff", json={}).status_code == 400
    assert client.post("/api/wizard/from-handoff", json={"handoff": {"format": "bad", "text": "x"}}).status_code == 400
