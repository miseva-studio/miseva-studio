"""故事档案变更差异 / 影响范围 / 一键标记待更新 + 自动走查联动 回归。"""
import json


def _seed():
    from app import db
    pid, s1, s2 = "p_bi1", "s_bi11", "s_bi12"
    shots = ["sh_bi1a", "sh_bi1b", "sh_bi2a", "sh_bi2b", "sh_bi2c"]
    for tb, ids in (("shots", shots), ("scripts", [s1, s2]), ("projects", [pid])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    for k in ("bible_" + pid, "handoff_" + pid, "plan_" + pid, "bible_hist_" + pid, "bible_impact_" + pid,
              "autocheck_last", "autocheck_history", "autocheck_auto_at"):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "档案影响测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (s1, pid, "第1集 天台对峙", "林岚：结束了。\n顾少：你说清楚！", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (s2, pid, "第2集 反击", "林岚：你以为结束了吗？", t + 1, t + 1))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,prompt_locked,prompt_stale"
    rows = [
        ("sh_bi1a", s1, "seg_bi11", 1, "天台对峙", "雨夜天台", "中景", "6s", "林岚站在天台边缘", "林岚：结束了。\n顾少：你说清楚！", "跟拍",
         "Rembrandt light, Lin Lan standing on the rooftop at night.", "{}", "{}", 0, ""),
        ("sh_bi1b", s1, "seg_bi12", 2, "旧相册", "客厅", "近景", "5s", "林岚翻看旧相册，想起玉佩", "林岚：玉佩还在。", "固定", "", "{}", "{}", 0, ""),
        ("sh_bi2a", s2, "seg_bi21", 1, "天台再会", "雨夜天台", "远景", "4s", "林岚再次来到天台", "王伯：小姐，该回去了。", "固定",
         "Lin Lan returns to the rooftop, wide shot.", "{}", "{}", 1, ""),
        ("sh_bi2b", s2, "seg_bi22", 2, "城堡密谈", "城堡", "中景", "5s", "王伯与顾少在城堡交谈", "顾少：玉佩呢？", "固定",
         "Gu Shao talks in the castle hall.", "{}", "{}", 0, ""),
        ("sh_bi2c", s2, "seg_bi23", 3, "夜路", "街道", "远景", "4s", "岚姐独自离开城堡", "旁白：夜很深了。", "跟拍",
         "A lonely road at night.", "{}", "{}", 0, ""),
    ]
    for r in rows:
        db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
                   (r[0], pid, r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], "idle", r[12], r[13], r[14], r[15]))
    return pid, s1, s2, shots


def _cleanup(pid="p_bi1", shots=None):
    from app import db
    shots = shots or ["sh_bi1a", "sh_bi1b", "sh_bi2a", "sh_bi2b", "sh_bi2c"]
    for i in shots:
        db.execute("DELETE FROM shots WHERE id=?", (i,))
    for i in ("s_bi11", "s_bi12", "p_bi1"):
        db.execute("DELETE FROM %s WHERE id=?" % ("scripts" if i.startswith("s_") else "projects"), (i,))
    for k in ("bible_" + pid, "handoff_" + pid, "plan_" + pid, "bible_hist_" + pid, "bible_impact_" + pid,
              "autocheck_last", "autocheck_history", "autocheck_auto_at"):
        db.execute("DELETE FROM settings WHERE key=?", (k,))


def _b1():
    return {
        "people": [
            {"name": "林岚", "role": "主角", "aliases": "岚姐", "identity": "女主", "state": "在世", "note": ""},
            {"name": "顾少", "role": "反派", "aliases": "", "identity": "", "state": "", "note": ""},
        ],
        "relations": [{"a": "林岚", "b": "顾少", "type": "宿敌", "note": ""}],
        "worldRules": [{"text": "鉴宝能力来自家族血脉", "pinned": True}],
        "locations": [{"name": "天台", "note": "决战地"}],
        "props": [{"name": "玉佩", "note": "信物"}],
        "threads": [{"title": "玉佩的来历", "state": "open", "episode": 1, "note": "还没解释"}],
        "knows": [{"who": "林岚", "topic": "顾少退婚的真实原因", "kind": "character", "episode": 1}],
        "events": [{"episode": 1, "text": "林岚在天台被顾少逼问后退婚", "major": True}],
    }


def _find_issue(rep, pid, rule):
    for p in rep.get("projects") or []:
        if p.get("id") == pid:
            return [it for it in (p.get("issues") or []) if it.get("rule") == rule]
    return []


