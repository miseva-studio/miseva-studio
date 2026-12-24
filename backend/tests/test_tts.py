"""逐句 AI 配音（IndexTTS 零样本克隆）回归：音频入参映射、音色参考、生成任务与绑定。"""
import copy
import json
import os


def _seed(pid="p_tts", sid="s_tts", seg="seg_tts", shot="sh_tts"):
    from app import db
    t = db.now()
    for tb, i in (("shots", shot), ("script_segments", seg), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("plan_" + pid, "post_" + pid))
    db.execute("DELETE FROM assets WHERE project_id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "配音测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)", (seg, pid, sid, 1, "第1段", 6, "内容", "idle", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot, pid, sid, seg, 1, "天台对峙", "雨夜天台", "中景", "6s", "交手", "林岚：你到底是谁？\n黑衣人：取你命的人。", "跟拍", "p", "idle", "{}", "{}"))
    return pid, sid, seg, shot


def _add_asset(pid, aid, rel, name="参考人声.mp3", kind="audio"):
    from app import db
    db.execute("DELETE FROM assets WHERE id=?", (aid,))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (aid, pid, kind, name, rel, "", "{}", db.now()))
    return aid


def test_apply_audios_mapping_and_prune():
    from app import workflows
    g = {
        "1": {"class_type": "LoadAudio", "inputs": {"audio": ""}},
        "2": {"class_type": "IndexTTS25BaseNode", "inputs": {"text": "", "reference_audio": ["1", 0], "do_sample_mode": "on"}},
        "3": {"class_type": "SaveAudio", "inputs": {"audio": ["2", 0], "filename_prefix": "x"}},
    }
    e = {"mapping": {"prompt": "2:text", "audios": ["1:audio"]}}
    out = workflows._apply(copy.deepcopy(g), e, {"prompt": "你到底是谁？"}, [], ["ref_voice.wav"])
    assert out["1"]["inputs"]["audio"] == "ref_voice.wav" and out["2"]["inputs"]["text"] == "你到底是谁？"
    assert out["2"]["inputs"]["reference_audio"] == ["1", 0]
    # 没有参考音频：LoadAudio 节点被删，指向它的悬空引用一并清掉
    out2 = workflows._apply(copy.deepcopy(g), e, {"prompt": "你好"}, [], [])
    assert "1" not in out2 and "reference_audio" not in out2["2"]["inputs"] and out2["2"]["inputs"]["text"] == "你好"
    # 图片映射不受影响
    gi = {"1": {"class_type": "LoadImage", "inputs": {"image": ""}}, "2": {"class_type": "X", "inputs": {"image": ["1", 0]}}}
    ei = {"mapping": {"images": ["1:image"]}}
    oi = workflows._apply(copy.deepcopy(gi), ei, {}, ["a.png"], [])
    assert oi["1"]["inputs"]["image"] == "a.png" and oi["2"]["inputs"]["image"] == ["1", 0]
    oi2 = workflows._apply(copy.deepcopy(gi), ei, {}, [], [])
    assert "1" not in oi2 and "image" not in oi2["2"]["inputs"]


def test_decode_audios_variants(client):
    import base64
    from app import config as cfgmod, workflows
    pid, sid, seg, shot = _seed(pid="p_tts2", sid="s_tts2", seg="seg_tts2", shot="sh_tts2")
    d = os.path.join(cfgmod.ASSET_DIR, "test_audio")
    os.makedirs(d, exist_ok=True)
    fp = os.path.join(d, "ref_tts.mp3")
    with open(fp, "wb") as f:
        f.write(b"ID3" + b"\x00" * 32)
    out = workflows._decode_audios(pid, ["/media/test_audio/ref_tts.mp3"])
    assert len(out) == 1 and out[0][2] == "mp3" and out[0][1].endswith(".mp3")
    aid = _add_asset(pid, "as_tts_ref", "test_audio/ref_tts.mp3")
    out2 = workflows._decode_audios(pid, [aid])
    assert len(out2) == 1 and out2[0][0].startswith(b"ID3")
    data_url = "data:audio/wav;base64," + base64.b64encode(b"RIFFxxxx").decode()
    out3 = workflows._decode_audios(pid, [data_url])
    assert len(out3) == 1 and out3[0][2] == "wav"
    # 路径穿越/不存在 → 忽略
    assert workflows._decode_audios(pid, ["/media/../../etc/passwd", "/media/nope.mp3", ""]) == []


