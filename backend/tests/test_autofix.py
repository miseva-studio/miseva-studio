"""自动走查联动 · 一键修复回归：修复规划 / 即时修复（锁稿、档案扫描、段落解析）/ 后台任务（提示词、素材出图）/ 失败任务重试。"""
import json
import time


def _seed(tag="af"):
    from app import db
    pid = "p_" + tag
    s1, s2 = "s_" + tag + "1", "s_" + tag + "2"
    g2 = "g_" + tag + "2"
    sh_p, sh_l = "sh_" + tag + "_p", "sh_" + tag + "_l"
    a_miss, a_ok, a_aud = "a_" + tag + "_miss", "a_" + tag + "_ok", "a_" + tag + "_aud"
    tk_wf, tk_chat = "tk_" + tag + "_wf", "tk_" + tag + "_chat"
    for tb, ids in (("projects", [pid]), ("scripts", [s1, s2]), ("script_segments", [g2]), ("shots", [sh_p, sh_l]),
                    ("assets", [a_miss, a_ok, a_aud]), ("tasks", [tk_wf, tk_chat])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    for k in ("bible_" + pid, "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "一键修复测试项目", "", "", t, t))
    # s1：有正文但无段落 → fix_segments
    ep1 = "第1集 广场\n场景1｜广场｜日｜外\n△广场上人来人往。\n场景2｜天台｜夜｜外\n△林岚站在天台边缘。\n林岚：结束了。\n"
    ep2 = "第2集 反击\n场景1｜天台｜夜｜外\n△林岚再次来到天台。\n林岚：你来了。\n"
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s1, pid, "第1集 广场", ep1, t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (s2, pid, "第2集 反击", ep2, t + 1, t + 1))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g2, pid, s2, 1, "天台", "林岚再次来到天台。", 4, "待制作", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,prompt_locked,status,params,slots,created_at"
    # sh_p：缺提示词 → fix_prompts；sh_l：锁稿已变更 → fix_locks
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh_p, pid, s2, g2, 1, "天台再会", "天台", "中景", "4s", "林岚再次来到天台", "林岚：你来了。", "", "", 0, "idle", "{}", "{}", t))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh_l, pid, s2, "", 2, "锁稿段", "天台", "近景", "3s", "一个镜头", "", "", "新提示词", 1, "idle",
                json.dumps({"lockedPrompt": "旧锁稿", "review": "pending"}), "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a_miss, pid, "character", "林岚", "", "女主外观", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a_ok, pid, "character", "顾少", "library/a.png", "男配外观", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a_aud, pid, "audio", "配乐", "", "", "{}", t))
    # 失败任务：工作流（可重试）+ 聊天（不可重试）
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               (tk_wf, pid, "workflow", "failed", 0, json.dumps({"workflow": "cinecore-a02-acestep15", "prompt": "轻快配乐"}), t, t))
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
               (tk_chat, pid, "llm", "failed", 0, json.dumps({"kind": "chat", "name": "AI 对话：测试"}), t, t))
    return {"pid": pid, "s1": s1, "s2": s2, "g2": g2, "sh_p": sh_p, "sh_l": sh_l,
            "a_miss": a_miss, "a_ok": a_ok, "a_aud": a_aud, "tk_wf": tk_wf, "tk_chat": tk_chat}


def _clean(ids):
    from app import db
    for k in ("bible_" + ids["pid"], "plan_" + ids["pid"]):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    for tb, keys in (("projects", ["pid"]), ("scripts", ["s1", "s2"]), ("script_segments", ["g2"]),
                     ("shots", ["sh_p", "sh_l"]), ("assets", ["a_miss", "a_ok", "a_aud"]), ("tasks", ["tk_wf", "tk_chat"])):
        for k in keys:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (ids[k],))
            except Exception:
                pass
    # 清理修复过程中新增的段落 / 镜头 / 任务 / 设置
    for tb in ("script_segments", "shots"):
        try:
            db.execute("DELETE FROM %s WHERE project_id=?" % tb, (ids["pid"],))
        except Exception:
            pass
    try:
        rows = db.query("SELECT id FROM tasks WHERE project_id=?", (ids["pid"],)) or []
        for r in rows:
            db.execute("DELETE FROM tasks WHERE id=?", (r["id"],))
    except Exception:
        pass


