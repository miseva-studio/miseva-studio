"""智能调度中心 + 自动走查回归：规则配置 / 暂停恢复 / 优先级排队闸门 / 队列取消 / 自动走查报告。"""
import asyncio
import json


def _clean_rules():
    from app import db
    for k in ("dispatch_rules", "autocheck_last", "autocheck_history", "autocheck_auto_at"):
        try:
            db.execute("DELETE FROM settings WHERE key=?", (k,))
        except Exception:
            pass


def test_rules_get_save_and_clamp(client):
    from app import db, dispatch
    _clean_rules()
    r = client.get("/api/dispatch/rules")
    assert r.status_code == 200
    j = r.json()
    assert j["ok"] and j["rules"]["max_gpu_jobs"] == 1 and j["rules"]["paused"] is False
    ids = {x["id"] for x in j["catalog"]}
    for k in ("prompt_missing", "segment_long", "continuity_thread", "video_stale", "plan_visual"):
        assert k in ids
    assert [g["id"] for g in j["groups"]][0] == "plan"
    # 部分更新 + 越界夹紧
    r = client.post("/api/dispatch/rules", json={
        "max_gpu_jobs": 99,
        "priority": ["audio", "video", "unknown"],
        "autocheck": {"interval_min": 15, "disabled_rules": ["video_missing"],
                      "thresholds": {"segment_max_chars": 1, "prompt_max_chars": 500, "thread_stale": 2}},
    })
    assert r.status_code == 200
    rules = r.json()["rules"]
    assert rules["max_gpu_jobs"] == 4
    assert rules["priority"][:2] == ["audio", "video"] and set(rules["priority"]) == set(dispatch.KINDS)
    ac = rules["autocheck"]
    assert ac["interval_min"] == 15 and ac["disabled_rules"] == ["video_missing"]
    assert ac["thresholds"]["segment_max_chars"] == 20  # 下限夹紧
    assert ac["thresholds"]["prompt_max_chars"] == 500 and ac["thresholds"]["thread_stale"] == 2
    assert db.get_setting("dispatch_rules", {}).get("max_gpu_jobs") == 4
    _clean_rules()
    dispatch.reset_state_for_tests()


def test_pause_resume_state(client):
    _clean_rules()
    r = client.post("/api/dispatch/pause", json={"paused": True, "note": "维护中"})
    assert r.status_code == 200
    j = r.json()
    assert j["paused"] is True and j["pauseNote"] == "维护中" and j["pausedAt"] > 0
    st = client.get("/api/dispatch/state").json()
    assert st["paused"] is True and st["maxGpuJobs"] == 1 and "waiting" in st and "comfy" in st
    r = client.post("/api/dispatch/pause", json={"paused": False})
    assert r.json()["paused"] is False and r.json()["pausedAt"] == 0
    _clean_rules()