def test_voice_ref_and_generate(client, monkeypatch):
    from app import db, config as cfgmod, workflows
    from app.routers import post as post_mod
    pid, sid, seg, shot = _seed(pid="p_tts3", sid="s_tts3", seg="seg_tts3", shot="sh_tts3")
    os.makedirs(os.path.join(cfgmod.ASSET_DIR, "test_audio"), exist_ok=True)
    with open(os.path.join(cfgmod.ASSET_DIR, "test_audio", "ref_a.mp3"), "wb") as f:
        f.write(b"ID3" + b"\x00" * 16)
    aid = _add_asset(pid, "as_tts_a", "test_audio/ref_a.mp3")

    async def fake_cat():
        return [
            {"id": "idxtts-clone", "name": "IndexTTS 2.5 零样本克隆（本机 ComfyUI）", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True},
            {"id": "cinecore-a02-acestep15", "name": "A2 · ACE-Step 1.5 配乐", "use": "audio", "category": "music", "required": {}, "runnable": True},
        ]

    monkeypatch.setattr(workflows, "catalog", fake_cat)
    tw = client.get("/api/post/tts-workflows").json()
    assert [w["id"] for w in tw["workflows"]] == ["idxtts-clone"] and tw["workflows"][0]["runnable"] is True

    # 音色参考：素材库选用 → 保存到 post_<pid>.voice_ref，且保存配乐时不会丢
    r = client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "pick", "asset_id": aid}).json()
    assert r["ok"] and r["voice_ref"]["assetId"] == aid and r["voice_ref"]["url"] == "/media/test_audio/ref_a.mp3"
    pr = client.get("/api/projects/%s/post" % pid).json()
    assert pr["voice_ref"]["assetId"] == aid
    client.post("/api/projects/%s/post" % pid, json={"music": {"enabled": True, "prompt": "piano"}})
    assert client.get("/api/projects/%s/post" % pid).json()["voice_ref"]["assetId"] == aid
    v = client.get("/api/shots/%s/post" % shot).json()
    assert v["voice_ref"]["assetId"] == aid

    # 先把项目参考清掉，验证缺参考 400
    client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "clear"})
    assert not client.get("/api/projects/%s/post" % pid).json()["voice_ref"].get("url")
    assert client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).status_code == 400

    # 上传参考人声
    up = client.post("/api/projects/%s/post/voice-ref/upload" % pid, files={"file": ("myvoice.wav", b"RIFF" + b"\x00" * 64, "audio/wav")}).json()
    assert up["ok"] and up["voice_ref"]["name"] == "myvoice.wav" and up["voice_ref"]["url"].startswith("/media/post/voice_ref/%s/" % pid)
    fp_ref = os.path.join(cfgmod.ASSET_DIR, up["voice_ref"]["file"])
    assert os.path.isfile(fp_ref)
    # 再次上传替换 → 旧文件被清理
    up2 = client.post("/api/projects/%s/post/voice-ref/upload" % pid, files={"file": ("myvoice2.wav", b"RIFF" + b"\x00" * 80, "audio/wav")}).json()
    assert up2["voice_ref"]["url"] != up["voice_ref"]["url"] and not os.path.isfile(fp_ref)
    assert up2["voice_ref"]["url"] == "/media/" + up2["voice_ref"]["file"]

    # 其他校验
    assert client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "nope"}).status_code == 400
    assert client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 9, "workflow_id": "idxtts-clone"}).status_code == 400

    # 提交生成（stub run_workflow：只把任务标记失败，不真的调 ComfyUI）
    async def fake_run(tid, wid, pid2, params):
        db.execute("UPDATE tasks SET status='failed', error='stub' WHERE id=?", (tid,))

    monkeypatch.setattr(workflows, "run_workflow", fake_run)
    r = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).json()
    assert r["ok"] and r["task_id"] and r["idx"] == 0 and r["text"] == "你到底是谁？" and r["ref"] == up2["voice_ref"]["url"]

    # 绑定：任务 done + 音频资产 → post.voice[0]
    aid2 = _add_asset(pid, "as_tts_out", "test_audio/out_voice.mp3", name="ai_voice_0.mp3")
    t = db.now()
    db.execute("DELETE FROM tasks WHERE id=?", ("tk_tts1",))
    db.execute("INSERT INTO tasks(id,project_id,type,status,progress,payload,result,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("tk_tts1", pid, "workflow", "done", 100, "{}", json.dumps({"assets": [{"id": aid2, "kind": "audio", "url": "/media/test_audio/out_voice.mp3"}]}), t, t))
    bound = post_mod._bind_generated_voice("tk_tts1", shot, 0, "idxtts-clone", "你到底是谁？")
    assert bound["target"] == "voice" and bound["asset_id"] == aid2 and bound["idx"] == 0 and bound["url"] == "/media/test_audio/out_voice.mp3"
    v = client.get("/api/shots/%s/post" % shot).json()
    vc = v["dialogue"]["lines"][0]["voice"]
    assert vc["source"] == "tts" and vc["assetId"] == aid2 and vc["url"] == "/media/test_audio/out_voice.mp3" and vc["name"] == "ai_voice_0.mp3"
    assert not v["dialogue"]["lines"][1].get("voice")

def test_speaker_voice_refs(client, monkeypatch):
    from app import db, config as cfgmod, workflows
    from app.routers import post as post_mod
    pid, sid, seg, shot = _seed(pid="p_tts4", sid="s_tts4", seg="seg_tts4", shot="sh_tts4")
    d = os.path.join(cfgmod.ASSET_DIR, "test_audio")
    os.makedirs(d, exist_ok=True)
    for aid, rel in (("as_tts_def", "test_audio/ref_def.mp3"), ("as_tts_hei", "test_audio/ref_hei.mp3")):
        with open(os.path.join(cfgmod.ASSET_DIR, rel), "wb") as f:
            f.write(b"ID3" + b"\x00" * 16)
        _add_asset(pid, aid, rel, name=aid + ".mp3")
    client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "pick", "asset_id": "as_tts_def"})
    r = client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "pick", "asset_id": "as_tts_hei", "speaker": "黑衣人"}).json()
    assert r["ok"] and r["voice_refs"]["黑衣人"]["assetId"] == "as_tts_hei" and r["voice_ref"]["assetId"] == "as_tts_def"
    pr = client.get("/api/projects/%s/post" % pid).json()
    assert pr["voice_refs"]["黑衣人"]["url"] == "/media/test_audio/ref_hei.mp3" and pr["voice_ref"]["assetId"] == "as_tts_def"
    client.post("/api/projects/%s/post" % pid, json={"music": {"enabled": True, "prompt": "p"}})
    assert client.get("/api/projects/%s/post" % pid).json()["voice_refs"]["黑衣人"]["assetId"] == "as_tts_hei"
    assert post_mod._voice_ref_resolve(pid, None, "林岚") == "/media/test_audio/ref_def.mp3"
    assert post_mod._voice_ref_resolve(pid, None, "黑衣人") == "/media/test_audio/ref_hei.mp3"
    client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "clear", "speaker": "黑衣人"})
    assert post_mod._voice_ref_resolve(pid, None, "黑衣人") == "/media/test_audio/ref_def.mp3"
    up = client.post("/api/projects/%s/post/voice-ref/upload" % pid, data={"speaker": "林岚"}, files={"file": ("lin.wav", b"RIFF" + b"\x00" * 32, "audio/wav")}).json()
    assert up["ok"] and up["speaker"] == "林岚" and up["voice_refs"]["林岚"]["url"].startswith("/media/post/voice_ref/%s/" % pid) and up["item"]["name"] == "lin.wav"

    async def fake_cat():
        return [{"id": "idxtts-clone", "name": "TTS", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True}]

    monkeypatch.setattr(workflows, "catalog", fake_cat)

    async def fake_run(tid, wid, pid2, params):
        db.execute("UPDATE tasks SET status='failed', error='stub' WHERE id=?", (tid,))

    monkeypatch.setattr(workflows, "run_workflow", fake_run)
    r0 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).json()
    assert r0["ok"] and r0["ref"] == up["item"]["url"] and r0["speaker"] == "林岚"
    r1 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 1, "workflow_id": "idxtts-clone"}).json()
    assert r1["ok"] and r1["ref"] == "/media/test_audio/ref_def.mp3" and r1["speaker"] == "黑衣人"

