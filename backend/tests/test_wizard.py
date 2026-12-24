"""新建项目向导回归：原曲上传 / MVP 歌词时间轴 / AI 大纲与剧本（mock LLM）/ 三入口建项。"""
import io
import struct
import wave


def _wav_bytes(seconds=1.0, rate=8000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<" + "h" * int(rate * seconds), *([0] * int(rate * seconds))))
    return buf.getvalue()


def test_mv_lines_lrc_and_plain():
    from app.routers.wizard import mv_lines
    plain = mv_lines("第一句歌词\n第二句长一点的歌词\n第三句", 30)
    assert len(plain) == 3
    assert plain[0]["start"] == 0 and plain[0]["idx"] == 1
    assert abs(plain[-1]["end"] - 30) < 0.2
    assert all(x["duration"] >= 2 for x in plain)
    assert plain[1]["duration"] > plain[0]["duration"]  # 按字数比例分配
    lrc = mv_lines("[00:05.00]第一句\n[00:12.50]第二句\n[01:00.00]", 90)
    assert len(lrc) == 2
    assert lrc[0]["start"] == 5 and lrc[0]["end"] == 12.5
    assert lrc[1]["start"] == 12.5 and lrc[1]["end"] == 60
    assert mv_lines("", 30) == []
    # 超出时长的 LRC 行夹到歌曲长度以内
    over = mv_lines("[00:10.00]第一句\n[00:50.00]第二句", 20)
    assert over[0]["duration"] == 10 and over[1]["duration"] >= 2


def test_upload_audio(client):
    r = client.post("/api/uploads/audio", files={"file": ("夜曲.wav", _wav_bytes(1.0), "audio/wav")})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["url"].startswith("/media/uploads/s_") and j["name"] == "夜曲.wav"
    assert j["size"] > 1000 and j["duration"] >= 0.5
    assert client.post("/api/uploads/audio", files={"file": ("a.txt", b"x", "text/plain")}).status_code == 400
    assert client.post("/api/uploads/audio", files={"file": ("a.wav", b"", "audio/wav")}).status_code == 400


def test_outline_and_script_with_mock_llm(client, monkeypatch):
    from app.routers import wizard

    async def fake_ask(msgs, temperature=0.5, max_tokens=4096):
        if "严格只输出 JSON" in msgs[0]["content"]:
            return ('```json\n{"title":"退婚后我觉醒了","logline":"被退婚当天觉醒鉴宝眼","synopsis":"林岚被退婚后觉醒鉴宝能力，开始反击。",'
                    '"characters":[{"name":"林岚","role":"主角","desc":"隐忍果断"},{"name":"顾少","role":"反派","desc":"退婚少爷"}],'
                    '"episodes":[{"no":1,"title":"天台觉醒","summary":"被退婚后在天台觉醒。"},{"no":2,"title":"当众反击","summary":"拍卖会反击。"}]}\n```')
        return "第1集 天台觉醒\n场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边。\n林岚：结束了。\n"

    monkeypatch.setattr(wizard, "_ask", fake_ask)
    assert client.post("/api/wizard/outline", json={"idea": ""}).status_code == 400
    r = client.post("/api/wizard/outline", json={"idea": "被退婚后觉醒鉴宝", "genre": "都市逆袭", "episodes": 2})
    assert r.status_code == 200, r.text
    o = r.json()["outline"]
    assert o["title"] == "退婚后我觉醒了" and o["logline"] and len(o["characters"]) == 2 and len(o["episodes"]) == 2
    assert o["episodes"][0]["title"] == "天台觉醒"
    s = client.post("/api/wizard/script", json={"idea": "被退婚后觉醒鉴宝", "outline": o, "scope": "scene"})
    assert s.status_code == 200, s.text
    sj = s.json()
    assert sj["scope"] == "scene" and sj["content"].startswith("第1集 天台觉醒") and sj["words"] > 10
    e = client.post("/api/wizard/script", json={"idea": "x", "outline": o, "scope": "episode"}).json()
    assert e["scope"] == "episode"
    assert client.post("/api/wizard/script", json={}).status_code == 400


def test_create_import_project(client):
    body = "场景1｜客厅｜日｜内\n△主角推门而入，神情紧张，环顾四周。\n主角：谁来过？\n\n" \
           "场景2｜街道｜夜｜外\n△雨夜追车，霓虹灯光在湿滑路面闪过。\n\n" \
           "场景3｜天台｜夜｜外\n△两人在天台边缘对峙，风声呼啸。"
    r = client.post("/api/wizard/create", json={
        "mode": "import", "name": "导入测试项目",
        "script": {"title": "第一集 测试", "content": body}, "parse": True,
        "plan": {"source": "import", "visualBrief": "冷冽悬疑"},
    })
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["mode"] == "import" and j["project"]["name"] == "导入测试项目"
    assert j["script"]["title"].startswith("第1集")
    assert j["segments"] >= 3 and j["shots"] == j["segments"]
    pid = j["project"]["id"]
    segs = client.get("/api/projects/%s/segments" % pid).json()
    assert len(segs) == j["segments"]
    plan = client.get("/api/projects/%s/plan/effective" % pid).json()
    assert plan["plan"]["visualBrief"] == "冷冽悬疑"
    # 空原文拒绝
    assert client.post("/api/wizard/create", json={"mode": "import", "script": {"content": "  "}}).status_code == 400
    # 不拆段
    r2 = client.post("/api/wizard/create", json={"mode": "ai", "name": "AI 测试项目",
                                                "script": {"title": "第1集 开场", "content": body}, "parse": False})
    assert r2.status_code == 200 and r2.json()["segments"] == 0


def test_create_mv_project(client):
    from app import db
    up = client.post("/api/uploads/audio", files={"file": ("夜曲.wav", _wav_bytes(1.0), "audio/wav")}).json()
    r = client.post("/api/wizard/create", json={
        "mode": "mv", "name": "夜曲 MV",
        "script": {"title": "夜曲 MV", "content": "第一句\n第二句"},
        "mv": {"audio_url": up["url"], "audio_name": "夜曲.wav", "duration": 4, "lyrics": "第一句\n第二句"},
        "plan": {"source": "mv", "aspect": "16:9", "aspects": ["16:9"]},
    })
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["mode"] == "mv" and j["segments"] == 2 and j["shots"] == 2
    pid = j["project"]["id"]
    segs = client.get("/api/projects/%s/segments" % pid).json()
    assert [s["duration"] for s in segs] == [2, 2]
    assert [s["content"] for s in segs] == ["第一句", "第二句"]
    mv = db.get_setting("mv_" + pid, {})
    assert mv.get("audio") == up["url"] and mv.get("duration") == 4 and len(mv.get("lines") or []) == 2
    assets = db.query("SELECT * FROM assets WHERE project_id=?", (pid,))
    assert len(assets) == 1 and assets[0]["kind"] == "audio"
    plan = client.get("/api/projects/%s/plan/effective" % pid).json()
    assert plan["plan"]["aspect"] == "16:9"
    # 缺原曲拒绝
    assert client.post("/api/wizard/create", json={"mode": "mv", "mv": {}}).status_code == 400
    # 器乐无歌词：整曲一镜
    r2 = client.post("/api/wizard/create", json={"mode": "mv", "name": "纯音乐", "mv": {"audio_url": up["url"], "duration": 12}})
    assert r2.status_code == 200 and r2.json()["segments"] == 1 and r2.json()["shots"] == 1
    # 未知入口
    assert client.post("/api/wizard/create", json={"mode": "whatever"}).status_code == 400
