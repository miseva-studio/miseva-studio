"""AGENT 只能使用 API 模型：配置校验、模型解析、备用接口、AI 润色与聊天入口。"""
import json


API_ID, LOCAL_ID, IMG_ID = "pv_agent_api", "pv_agent_local", "pv_agent_img"


def _setup():
    from app import db
    orig = {k: db.get_setting(k, None) for k in ("purposes", "backup_llm")}
    for pid in (API_ID, LOCAL_ID, IMG_ID):
        db.execute("DELETE FROM providers WHERE id=?", (pid,))
    t = db.now()
    rows = [
        (API_ID, "测试 API 模型", "llm", "https://api.example.com/v1", db.enc_secret("sk-test"), json.dumps(["deepseek-flash"]), 1, t, "", "ok", t),
        (LOCAL_ID, "本机测试模型", "llm", "http://127.0.0.1:6010/v1", db.enc_secret("local"), json.dumps(["qwen3-4b"]), 1, t + 1, "", "ok", t + 1),
        (IMG_ID, "测试图片模型", "image", "https://api.example.com/v1", db.enc_secret("sk-img"), json.dumps(["img-1"]), 1, t + 2, "", "ok", t + 2),
    ]
    for r in rows:
        db.execute("INSERT OR REPLACE INTO providers(id,name,kind,base_url,api_key,models,enabled,created_at,thinking,test_ok,test_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)", r)
    db.set_setting("purposes", {"agent": {"provider_id": "", "model": ""}})
    db.set_setting("backup_llm", {"provider_id": "", "model": "", "enabled": False})
    return orig


def _restore(orig):
    from app import db
    for pid in (API_ID, LOCAL_ID, IMG_ID):
        db.execute("DELETE FROM providers WHERE id=?", (pid,))
    for k, v in orig.items():
        if v is None:
            db.execute("DELETE FROM settings WHERE key=?", (k,))
        else:
            db.set_setting(k, v)


def test_agent_llm_helpers_only_allow_api(client):
    from app import db, llm
    orig = _setup()
    try:
        assert llm.is_local_url("http://127.0.0.1:6010/v1") is True
        assert llm.is_local_url("http://localhost:6010/v1") is True
        assert llm.is_local_url("http://[::1]:6010/v1") is True
        assert llm.is_local_url("https://api.deepseek.com/v1") is False

        # 本机模型：普通写作解析仍可用，但 AGENT 专用解析拒绝
        lp, lm = llm.resolve_llm(LOCAL_ID, "qwen3-4b")
        assert lp and lm == "qwen3-4b"
        assert llm.resolve_agent_llm(LOCAL_ID, "qwen3-4b") == (None, None)
        # API 模型：AGENT 解析通过
        ap, am = llm.resolve_agent_llm(API_ID, "deepseek-flash")
        assert ap and ap["id"] == API_ID and am == "deepseek-flash"

        # 备用接口：默认可用于普通写作，但 AGENT 不允许本机备用接口
        db.set_setting("backup_llm", {"provider_id": LOCAL_ID, "model": "qwen3-4b", "enabled": True})
        _, _, u0 = llm.backup_model()
        assert u0 is True
        _, _, u1 = llm.backup_model(agent_only=True)
        assert u1 is False
        db.set_setting("backup_llm", {"provider_id": API_ID, "model": "deepseek-flash", "enabled": True})
        _, _, u2 = llm.backup_model(agent_only=True)
        assert u2 is True
    finally:
        _restore(orig)


def test_agent_settings_reject_local_and_accept_api(client):
    from app import db
    orig = _setup()
    try:
        # 本机模型作为 AGENT 通用接口 → 400
        r = client.post("/api/settings/purposes", json={"agent": {"provider_id": LOCAL_ID, "model": "qwen3-4b"}})
        assert r.status_code == 400
        assert "API 模型" in r.json().get("detail", "")
        assert (db.get_setting("purposes", {}) or {}).get("agent", {}).get("provider_id", "") == ""

        # 非文本模型 → 400
        r = client.post("/api/settings/purposes", json={"agent": {"provider_id": IMG_ID, "model": "img-1"}})
        assert r.status_code == 400
        # 缺少模型 → 400
        r = client.post("/api/settings/purposes", json={"agent": {"provider_id": API_ID, "model": ""}})
        assert r.status_code == 400

        # API 文本模型 → 成功
        r = client.post("/api/settings/purposes", json={"agent": {"provider_id": API_ID, "model": "deepseek-flash"}})
        assert r.status_code == 200
        assert r.json()["agent"] == {"provider_id": API_ID, "model": "deepseek-flash"}

        # 清空 → 允许（Agent 不可用）
        r = client.post("/api/settings/purposes", json={"agent": {"provider_id": "", "model": ""}})
        assert r.status_code == 200
        assert r.json()["agent"]["provider_id"] == ""
    finally:
        _restore(orig)


def test_agent_chat_and_polish_block_local(client):
    from app import db, llm
    from app.routers import chat as chat_mod
    orig = _setup()
    try:
        # 直接写入本机 AGENT 配置（模拟历史遗留），聊天入口必须判定为不可用
        db.set_setting("purposes", {"agent": {"provider_id": LOCAL_ID, "model": "qwen3-4b"}})
        assert chat_mod._agent_llm() == (None, None)
        msg = chat_mod._agent_missing_msg()
        assert "只能使用 API 模型" in msg and "本机模型" in msg

        # AI 润色（AGENT 用途）也必须拒绝本机模型
        r = client.post("/api/skills/polish", json={"kind": "skill_desc", "text": "测试描述", "name": "测试"})
        assert r.status_code == 400
        assert "API 模型" in r.json().get("detail", "")

        # 切到 API 模型后恢复正常解析
        db.set_setting("purposes", {"agent": {"provider_id": API_ID, "model": "deepseek-flash"}})
        p, m = chat_mod._agent_llm()
        assert p and p["id"] == API_ID and m == "deepseek-flash"
    finally:
        _restore(orig)