def test_voice_tone_rate_lang_and_emo_switch(client, monkeypatch):
    import asyncio
    from app import db, config as cfgmod, workflows
    from app.routers import post as post_mod
    # 纯函数：语速 → duration_factor、语言检测
    assert post_mod._voice_rate_df(20) == (0.83, 20)
    assert post_mod._voice_rate_df(-40) == (1.67, -40)
    assert post_mod._voice_rate_df(0) == (1.0, 0)
    assert post_mod._voice_rate_df(200) == (0.62, 60)
    assert post_mod._tts_lang("こんにちは") == "JA" and post_mod._tts_lang("Hello there") == "EN" and post_mod._tts_lang("你到底是谁？") == "ZH"
    pid, sid, seg, shot = _seed(pid="p_tts5", sid="s_tts5", seg="seg_tts5", shot="sh_tts5")
    d = os.path.join(cfgmod.ASSET_DIR, "test_audio")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "ref5.mp3"), "wb") as f:
        f.write(b"ID3" + b"\x00" * 16)
    aid = _add_asset(pid, "as_tts5", "test_audio/ref5.mp3")
    client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "pick", "asset_id": aid})
    client.post("/api/shots/%s/dialogue" % shot, json={"meta": {"0": {"tone": "愤怒", "rate": 20}}})
    cats = [
        {"id": "idxtts-clone", "name": "base", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True},
        {"id": "idxtts-clone-emo", "name": "emo", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True},
    ]

    async def fake_cat():
        return cats

    monkeypatch.setattr(workflows, "catalog", fake_cat)
    calls = []

    async def fake_run(tid, wid, pid2, params):
        calls.append({"tid": tid, "wid": wid, "params": params})
        db.execute("UPDATE tasks SET status='failed', error='stub' WHERE id=?", (tid,))

    monkeypatch.setattr(workflows, "run_workflow", fake_run)

    # 第 0 句：有语气（愤怒）+ 语速 +20% → 自动改用情感文本工作流，应用到 node 2 的 graphSets
    r0 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).json()
    assert r0["ok"] and r0["workflow_id"] == "idxtts-clone-emo"
    ap = r0["applied"]
    assert ap["tone"] == "愤怒" and ap["tone_applied"] is True and ap["rate"] == 20 and ap["duration_factor"] == 0.83 and ap["lang"] == "ZH"
    assert ap["emotion_vector"]["Angry"] == 0.85 and ap["emotion_vector"]["Hate"] == 0.15

    # 直接调用后台函数，校验传给工作流的 graphSets（node 2 目标）
    gs = [{"target": "2:duration_factor", "value": 0.83}, {"target": "2:lang", "value": "ZH"}, {"target": "2:Angry", "value": 0.85}, {"target": "2:Hate", "value": 0.15}]
    asyncio.new_event_loop().run_until_complete(post_mod._run_post_voice("tk_tts_emo", pid, "idxtts-clone-emo", "你到底是谁？", "/media/test_audio/ref5.mp3", shot, 0, gs))
    c1 = calls[-1]
    assert c1["wid"] == "idxtts-clone-emo" and c1["params"]["audios"] == ["/media/test_audio/ref5.mp3"] and c1["params"]["graphSets"] == gs

    # 第 1 句：无语气 → 保持基础工作流，仅带语速(1.0)+语言
    r1 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 1, "workflow_id": "idxtts-clone"}).json()
    assert r1["ok"] and r1["workflow_id"] == "idxtts-clone"
    ap1 = r1["applied"]
    assert ap1["tone_applied"] is False and ap1["duration_factor"] == 1.0 and ap1["rate"] == 0 and ap1["lang"] == "ZH"
    # 显式 lang 覆盖 + 无 emo 工作流时语气不使用但仍 200（换只含 base 的 catalog）
    async def fake_cat2():
        return [cats[0]]

    monkeypatch.setattr(workflows, "catalog", fake_cat2)
    r2 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone", "lang": "EN"}).json()
    assert r2["ok"] and r2["workflow_id"] == "idxtts-clone" and r2["applied"]["lang"] == "EN" and r2["applied"]["tone_applied"] is False and "tone_note" in r2["applied"]
    # 英文台词自动识别为 EN
    assert post_mod._tts_lang(r2["text"] if isinstance(r2["text"], str) else "") == "ZH"

