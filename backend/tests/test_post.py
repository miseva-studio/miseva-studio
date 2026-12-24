"""后期工作台回归：逐句配音（素材库/上传）、字幕、配乐环境音、整集设置、批量套用、SRT 导出。"""
import json
import os


def _seed(pid="p_po", sid="s_po", seg_id="seg_po", shot_id="sh_po", dur="6s"):
    from app import db
    t = db.now()
    for tb, i in (("shots", shot_id), ("shots", shot_id + "b"), ("script_segments", seg_id), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("post_" + pid, "plan_" + pid))
    db.execute("DELETE FROM assets WHERE project_id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "后期测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg_id, pid, sid, 1, "第1段", 6, "内容", "idle", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot_id, pid, sid, seg_id, 1, "天台对峙", "雨夜天台", "中景", dur, "交手", "林岚：你到底是谁？\n黑衣人：取你命的人。\n旁白：那一夜，雨没有停。", "跟拍", "p", "idle", "{}", "{}"))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot_id + "b", pid, sid, "", 2, "雨夜离开", "雨夜天台", "远景", "4s", "离开", "林岚：我会回来的。", "固定", "p", "idle", "{}", "{}"))
    return pid, sid, seg_id, shot_id


def _add_audio_asset(pid, aid="as_po1", rel="test_audio/a.mp3"):
    from app import db
    t = db.now()
    db.execute("DELETE FROM assets WHERE id=?", (aid,))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (aid, pid, "audio", "测试配音.mp3", rel, "", "{}", t))
    return aid


def test_post_overview_and_subtitle_auto(client):
    pid, sid, seg_id, shot_id = _seed(pid="p_po1", sid="s_po1", seg_id="seg_po1", shot_id="sh_po1")
    ov = client.get("/api/scripts/%s/post" % sid).json()
    assert ov["project_id"] == pid and len(ov["shots"]) == 2
    s1 = ov["shots"][0]
    assert s1["dialogue_count"] == 3 and s1["voiced_count"] == 0 and s1["subtitle_mode"] == "auto" and s1["subtitle_count"] == 3
    v = client.get("/api/shots/%s/post" % shot_id).json()
    lines = v["subtitle"]["lines"]
    assert len(lines) == 3 and [x["text"] for x in lines] == ["你到底是谁？", "取你命的人。", "那一夜，雨没有停。"]
    assert lines[0]["start"] == 0.0 and lines[-1]["end"] <= 6.0
    assert v["music"]["mode"] == "follow" and not v["music"]["enabled"]


def test_voice_pick_upload_clear(client):
    from app import db, config as cfgmod
    pid, sid, seg_id, shot_id = _seed(pid="p_po2", sid="s_po2", seg_id="seg_po2", shot_id="sh_po2")
    aid = _add_audio_asset(pid, "as_po2")
    r = client.post("/api/shots/%s/post/voice" % shot_id, json={"idx": 0, "action": "pick", "asset_id": aid}).json()
    v0 = r["dialogue"]["lines"][0]["voice"]
    assert v0["url"] == "/media/test_audio/a.mp3" and v0["assetId"] == aid and v0["name"] == "测试配音.mp3"
    ov = client.get("/api/scripts/%s/post" % sid).json()
    assert ov["shots"][0]["voiced_count"] == 1
    # 上传录音（替换掉素材库引用）
    files = {"file": ("rec_line1.wav", b"RIFF" + b"\x00" * 64, "audio/wav")}
    r = client.post("/api/shots/%s/post/voice/upload" % shot_id, data={"idx": "0"}, files=files).json()
    v0 = r["dialogue"]["lines"][0]["voice"]
    assert v0["name"] == "rec_line1.wav" and v0["url"].startswith("/media/post/%s/" % shot_id)
    fp1 = os.path.join(cfgmod.ASSET_DIR, v0["file"])
    assert os.path.isfile(fp1)
    # 再次上传同句 → 旧上传文件被清理
    r = client.post("/api/shots/%s/post/voice/upload" % shot_id, data={"idx": "0"}, files={"file": ("rec2.wav", b"RIFF" + b"\x00" * 80, "audio/wav")}).json()
    v0 = r["dialogue"]["lines"][0]["voice"]
    fp2 = os.path.join(cfgmod.ASSET_DIR, v0["file"])
    assert os.path.isfile(fp2) and not os.path.isfile(fp1)
    # 清除
    r = client.post("/api/shots/%s/post/voice" % shot_id, json={"idx": 0, "action": "clear"}).json()
    assert not r["dialogue"]["lines"][0].get("voice")
    assert not os.path.isfile(fp2)
    # 不支持的扩展名
    resp = client.post("/api/shots/%s/post/voice/upload" % shot_id, data={"idx": "0"}, files={"file": ("x.txt", b"hi", "text/plain")})
    assert resp.status_code == 400
    # 素材库找不到
    resp = client.post("/api/shots/%s/post/voice" % shot_id, json={"idx": 0, "action": "pick", "asset_id": "nope"})
    assert resp.status_code == 400
    # 台词语气/语速经 dialogue 保存并在后期视图返回
    d = client.post("/api/shots/%s/dialogue" % shot_id, json={"meta": {"0": {"tone": "愤怒", "rate": 20}}}).json()
    assert d["lines"][0]["tone"] == "愤怒" and d["lines"][0]["rate"] == 20
    v = client.get("/api/shots/%s/post" % shot_id).json()
    assert v["dialogue"]["lines"][0]["tone"] == "愤怒"