def test_gate_priority_pause_and_cancel(client):
    from app import db, dispatch
    from app.common import _CANCELLED
    _clean_rules()
    dispatch.reset_state_for_tests()
    db.set_setting("dispatch_rules", {"max_gpu_jobs": 1, "priority": ["video", "image", "audio", "workflow"], "paused": False})

    async def main():
        # 占住唯一槽位
        t0 = await dispatch.acquire("workflow", "t_hold")
        snap = dispatch.snapshot()
        assert len(snap["active"]) == 1 and snap["active"][0]["kind"] == "workflow"
        order = []

        async def worker(kind, tid):
            tok = await dispatch.acquire(kind, tid)
            order.append(kind)
            await asyncio.sleep(0.02)
            await dispatch.release(tok)

        tasks = [asyncio.create_task(worker(k, "t_" + k)) for k in ("audio", "image", "video")]
        await asyncio.sleep(0.15)
        snap = dispatch.snapshot()
        assert [w["kind"] for w in snap["waiting"]] == ["video", "image", "audio"]
        assert [w["pos"] for w in snap["waiting"]] == [1, 2, 3]
        await dispatch.release(t0)
        await asyncio.gather(*tasks)
        assert order == ["video", "image", "audio"]

        # 暂停：等待中的任务拿不到槽位，恢复后立即通过
        dispatch.set_paused(True, "暂停测试")
        tk = asyncio.create_task(worker("video", "t_paused"))
        await asyncio.sleep(0.35)
        assert not tk.done()
        snap = dispatch.snapshot()
        assert snap["paused"] is True and [w["kind"] for w in snap["waiting"]] == ["video"]
        assert snap["active"] == []
        dispatch.set_paused(False)
        await asyncio.wait_for(tk, timeout=2.0)
        assert dispatch.snapshot()["waiting"] == []

        # 排队中被取消：直接退出队列
        hold = await dispatch.acquire("workflow", "t_hold2")
        _CANCELLED.add("t_cancel")
        try:
            try:
                await asyncio.wait_for(dispatch.acquire("video", "t_cancel"), timeout=2.0)
                raise AssertionError("should be cancelled")
            except asyncio.CancelledError:
                pass
        finally:
            _CANCELLED.discard("t_cancel")
            await dispatch.release(hold)
        snap = dispatch.snapshot()
        assert snap["active"] == [] and snap["waiting"] == []

    try:
        asyncio.run(main())
    finally:
        dispatch.reset_state_for_tests()
        _clean_rules()


def test_queue_cancel_endpoint(client):
    from app import db, dispatch
    _clean_rules()
    t = db.now()
    for tid in ("tk_dp1", "tk_dp2", "tk_dp3"):
        try:
            db.execute("DELETE FROM tasks WHERE id=?", (tid,))
        except Exception:
            pass
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               ("tk_dp1", "", "workflow", "pending", 0, json.dumps({"kind": "video", "name": "排队视频"}), t, t))
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               ("tk_dp2", "", "workflow", "pending", 0, json.dumps({"kind": "image", "name": "排队图片"}), t + 1, t + 1))
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               ("tk_dp3", "", "prompt", "running", 30, json.dumps({"kind": "shot_prompt"}), t + 2, t + 2))
    st = client.get("/api/dispatch/state").json()
    ids = [x["id"] for x in st["tasks"]]
    assert "tk_dp1" in ids and "tk_dp3" in ids
    row = next(x for x in st["tasks"] if x["id"] == "tk_dp1")
    assert row["name"] == "排队视频" and row["kind"] == "video"
    assert st["counts"]["pending"] >= 2 and st["counts"]["running"] >= 1
    # 指定任务取消
    r = client.post("/api/dispatch/queue/cancel", json={"task_id": "tk_dp3"}).json()
    assert r["ok"] and r["cancelled"] == 1
    assert db.one("SELECT status FROM tasks WHERE id=?", ("tk_dp3",))["status"] == "cancelled"
    # 全部排队取消
    r = client.post("/api/dispatch/queue/cancel", json={"pending": True}).json()
    assert r["ok"] and r["cancelled"] >= 2
    assert db.one("SELECT status FROM tasks WHERE id=?", ("tk_dp1",))["status"] == "cancelled"
    assert db.one("SELECT status FROM tasks WHERE id=?", ("tk_dp2",))["status"] == "cancelled"
    assert client.post("/api/dispatch/queue/cancel", json={}).status_code == 400
    for tid in ("tk_dp1", "tk_dp2", "tk_dp3"):
        db.execute("DELETE FROM tasks WHERE id=?", (tid,))
    _clean_rules()


