"""服务注册表 /api/services 回归：结构（guides/uses/services/fields/limits/qwen4Status）、密钥零回显、探测开关。"""
import json
import time


def _cleanup():
    from app import db
    for pid in ("pv_test_llm", "pv_test_local", "pv_test_video"):
        try:
            db.execute("DELETE FROM providers WHERE id=?", (pid,))
        except Exception:
            pass
    for k in ("purposes", "active_image", "active_video"):
        db.execute("DELETE FROM settings WHERE key=?", (k,))


def _seed_providers():
    from app import db
    t = db.now()
    rows = [
        ("pv_test_llm", "测试在线写作", "llm", "https://api.example.com/v1", "sk-SECRET-abc123", ["deepseek-flash", "deepseek-reasoner"], 1, t, "", "ok", t),
        ("pv_test_local", "本机写作测试", "llm", "http://127.0.0.1:6010/v1", "sk-local-secret-xyz", ["qwen3-4b"], 1, t + 1, "off", "ok", t + 1),
        ("pv_test_video", "测试视频接口", "video", "https://api.example.com/veo", "sk-video-secret-999", ["veo-3"], 0, t + 2, "", "", 0),
    ]
    for r in rows:
        db.execute("INSERT OR REPLACE INTO providers(id,name,kind,base_url,api_key,models,enabled,created_at,thinking,test_ok,test_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   (r[0], r[1], r[2], r[3], r[4], json.dumps(r[5], ensure_ascii=False), r[6], r[7], r[8], r[9], r[10]))
    db.set_setting("purposes", {"agent": {"provider_id": "pv_test_llm", "model": "deepseek-flash"}})


def test_services_catalog_structure_and_zero_echo(client):
    _cleanup()
    _seed_providers()
    try:
        j = client.get("/api/services?probe=0").json()
        assert j["ok"] is True and j["probe"] is False
        raw = json.dumps(j, ensure_ascii=False)
        # 密钥永不回显（明文与片段都不出现）
        for sec in ("sk-SECRET-abc123", "sk-local-secret-xyz", "sk-video-secret-999"):
            assert sec not in raw
        assert "SECRET" not in raw

        # guides：带 id / title / text
        guides = {g["id"]: g for g in j["guides"]}
        assert {"overview", "write", "image", "video", "audio", "local", "keys"} <= set(guides.keys())
        assert all(g["title"] and g["text"] for g in j["guides"])

        # 本机服务 + 三个服务商
        sv = j["services"]
        assert {"local-ai", "comfy-qwen", "comfy-video", "comfy-audio", "pv_test_llm", "pv_test_local", "pv_test_video"} <= set(sv.keys())
        for s in sv.values():
            for k in ("name", "use", "preset", "compute", "wired", "fields", "inputs", "outputs", "limits", "supports", "state", "lastTest"):
                assert k in s, (s.get("name"), k)
            assert isinstance(s["inputs"], list) and isinstance(s["outputs"], list)
            assert isinstance(s["state"], dict) and "configured" in s["state"] and "up" in s["state"]

        # 在线 LLM 服务商：字段 / 用途 / 测试记录
        llm = sv["pv_test_llm"]
        assert llm["use"] == "write" and llm["compute"] == "online" and llm["preset"] == "OpenAI 兼容格式"
        assert "https://api.example.com/v1" in llm["fields"] and "deepseek-flash" in llm["fields"]
        assert "口令 已配置（零回显）" in llm["fields"]
        assert llm["state"]["configured"] is True and llm["state"]["up"] is True and llm["state"]["enabled"] is True
        assert llm["lastTest"] and llm["lastTest"]["ok"] is True and llm["lastTest"]["at"] >= 1e12
        assert llm["roles"] == ["agent"]
        assert llm["supports"]["structuredJson"] is True and llm["supports"]["local"] is False
        # 本机端口服务商 → compute local，无模型可测（test_ok=ok 即 up）
        loc = sv["pv_test_local"]
        assert loc["compute"] == "local" and loc["preset"] == "本机服务" and loc["supports"]["local"] is True
        assert loc["state"]["configured"] is True and loc["state"]["up"] is True
        # 停用且未测过的视频服务商
        vid = sv["pv_test_video"]
        assert vid["use"] == "video" and vid["state"]["enabled"] is False and vid["state"]["up"] is False
        assert vid["state"]["configured"] is True and vid["lastTest"] is None
        assert vid["outputs"] == ["视频"]

        # 本机 Local AI：离线形态 + qwen4Status 关键字段
        lai = sv["local-ai"]
        assert lai["use"] == "write" and lai["compute"] == "local" and lai["managed"] is True
        assert lai["state"]["up"] is False and "离线" in lai["fields"]
        q = j["qwen4Status"]
        for k in ("enrolled", "enabled", "available", "phase", "active", "warmResident", "reason", "version", "quant",
                  "installedQuants", "hasInstalledWeights", "visionReady", "loraReady", "hasUncensored", "uncensoredQuants",
                  "cardProfile", "zeroRamPolicy"):
            assert k in q, k
        assert q["zeroRamPolicy"] is True and q["phase"] == "offline" and q["enabled"] is False
        assert isinstance(q["installedQuants"], list) and isinstance(q["uncensoredQuants"], list)
        assert lai["qwen4Status"]["phase"] == q["phase"]
        assert isinstance(q.get("model"), str) and q.get("model")

        # ComfyUI 三类服务：字段 / 限制 / 状态计数
        for sid, use in (("comfy-qwen", "image"), ("comfy-video", "video"), ("comfy-audio", "audio")):
            s = sv[sid]
            assert s["use"] == use and s["compute"] == "local" and s["preset"] == "本机服务"
            assert "ComfyUI" in s["fields"] and s["limits"]
            assert s["state"]["online"] is False  # probe=0 不做网络探测
            assert isinstance(s["state"]["configured"], bool) and isinstance(s["state"]["runnable"], int)
        assert sv["comfy-qwen"]["supports"]["refImage"] is True
        assert sv["comfy-video"]["supports"]["firstLastFrame"] is True
        assert sv["comfy-audio"]["supports"]["refAudio"] is True

        # uses 用途映射
        uses = j["uses"]
        assert uses["write"]["service_id"] == "pv_test_llm" and uses["write"]["model"] == "deepseek-flash"
        assert "测试在线写作" in uses["write"]["label"] and "deepseek-flash" in uses["write"]["label"]
        assert uses["write"]["configured"] is True
        assert uses["storyboard"]["configured"] is False and uses["storyboard"]["label"] == "未选"
        assert uses["purposes"]["agent"]["service_id"] == "pv_test_llm"
        assert "未选" in uses["image"]["label"] and "未选" in uses["video"]["label"]

        # counts 与 services 一致
        c = j["counts"]
        assert c["total"] == len(sv)
        assert c["configured"] == len([s for s in sv.values() if s["state"]["configured"]])
        assert c["up"] == len([s for s in sv.values() if s["state"]["up"]])
        assert j["custom"] == [] and j["use_labels"]["write"] == "写作"
    finally:
        _cleanup()


def test_services_export_scrubbed(client):
    """导出清单：附件下载 + 密钥字段 / 明文全部脱敏（零回显）。"""
    from app import services_catalog as sc
    _cleanup()
    _seed_providers()
    try:
        # 脱敏单元：敏感字段名直接隐藏，字符串里的 sk-xxx / Bearer 令牌也隐藏
        raw_obj = {"api_key": "sk-PLAINTEXT-999", "nested": [{"token": "tok-abc"}], "note": "use sk-LEAK-123456 here", "h": "Bearer abcdefghijkl"}
        s = json.dumps(sc.scrub(raw_obj), ensure_ascii=False)
        for bad in ("sk-PLAINTEXT-999", "tok-abc", "sk-LEAK-123456", "abcdefghijkl"):
            assert bad not in s
        assert s.count("[已隐藏]") >= 4

        r = client.get("/api/services/export?probe=0")
        assert r.status_code == 200
        cd = r.headers.get("content-disposition") or ""
        assert "attachment" in cd and "miseva-services-" in cd and ".json" in cd
        j = r.json()
        assert j["app"] == "miseva" and j["kind"] == "services_registry" and j["version"] == 1 and j["exportedAt"]
        assert "脱敏" in j["note"] or "零回显" in j["note"]
        reg = j["registry"]
        assert reg["ok"] is True and reg["probe"] is False
        assert "pv_test_llm" in reg["services"] and "comfy-video" in reg["services"]
        text = r.text
        for sec in ("sk-SECRET-abc123", "sk-local-secret-xyz", "sk-video-secret-999"):
            assert sec not in text
        assert "api_key" not in text and "SECRET" not in text
        # 导出里应保留字段摘要与状态（排障 / 交接能看懂）
        llm = reg["services"]["pv_test_llm"]
        assert "口令 已配置（零回显）" in llm["fields"] and llm["state"]["configured"] is True
        assert llm["limits"] and llm["inputs"] and llm["outputs"]
    finally:
        _cleanup()


def test_services_probe_and_qwen4_mapping(client):
    from app import services_catalog as sc
    _cleanup()
    try:
        # qwen4Status 映射单测：运行中 + 含视觉 + abliterated 权重
        q = sc.qwen4_status({"ok": True, "text_loaded": True, "vision_loaded": False, "text_model": "qwen3-4b", "vision_model": "qwen3-vl-4b",
                             "vram_gb": 11.2, "qwen4": {"model": "qwen4-local", "running": True, "phase": "writing", "port": 6012,
                                                        "vision": True, "ctx": 8192, "error": "",
                                                        "model_file": "Qwen4-35B-A3B-abliterated-UD-IQ4_XS-00001-of-00002.gguf"}})
        assert q["enrolled"] and q["enabled"] and q["available"] and q["active"] and q["warmResident"]
        assert q["phase"] == "writing" and q["hasInstalledWeights"] and q["installedQuants"]
        assert q["visionReady"] is True and q["hasUncensored"] is True
        assert q["textLoaded"] is True and q["textLoaded"] and q["visionLoaded"] is False
        assert q["model"] == "qwen4-local" and q["port"] == 6012 and q["ctx"] == 8192
        q2 = sc.qwen4_status({"ok": False, "error": "connect refused"})
        assert q2["enabled"] is False and q2["available"] is False and "connect refused" in q2["reason"]
        assert q2["zeroRamPolicy"] is True and q2["installedQuants"] == []

        # 真实探测（probe=1）：接口 200 且结构完整（不要求特定服务一定在线）
        r = client.get("/api/services")
        assert r.status_code == 200
        j = r.json()
        assert j["ok"] is True and j["probe"] is True
        assert j["services"]["local-ai"]["qwen4Status"]["phase"] in ("stopped", "offline", "ready", "idle", "loading", "writing", "checking")
        assert isinstance(j["services"]["local-ai"]["state"]["online"], bool)
        assert isinstance(j["services"]["comfy-qwen"]["state"]["up"], bool)
        assert "显卡" in j["services"]["comfy-video"]["limits"] or "未探测到" in j["services"]["comfy-video"]["limits"]
        assert j["services"]["comfy-qwen"]["state"]["configured"] == (j["services"]["comfy-qwen"]["state"]["runnable"] > 0)
    finally:
        _cleanup()