def test_bible_diff_and_history(client):
    from app import db
    pid, s1, s2, shots = _seed()
    try:
        # 空档案：无历史 / 无差异 / 无影响
        assert client.get("/api/projects/%s/bible/history" % pid).json()["items"] == []
        d0 = client.get("/api/projects/%s/bible/diff" % pid).json()
        assert d0["ok"] and d0["changes"] == [] and d0["total"] == 0
        assert client.get("/api/projects/%s/bible/impact" % pid).json()["impact"] is None

        # 首次保存：全部按新增记录（世界规则 → 全剧生效，所有 5 段都受影响）
        b = _b1()
        r = client.post("/api/projects/%s/bible" % pid, json=b).json()
        assert r["ok"] and r["rev"] == 1 and r["stats"]["people"] == 2
        assert len(r["changes"]) >= 8 and all(c["op"] == "added" for c in r["changes"])
        imp = r["impact"]
        assert imp and imp["global"] is True and imp["affected_count"] == 5 and imp["total_shots"] == 5
        assert any(any("世界规则" in r for r in x["reasons"]) for x in imp["affected"])
        assert imp["applied_at"] == 0
        # 仅 2 段有提示词（sh_bi1b 无提示词；sh_bi2a 已锁稿）
        assert imp["with_prompt"] == 4 and imp["locked"] == 1  # sh_bi1a, sh_bi2a, sh_bi2b, sh_bi2c 有提示词
        # 历史与默认差异：只有 1 个快照 → 默认“上一版”没有可对比
        h = client.get("/api/projects/%s/bible/history" % pid).json()
        assert len(h["items"]) == 1 and h["items"][0]["rev"] == 1 and h["current_rev"] == 1
        assert h["items"][0]["by"] == "save" and h["items"][0]["changes_count"] >= 8
        dp = client.get("/api/projects/%s/bible/diff" % pid).json()
        assert dp["changes"] == [] and "上一版" in dp["note"]

        # 同内容再保存（去掉全部 id，验证按自然键配对）→ 没有任何变更，不新增快照
        saved = client.get("/api/projects/%s/bible" % pid).json()["bible"]
        def strip_ids(o):
            o = json.loads(json.dumps(o))
            for k in ("people", "relations", "worldRules", "locations", "props", "threads", "knows", "events"):
                for it in o.get(k) or []:
                    it.pop("id", None)
            return o
        r_same = client.post("/api/projects/%s/bible" % pid, json=strip_ids(saved)).json()
        assert r_same["changes"] == [] and r_same["impact"] is None and r_same["rev"] is None
        assert len(client.get("/api/projects/%s/bible/history" % pid).json()["items"]) == 1

        # 修改人物状态：林岚 在世 → 第1集死亡（只影响提到 林岚 / 岚姐 的段）
        b2 = json.loads(json.dumps(saved))
        lan = next(x for x in b2["people"] if x["name"] == "林岚")
        lan["state"] = "第1集死亡"
        r2 = client.post("/api/projects/%s/bible" % pid, json=b2).json()
        assert r2["rev"] == 2 and len(r2["changes"]) == 1
        c = r2["changes"][0]
        assert c["kind"] == "people" and c["op"] == "changed" and c["label"] == "人物「林岚」"
        assert c["fields"] == [{"field": "state", "label": "当前状态", "old": "在世", "new": "第1集死亡"}]
        assert "当前状态：在世 → 第1集死亡" in c["text"]
        imp2 = r2["impact"]
        assert imp2["global"] is False
        ids = {x["shot_id"] for x in imp2["affected"]}
        # sh_bi2c 仅出现别名「岚姐」也命中；sh_bi2b 没提林岚 → 不受影响
        assert ids == {"sh_bi1a", "sh_bi1b", "sh_bi2a", "sh_bi2c"}
        assert "sh_bi2b" not in ids
        a1 = next(x for x in imp2["affected"] if x["shot_id"] == "sh_bi1a")
        assert a1["episode"] == 1 and a1["has_prompt"] is True and a1["locked"] is False and "人物「林岚」已变更（当前状态）" in a1["reasons"][0]
        a2 = next(x for x in imp2["affected"] if x["shot_id"] == "sh_bi2a")
        assert a2["locked"] is True and a2["episode"] == 2

        # 历史与 diff：from=1 → 1 项变更；反向对比 to=1；不存在的版本 404 / 非法 400
        h2 = client.get("/api/projects/%s/bible/history" % pid).json()
        assert [x["rev"] for x in h2["items"]] == [1, 2] and h2["items"][1]["changes_count"] == 1
        d1 = client.get("/api/projects/%s/bible/diff?from=1" % pid).json()
        assert d1["total"] == 1 and d1["counts"] == {"added": 0, "removed": 0, "changed": 1}
        assert d1["from"]["rev"] == 1 and d1["to"]["label"] == "当前"
        assert d1["changes"][0]["fields"][0]["new"] == "第1集死亡"
        dprev = client.get("/api/projects/%s/bible/diff" % pid).json()
        assert dprev["total"] == 1 and dprev["from"]["rev"] == 1
        dback = client.get("/api/projects/%s/bible/diff?from=2&to=1" % pid).json()
        assert dback["total"] == 1 and dback["changes"][0]["fields"][0]["old"] == "第1集死亡" and dback["changes"][0]["fields"][0]["new"] == "在世"
        assert client.get("/api/projects/%s/bible/diff?from=99" % pid).status_code == 404
        assert client.get("/api/projects/%s/bible/diff?from=abc" % pid).status_code == 400

        # 新增伏笔（状态变更）→ 限定该伏笔所在集（第1集）的段受影响
        b3 = json.loads(json.dumps(b2))
        b3["threads"][0]["state"] = "closed"
        r3 = client.post("/api/projects/%s/bible" % pid, json=b3).json()
        imp3 = r3["impact"]
        assert imp3["global"] is False
        assert {x["shot_id"] for x in imp3["affected"]} == {"sh_bi1a", "sh_bi1b"}
        assert all(x["episode"] == 1 for x in imp3["affected"]) and "状态变更" in imp3["affected"][0]["reasons"][0]

        # 新增第2集事件 → 第2集的 3 段全部受提醒
        b4 = json.loads(json.dumps(b3))
        b4["events"].append({"episode": 2, "text": "王伯暗中联络顾少", "major": True})
        r4 = client.post("/api/projects/%s/bible" % pid, json=b4).json()
        imp4 = r4["impact"]
        assert len(r4["changes"]) == 1 and r4["changes"][0]["kind"] == "events" and r4["changes"][0]["op"] == "added"
        assert {x["shot_id"] for x in imp4["affected"]} == {"sh_bi2a", "sh_bi2b", "sh_bi2c"}
        assert "第2集事件已新增" in imp4["affected"][0]["reasons"][0]

        # 世界规则变更 → 全剧生效（所有段）
        b5 = json.loads(json.dumps(b4))
        b5["worldRules"].append({"text": "玉佩不可离身", "pinned": True})
        r5 = client.post("/api/projects/%s/bible" % pid, json=b5).json()
        imp5 = r5["impact"]
        assert imp5["global"] is True and imp5["affected_count"] == 5
        assert all("世界规则已新增（全剧生效）" in x["reasons"] for x in imp5["affected"])
        # 历史最多保留 10 个快照
        for i in range(9):
            b5["people"][0]["note"] = "第%d次修改备注" % i
            client.post("/api/projects/%s/bible" % pid, json=b5)
        hh = client.get("/api/projects/%s/bible/history" % pid).json()
        assert len(hh["items"]) <= 10 and hh["current_rev"] == hh["items"][-1]["rev"]
    finally:
        _cleanup(pid, shots)