def _seed_check(tag="dc"):
    from app import db
    pid = "p_" + tag
    s1, s2 = "s_" + tag + "1", "s_" + tag + "2"
    g1, g2, g3 = "g_" + tag + "1", "g_" + tag + "2", "g_" + tag + "3"
    sh1, sh2, sh3, sh4 = "sh_" + tag + "1", "sh_" + tag + "2", "sh_" + tag + "3", "sh_" + tag + "4"
    a_ok, a_nofile = "a_" + tag + "_ok", "a_" + tag + "_empty"
    take1, take2 = "t_" + tag + "1", "t_" + tag + "2"
    for tb, ids in (("projects", [pid]), ("scripts", [s1, s2]), ("script_segments", [g1, g2, g3]),
                    ("shots", [sh1, sh2, sh3, sh4]), ("assets", [a_ok, a_nofile]), ("shot_takes", [take1, take2])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "走查测试项目", "", "", t, t))
    ep1 = ("第1集 天台对峙\n场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边缘。\n林岚：结束了。\n顾少：你把话说清楚！\n\n"
           "场景2｜街道｜日｜外\n△雨夜追车，霓虹灯闪过湿滑路面，两人在雨中对峙许久。\n\n次日清晨。\n场景3｜客厅｜夜｜内\n△林岚翻看旧相册，眼神坚定。\n")
    ep2 = "第2集 反击\n场景1｜天台｜夜｜外\n△林岚再次来到天台。\n林岚：你以为结束了吗？\n"
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s1, pid, "第1集 天台对峙", ep1, t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s2, pid, "第2集 反击", ep2, t + 1, t + 1))
    # 段落：g1 超长；g2 正文为空；g3 正常
    long_txt = "雨夜追车，霓虹灯闪过湿滑路面。" * 12
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g1, pid, s1, 1, "超长段", long_txt, 20, "待制作", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g2, pid, s1, 2, "空段", "", 3, "待制作", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g3, pid, s2, 1, "第二集段", "林岚再次来到天台。", 4, "待制作", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a_ok, pid, "character", "林岚", "library/a.png", "", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a_nofile, pid, "prop", "玉佩", "", "", "{}", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,prompt_locked,status,params,slots,created_at"
    # sh1: 缺提示词(错误) + 绑定未生成文件素材 + 重复绑定
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh1, pid, s1, g1, 1, "超长段", "雨夜街道", "中景", "20s", "雨夜追车", "", "跟拍", "", 0, "idle",
                json.dumps({"review": "rework", "reworkReason": "节奏太拖"}), json.dumps({"img": [a_nofile, a_nofile], "aud": [], "vid": []}), t))
    # sh2: 提示词含中文 + 过长 + 待更新 + 锁稿变更 + 有采用成片但待审核 + 成片需更新
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh2, pid, s1, g2, 2, "空段", "天台", "近景", "3s", "", "", "", ("中文提示词" * 130), 1, "done",
                json.dumps({"review": "pending", "lockedPrompt": "另一版锁稿"}), json.dumps({"img": [a_ok], "aud": [], "vid": []}), t))
    # sh3: 正常
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh3, pid, s2, g3, 1, "第二集段", "天台", "中景", "4s", "林岚再次来到天台", "林岚：你以为结束了吗？", "固定",
                "Cinematic night rooftop. A woman returns.", 0, "idle", json.dumps({"review": "pending"}), "{}", t))
    try:
        db.execute("UPDATE shots SET prompt_stale=?, video_stale=? WHERE id=?", ("剧本已修改", "提示词已更新", sh2))
        db.execute("UPDATE shots SET prompt_stale='' , video_stale='' WHERE id IN (?,?)", (sh1, sh3))
    except Exception:
        pass
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (take2, sh2, pid, 1, "", "takes/t.mp4", "/media/takes/t.mp4", "local", 3.0, "done", 1, t, t))
    # 故事档案：林岚第1集死亡 + 未回收伏笔 + 未登记世界规则
    db.set_setting("bible_" + pid, {
        "people": [{"id": "b1", "name": "林岚", "role": "主角", "aliases": "", "identity": "", "state": "第1集死亡", "note": ""}],
        "relations": [], "worldRules": [], "locations": [{"id": "l1", "name": "天台", "note": ""}, {"id": "l2", "name": "街道", "note": ""}],
        "props": [], "threads": [{"id": "th1", "title": "玉佩的来历", "state": "open", "episode": 1, "note": ""}],
        "knows": [], "events": [],
    })
    return {"pid": pid, "s1": s1, "s2": s2, "g1": g1, "g2": g2, "sh1": sh1, "sh2": sh2, "sh3": sh3}


