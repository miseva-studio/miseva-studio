"""本机 Whisper 语音转写：模型发现 / 引擎解析 / 设置接口 / 转写写回字幕 / 状态不缓存头。
不加载真实模型（不依赖 GPU）：用 MISEVA_WHISPER_DIR 指向临时假模型文件，并替换 local_asr.transcribe。"""
import json
import os


def _fake_dir(tmp_path, ids=("medium", "base")):
    for i in ids:
        (tmp_path / (i + ".pt")).write_bytes(b"x" * 16)
    return str(tmp_path)


def test_local_models_and_status(client, tmp_path, monkeypatch):
    d = _fake_dir(tmp_path)
    monkeypatch.setenv("MISEVA_WHISPER_DIR", d)
    from app import local_asr
    ids = [m["id"] for m in local_asr.available_models()]
    assert ids == ["medium", "base"]
    assert local_asr.default_model() == "medium"
    st = client.get("/api/asr/status")
    assert st.headers.get("cache-control") == "no-store"
    j = st.json()
    assert j["engine"] == "local" and j["model"] == "medium"
    assert j["configured"] is True
    assert j["local"]["available"] is local_asr.whisper_installed()
    assert [m["id"] for m in j["local"]["models"]] == ["medium", "base"]
    # 引擎切换接口
    r = client.post("/api/asr/engine", json={"engine": "local", "local_model": "base"})
    assert r.status_code == 200 and r.json()["model"] == "base"
    r = client.post("/api/asr/engine", json={"engine": "local", "local_model": "large-v3"})
    assert r.status_code == 400
    r = client.post("/api/asr/engine", json={"engine": "api"})
    assert r.status_code == 400  # 未配置 API 音频接口
    r = client.post("/api/asr/engine", json={"engine": "bogus"})
    assert r.status_code == 400
    r = client.post("/api/asr/engine", json={"engine": "local", "local_model": "medium"})
    assert r.status_code == 200 and r.json()["local"]["model"] == "medium"
    # 单次模式下残留的简体提示词会被剔除
    from app import whisper_worker
    assert whisper_worker._clean("你到底是谁?以下是普通话的句子。") == "你到底是谁?"
    assert whisper_worker._clean("以下是普通话的句子。你到底是谁") == "你到底是谁"


def test_dispatch_and_health_no_store(client):
    r = client.get("/api/dispatch/state")
    assert r.status_code == 200 and r.headers.get("cache-control") == "no-store"
    r = client.get("/api/health")
    assert r.status_code == 200 and r.headers.get("cache-control") == "no-store"


def test_transcribe_local_engine(client, tmp_path, monkeypatch):
    d = _fake_dir(tmp_path)
    monkeypatch.setenv("MISEVA_WHISPER_DIR", d)
    from app import db, local_asr, sound_chain, config as cfg
    client.post("/api/asr/engine", json={"engine": "local", "local_model": "medium"})
    t = db.now()
    pid, sid, seg, shot = "p_asr", "s_asr", "seg_asr", "sh_asr"
    for tb, i in (("shots", shot), ("script_segments", seg), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "ASR测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg, pid, sid, 1, "第1段", 4, "", "idle", t))
    db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,duration,prompt,status,params,slots) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (shot, pid, sid, seg, 1, "雨夜", "4s", "p", "idle", "{}", "{}"))
    rel = "asr_test/a.wav"
    ap = os.path.join(cfg.ASSET_DIR, rel)
    os.makedirs(os.path.dirname(ap), exist_ok=True)
    open(ap, "wb").write(b"RIFF" + b"0" * 600)
    db.execute("DELETE FROM assets WHERE id=?", ("as_asr",))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               ("as_asr", pid, "audio", "a.wav", rel, "", "{}", t))

    def _fake_extract(src, dst):
        open(dst, "wb").write(b"0" * 1024)
        return True

    monkeypatch.setattr(sound_chain, "_extract_wav", _fake_extract)
    monkeypatch.setattr(local_asr, "transcribe", lambda wav, model="", language="", prompt="": {
        "ok": True, "text": "你到底是谁", "segments": [{"start": 0.0, "end": 1.5, "text": "你到底是谁"}],
        "language": "zh", "device": "cuda", "model": model or "medium"})
    r = client.post("/api/shots/%s/post/transcribe" % shot, json={"source": "asset", "asset_id": "as_asr"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["engine"] == "local" and j["provider"] == "本机 Whisper" and j["model"] == "whisper-medium"
    assert j["count"] == 1 and j["cues"][0]["text"] == "你到底是谁"
    p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (shot,))["params"])
    assert p["post"]["subtitle"]["mode"] == "custom" and p["post"]["subtitle"]["source"] == "asr"
