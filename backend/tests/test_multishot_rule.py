def test_parse_dur_sec():
    from app.routers.segments import _parse_dur_sec
    assert _parse_dur_sec("10s") == 10.0
    assert _parse_dur_sec("10 秒") == 10.0
    assert _parse_dur_sec(9) == 9.0
    assert _parse_dur_sec("") == 0.0
    assert _parse_dur_sec(None) == 0.0


def test_h3_multishot_rule_threshold():
    from app.routers.segments import _h3_multishot_rule
    assert _h3_multishot_rule(7.9) == ""
    r8 = _h3_multishot_rule(8)
    assert "2~3 个 [Shot]" in r8 and "[Shot 2] At 00:03.500" in r8 and "At MM:SS.mmm" in r8
    r10 = _h3_multishot_rule(10)
    assert "10 秒" in r10 and "2~3 个 [Shot]" in r10 and "2.5~4.5" in r10
    r12 = _h3_multishot_rule(12)
    assert "3~4 个 [Shot]" in r12
    assert "不能只写 [Shot 1] 一条" in r12


def test_shot_prompt_generate_injects_multishot_rule(client, monkeypatch):
    from app import db, llm
    t = db.now()
    pid, sid, shid = "p_ms_test", "s_ms_test", "sh_ms_test"
    db.execute("DELETE FROM shots WHERE id=?", (shid,))
    db.execute("DELETE FROM scripts WHERE id=?", (sid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,created_at,updated_at) VALUES(?,?,?,?,?)", (pid, "长镜测试", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "内容", t, t))
    db.execute(
        "INSERT INTO shots(id,project_id,script_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,created_at,params,slots) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (shid, pid, sid, 1, "天台孤影", "天台", "全景", "10s", "叶筱哲站在天台边攥着酒瓶。", "", "", "", "pending", t, "{}", "{}"),
    )
    captured = {"systems": [], "users": []}

    async def fake_once(provider, model, msgs, temperature=0.4, max_tokens=4096, thinking=None, **kw):
        captured["systems"].append(msgs[0]["content"])
        captured["users"].append(msgs[-1]["content"])
        return (
            "subject_definitions:\n<Subject 1> is the man.\n\n"
            "summary:\nA rooftop night.\n\n"
            "retention_analysis:\n<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - same.\n\n"
            "detailed_description:\n[Shot 1] Wide rooftop view.\n[Shot 2] At 00:03.500 closer view.\n[Shot 3] At 00:06.800 close-up.\n\n"
            "overall_soundscape:\nWind.\n\nnon_diegetic_music:\nN/A\n"
        )

    monkeypatch.setattr(llm, "chat_once", fake_once)
    monkeypatch.setattr(llm, "resolve_llm", lambda *a, **k: ({"id": "p", "api_key": "k", "base_url": "http://x"}, "m"))
    r = client.post(f"/api/shots/{shid}/prompt/generate", json={})
    assert r.status_code == 200, r.text[:300]
    sys_txt = "\n".join(captured.get("systems") or [])
    assert "【长镜头内部拆镜 · 强制】" in sys_txt
    assert "10 秒" in sys_txt and "2~3 个 [Shot]" in sys_txt
    assert "[Shot 2] At 00:03.500" in sys_txt
    user_txt = "\n".join(captured.get("users") or [])
    assert "10s" in user_txt or "10 秒" in user_txt