def test_fix_plan_lists_actions(client):
    ids = _seed("fp")
    try:
        r = client.get("/api/dispatch/fix/plan?project_id=%s" % ids["pid"])
        assert r.status_code == 200, r.text
        j = r.json()
        acts = {a["id"]: a for a in j["actions"]}
        assert set(acts) == {"fix_prompts", "fix_assets", "fix_segments", "fix_bible_scan", "fix_locks", "fix_retry_failed"}
        assert acts["fix_prompts"]["count"] == 1 and acts["fix_prompts"]["needs"] == "llm" and acts["fix_prompts"]["async"] is True
        assert acts["fix_assets"]["count"] == 1 and "林岚" in acts["fix_assets"]["targets"]
        assert acts["fix_segments"]["count"] == 1 and acts["fix_segments"]["async"] is False
        assert acts["fix_locks"]["count"] == 1
        assert acts["fix_bible_scan"]["count"] >= 2
        assert acts["fix_retry_failed"]["count"] == 1  # 只算工作流失败，不算聊天失败
        assert all(a["title"] and a["desc"] and a["targets"] for a in j["actions"])
        assert j["total"] >= 7 and j["project_name"] == "一键修复测试项目"
        assert client.get("/api/dispatch/fix/plan").status_code == 400
        assert client.get("/api/dispatch/fix/plan?project_id=nope").status_code == 404
    finally:
        _clean(ids)


def test_fix_sync_actions_locks_bible_segments(client):
    from app import db
    ids = _seed("fs")
    try:
        r = client.post("/api/dispatch/fix", json={"project_id": ids["pid"], "actions": ["fix_locks", "fix_bible_scan", "fix_segments"]})
        assert r.status_code == 200, r.text
        j = r.json()
        assert j["ok"] and j["changed"] is True
        res = {x["id"]: x for x in j["results"]}
        assert res["fix_locks"]["ok"] and res["fix_locks"]["count"] == 1
        assert res["fix_bible_scan"]["ok"] and res["fix_bible_scan"]["count"] >= 2
        assert res["fix_segments"]["ok"] and res["fix_segments"]["count"] == 1 and res["fix_segments"]["segments"] >= 2
        # 锁稿快照已更新为当前提示词
        p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh_l"],))["params"])
        assert p["lockedPrompt"] == "新提示词" and p["review"] == "pending"
        # 故事档案已写入人物与地点（不覆盖、可再扫描）
        b = db.get_setting("bible_" + ids["pid"], {})
        names = [x["name"] for x in b.get("people") or []]
        assert "林岚" in names
        assert any(x["name"] == "天台" for x in b.get("locations") or [])
        # s1 已生成段落与分镜
        segs = client.get("/api/projects/%s/segments" % ids["pid"]).json()
        assert any(x["script_id"] == ids["s1"] for x in segs)
        shots = client.get("/api/projects/%s/shots" % ids["pid"]).json()
        assert len([x for x in shots if x["script_id"] == ids["s1"]]) >= 2
        # 再次规划：锁稿 / 段落 / 档案扫描都已消失
        plan2 = client.get("/api/dispatch/fix/plan?project_id=%s" % ids["pid"]).json()
        ids2 = {a["id"] for a in plan2["actions"]}
        assert "fix_locks" not in ids2 and "fix_segments" not in ids2 and "fix_bible_scan" not in ids2
        # 新增的 s1 段落分镜缺提示词 → fix_prompts 数量增加
        assert next(a for a in plan2["actions"] if a["id"] == "fix_prompts")["count"] >= 3
    finally:
        _clean(ids)


