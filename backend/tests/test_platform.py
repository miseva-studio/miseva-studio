import asyncio
import json
import logging
import os
import subprocess
import sys
import tarfile


def test_logging_json_format():
    from app.logging_setup import JsonFormatter, RidFilter, set_rid
    set_rid("abcdef12")
    lg = logging.getLogger("aistudio.test")
    rec = lg.makeRecord("aistudio.test", logging.INFO, __file__, 1, "request", (), None, None,
                        {"method": "GET", "path": "/api/x", "status": 200, "ms": 1.5})
    RidFilter().filter(rec)
    out = json.loads(JsonFormatter().format(rec))
    assert out["rid"] == "abcdef12" and out["msg"] == "request"
    assert out["method"] == "GET" and out["path"] == "/api/x" and out["status"] == 200
    assert out["level"] == "INFO" and out["ts"]
    # 非法请求 ID 会被替换为 8 位随机值
    from app.logging_setup import new_rid
    v = new_rid()
    assert len(v) == 8


def test_request_id_header(client):
    r = client.get("/api/health", headers={"X-Request-Id": "trace1234"})
    assert r.status_code == 200
    assert r.headers.get("X-Request-Id") == "trace1234"
    r2 = client.get("/api/health", headers={"X-Request-Id": "bad id!"})
    assert len(r2.headers.get("X-Request-Id") or "") == 8


def test_access_bootstrap_and_cleanup(client, monkeypatch):
    from app import db, main
    db.set_setting("access", {"enabled": False, "pw_salt": "", "pw_hash": "", "token_secret": ""})
    monkeypatch.setenv("AISTUDIO_ACCESS_PASSWORD", "img-pw-7788")
    try:
        assert main._access_bootstrap() is True
        assert client.get("/api/access/status").json()["enabled"] is True
        client.cookies.clear()
        assert client.post("/api/access/login", json={"password": "img-pw-7788"}).status_code == 200
        # 已配置口令后，再次启动不会被镜像文件/环境变量覆盖
        monkeypatch.setenv("AISTUDIO_ACCESS_PASSWORD", "other-pw")
        assert main._access_bootstrap() is False
        client.cookies.clear()
        assert client.post("/api/access/login", json={"password": "img-pw-7788"}).status_code == 200
    finally:
        db.set_setting("access", {"enabled": False, "pw_salt": "", "pw_hash": "", "token_secret": ""})
        client.cookies.clear()


def test_video_settings_roundtrip(client):
    s = client.get("/api/settings").json()
    assert s["video"]["interp"] == "off" and s["video"]["interp_x"] == 2
    r = client.post("/api/settings/video", json={"interp": "rife", "interp_x": 3})
    assert r.status_code == 200 and r.json()["interp"] == "rife" and r.json()["interp_x"] == 3
    assert client.get("/api/settings").json()["video"]["interp"] == "rife"
    client.post("/api/settings/video", json={"interp": "off", "interp_x": 2})
    assert client.get("/api/settings").json()["video"]["interp"] == "off"


def test_postproc_graph_and_skip(client):
    from app import db, postproc
    g = postproc.build_graph("/tmp/a.mp4", "film", 2, 24.0, "interp/t1")
    assert g["2"]["class_type"] == "FILM VFI" and g["2"]["inputs"]["multiplier"] == 2
    assert g["3"]["inputs"]["frame_rate"] == 48.0 and g["3"]["inputs"]["audio"] == ["1", 2]
    g2 = postproc.build_graph("/tmp/a.mp4", "rife", 3, 30.0, "interp/t1")
    assert g2["2"]["class_type"] == "RIFE VFI" and g2["2"]["inputs"]["ckpt_name"] == "rife49.pth"
    g3 = postproc.build_graph("/tmp/a.mp4", "gmfss", 2, 24.0, "interp/t1")
    assert g3["2"]["inputs"]["ckpt_name"] == "GMFSS_fortuna"
    db.set_setting("video", {"interp": "off", "interp_x": 2})
    res = asyncio.run(postproc.interpolate_assets("t1", "p1", [{"id": "a1", "kind": "video", "url": "/media/x.mp4"}]))
    assert res["assets"] == [] and res["algo"] == "off"


def test_make_release_manifest(tmp_path):
    out = tmp_path / "rel"
    script = os.path.join(os.environ.get("AISTUDIO_HOME", "/opt/aistudio"), "deploy", "make_release.py")
    r = subprocess.run([sys.executable, script, "--version", "9.9.9", "--notes", "n1",
                        "--base-url", "https://example.com/rel/", "--out", str(out),
                        "--access-password", "pw-x", "--no-write-version"], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    m = json.loads((out / "update-manifest.json").read_text(encoding="utf-8"))
    assert m["version"] == "9.9.9" and m["title"] == "觅映 Miseva 9.9.9"
    assert m["url"] == "https://example.com/rel/aistudio-9.9.9.tgz" and len(m["sha256"]) == 64
    with tarfile.open(out / "aistudio-9.9.9.tgz") as tf:
        names = tf.getnames()
        assert "backend/app/main.py" in names and "deploy/access_password.txt" in names
        assert "frontend/dist/index.html" in names
        assert not any(n.startswith("data/") or "__pycache__" in n for n in names)
        assert tf.extractfile("deploy/access_password.txt").read().decode().strip() == "pw-x"