def test_subtitle_custom_off_and_srt(client):
    pid, sid, seg_id, shot_id = _seed(pid="p_po3", sid="s_po3", seg_id="seg_po3", shot_id="sh_po3")
    # 自动 SRT 覆盖两段，第二段起点 = 第一段时长
    r = client.get("/api/scripts/%s/post/srt" % sid).json()
    assert r["count"] == 4 and "你到底是谁？" in r["srt"] and "我会回来的。" in r["srt"]
    assert r["duration"] == 10.0 and "00:00:06" in r["srt"]
    # 自定义字幕
    r = client.post("/api/shots/%s/post" % shot_id, json={"subtitle": {"mode": "custom", "lines": [
        {"text": "改过的第一句", "start": 0.2, "end": 1.5}, {"text": "第二句", "start": 1.6, "end": 3.0}]}}).json()
    assert r["subtitle"]["mode"] == "custom" and len(r["subtitle"]["lines"]) == 2 and r["subtitle"]["lines"][0]["text"] == "改过的第一句"
    srt = client.get("/api/scripts/%s/post/srt" % sid).json()
    assert "改过的第一句" in srt["srt"] and "你到底是谁？" not in srt["srt"] and srt["count"] == 3
    # 本段不加字幕
    r = client.post("/api/shots/%s/post" % shot_id, json={"subtitle": {"mode": "off"}}).json()
    assert r["subtitle"]["mode"] == "off" and r["subtitle"]["count"] == 0
    srt = client.get("/api/scripts/%s/post/srt" % sid).json()
    assert srt["count"] == 1 and "我会回来的。" in srt["srt"] and "改过的第一句" not in srt["srt"]
    # 切回自动
    r = client.post("/api/shots/%s/post" % shot_id, json={"subtitle": {"mode": "auto"}}).json()
    assert r["subtitle"]["count"] == 3


def test_music_ambience_project_follow_custom_batch_apply(client):
    pid, sid, seg_id, shot_id = _seed(pid="p_po4", sid="s_po4", seg_id="seg_po4", shot_id="sh_po4")
    aid = _add_audio_asset(pid, "as_po4", "test_audio/bgm.mp3")
    # 整集设置
    r = client.post("/api/projects/%s/post" % pid, json={"music": {"enabled": True, "prompt": "整集钢琴", "assetId": aid}}).json()
    assert r["ok"] and r["music"]["enabled"] and r["music"]["url"] == "/media/test_audio/bgm.mp3"
    v = client.get("/api/shots/%s/post" % shot_id).json()
    assert v["music"]["mode"] == "follow" and v["music"]["enabled"] and v["music"]["prompt"] == "整集钢琴" and v["music"]["url"] == "/media/test_audio/bgm.mp3"
    # 本段自定义配乐：关闭并覆盖
    r = client.post("/api/shots/%s/post" % shot_id, json={"music": {"mode": "custom", "enabled": False, "prompt": "本段静音"}}).json()
    assert r["music"]["mode"] == "custom" and not r["music"]["enabled"] and r["music"]["prompt"] == "本段静音"
    # 批量环境音套用到选中段
    r = client.post("/api/scripts/%s/post/batch" % sid, json={"shot_ids": [shot_id], "kind": "ambience", "patch": {"enabled": True, "prompt": "雨声 风声"}}).json()
    assert r["ok"] and r["updated"] == 1 and r["kind"] == "ambience"
    v = client.get("/api/shots/%s/post" % shot_id).json()
    assert v["ambience"]["mode"] == "custom" and v["ambience"]["enabled"] and v["ambience"]["prompt"] == "雨声 风声"
    vb = client.get("/api/shots/%sb/post" % shot_id).json()
    assert vb["ambience"]["mode"] == "follow" and not vb["ambience"]["enabled"]
    # 套用到全项目：只在选定 kind 上回到 follow
    r = client.post("/api/projects/%s/post/apply" % pid, json={"scope": "episode", "script_id": sid, "kinds": ["music"]}).json()
    assert r["ok"] and r["updated"] == 2
    v = client.get("/api/shots/%s/post" % shot_id).json()
    assert v["music"]["mode"] == "follow" and v["music"]["enabled"] and v["music"]["prompt"] == "整集钢琴"
    assert v["ambience"]["mode"] == "custom"

