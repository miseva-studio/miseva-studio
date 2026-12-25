"""面板多源更新 & ComfyUI 官方版本解析单元测试。"""
import asyncio
import time


def test_official_release_filter():
    from app.routers import system
    ok = system._official_from_release({"tag_name": "v0.50.0", "name": "v0.50.0", "id": 1, "body": "notes", "draft": False, "prerelease": False})
    assert ok["version"] == "0.50.0" and ok["tag"] == "v0.50.0" and ok["notes"] == "notes"
    assert system._official_from_release({"tag_name": "v0.51.0", "draft": True}) is None
    assert system._official_from_release({"tag_name": "v0.51.0", "prerelease": True}) is None
    assert system._official_from_release({"tag_name": "nightly"}) is None
    assert system._official_from_release({"tag_name": "v1.2"}) is None


def test_comfy_git_mirrors_env(monkeypatch):
    from app.routers import system
    monkeypatch.setenv("AISTUDIO_COMFY_GIT_MIRRORS", "https://gitcode.com/gh_mirrors/co/ComfyUI.git, http://bad, https://u:p@bad/x.git, https://gitee.com/mirrors/ComfyUI.git")
    assert system._comfy_git_mirrors() == ["https://gitcode.com/gh_mirrors/co/ComfyUI.git", "https://gitee.com/mirrors/ComfyUI.git"]
    monkeypatch.delenv("AISTUDIO_COMFY_GIT_MIRRORS")
    ms = system._comfy_git_mirrors()
    assert any("gitcode.com" in u for u in ms) and any("github.com" in u for u in ms)


def test_resolve_update_multi_source_fastest_and_version_priority(tmp_path, monkeypatch):
    from app.routers import system
    base = {"version": "1.0", "update_public_dir": str(tmp_path), "update_manifest": "https://github.com/demo/app/releases/latest/download/update-manifest.json"}
    monkeypatch.setattr(system, "_update_mirror_prefixes", lambda: [("fast", "https://fast.example/"), ("slow", "https://slow.example/")])

    async def fake_fetch(url, timeout=12):
        if url.startswith("https://fast.example/"):
            return {"version": "1.0", "url": "https://github.com/demo/app/releases/download/v1.0/a.tgz", "sha256": "a" * 64}
        if url.startswith("https://slow.example/"):
            await asyncio.sleep(0.06)
            return {"version": "2.0", "url": "https://github.com/demo/app/releases/download/v2.0/a.tgz", "sha256": "b" * 64}
        await asyncio.sleep(0.03)
        return {"version": "1.0", "url": "https://github.com/demo/app/releases/download/v1.0/a.tgz", "sha256": "a" * 64}

    monkeypatch.setattr(system, "_fetch_manifest", fake_fetch)
    # 直连为权威：抢占高版本号的镜像清单（slow 2.0）与直连不一致 → 被忽略；快速镜像 fast 与直连一致 → 选用
    res = asyncio.run(system._resolve_update(base))
    assert res["source"] == "fast" and res["manifest"]["version"] == "1.0"
    assert len(res["sources"]) == 3 and any(s.get("selected") for s in res["sources"])
    slow = [s for s in res["sources"] if s["name"] == "slow"][0]
    assert slow["ok"] is False and "篡改" in slow["error"] and not slow.get("selected")

    # 同版本 → 最快源 fast
    async def fake_fetch_same(url, timeout=12):
        if url.startswith("https://fast.example/"):
            return {"version": "1.5", "url": "https://github.com/demo/app/releases/download/v1.5/a.tgz"}
        if url.startswith("https://slow.example/"):
            await asyncio.sleep(0.06)
            return {"version": "1.5", "url": "https://github.com/demo/app/releases/download/v1.5/a.tgz"}
        await asyncio.sleep(0.03)
        return {"version": "1.5", "url": "https://github.com/demo/app/releases/download/v1.5/a.tgz"}

    monkeypatch.setattr(system, "_fetch_manifest", fake_fetch_same)
    res = asyncio.run(system._resolve_update(base))
    assert res["source"] == "fast" and res["manifest"]["version"] == "1.5"

    # 全部失败 → 明确报错包含各源名
    async def fake_fail(url, timeout=12):
        raise RuntimeError("boom")

    monkeypatch.setattr(system, "_fetch_manifest", fake_fail)
    try:
        asyncio.run(system._resolve_update(base))
        assert False, "should fail"
    except RuntimeError as e:
        assert "在线源全部失败" in str(e) and "fast" in str(e) and "github" in str(e)

    # 直连失败：镜像清单不一致/仅单源 → 拒绝
    async def fake_direct_fail(url, timeout=12):
        if url.startswith("https://github.com/"):
            raise RuntimeError("direct down")
        if url.startswith("https://fast.example/"):
            return {"version": "9.9", "url": "https://github.com/demo/app/releases/download/v9.9/a.tgz", "sha256": "c" * 64}
        return {"version": "1.0", "url": "https://github.com/demo/app/releases/download/v1.0/a.tgz", "sha256": "a" * 64}

    monkeypatch.setattr(system, "_fetch_manifest", fake_direct_fail)
    try:
        asyncio.run(system._resolve_update(base))
        assert False, "should reject unverified manifest"
    except RuntimeError as e:
        assert "无法验证更新清单" in str(e)

    # 直连失败但两个镜像清单一致 → 可采用（版本+sha256 完全一致）
    async def fake_direct_fail_agree(url, timeout=12):
        if url.startswith("https://github.com/"):
            raise RuntimeError("direct down")
        if url.startswith("https://fast.example/"):
            return {"version": "2.0", "url": "https://github.com/demo/app/releases/download/v2.0/a.tgz", "sha256": ("  " + ("B" * 64) + " ")}
        return {"version": "2.0", "url": "https://github.com/demo/app/releases/download/v2.0/a.tgz", "sha256": ("b" * 64)}

    monkeypatch.setattr(system, "_fetch_manifest", fake_direct_fail_agree)
    res = asyncio.run(system._resolve_update(base))
    assert res["source"] == "fast" and res["manifest"]["version"] == "2.0"


def test_ordered_package_sources_by_speed(monkeypatch):
    from app.routers import system
    monkeypatch.setattr(system, "_update_mirror_prefixes", lambda: [("fast", "https://fast.example/"), ("slow", "https://slow.example/")])

    async def fake_probe(name, url, timeout=8.0, sample=65536):
        if name == "slow":
            return {"name": name, "url": url, "ok": True, "ms": 80, "speed": 1000}
        if name == "fast":
            return {"name": name, "url": url, "ok": True, "ms": 10, "speed": 9000}
        return {"name": name, "url": url, "ok": False, "ms": 100, "speed": 0, "error": "fail"}

    monkeypatch.setattr(system, "_probe_pkg", fake_probe)
    order, info, best = asyncio.run(system._ordered_pkg_sources("https://github.com/demo/app/releases/download/v1/a.tgz", "github.com"))
    names = [n for n, _ in order]
    assert names[0] == "fast" and names[1] == "slow" and names[-1] == "github"
    assert best["name"] == "fast" and best["speed"] == 9000