def test_autocheck_report(client):
    from app import db
    _clean_rules()
    ids = _seed_check("dc1")
    pid = ids["pid"]
    # 先放一个未绑定的 pending 任务无关；调低阈值让规则可测
    client.post("/api/dispatch/rules", json={"autocheck": {"thresholds": {"thread_stale": 1, "prompt_max_chars": 500}}})
    r = client.post("/api/dispatch/autocheck", json={"project_id": pid})
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["scope"] == "project" and rep["projectIds"] == [pid] and rep["projects"][0]["id"] == pid
    rc = rep["ruleCounts"]
    for rule in ("plan_visual", "segment_long", "segment_empty", "prompt_missing", "prompt_cjk", "prompt_long",
                 "prompt_stale", "prompt_locked_changed", "asset_missing_file", "asset_dup", "slots_missing",
                 "review_rework", "review_pending", "video_stale", "continuity_people", "continuity_thread"):
        assert rc.get(rule, 0) >= 1, rule
    # 未解析/缺提示词等错误级
    msgs = [it["message"] for it in rep["projects"][0]["issues"]]
    assert any("缺提示词" in m for m in msgs)
    assert any("第1集第1段" in m and "偏长" in m for m in msgs)
    assert any("林岚" in m and "已退场" in m for m in msgs)
    assert any("玉佩的来历" in m and "未回收" in m for m in msgs)
    # 跳转目标页签
    by_rule = {it["rule"]: it for it in rep["projects"][0]["issues"]}
    assert by_rule["prompt_missing"]["tab"] == "director" and by_rule["prompt_missing"]["script_id"] == ids["s1"]
    assert by_rule["review_rework"]["tab"] == "deliver" and by_rule["review_rework"]["shot_id"] == ids["sh1"]
    assert by_rule["continuity_thread"]["tab"] == "bible"
    # 最近报告已保存
    last = client.get("/api/dispatch/autocheck/last").json()
    assert last["report"]["at"] == rep["at"] and last["history"][0]["summary"]["total"] == rep["summary"]["total"]
    # 停用规则后不再出现
    client.post("/api/dispatch/rules", json={"autocheck": {"disabled_rules": ["prompt_cjk", "review_rework"]}})
    rep2 = client.post("/api/dispatch/autocheck", json={"project_id": pid}).json()
    assert "prompt_cjk" not in rep2["ruleCounts"] and "review_rework" not in rep2["ruleCounts"]
    assert "prompt_long" in rep2["ruleCounts"]
    # 不存在的项目 404
    assert client.post("/api/dispatch/autocheck", json={"project_id": "nope"}).status_code == 404
    _clean_rules()


def test_autocheck_auto_interval(client, monkeypatch):
    from app import autocheck, dispatch
    _clean_rules()
    _seed_check("dc2")
    client.post("/api/dispatch/rules", json={"autocheck": {"enabled": True, "interval_min": 15}})
    r1 = autocheck.maybe_auto_run()
    assert r1 and r1["auto"] is True and r1["scope"] == "all" and r1["summary"]["total"] > 0
    # 同一间隔内不重复跑
    assert autocheck.maybe_auto_run() is None
    # 关闭间隔
    client.post("/api/dispatch/rules", json={"autocheck": {"interval_min": 0}})
    assert autocheck.maybe_auto_run() is None
    # 关闭自动走查
    client.post("/api/dispatch/rules", json={"autocheck": {"enabled": False, "interval_min": 15}})
    assert autocheck.maybe_auto_run() is None
    _clean_rules()
    dispatch.reset_state_for_tests()