def test_audio_workflows_and_bind(client, monkeypatch):
    import json
    from app import db, workflows
    from app.routers import post as post_mod

    async def fake_cat():
        return [
            {"id": "wf-music", "name": "A2 配乐", "use": "audio", "category": "music", "durationMin": 10, "durationMax": 240, "defaultSeconds": 30, "runnable": True, "required": {}},
            {"id": "wf-sfx", "name": "A3 环境音", "use": "audio", "category": "sfx", "durationMin": 1, "durationMax": 60, "defaultSeconds": 8, "runnable": True, "required": {}},
            {"id": "idxtts-clone", "name": "TTS", "use": "audio", "category": "", "runnable": True, "required": {"audios": 1}},
            {"id": "wf-bad", "name": "坏工作流", "use": "audio", "category": "music", "durationMin": 1, "durationMax": 30, "runnable": False, "required": {}},
        ]

    monkeypatch.setattr(workflows, "catalog", fake_cat)
    r = client.get("/api/post/audio-workflows").json()
    ids = [w["id"] for w in r["workflows"]]
    assert "wf-music" in ids and "wf-sfx" in ids and "idxtts-clone" not in ids and "wf-bad" in ids
    assert "wf-music" in [w["id"] for w in r["music"]] and "wf-sfx" in [w["id"] for w in r["ambience"]]

    pid, sid, seg_id, shot_id = _seed(pid="p_po5", sid="s_po5", seg_id="seg_po5", shot_id="sh_po5")
    assert client.post("/api/shots/%s/post/audio/generate" % shot_id, json={"kind": "music", "workflow_id": "wf-music", "prompt": ""}).status_code == 400
    assert client.post("/api/shots/%s/post/audio/generate" % shot_id, json={"kind": "music", "workflow_id": "nope", "prompt": "x"}).status_code == 400
    assert client.post("/api/shots/%s/post/audio/generate" % shot_id, json={"kind": "music", "workflow_id": "wf-bad", "prompt": "x"}).status_code == 400

    async def fake_run(tid, wid, pid2, params):
        db.execute("UPDATE tasks SET status='failed', error='stub' WHERE id=?", (tid,))

    monkeypatch.setattr(workflows, "run_workflow", fake_run)
    r = client.post("/api/shots/%s/post/audio/generate" % shot_id, json={"kind": "music", "workflow_id": "wf-music", "prompt": "钢琴悬疑 90bpm", "seconds": 3}).json()
    assert r["ok"] and r["task_id"] and r["seconds"] == 10
    r2 = client.post("/api/projects/%s/post/audio/generate" % pid, json={"kind": "ambience", "workflow_id": "wf-sfx", "prompt": "雨声"}).json()
    assert r2["ok"] and r2["task_id"] and r2["seconds"] == 10

    aid = _add_audio_asset(pid, "as_po_gen", "test_audio/gen_music.mp3")
    t = db.now()
    db.execute("DELETE FROM tasks WHERE id=?", ("tk_gen1",))
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,result,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("tk_gen1", pid, "workflow", "done", 100, "{}", json.dumps({"assets": [{"id": aid, "kind": "audio", "url": "/media/test_audio/gen_music.mp3"}]}), t, t))
    bound = post_mod._bind_generated_audio("tk_gen1", pid, "shot", "music", "wf-music", "钢琴悬疑 90bpm", shot_id)
    assert bound["asset_id"] == aid and bound["url"] == "/media/test_audio/gen_music.mp3"
    v = client.get("/api/shots/%s/post" % shot_id).json()
    assert v["music"]["mode"] == "custom" and v["music"]["enabled"] and v["music"]["assetId"] == aid and v["music"]["prompt"] == "钢琴悬疑 90bpm"

    post_mod._bind_generated_audio("tk_gen1", pid, "project", "ambience", "wf-sfx", "雨声", "")
    pr = client.get("/api/projects/%s/post" % pid).json()
    assert pr["ambience"]["enabled"] and pr["ambience"]["assetId"] == aid and pr["ambience"]["prompt"] == "雨声"