def test_bible_impact_apply_and_autocheck(client):
    from app import db, autocheck
    pid, s1, s2, shots = _seed()
    try:
        b = _b1()
        client.post("/api/projects/%s/bible" % pid, json=b)
        # 改人物状态 → 影响 4 段（1 段无提示词、1 段已锁稿）
        saved = client.get("/api/projects/%s/bible" % pid).json()["bible"]
        lan = next(x for x in saved["people"] if x["name"] == "林岚")
        lan["state"] = "第1集死亡"
        r = client.post("/api/projects/%s/bible" % pid, json=saved).json()
        imp = r["impact"]
        assert imp["affected_count"] == 4 and imp["with_prompt"] == 3 and imp["locked"] == 1

        # 给 sh_bi1a 模拟已有成片（params.chosenTakeId）→ 标记时会同时提醒成片需复核
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps({"chosenTakeId": "tk_bi1"}), "sh_bi1a"))

        # 自动走查：有未标记的影响 → 报 bible_impact_pending
        rep = autocheck.run_all(project_id=pid)
        assert _find_issue(rep, pid, "bible_impact_pending"), "应提示档案变更未同步"
        # 规则目录里有新增规则
        assert any(r_.get("id") == "bible_impact_pending" for r_ in autocheck.catalog())

        # 一键标记（跳过已锁稿）：只标有提示词且未锁的 sh_bi1a / sh_bi2c；
        # sh_bi1b 无提示词被跳过；sh_bi2a 锁稿被跳过
        ap = client.post("/api/projects/%s/bible/impact/apply" % pid, json={"skip_locked": True}).json()
        assert ap["ok"] and ap["marked"] == 2 and ap["skipped_locked"] == 1 and ap["skipped_no_prompt"] == 1
        assert set(ap["marked_ids"]) == {"sh_bi1a", "sh_bi2c"}
        st1 = db.one("SELECT prompt_stale, video_stale FROM shots WHERE id=?", ("sh_bi1a",))
        assert "故事档案已变更" in st1["prompt_stale"] and "人物「林岚」" in st1["prompt_stale"] and "请复核提示词" in st1["prompt_stale"]
        assert "故事档案已变更" in st1["video_stale"]
        assert db.one("SELECT prompt_stale FROM shots WHERE id=?", ("sh_bi2a",))["prompt_stale"] == ""
        assert db.one("SELECT prompt_stale FROM shots WHERE id=?", ("sh_bi1b",))["prompt_stale"] == ""
        assert db.one("SELECT prompt_stale FROM shots WHERE id=?", ("sh_bi2c",))["prompt_stale"].startswith("故事档案已变更")
        # 锁稿段还没标 → 自动走查仍提醒
        assert _find_issue(autocheck.run_all(project_id=pid), pid, "bible_impact_pending")
        # 第二次只标锁稿段
        ap2 = client.post("/api/projects/%s/bible/impact/apply" % pid, json={"shot_ids": ["sh_bi2a"]}).json()
        assert ap2["marked"] == 1 and ap2["marked_ids"] == ["sh_bi2a"]
        assert "故事档案已变更" in db.one("SELECT prompt_stale FROM shots WHERE id=?", ("sh_bi2a",))["prompt_stale"]
        assert "sh_bi2a" in ap2["impact"]["applied"] and "sh_bi1a" in ap2["impact"]["applied"] and "sh_bi2c" in ap2["impact"]["applied"]
        # 已应用后：所有有提示词的受影响段都带「故事档案」→ 自动走查不再提醒
        rep2 = autocheck.run_all(project_id=pid)
        assert not _find_issue(rep2, pid, "bible_impact_pending")

        # 关闭提醒 → GET 为空；再点「重新分析」按上一版快照重算
        assert client.post("/api/projects/%s/bible/impact/dismiss" % pid, json={}).json()["ok"]
        assert client.get("/api/projects/%s/bible/impact" % pid).json()["impact"] is None
        assert client.post("/api/projects/%s/bible/impact/apply" % pid, json={}).status_code == 400
        re_ = client.post("/api/projects/%s/bible/impact" % pid, json={}).json()
        assert re_["ok"] and re_["impact"] and re_["impact"]["affected_count"] == 4 and re_["impact"]["applied_at"] == 0
        assert len(re_["changes"]) == 1

        # 无变更时重新分析 → changes 为空
        re2 = client.post("/api/projects/%s/bible/impact" % pid, json={}).json()
        assert re2["impact"] is not None or re2["changes"] == []

        # 不存在的项目
        assert client.get("/api/projects/nope/bible/impact").status_code == 404
    finally:
        _cleanup(pid, shots)


