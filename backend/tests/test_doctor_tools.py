"""剧本医生工具箱回归：只作用于当前集 / 读工具 / 写工具(action) / 审核直接写 / 联网开关 / 流式工具循环 / /api/chat studio 集成。"""
import asyncio
import json


def _seed(tag, s2=True):
    from app import db
    pid, s1, s2id = f"p_{tag}", f"s_{tag}1", f"s_{tag}2"
    g1, g2, g3 = f"g_{tag}1", f"g_{tag}2", f"g_{tag}3"
    sh1, sh2, sh3 = f"sh_{tag}1", f"sh_{tag}2", f"sh_{tag}3"
    a1 = f"a_{tag}1"
    take1 = f"t_{tag}1"
    tables = {
        "projects": [pid], "scripts": [s1, s2id], "script_segments": [g1, g2, g3], "shots": [sh1, sh2, sh3],
        "assets": [a1], "shot_takes": [take1],
    }
    for tb, ids in tables.items():
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (pid, "医生工具测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (s1, pid, "第1集 天台对峙", "场景1｜天台｜夜｜外\n△雨夜，林岚站在天台边。\n林岚：结束了。", t, t))
    if s2:
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   (s2id, pid, "第2集 反击", "场景1｜客厅｜日｜内\n△顾少推门而入。", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g1, pid, s1, 1, "天台对峙", "雨夜，林岚站在天台边，风吹动衣角。", 6, "待制作", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g2, pid, s1, 2, "转身离开", "林岚转身走进雨里。", 5, "待制作", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (g3, pid, s2id, 1, "客厅反击", "顾少推门而入，脸色铁青。", 6, "待制作", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,prompt_locked,status,params,slots,created_at"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh1, pid, s1, g1, 1, "天台对峙", "雨夜天台", "中景", "6s", "林岚站在天台边", "林岚：结束了。", "缓推",
                "OLD PROMPT for shot 1", 0, "idle", json.dumps({"review": "pending", "ratio": "16:9"}), json.dumps({"img": [a1], "aud": [], "vid": []}), t))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh2, pid, s1, g2, 2, "转身离开", "雨夜天台", "远景", "5s", "林岚转身离开", "", "固定",
                "", 1, "idle", json.dumps({"review": "pending"}), "{}", t))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (sh3, pid, s2id, g3, 1, "客厅反击", "豪宅客厅", "近景", "6s", "顾少推门而入", "顾少：你疯了？", "跟拍",
                "", 0, "idle", json.dumps({"review": "pending"}), "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               (a1, pid, "image", "林岚-角色卡", "library/x.png", "角色外观", "{}", t))
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,asset_id,file,url,source,duration,status,chosen,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (take1, sh1, pid, 1, "", "takes/t1.mp4", "/media/takes/t1.mp4", "local", 6.0, "done", 1, t, t))
    return {"pid": pid, "s1": s1, "s2": s2id, "g1": g1, "g2": g2, "g3": g3, "sh1": sh1, "sh2": sh2, "sh3": sh3, "a1": a1, "take1": take1}


def _ctx(ids, **kw):
    c = {"pid": ids["pid"], "script_id": ids["s1"], "script_title": "第1集 天台对峙",
         "script_content": None, "step": "director", "web_search": False}
    c.update(kw)
    return c


