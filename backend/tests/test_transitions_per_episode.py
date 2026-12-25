"""镜头衔接按集独立确认：确认隔离、段落变化只失效本集、auto 单集清理、旧版全项目确认兼容迁移。"""


def _cleanup():
    from app import db
    for sid in ("s_tc_a", "s_tc_b"):
        db.execute("DELETE FROM script_segments WHERE script_id=?", (sid,))
        db.execute("DELETE FROM scripts WHERE id=?", (sid,))
    db.execute("DELETE FROM projects WHERE id=?", ("p_tc1",))
    db.execute("DELETE FROM settings WHERE key=?", ("transitions_p_tc1",))


def _seed():
    from app import db
    _cleanup()
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", ("p_tc1", "衔接按集测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", ("s_tc_a", "p_tc1", "第1集", "内容A", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", ("s_tc_b", "p_tc1", "第2集", "内容B", t, t))
    rows = [
        ("g_tc_a1", "s_tc_a", 1), ("g_tc_a2", "s_tc_a", 2),
        ("g_tc_b1", "s_tc_b", 1), ("g_tc_b2", "s_tc_b", 2),
    ]
    for gid, sid, idx in rows:
        db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   (gid, "p_tc1", sid, idx, "段%d" % idx, "段内容", 5, "待制作", t))


def test_transitions_per_episode_confirm_and_isolation(client):
    from app import db
    _seed()
    try:
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed"] is False
        assert r["confirmed_scripts"] == {"s_tc_a": False, "s_tc_b": False}

        # 只确认第 1 集
        r = client.post("/api/projects/p_tc1/transitions", json={
            "links": {"g_tc_a2": "硬切", "g_tc_b2": "空镜"}, "confirmed": True, "script_id": "s_tc_a",
        }).json()
        assert r["confirmed_scripts"]["s_tc_a"] is True
        assert r["confirmed_scripts"]["s_tc_b"] is False
        assert r["confirmed"] is False

        # 第 2 集新增段落 / 修改内容，不影响第 1 集确认
        gid_new = client.post("/api/scripts/s_tc_b/segments", json={"title": "新增段", "content": "新段落"}).json().get("id")
        assert gid_new
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed_scripts"]["s_tc_a"] is True
        assert r["confirmed_scripts"]["s_tc_b"] is False

        # 确认第 2 集 → 全项目兼容字段为 true
        r = client.post("/api/projects/p_tc1/transitions", json={"confirmed": True, "script_id": "s_tc_b"}).json()
        assert r["confirmed_scripts"] == {"s_tc_a": True, "s_tc_b": True}
        assert r["confirmed"] is True

        # 修改第 1 集段落正文 → 仅第 1 集确认失效
        client.patch("/api/segments/g_tc_a1", json={"content": "改过的内容"}).raise_for_status()
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed_scripts"]["s_tc_a"] is False
        assert r["confirmed_scripts"]["s_tc_b"] is True
        assert r["confirmed"] is False

        # 第 2 集段落删除重建（结构变化）→ 仅第 2 集失效；第 1 集重新确认后保持
        client.post("/api/projects/p_tc1/transitions", json={"confirmed": True, "script_id": "s_tc_a"}).raise_for_status()
        db.execute("DELETE FROM script_segments WHERE script_id=?", ("s_tc_b",))
        db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   ("g_tc_b3", "p_tc1", "s_tc_b", 1, "新段", "新内容", 5, "待制作", db.now()))
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed_scripts"]["s_tc_a"] is True
        assert r["confirmed_scripts"]["s_tc_b"] is False

        # auto 仅单集：只清除该集确认，不影响其它集
        r = client.post("/api/projects/p_tc1/transitions/auto", json={"mode": "rule", "script_id": "s_tc_a"}).json()
        assert r["confirmed_scripts"]["s_tc_a"] is False
        assert r["confirmed"] is False

        # 不带 script_id（旧接口 / 项目系统全项目操作）：确认 / 取消全部集
        r = client.post("/api/projects/p_tc1/transitions", json={"confirmed": True}).json()
        assert r["confirmed"] is True and all(r["confirmed_scripts"].values())
        r = client.post("/api/projects/p_tc1/transitions", json={"confirmed": False}).json()
        assert r["confirmed"] is False and not any(r["confirmed_scripts"].values())
    finally:
        _cleanup()


def test_transitions_legacy_global_confirmed_migrates_per_episode(client):
    from app import db
    _seed()
    try:
        # 旧数据：只有全项目 confirmed=True，没有 per_script
        db.set_setting("transitions_p_tc1", {"links": {"g_tc_a2": "硬切"}, "confirmed": True})
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed"] is True
        assert r["confirmed_scripts"] == {"s_tc_a": True, "s_tc_b": True}

        # 迁移后新增集不会继承旧确认；改动第 1 集只失效第 1 集
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   ("s_tc_c", "p_tc1", "第3集", "内容C", db.now(), db.now()))
        db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   ("g_tc_c1", "p_tc1", "s_tc_c", 1, "段1", "内容", 5, "待制作", db.now()))
        db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,content,duration,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   ("g_tc_c2", "p_tc1", "s_tc_c", 2, "段2", "内容", 5, "待制作", db.now()))
        client.patch("/api/segments/g_tc_a1", json={"content": "改过"}).raise_for_status()
        r = client.get("/api/projects/p_tc1/transitions").json()
        assert r["confirmed_scripts"]["s_tc_a"] is False
        assert r["confirmed_scripts"]["s_tc_b"] is True
        assert r["confirmed_scripts"]["s_tc_c"] is False
    finally:
        db.execute("DELETE FROM script_segments WHERE script_id=?", ("s_tc_c",))
        db.execute("DELETE FROM scripts WHERE id=?", ("s_tc_c",))
        _cleanup()
