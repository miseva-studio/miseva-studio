import sqlite3


def test_secret_roundtrip():
    from app import db
    enc = db.enc_secret("sk-test-123456")
    assert enc.startswith("enc:v1:")
    assert db.enc_secret(enc) == enc  # 幂等
    assert db.dec_secret(enc) == "sk-test-123456"
    assert db.dec_secret("plain") == "plain"
    assert db.mask_key("sk-test-123456") == "sk-***3456"


def test_access_gate_flow(client):
    r = client.get("/api/access/status")
    assert r.status_code == 200 and r.json()["enabled"] is False

    r = client.post("/api/access/set", json={"enabled": True, "password": "pw-123456"})
    assert r.status_code == 200 and r.json()["enabled"] is True

    client.cookies.clear()
    assert client.get("/api/projects").status_code == 401
    assert client.post("/api/access/login", json={"password": "wrong"}).status_code == 401

    r = client.post("/api/access/login", json={"password": "pw-123456"})
    assert r.status_code == 200
    assert client.get("/api/projects").status_code == 200

    r = client.post("/api/access/set", json={"enabled": False})
    assert r.status_code == 200 and r.json()["enabled"] is False
    client.cookies.clear()
    assert client.get("/api/projects").status_code == 200


def test_provider_key_encrypted_at_rest(client):
    r = client.post("/api/providers", json={"name": "TestProv", "base_url": "https://example.com/v1", "api_key": "sk-plain-9999", "models": ["m1"]})
    assert r.status_code == 200
    pid = r.json()["id"]
    from app import db
    row = db.one("SELECT api_key FROM providers WHERE id=?", (pid,))
    assert row["api_key"].startswith("enc:v1:")
    r = client.get("/api/providers")
    got = [p for p in r.json() if p["id"] == pid][0]
    assert got["api_key"] == "sk-***9999"


def test_upload_image_size_limit(client):
    r = client.post("/api/uploads/image", json={"data": "data:image/png;base64," + "A" * (18 * 1024 * 1024)})
    assert r.status_code == 413
