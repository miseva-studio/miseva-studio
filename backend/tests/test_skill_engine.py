import asyncio
import json

import pytest


def _seed_skill_data():
    from app import db
    eid = "ex_test001"
    db.execute("DELETE FROM skills WHERE expert_id=?", (eid,))
    db.execute("DELETE FROM experts WHERE id=?", (eid,))
    t = db.now()
    db.execute(
        "INSERT INTO experts(id,name,avatar,descr,copy_policy,allow_download,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        (eid, "剧本创作专家", "🎬", "剧本方法与流程", "copy", 1, t, t),
    )
    files = [
        {"name": "references/guide.md", "content": "GUIDE-BODY-123 格式规范：必须输出严格 JSON。"},
        {"name": "references/extra.md", "content": "EXTRA-BODY-456 补充说明。"},
    ]
    md = "# 技能一\n写剧本前必须先阅读 references/guide.md 和 references/extra.md。\n输出格式：严格 JSON。"
    db.execute(
        "INSERT INTO skills(id,expert_id,slug,descr,name_cn,name_en,brief_cn,brief_en,emoji,source,skill_md,readme,meta_extra,files_extra,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ("sk_test001", eid, "sk-test", "剧本创作测试技能 分镜 大纲", "剧本测试技能", "", "", "", "", "测试", md, "", "", json.dumps(files, ensure_ascii=False), t, t),
    )
    md2 = "# 技能二\n只输出大纲，不要写正文。"
    db.execute(
        "INSERT INTO skills(id,expert_id,slug,descr,name_cn,name_en,brief_cn,brief_en,emoji,source,skill_md,readme,meta_extra,files_extra,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ("sk_test002", eid, "sk-outline", "大纲生成", "大纲技能", "", "", "", "", "测试", md2, "", "", "[]", t, t),
    )
    return eid


def test_skill_context_catalog_and_fallback(client):
    from app import skill_engine
    eid = _seed_skill_data()
    ctx = skill_engine.build_context(eid, "帮我写分镜", pipeline=True)
    assert ctx and ctx["tools"] is True
    assert "该专家携带以下技能" in ctx["text"]
    assert "sk-test" in ctx["text"] and "sk-outline" in ctx["text"]
    # 工具模式下只给附件索引，不直接塞附件正文
    assert "references/guide.md" in ctx["text"]
    assert "GUIDE-BODY-123" not in ctx["text"]
    assert "【流水线模式】" in ctx["text"]
    assert "【执行优先级" in ctx["text"]
    # 降级文本包含正文引用过的附件
    fb = ctx["fallback_text"]
    assert "GUIDE-BODY-123" in fb and "EXTRA-BODY-456" in fb


def test_resolve_expert_auto_map_and_project_override(client):
    from app import db, skill_engine
    eid = _seed_skill_data()
    pid = "ptest_expert"
    db.set_setting("plan_" + pid, {})
    assert skill_engine.resolve_expert("studio_doctor", pid) == eid
    assert skill_engine.resolve_expert("storyboard", pid) == ""  # 剧本创作专家不含「分镜导演」关键词
    db.set_setting("plan_" + pid, {"expertMap": {"script": "none"}})
    assert skill_engine.resolve_expert("script", pid) == ""
    db.set_setting("plan_" + pid, {"expertMap": {"script": eid}})
    assert skill_engine.resolve_expert("studio_doctor", pid) == eid


