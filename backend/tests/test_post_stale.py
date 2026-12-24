"""后期概览待更新标记：prompt_stale / video_stale（含已采用成片 + 提示词待更）/ archive_review / has_prompt。"""
import json


def _seed():
    from app import db
    pid, sid = "p_ps1", "s_ps1"
    shots = ["sh_ps1a", "sh_ps1b", "sh_ps1c"]
    for i in shots:
        db.execute("DELETE FROM shots WHERE id=?", (i,))
    for tb, i in (("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    for k in ("post_" + pid, "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "后期待更新测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,prompt_stale,video_stale"
    rows = [
        ("sh_ps1a", 1, "正常段", "A normal prompt.", "{}", "", ""),
        ("sh_ps1b", 2, "档案待复核段", "A prompt with chosen take.", json.dumps({"chosenTakeId": "tk_ps1"}), "故事档案已变更（人物「林岚」已变更（当前状态）），请复核提示词", ""),
        ("sh_ps1c", 3, "无提示词成片待更", "", "{}", "", "提示词已更新，现有成片需重新生成"),
    ]
    for sid2, idx, title, prompt, params, pstale, vstale in rows:
        db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
                   (sid2, pid, sid, "", idx, title, "雨夜天台", "中景", "5s", "desc", "", "", prompt, "idle", params, "{}", pstale, vstale))
    # sh_ps1b 已采用成片（rv._chosen 读 shot_takes chosen=1）
    db.execute("DELETE FROM shot_takes WHERE id=?", ("tk_ps1",))
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,starred,shelved,params,prompt,seed,task_id,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               ("tk_ps1", "sh_ps1b", pid, 1, "", "takes/ps1.mp4", "/media/takes/ps1.mp4", "local", 5.0, "done", 1, 0, 0, "{}", "", 0, "", "", t, t))
    return pid, sid, shots


def _cleanup():
    from app import db
    for i in ("sh_ps1a", "sh_ps1b", "sh_ps1c"):
        db.execute("DELETE FROM shots WHERE id=?", (i,))
    for tb, i in (("scripts", "s_ps1"), ("projects", "p_ps1")):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    for k in ("post_p_ps1", "plan_p_ps1"):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    db.execute("DELETE FROM shot_takes WHERE id=?", ("tk_ps1",))


def test_post_overview_stale_flags(client):
    pid, sid, _ = _seed()
    try:
        ov = client.get("/api/scripts/%s/post" % sid).json()
        by = {s["title"]: s for s in ov["shots"]}
        # 正常段
        a = by["正常段"]
        assert a["has_prompt"] is True and a["prompt_chars"] > 0 and a["prompt_locked"] is False
        assert a["prompt_stale"] == "" and a["video_stale"] == "" and a["archive_review"] is False
        assert a["status"] == "idle"
        # 档案待复核 + 已采用成片 + 提示词待更 → 成片自动视为需更新，archive_review=True
        b = by["档案待复核段"]
        assert b["has_video"] is True
        assert "故事档案已变更" in b["prompt_stale"]
        assert b["video_stale"] == "提示词已更新，现有成片需重新生成"
        assert b["archive_review"] is True
        # 无提示词（不能一键重出片）+ 显式成片待更（非档案）
        c = by["无提示词成片待更"]
        assert c["has_prompt"] is False and c["prompt_chars"] == 0
        assert c["video_stale"] == "提示词已更新，现有成片需重新生成"
        assert c["archive_review"] is False
        # 旧字段保持不变
        assert all(("music_on" in s and "subtitle_count" in s and "ambience_on" in s) for s in ov["shots"])
    finally:
        _cleanup()