def test_read_tools_only_current_episode(client):
    from app import doctor_tools as dt
    ids = _seed("rd")
    ctx = _ctx(ids)
    r = asyncio.run(dt.run_tool("get_episode_overview", {}, ctx))
    assert r["ok"]
    fm = r["for_model"]
    assert fm["episode_title"] == "第1集 天台对峙" and fm["stats"]["segments"] == 2
    assert [s["index"] for s in fm["segments"]] == [1, 2]
    assert fm["stats"]["with_chosen"] == 1 and fm["stats"]["locked"] == 1 and fm["stats"]["missing_prompt"] == 1
    # 不包含第 2 集的段落
    assert all(s["segment_id"] in (ids["g1"], ids["g2"]) for s in fm["segments"])
    seg = asyncio.run(dt.run_tool("get_segment", {"index": 1}, ctx))
    assert seg["ok"] and seg["for_model"]["segment_id"] == ids["g1"]
    sh = seg["for_model"]["shot"]
    assert sh["prompt"] == "OLD PROMPT for shot 1" and sh["takes"]["chosen_number"] == 1
    assert sh["slots"]["img"][0]["name"] == "林岚-角色卡"
    # 用第 2 集的 segment_id / index 越界访问第 2 集 → 拒绝
    bad = asyncio.run(dt.run_tool("get_segment", {"segment_id": ids["g3"]}, ctx))
    assert not bad["ok"]
    bad2 = asyncio.run(dt.run_tool("get_segment", {"index": 3}, ctx))
    assert not bad2["ok"]
    # 检索只命中当前集
    q = asyncio.run(dt.run_tool("search_episode", {"query": "雨"}, ctx))
    assert q["ok"] and q["for_model"]["hits"]
    assert all(("第2集" not in h.get("where", "")) for h in q["for_model"]["hits"])
    no = asyncio.run(dt.run_tool("search_episode", {"query": "顾少"}, ctx))
    assert no["ok"] and no["for_model"]["hits"] == []
    # 正文分段读取
    txt = asyncio.run(dt.run_tool("get_script_text", {"start": 0, "length": 200}, ctx))
    assert txt["ok"] and "天台" in txt["for_model"]["text"] and txt["for_model"]["total_chars"] > 10
    # 素材 / 方案
    a = asyncio.run(dt.run_tool("list_assets", {"keyword": "林岚"}, ctx))
    assert a["ok"] and a["for_model"]["assets"][0]["name"] == "林岚-角色卡"
    p = asyncio.run(dt.run_tool("get_plan", {}, ctx))
    assert p["ok"] and isinstance(p["for_model"]["plan"], dict)
    # 当前集正文以编辑器内容为准（未保存草稿也能读）
    ctx2 = _ctx(ids, script_content="这是编辑器里改过的新正文，含关键词 青霜剑。")
    t2 = asyncio.run(dt.run_tool("get_script_text", {}, ctx2))
    assert "青霜剑" in t2["for_model"]["text"]
    q2 = asyncio.run(dt.run_tool("search_episode", {"query": "青霜剑"}, ctx2))
    assert q2["ok"] and q2["for_model"]["hits"]


def test_write_tools_queue_actions_and_scope(client):
    from app import db, doctor_tools as dt
    ids = _seed("wr")
    ctx = _ctx(ids)
    # 锁稿拒绝
    r = asyncio.run(dt.run_tool("update_shot_prompt", {"index": 2, "prompt": "NEW"}, ctx))
    assert not r["ok"] and "锁定" in r["for_model"]["error"]
    # 写提示词 → action，不直接改库
    r = asyncio.run(dt.run_tool("update_shot_prompt", {"index": 1, "prompt": "NEW PROMPT"}, ctx))
    assert r["ok"] and r["action"] == {"type": "apply_prompt", "shot_id": ids["sh1"], "prompt": "NEW PROMPT"}
    row = db.one("SELECT prompt FROM shots WHERE id=?", (ids["sh1"],))
    assert row["prompt"] == "OLD PROMPT for shot 1"
    # 修改分镜字段
    r = asyncio.run(dt.run_tool("update_shot_fields", {"index": 1, "description": "改后的画面", "duration": "5秒"}, ctx))
    assert r["ok"] and r["action"]["type"] == "patch_shot" and r["action"]["shot_id"] == ids["sh1"]
    assert r["action"]["body"] == {"description": "改后的画面", "duration": "5s"}
    bad = asyncio.run(dt.run_tool("update_shot_fields", {"index": 1, "duration": "很久"}, ctx))
    assert not bad["ok"]
    # 跨集目标被拒绝
    bad = asyncio.run(dt.run_tool("update_shot_fields", {"segment_id": ids["g3"], "title": "x"}, ctx))
    assert not bad["ok"]
    bad = asyncio.run(dt.run_tool("update_segment", {"index": 3, "title": "x"}, ctx))
    assert not bad["ok"]
    # 修改段落正文/标题
    r = asyncio.run(dt.run_tool("update_segment", {"index": 1, "title": "新标题", "content": "新正文"}, ctx))
    assert r["ok"] and r["action"] == {"type": "update_segment", "segment_id": ids["g1"], "body": {"title": "新标题", "content": "新正文"}}
    # 写回剧本正文
    r = asyncio.run(dt.run_tool("apply_script_content", {"mode": "replace", "content": "全新的第1集正文"}, ctx))
    assert r["ok"] and r["action"]["type"] == "apply_script" and r["action"]["sid"] == ids["s1"] and r["action"]["mode"] == "replace"
    assert not asyncio.run(dt.run_tool("apply_script_content", {"mode": "replace", "content": "  "}, ctx))["ok"]
    # 草稿（无 script_id）不允许写
    dctx = _ctx(ids, script_id="", script_content="草稿")
    assert not asyncio.run(dt.run_tool("apply_script_content", {"mode": "append", "content": "x"}, dctx))["ok"]
    assert not asyncio.run(dt.run_tool("update_shot_prompt", {"index": 1, "prompt": "x"}, dctx))["ok"]
    # 参数校验 + action
    bad = asyncio.run(dt.run_tool("update_shot_params", {"index": 1, "ratio": "7:3"}, ctx))
    assert not bad["ok"]
    r = asyncio.run(dt.run_tool("update_shot_params", {"index": 1, "ratio": "9:16", "steps": 12, "seedMode": "固定", "seed": "123"}, ctx))
    assert r["ok"] and r["action"]["type"] == "apply_params" and r["action"]["params"] == {"ratio": "9:16", "steps": "12", "seedMode": "固定", "seed": "123"}
    p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh1"],))["params"])
    assert p.get("ratio") == "16:9"  # 未直接改库
    # 跳转 / 页签
    r = asyncio.run(dt.run_tool("open_segment", {"index": 2}, ctx))
    assert r["ok"] and r["action"] == {"type": "open_segment", "segment_id": ids["g2"], "index": 2}
    r = asyncio.run(dt.run_tool("goto_step", {"step": "deliver"}, ctx))
    assert r["ok"] and r["action"] == {"type": "goto_tab", "tab": "deliver"}
    assert not asyncio.run(dt.run_tool("goto_step", {"step": "nope"}, ctx))["ok"]
    assert not asyncio.run(dt.run_tool("unknown_tool", {}, ctx))["ok"]