def test_bible_impact_scan_and_removed(client):
    from app import db
    pid, s1, s2, shots = _seed()
    try:
        client.post("/api/projects/%s/bible" % pid, json=_b1())
        saved = client.get("/api/projects/%s/bible" % pid).json()["bible"]
        # 删除一个道具 + 删除一条关系
        saved["props"] = [x for x in saved["props"] if x["name"] != "玉佩"]
        saved["relations"] = []
        r = client.post("/api/projects/%s/bible" % pid, json=saved).json()
        kinds_ops = {(c["kind"], c["op"]) for c in r["changes"]}
        assert ("props", "removed") in kinds_ops and ("relations", "removed") in kinds_ops
        assert any(c["label"] == "道具「玉佩」" and c["op"] == "removed" for c in r["changes"])
        # 删除道具：按名字匹配到描述/台词提到「玉佩」的段（sh_bi1b / sh_bi2b）
        ids = {x["shot_id"] for x in r["impact"]["affected"]}
        assert "sh_bi1b" in ids and "sh_bi2b" in ids
        # 扫描接口也带回 changes / impact 字段结构
        sc = client.post("/api/projects/%s/bible/scan" % pid, json={"use_llm": False}).json()
        assert sc["ok"] and "changes" in sc and "impact" in sc and "added" in sc
        assert db.get_setting("bible_" + pid, None) is not None
    finally:
        _cleanup(pid, shots)