def test_run_once_tool_loop(client, monkeypatch):
    from app import llm, skill_engine
    eid = _seed_skill_data()
    calls = []

    async def fake_raw(provider, model, messages, temperature=0.4, max_tokens=4096, thinking=None, tools=None, tool_choice=None):
        calls.append({"messages": [dict(m) for m in messages], "tools": tools})
        if len(calls) == 1:
            assert tools and tools[0]["function"]["name"] == "read_skill_file"
            return {"content": "", "tool_calls": [{
                "id": "call_1", "type": "function",
                "function": {"name": "read_skill_file", "arguments": json.dumps({"skill": "sk-test", "path": "references/guide.md"})},
            }]}
        assert any(m.get("role") == "tool" and "GUIDE-BODY-123" in (m.get("content") or "") for m in messages)
        return {"content": "FINAL-OK", "tool_calls": []}

    async def no_plain(*a, **k):
        raise AssertionError("不应走降级 chat_once")

    monkeypatch.setattr(llm, "chat_once_raw", fake_raw)
    monkeypatch.setattr(llm, "chat_once", no_plain)
    ctx = skill_engine.build_context(eid, "写分镜", pipeline=True)
    provider = {"id": "p", "api_key": "k", "base_url": "http://127.0.0.1:1"}
    msgs = [{"role": "system", "content": "SYS\n" + ctx["text"]}, {"role": "user", "content": "开始"}]
    out = asyncio.run(skill_engine.run_once(provider, "m", msgs, ctx))
    assert out == "FINAL-OK"
    assert len(calls) == 2


def test_run_once_fallback_when_tools_unsupported(client, monkeypatch):
    from app import llm, skill_engine
    eid = _seed_skill_data()
    seen = {}

    async def unsupported(*a, **k):
        raise llm.ToolUnsupported("400 tools not supported")

    async def fake_once(provider, model, messages, temperature=0.4, max_tokens=4096, thinking=None):
        seen["messages"] = [dict(m) for m in messages]
        return "FALLBACK-OK"

    monkeypatch.setattr(llm, "chat_once_raw", unsupported)
    monkeypatch.setattr(llm, "chat_once", fake_once)
    ctx = skill_engine.build_context(eid, "写分镜", pipeline=True)
    provider = {"id": "p", "api_key": "k", "base_url": "http://127.0.0.1:1"}
    msgs = [{"role": "system", "content": "SYS\n" + ctx["text"]}, {"role": "user", "content": "开始"}]
    out = asyncio.run(skill_engine.run_once(provider, "m", msgs, ctx))
    assert out == "FALLBACK-OK"
    sys_txt = seen["messages"][0]["content"]
    assert "GUIDE-BODY-123" in sys_txt  # 自动降级为注入附件正文


def test_stream_tool_loop(client, monkeypatch):
    from app import llm, skill_engine
    eid = _seed_skill_data()
    calls = []

    async def fake_stream(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None):
        calls.append({"messages": [dict(m) for m in messages], "tools": tools})
        if tools:
            if state is not None:
                state["content"] = ""
                state["tool_calls"] = [{
                    "id": "call_s1", "type": "function",
                    "function": {"name": "read_skill_file", "arguments": json.dumps({"skill": "sk-test", "path": "references/guide.md"})},
                }]
            return
            yield
        if state is not None:
            state["content"] = "STREAM-OK"
            state["tool_calls"] = []
        yield ("content", "STREAM-OK")

    monkeypatch.setattr(llm, "chat_stream_events", fake_stream)
    ctx = skill_engine.build_context(eid, "写分镜", pipeline=True)
    provider = {"id": "p", "api_key": "k", "base_url": "http://127.0.0.1:1"}
    msgs = [{"role": "system", "content": "SYS\n" + ctx["text"]}, {"role": "user", "content": "开始"}]

    async def run():
        evs = []
        async for kind, delta in skill_engine.stream_chat(provider, "m", msgs, ctx):
            evs.append((kind, delta))
        return evs

    evs = asyncio.run(run())
    assert any(k == "info" and "references/guide.md" in (d or {}).get("message", "") for k, d in evs)
    assert any(k == "content" and d == "STREAM-OK" for k, d in evs)
    assert any(m.get("role") == "tool" and "GUIDE-BODY-123" in (m.get("content") or "") for m in calls[-1]["messages"])