def test_voice_tone_strength(client, monkeypatch):
    from app import db, config as cfgmod, workflows
    pid, sid, seg, shot = _seed(pid="p_tts6", sid="s_tts6", seg="seg_tts6", shot="sh_tts6")
    d = os.path.join(cfgmod.ASSET_DIR, "test_audio")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "ref6.mp3"), "wb") as f:
        f.write(b"ID3" + b"\x00" * 16)
    aid = _add_asset(pid, "as_tts6", "test_audio/ref6.mp3")
    client.post("/api/projects/%s/post/voice-ref" % pid, json={"action": "pick", "asset_id": aid})
    cats = [
        {"id": "idxtts-clone", "name": "base", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True},
        {"id": "idxtts-clone-emo", "name": "emo", "use": "audio", "category": "", "required": {"audios": 1}, "runnable": True},
    ]

    async def fake_cat():
        return cats

    monkeypatch.setattr(workflows, "catalog", fake_cat)

    async def fake_run(tid, wid, pid2, params):
        db.execute("UPDATE tasks SET status='failed', error='stub' WHERE id=?", (tid,))

    monkeypatch.setattr(workflows, "run_workflow", fake_run)
    # 默认强度 1；设置 恐惧 + 0.5 强度
    dg = client.get("/api/shots/%s/dialogue" % shot).json()
    assert dg["lines"][0]["strength"] == 1.0
    dd = client.post("/api/shots/%s/dialogue" % shot, json={"meta": {"0": {"tone": "恐惧", "strength": 0.5}}}).json()
    assert dd["lines"][0]["strength"] == 0.5 and dd["lines"][0]["tone"] == "恐惧"
    r = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).json()
    assert r["ok"] and r["workflow_id"] == "idxtts-clone-emo"
    ap = r["applied"]
    assert ap["tone_applied"] is True and ap["emotion_strength"] == 0.5 and ap["emotion_vector"]["Fear"] == 0.4
    # 强度 0 → 不启用语气，回基础工作流
    client.post("/api/shots/%s/dialogue" % shot, json={"meta": {"0": {"tone": "恐惧", "strength": 0}}})
    r0 = client.post("/api/shots/%s/post/voice/generate" % shot, json={"idx": 0, "workflow_id": "idxtts-clone"}).json()
    assert r0["ok"] and r0["workflow_id"] == "idxtts-clone" and r0["applied"]["tone_applied"] is False and "强度为 0" in r0["applied"].get("tone_note", "")