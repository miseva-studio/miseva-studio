"""项目分工回归：派单/交回包/导入/验收通过应用/返修批注/附件/取消。"""
import os


def _seed(pid="p_tm", sid="s_tm", seg1="seg_tm1", seg2="seg_tm2", shot1="sh_tm1", shot2="sh_tm2"):
    from app import db
    from app.routers import team as _team_mod
    _team_mod._ensure()
    t = db.now()
    for tb, ids in (("team_tasks", None), ("shots", [shot1, shot2]), ("script_segments", [seg1, seg2]), ("scripts", [sid]), ("projects", [pid])):
        if ids is None:
            db.execute("DELETE FROM team_tasks WHERE project_id=?", (pid,))
        else:
            for i in ids:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    try:
        db.execute("DELETE FROM shot_prompt_versions WHERE shot_id IN (?,?)", (shot1, shot2))
    except Exception:
        pass
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "分工测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "剧本原文", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg1, pid, sid, 1, "第1段", 6, "旧正文一", "idle", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg2, pid, sid, 2, "第2段", 5, "旧正文二", "idle", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot1, pid, sid, seg1, 1, "天台对峙", "雨夜天台", "中景", "6s", "交手", "林岚：你是谁？", "跟拍", "旧提示词一", "idle", "{}", "{}"))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot2, pid, sid, seg2, 2, "雨夜离开", "雨夜天台", "远景", "5s", "离开", "", "固定", "旧提示词二", "idle", "{}", "{}"))
    return pid, sid, seg1, seg2, shot1, shot2


def test_team_dispatch_submit_review_apply(client):
    from app import db
    pid, sid, seg1, seg2, shot1, shot2 = _seed(pid="p_tm1", sid="s_tm1", seg1="seg_tm11", seg2="seg_tm12", shot1="sh_tm11", shot2="sh_tm12")
    r = client.post("/api/projects/%s/team" % pid, json={"script_id": sid, "scope": "episode", "category": "prompt", "assignee": "小王", "requirement": "统一雨夜冷调，前 3 秒抓人"}).json()
    assert r["ok"] and r["task"]["status"] == "dispatched" and r["task"]["item_count"] == 2
    tid = r["task"]["id"]
    pkg = r["task"]["package"]
    assert pkg["script_title"] == "第1集" and pkg["items"][0]["content"] == "旧正文一" and pkg["items"][0]["prompt"] == "旧提示词一"
    lst = client.get("/api/projects/%s/team?script_id=%s" % (pid, sid)).json()
    assert lst["stats"]["dispatched"] == 1 and lst["tasks"][0]["title"] and len(lst["categories"]) == 5
    # 导出交回包
    ex = client.get("/api/team/%s/export?type=dispatch" % tid).json()
    assert ex["payload"]["kind"] == "miseva-team-package/v1" and ex["payload"]["task_id"] == tid and len(ex["payload"]["items"]) == 2 and ex["filename"].endswith("交回包.json")
    # 交回（改一段提示词+正文，另一段只改提示词）
    sub = {"note": "改好了", "items": [
        {"shot_id": shot1, "prompt": "新提示词一", "content": "新正文一"},
        {"shot_id": shot2, "prompt": "新提示词二"},
    ]}
    r = client.post("/api/team/%s/submit" % tid, json=sub).json()
    assert r["task"]["status"] == "submitted" and r["task"]["submitted_count"] == 2 and r["task"]["submission"]["round"] == 1
    # 已提交待验收不能重复交回
    assert client.post("/api/team/%s/submit" % tid, json=sub).status_code == 400
    # 返修必须写批注
    assert client.post("/api/team/%s/review" % tid, json={"decision": "rework", "notes": []}).status_code == 400
    r = client.post("/api/team/%s/review" % tid, json={"decision": "rework", "notes": ["第 3 秒人物穿模，重写第二镜"]}).json()
    assert r["task"]["status"] == "rework" and r["task"]["review"]["notes"] == ["第 3 秒人物穿模，重写第二镜"]
    # 主项目未被修改
    assert db.one("SELECT prompt FROM shots WHERE id=?", (shot1,))["prompt"] == "旧提示词一"
    assert db.one("SELECT content FROM script_segments WHERE id=?", (seg1,))["content"] == "旧正文一"
    # 返修后再次交回（只交第 1 段）
    r = client.post("/api/team/%s/submit" % tid, json={"items": [{"shot_id": shot1, "prompt": "定稿提示词一", "content": "定稿正文一"}]}).json()
    assert r["task"]["status"] == "submitted" and r["task"]["submission"]["round"] == 2
    # 验收通过 → 写回主项目
    r = client.post("/api/team/%s/review" % tid, json={"decision": "accepted", "notes": ["通过"]}).json()
    assert r["task"]["status"] == "accepted"
    ap = r["task"]["review"]["applied"]
    assert len(ap) == 1 and set(ap[0]["fields"]) == {"prompt", "content"}
    s1 = db.one("SELECT * FROM shots WHERE id=?", (shot1,))
    assert s1["prompt"] == "定稿提示词一" and (s1["prompt_cn"] or "") == ""
    assert db.one("SELECT content FROM script_segments WHERE id=?", (seg1,))["content"] == "定稿正文一"
    # 第 2 段没在最终交回里 → 保持旧值
    assert db.one("SELECT prompt FROM shots WHERE id=?", (shot2,))["prompt"] == "旧提示词二"
    # 旧提示词进入历史版本
    vers = client.get("/api/shots/%s/prompt/versions" % shot1).json()
    assert any(v.get("prompt") == "旧提示词一" for v in vers)
    # 已验收不能取消；不能再交回
    assert client.post("/api/team/%s/cancel" % tid).status_code == 400
    assert client.post("/api/team/%s/submit" % tid, json=sub).status_code == 400