def test_review_tool_scoped_and_validated(client):
    from app import db, doctor_tools as dt
    ids = _seed("rv")
    ctx = _ctx(ids)
    # 第 2 段没有采用成片 → 拒绝
    r = asyncio.run(dt.run_tool("set_review", {"index": 2, "decision": "accepted"}, ctx))
    assert not r["ok"] and "采用成片" in r["for_model"]["error"]
    # 第 1 段有采用成片 + 提示词 → 通过，直接写库并通知刷新
    r = asyncio.run(dt.run_tool("set_review", {"index": 1, "decision": "accepted"}, ctx))
    assert r["ok"] and r.get("refresh") is True
    p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh1"],))["params"])
    assert p["review"] == "accepted" and p["reviewedTakeId"] == ids["take1"]
    # 退回返修：无 reason 且无标注 → 拒绝；有 reason → 写入
    bad = asyncio.run(dt.run_tool("set_review", {"index": 1, "decision": "rework"}, ctx))
    assert not bad["ok"]
    r = asyncio.run(dt.run_tool("set_review", {"index": 1, "decision": "rework", "reason": "节奏太拖"}, ctx))
    assert r["ok"]
    p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh1"],))["params"])
    assert p["review"] == "rework" and p["reworkReason"] == "节奏太拖"
    # 撤回
    r = asyncio.run(dt.run_tool("set_review", {"index": 1, "decision": "pending"}, ctx))
    assert r["ok"]
    p = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh1"],))["params"])
    assert p["review"] == "pending" and p["reviewedTakeId"] == "" and p["reworkReason"] == ""
    # 切到第 2 集上下文：看到的是第 2 集镜头，改不到第 1 集
    ctx2 = _ctx(ids, script_id=ids["s2"])
    r = asyncio.run(dt.run_tool("set_review", {"index": 1, "decision": "accepted"}, ctx2))
    assert not r["ok"]  # 第 2 集镜头没有采用成片
    ov = asyncio.run(dt.run_tool("get_episode_overview", {}, ctx2))
    assert ov["for_model"]["episode_title"] == "第2集 反击" and ov["for_model"]["stats"]["segments"] == 1
    bad = asyncio.run(dt.run_tool("set_review", {"segment_id": ids["g1"], "decision": "pending"}, ctx2))
    assert not bad["ok"]
    p1 = json.loads(db.one("SELECT params FROM shots WHERE id=?", (ids["sh1"],))["params"])
    assert p1["review"] == "pending"


def test_web_search_toggle(client, monkeypatch):
    from app import doctor_tools as dt
    ids = _seed("ws")
    assert "web_search" not in [t["function"]["name"] for t in dt.tool_defs(False)]
    assert "web_search" in [t["function"]["name"] for t in dt.tool_defs(True)]

    async def fake_rss(query, count=5):
        return [{"title": "结果1 " + query, "url": "https://example.com/1", "snippet": "摘要1"}]

    monkeypatch.setattr(dt, "_bing_rss", fake_rss)
    off = asyncio.run(dt.run_tool("web_search", {"query": "短剧政策"}, _ctx(ids)))
    assert not off["ok"] and "未开启" in off["for_model"]["error"]
    on = asyncio.run(dt.run_tool("web_search", {"query": "短剧政策"}, _ctx(ids, web_search=True)))
    assert on["ok"] and on["for_model"]["results"][0]["title"].startswith("结果1")
    bad = asyncio.run(dt.run_tool("web_search", {"query": "a"}, _ctx(ids, web_search=True)))
    assert not bad["ok"]