def test_stream_fallback_when_tools_unsupported(client, monkeypatch):
    from app import llm, skill_engine
    eid = _seed_skill_data()
    seen = {}

    async def fake_stream(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None):
        if tools:
            raise llm.ToolUnsupported("400 tools not supported")
        seen["messages"] = [dict(m) for m in messages]
        yield ("content", "STREAM-FB")

    monkeypatch.setattr(llm, "chat_stream_events", fake_stream)
    ctx = skill_engine.build_context(eid, "写分镜", pipeline=True)
    provider = {"id": "p", "api_key": "k", "base_url": "http://127.0.0.1:1"}
    msgs = [{"role": "system", "content": "SYS\n" + ctx["text"]}, {"role": "user", "content": "开始"}]

    async def run():
        evs = []
        async for kind, delta in skill_engine.stream_chat(provider, "m", msgs, ctx):
            evs.append((kind, delta))
        return evs

    evs = asyncio.run(run())
    assert any(k == "content" and d == "STREAM-FB" for k, d in evs)
    assert "GUIDE-BODY-123" in seen["messages"][0]["content"]


def test_project_plan_expert_map_roundtrip(client):
    from app import db
    pid = "p_map_rt"
    t = db.now()
    db.execute("INSERT OR REPLACE INTO projects(id,name,description,created_at,updated_at) VALUES(?,?,?,?,?)",
               (pid, "技能映射测试", "", t, t))
    r = client.post(f"/api/projects/{pid}/plan", json={"expertMap": {"script": "none", "prompt": "ex_test001", "bad": {"x": 1}}})
    assert r.status_code == 200
    plan = client.get(f"/api/projects/{pid}/plan").json()
    assert plan["expertMap"]["script"] == "none"
    assert plan["expertMap"]["prompt"] == "ex_test001"
    assert "bad" not in plan["expertMap"]


def test_chat_stream_uses_skill_tools_end_to_end(client, monkeypatch):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from app import db
    from app import llm as llm_mod
    # 该用例用本机 mock HTTP 服务验证工具调用；放开公网校验以模拟远程 API
    monkeypatch.setattr(llm_mod, "is_local_url", lambda url: False)
    eid = _seed_skill_data()
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            ln = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(ln) or b"{}")
            seen.append(body)
            tools = body.get("tools")
            has_tool = any(m.get("role") == "tool" for m in (body.get("messages") or []))
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            if tools and not has_tool:
                chunk = {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {
                    "name": "read_skill_file", "arguments": json.dumps({"skill": "sk-test", "path": "references/guide.md"})}}]}}]}
            else:
                chunk = {"choices": [{"delta": {"content": "你好，已按技能完成。"}}]}
            try:
                self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode("utf-8"))
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
            except Exception:
                pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        t = db.now()
        db.execute("INSERT OR REPLACE INTO providers(id,name,kind,base_url,api_key,models,enabled,created_at,thinking,test_ok,test_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   ("prov_fake", "fake", "llm", f"http://127.0.0.1:{port}/v1", db.enc_secret("k"), json.dumps(["fake-model"]), 1, t, "", "", 0))
        db.set_setting("purposes", {"agent": {"provider_id": "prov_fake", "model": "fake-model"}})
        db.execute("INSERT OR REPLACE INTO projects(id,name,description,created_at,updated_at) VALUES(?,?,?,?,?)",
                   ("p_chat_skill", "chat技能测试", "", t, t))
        with client.stream("POST", "/api/chat", json={"project_id": "p_chat_skill", "content": "帮我写分镜", "expert_id": eid}) as r:
            assert r.status_code == 200
            raw = "".join(r.iter_text())
        assert "已读取技能附件" in raw
        assert "已按技能完成" in raw
        # 第一轮带 tools；第二轮带 tool 消息且包含附件正文
        assert seen and seen[0].get("tools")
        assert any(m.get("role") == "tool" and "GUIDE-BODY-123" in (m.get("content") or "") for m in (seen[-1].get("messages") or []))
    finally:
        srv.shutdown()
        srv.server_close()
