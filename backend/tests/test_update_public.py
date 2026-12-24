"""更新源优先级（AutoDL 公共文件目录）+ 回退在线源 + 校验失败不升级回归。"""
import hashlib
import json
import os


def _mk(pub, version="9.9", sha_ok=True):
    pkg = pub / ("aistudio-%s.tgz" % version)
    data = b"not a real tarball payload " * 20
    pkg.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest() if sha_ok else ("0" * 64)
    mm = {"version": version, "title": "测试版本", "notes": "测试说明",
          "url": "https://github.com/miseva-studio/miseva-studio/releases/download/v%s/aistudio-%s.tgz" % (version, version),
          "sha256": sha, "size": len(data)}
    (pub / "update-manifest.json").write_text(json.dumps(mm, ensure_ascii=False), encoding="utf-8")
    return pkg, mm


def test_update_public_source_priority_and_fallback(client, tmp_path):
    from app import db
    old = db.get_setting("app", {}) or {}
    pub = tmp_path / "pub"
    pub.mkdir()
    try:
        base = dict(old)
        base["version"] = "1.1"
        base["update_public_dir"] = str(pub)
        base["update_manifest"] = ""
        db.set_setting("app", base)

        # 公共目录为空且没有在线源 → 明确报错
        j = client.get("/api/update/check").json()
        assert j["has_update"] is False and j["source"] == "" and "未配置更新源" in j["error"]

        # 合法清单 + 升级包 → 优先公共文件（不发网络请求）
        _mk(pub, "9.9")
        j = client.get("/api/update/check").json()
        assert j["source"] == "public" and j["latest"] == "9.9" and j["has_update"] is True
        assert j["pkg_file"] == "aistudio-9.9.tgz" and j["public_dir"] == str(pub)
        assert j["title"] == "测试版本" and j["notes"] == "测试说明" and j["error"] == ""
        assert j["manifest"] == os.path.join(str(pub), "update-manifest.json")

        # 同版本 → has_update False（仍来自公共文件）
        _mk(pub, "1.1")
        j = client.get("/api/update/check").json()
        assert j["source"] == "public" and j["has_update"] is False

        # 缺升级包 → 公共文件报错；在线源失败时 error 同时带上两边原因
        os.remove(pub / "aistudio-1.1.tgz")
        base["update_manifest"] = "http://127.0.0.1:9/update-manifest.json"
        db.set_setting("app", base)
        j = client.get("/api/update/check").json()
        assert j["source"] == "" and "公共文件缺少升级包" in j["error"]
        assert "在线源" in j["error"]

        # sha256 不匹配 → 报错（不信任公共文件）
        _mk(pub, "9.9", sha_ok=False)
        j = client.get("/api/update/check").json()
        assert "sha256" in j["error"] and j["has_update"] is False

        # apply：同版本直接返回 changed False
        _mk(pub, "1.1")
        r = client.post("/api/update/apply", json={})
        assert r.status_code == 200
        assert r.json()["changed"] is False and r.json()["version"] == "1.1"

        # apply：假升级包解压失败 → 500，版本/历史不被修改
        _mk(pub, "9.9")
        r = client.post("/api/update/apply", json={})
        assert r.status_code == 500 and "解压升级包失败" in r.text
        app_now = db.get_setting("app", {}) or {}
        assert app_now.get("version") == "1.1"
        assert not [h for h in (app_now.get("update_history") or []) if h.get("to") == "9.9"]

        # 之后 check 仍能识别 9.9（公共文件源）
        j = client.get("/api/update/check").json()
        assert j["source"] == "public" and j["latest"] == "9.9" and j["has_update"] is True
    finally:
        db.set_setting("app", old)