def test_stream_with_tools_loop_and_fallback(client, monkeypatch):
    from app import llm, doctor_tools as dt
    ids = _seed("st")
    ctx = _ctx(ids)

    async def fake_events(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None):
        if any(m.get("role") == "tool" for m in messages):
            if state is not None:
                state["content"] = "本集共 2 段，第 1 段已出片。"
                state["tool_calls"] = []
            yield ("content", "本集共 2 段，第 1 段已出片。")
            return
        if tools:
            if state is not None:
                state["content"] = "先查一下。"
                state["tool_calls"] = [{"id": "call_x", "type": "function",
                                        "function": {"name": "get_episode_overview", "arguments": "{}"}}]
            yield ("content", "先查一下。")
            return
        if state is not None:
            state["content"] = "纯文本回答"
            state["tool_calls"] = []
        yield ("content", "纯文本回答")

    monkeypatch.setattr(dt.llm, "chat_stream_events", fake_events)
    evs = []

    async def run1():
        async for k, p in dt.stream_with_tools({"id": "p"}, "m", [{"role": "user", "content": "本集几段"}], ctx):
            evs.append((k, p))
    asyncio.run(run1())
    kinds = [k for k, _ in evs]
    assert "tool" in kinds and "delta" in kinds and "_final" in kinds
    tool = next(p for k, p in evs if k == "tool")
    assert tool["name"] == "get_episode_overview" and tool["ok"]
    fin = next(p for k, p in evs if k == "_final")
    assert fin["used_tools"] is True and "本集共 2 段" in fin["content"]

    # 不支持 tools → 自动降级纯对话
    async def fake_unsupported(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None):
        if tools:
            raise llm.ToolUnsupported("upstream 400")
        if state is not None:
            state["content"] = "降级回答"
        yield ("content", "降级回答")

    monkeypatch.setattr(dt.llm, "chat_stream_events", fake_unsupported)
    evs2 = []

    async def run2():
        async for k, p in dt.stream_with_tools({"id": "p"}, "m", [{"role": "user", "content": "你好"}], ctx):
            evs2.append((k, p))
    asyncio.run(run2())
    assert any(k == "info" for k, _ in evs2)
    fin2 = next(p for k, p in evs2 if k == "_final")
    assert fin2["used_tools"] is False and "降级回答" in fin2["content"]


def test_chat_endpoint_studio_tools(client, monkeypatch):
    from app import db, doctor_tools as dt
    from app.routers import chat as chat_mod
    ids = _seed("ct")
    fake_provider = {"id": "p_fake", "name": "Fake", "base_url": "http://fake", "api_key": "k", "models": ["fake-m"]}
    monkeypatch.setattr(chat_mod, "_agent_llm", lambda: (fake_provider, "fake-m"))

    async def fake_events(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None):
        if any(m.get("role") == "tool" for m in messages):
            if state is not None:
                state["content"] = "本集共 2 段，第一段已通过审核。"
                state["tool_calls"] = []
            yield ("content", "本集共 2 段，第一段已通过审核。")
            return
        if tools:
            if state is not None:
                state["content"] = "我查一下。"
                state["tool_calls"] = [{"id": "call_1", "type": "function",
                                        "function": {"name": "get_episode_overview", "arguments": "{}"}}]
            yield ("content", "我查一下。")
            return
        if state is not None:
            state["content"] = "普通回答"
            state["tool_calls"] = []
        yield ("content", "普通回答")

    monkeypatch.setattr(dt.llm, "chat_stream_events", fake_events)
    body = {"project_id": ids["pid"], "content": "本集几段？", "studio": 1, "studio_step": "director",
            "script_id": ids["s1"], "script_title": "第1集 天台对峙", "script_content": "场景1｜天台\n林岚：结束了。", "tools": 1}
    r = client.post("/api/chat", json=body)
    assert r.status_code == 200, r.text
    txt = r.text
    assert "event: start" in txt and "event: done" in txt
    assert "event: tool" in txt and '"name": "get_episode_overview"' in txt and '"ok": true' in txt
    assert "本集共 2 段" in txt
    convs = db.query("SELECT id, origin, script_id FROM conversations WHERE project_id=?", (ids["pid"],))
    assert convs and convs[0]["origin"] == "studio"
    msgs = db.query("SELECT role, content, meta FROM messages WHERE conversation_id=? ORDER BY created_at, rowid", (convs[0]["id"],))
    assert msgs[-1]["role"] == "assistant" and "本集共 2 段" in msgs[-1]["content"]
    assert "get_episode_overview" in (msgs[-1]["meta"] or "")
    # 不传 tools 的 studio 请求保持旧行为（不出现 tool 事件）
    r2 = client.post("/api/chat", json={**body, "content": "打个招呼", "tools": 0})
    assert r2.status_code == 200 and "event: tool" not in r2.text and "普通回答" in r2.text