def test_fix_prompts_and_assets_async(client, monkeypatch):
    from app import db
    from app.routers import segments as seg_mod, asset_studio as ast_mod
    ids = _seed("fa")

    async def fake_prompt(shot_id, req):
        db.execute("UPDATE shots SET prompt=?, prompt_stale='' WHERE id=?", ("GENERATED PROMPT " + shot_id, shot_id))

    async def fake_asset(pid, aid, req):
        return {"ok": True, "task_id": "tk_fix_asset_" + aid, "asset": {"id": aid}}

    monkeypatch.setattr(seg_mod, "shot_prompt_generate", fake_prompt)
    monkeypatch.setattr(ast_mod, "generate_asset_image", fake_asset)
    try:
        r = client.post("/api/dispatch/fix", json={"project_id": ids["pid"], "actions": ["fix_prompts", "fix_assets"]})
        assert r.status_code == 200, r.text
        res = {x["id"]: x for x in r.json()["results"]}
        assert res["fix_prompts"]["ok"] and res["fix_prompts"]["count"] == 1 and len(res["fix_prompts"]["task_ids"]) == 1
        assert res["fix_assets"]["ok"] and res["fix_assets"]["count"] == 1 and res["fix_assets"]["task_ids"] == ["tk_fix_asset_" + ids["a_miss"]]
        # 提示词任务已入库（后台运行中/排队）
        tid = res["fix_prompts"]["task_ids"][0]
        trow = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
        assert trow and "生成提示词" in (trow.get("payload") or "") and trow.get("project_id") == ids["pid"]
        # 等后台 runner 执行（如果测试事件循环还活着，提示词会被 fake 写入；否则也不强求）
        time.sleep(0.3)
        # 错误分支
        assert client.post("/api/dispatch/fix", json={"project_id": ids["pid"], "actions": []}).status_code == 400
        assert client.post("/api/dispatch/fix", json={"actions": ["fix_locks"]}).status_code == 400
        bad = client.post("/api/dispatch/fix", json={"project_id": ids["pid"], "actions": ["nope"]}).json()
        assert bad["results"][0]["ok"] is False and "未知" in bad["results"][0]["message"]
    finally:
        _clean(ids)


def test_fix_retry_failed_workflow(client, monkeypatch):
    from app import db
    from app import workflows as wf_mod
    ids = _seed("fr")
    ran = []

    async def fake_run(task_id, wid, project_id, params):
        ran.append((task_id, wid, project_id, params.get("prompt")))
        db.execute("UPDATE tasks SET status='done' WHERE id=?", (task_id,))

    monkeypatch.setattr(wf_mod, "run_workflow", fake_run)
    try:
        r = client.post("/api/dispatch/fix", json={"project_id": ids["pid"], "actions": ["fix_retry_failed"]})
        assert r.status_code == 200, r.text
        j = r.json()
        res = j["results"][0]
        assert res["ok"] and res["count"] == 1 and len(res["task_ids"]) == 1
        ntid = res["task_ids"][0]
        assert ntid != ids["tk_wf"]
        # 旧任务被标记 retried，不再重复出现在修复计划；新任务已创建并（fake）执行
        old = db.one("SELECT payload FROM tasks WHERE id=?", (ids["tk_wf"],))
        assert json.loads(old["payload"]).get("retried") is True
        time.sleep(0.2)
        new = db.one("SELECT * FROM tasks WHERE id=?", (ntid,))
        assert new and new["type"] == "workflow" and new["status"] in ("pending", "running", "done")
        plan2 = client.get("/api/dispatch/fix/plan?project_id=%s" % ids["pid"]).json()
        assert "fix_retry_failed" not in {a["id"] for a in plan2["actions"]}
        # 聊天失败任务从不被选中重试
        assert not any("聊天" in str(x) for x in (res.get("targets") or []))
    finally:
        _clean(ids)
