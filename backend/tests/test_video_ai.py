import asyncio


def test_video_ai_detect_and_payloads():
    from app import video_ai
    ark = {"base_url": "https://ark.cn-beijing.volces.com/api/v3", "models": ["doubao-seedance-2-6-261215"]}
    assert video_ai.detect_style(ark, "doubao-seedance-2-6-261215") == "ark"
    items = video_ai.normalize_media({"first_frame": "https://x/a.png", "last_frame": "https://x/b.png",
                                      "reference_audios": ["https://x/a.mp3"]})
    b = video_ai.build_ark_payload("doubao-seedance-2-6-261215", "一只猫", items, {
        "resolution": "720P", "ratio": "adaptive", "duration": 5, "audio": True, "task_type": "edit", "watermark": False})
    assert b["model"] == "doubao-seedance-2-6-261215" and b["resolution"] == "720p"
    roles = [c.get("role") for c in b["content"] if c["type"] != "text"]
    assert roles == ["first_frame", "last_frame", "reference_audio"]
    assert b["duration"] == 5 and b["generate_audio"] is True and b["omni_reference_task_type"] == "edit"

    bl = {"base_url": "https://ws123.cn-beijing.maas.aliyuncs.com", "models": ["happywan-prime"]}
    assert video_ai.detect_style(bl, "happywan-prime") == "bailian"
    items2 = video_ai.normalize_media({"reference_images": ["https://x/a.png"], "reference_audios": ["https://x/a.mp3"],
                                       "media": [{"type": "first_frame", "url": "https://x/f.png"}]})
    bb = video_ai.build_bailian_payload("happywan-prime", "p", items2, {
        "resolution": "1080p", "ratio": "16:9", "duration": -1, "audio": False})
    assert bb["parameters"]["resolution"] == "1080P" and bb["parameters"]["duration"] == -1
    assert bb["parameters"]["audio"] is False and bb["parameters"]["reference_task_type"] == "auto"
    types = [m["type"] for m in bb["input"]["media"]]
    assert sorted(types) == sorted(["first_frame", "reference_image", "reference_audio"])

    # 本地视频素材不支持（需要公网 URL）
    try:
        video_ai._media_ref("/media/x.mp4", "video")
        assert False
    except RuntimeError:
        pass


def test_video_provider_config_and_generate_validation(client):
    r = client.post("/api/providers", json={"name": "火山方舟 · Seedance 视频", "kind": "video",
                                             "base_url": "https://ark.cn-beijing.volces.com/api/v3",
                                             "api_key": "ark-test-1234", "models": ["doubao-seedance-2-5-260628"]})
    assert r.status_code == 200
    pid = r.json()["id"]
    r = client.post("/api/settings/active_video", json={"provider_id": pid, "model": "doubao-seedance-2-5-260628"})
    assert r.status_code == 200
    s = client.get("/api/settings").json()
    assert s["active_video"]["provider_id"] == pid and s["active_video"]["model"] == "doubao-seedance-2-5-260628"
    got = [p for p in client.get("/api/providers").json() if p["id"] == pid][0]
    assert got["kind"] == "video" and got["api_key"] == "sk-***1234"
    # 非对话接口不走对话测试
    assert client.post(f"/api/providers/{pid}/chat-test").json()["ok"] is False
    # 无提示词/素材 → 400
    assert client.post("/api/videos/generate", json={}).status_code == 400

    from app import video_ai
    ok, status, detail = asyncio.run(video_ai.test_provider({
        "base_url": "https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com", "api_key": "k", "models": ["happywan-prime"]}))
    assert ok is False and "WorkspaceId" in detail

    client.post("/api/settings/active_video", json={"provider_id": "", "model": ""})
    client.delete(f"/api/providers/{pid}")
    assert client.get("/api/settings").json()["active_video"]["provider_id"] == ""