def test_team_import_files_export_rework(client):
    from app import db, config as cfgmod
    pid, sid, seg1, seg2, shot1, shot2 = _seed(pid="p_tm2", sid="s_tm2", seg1="seg_tm21", seg2="seg_tm22", shot1="sh_tm21", shot2="sh_tm22")
    # 只派选中段
    r = client.post("/api/projects/%s/team" % pid, json={"script_id": sid, "scope": "shots", "shot_ids": [shot1], "category": "script", "title": "第1段剧本润色"}).json()
    tid = r["task"]["id"]
    assert r["task"]["item_count"] == 1 and r["task"]["title"] == "第1段剧本润色"
    # 附件上传（参考附件）
    up = client.post("/api/team/%s/files" % tid, data={"kind": "ref"}, files={"file": ("brief.txt", b"reference brief", "text/plain")}).json()
    assert up["ok"] and up["file"]["url"].startswith("/media/team/%s/" % tid) and up["file"]["kind"] == "ref"
    assert os.path.isfile(os.path.join(cfgmod.ASSET_DIR, up["file"]["path"]))
    payload = {"kind": "miseva-team-package/v1", "task_id": tid, "note": "离线改完交回", "items": [{"shot_id": shot1, "content": "导入后新正文"}]}
    r = client.post("/api/team/%s/import" % tid, json={"payload": payload}).json()
    assert r["task"]["status"] == "submitted" and r["task"]["submission"]["imported"] is True
    ex = client.get("/api/team/%s/export?type=dispatch" % tid).json()
    assert len(ex["payload"]["ref_files"]) == 1 and ex["payload"]["ref_files"][0]["name"] == "brief.txt"
    # 导入非法 items
    r2 = client.post("/api/projects/%s/team" % pid, json={"script_id": sid, "scope": "episode", "category": "prompt"}).json()
    tid2 = r2["task"]["id"]
    assert client.post("/api/team/%s/import" % tid2, json={"payload": {"items": [{"shot_id": "nope", "prompt": "x"}]}}).status_code == 400
    # 验收通过 → 只改正文
    r = client.post("/api/team/%s/review" % tid, json={"decision": "accepted"}).json()
    assert r["task"]["status"] == "accepted"
    assert db.one("SELECT content FROM script_segments WHERE id=?", (seg1,))["content"] == "导入后新正文"
    assert db.one("SELECT prompt FROM shots WHERE id=?", (shot1,))["prompt"] == "旧提示词一"
    # 返修包导出包含返修批注
    r = client.post("/api/team/%s/submit" % tid2, json={"items": [{"shot_id": shot2, "prompt": "改一下"}]}).json()
    r = client.post("/api/team/%s/review" % tid2, json={"decision": "rework", "notes": ["镜头再拉远"]}).json()
    ex = client.get("/api/team/%s/export?type=rework" % tid2).json()
    assert ex["payload"]["rework_notes"] == ["镜头再拉远"] and ex["payload"]["last_submission"][0]["prompt"] == "改一下" and ex["filename"].endswith("返修包.json")
    # 取消任务
    r3 = client.post("/api/projects/%s/team" % pid, json={"script_id": sid, "scope": "episode"}).json()
    c = client.post("/api/team/%s/cancel" % r3["task"]["id"]).json()
    assert c["task"]["status"] == "cancelled"
    assert client.post("/api/team/%s/submit" % r3["task"]["id"], json={"items": [{"shot_id": shot1, "prompt": "x"}]}).status_code == 400
    # 没有分镜的集不能派单
    db.execute("DELETE FROM shots WHERE script_id=?", ("s_tm_empty",))
    db.execute("DELETE FROM scripts WHERE id=?", ("s_tm_empty",))
    t = db.now()
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", ("s_tm_empty", pid, "空集", "", t, t))
    assert client.post("/api/projects/%s/team" % pid, json={"script_id": "s_tm_empty", "scope": "episode"}).status_code == 400
