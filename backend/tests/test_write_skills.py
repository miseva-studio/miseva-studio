"""写法 SKILL + 创作方案结构化（项目/本集覆盖/版本）回归测试。"""
import json


def _seed(pid="p_ws", sid="sc_ws", shot_id="sh_ws"):
    from app import db
    t = db.now()
    db.execute("DELETE FROM shots WHERE id=?", (shot_id,))
    db.execute("DELETE FROM scripts WHERE id=?", (sid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "写法测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "林岚在雨夜天台对峙黑衣人，双方交手。", t, t))
    cols = "id, project_id, script_id, segment_id, idx, title, scene, shot_size, duration, description, dialogue, camera, prompt, status, params, slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot_id, pid, sid, "", 1, "天台对峙", "雨夜天台", "中景", "9s", "林岚与黑衣人在天台交手，雨水飞溅。", "", "跟拍", "", "idle", "{}", "{}"))
    return pid, sid, shot_id


def test_catalog_builtin_and_user_crud(client):
    r = client.get("/api/write-skills").json()
    assert r["spec_version"]
    assert len([s for s in r["skills"] if s["builtin"]]) >= 19
    kinds = {s["kind"] for s in r["skills"]}
    assert {"resident", "auto", "scene"} <= kinds
    # 新建用户写法
    r2 = client.post("/api/write-skills", json={"name": "我的测试写法", "kind": "auto", "body": "每镜都要有雨水反光。", "triggers": {"anyKeywords": ["雨夜"]}}).json()
    assert r2["ok"] and r2["skill"]["id"].startswith("u:")
    uid = r2["skill"]["id"]
    # 导入 markdown
    md = "---\nname: 导入写法\ndescription: 测试导入\nkind: auto\ntrigger: {\"anyKeywords\": [\"天台\"]}\n---\n\n天台要拍出风声。"
    r3 = client.post("/api/write-skills/import", json={"markdown": md}).json()
    assert r3["ok"] and r3["skill"]["name"] == "导入写法"
    # 导出
    r4 = client.get("/api/write-skills/%s/export" % uid).json()
    assert "我的测试写法" in r4["markdown"]
    # 内置不可删
    assert client.delete("/api/write-skills/builtin:continuity").status_code == 400
    # 用户可删
    assert client.delete("/api/write-skills/%s" % uid).json()["ok"]
    assert client.delete("/api/write-skills/%s" % r3["skill"]["id"]).json()["ok"]


def test_resolve_triggers_and_layers(client):
    from app import write_skills as ws, plan_store
    pid, sid, shot_id = _seed()
    plan_store.save(pid, {"format": "fl2va", "aspect": "9:16", "aesthetic": "冷冽悬疑"})
    # 常驻默认全开；fl2va 触发首尾帧；打斗关键词触发 combat
    res = ws.resolve(pid=pid, script_id=sid, shot_id=shot_id, text="天台交手 打斗 对峙", shot={"id": shot_id, "project_id": pid, "script_id": sid, "description": "交手"})
    ids = {x["id"] for x in res["sent"]}
    assert "builtin:continuity" in ids and "builtin:auto:flf" in ids and "builtin:auto:combat" in ids
    assert "【写法 SKILL" in res["text"] and "打戏交锋动作导演" in res["text"]
    # 本段覆盖关闭连续性
    ws.save_override(pid=pid, scope="segment", script_id=sid, shot_id=shot_id, modes={"builtin:continuity": "off"})
    res2 = ws.resolve(pid=pid, script_id=sid, shot_id=shot_id, text="交手", shot={"id": shot_id, "project_id": pid, "script_id": sid})
    assert "builtin:continuity" not in {x["id"] for x in res2["sent"]}
    assert any(x["id"] == "builtin:continuity" and x["reason"] == "已关闭" for x in res2["skipped"])
    # 本段 inherit 回落项目默认
    ws.save_override(pid=pid, scope="segment", script_id=sid, shot_id=shot_id, modes={"builtin:continuity": "inherit"})
    res3 = ws.resolve(pid=pid, script_id=sid, shot_id=shot_id, text="交手", shot={"id": shot_id, "project_id": pid, "script_id": sid})
    assert "builtin:continuity" in {x["id"] for x in res3["sent"]}
    # 项目覆盖关闭 + 本集改为 on
    ws.save_override(pid=pid, scope="project", modes={"builtin:scene:empty-shot": "off"})
    ws.save_override(pid=pid, scope="episode", script_id=sid, modes={"builtin:scene:empty-shot": "on"})
    eff = ws.effective_settings(pid, sid, "")
    assert eff["modes"]["builtin:scene:empty-shot"] == "on"
    assert eff["layers"]["project"]["builtin:scene:empty-shot"] == "off"


def test_compose_prompt_context_injects_skills(client):
    from app import write_skills as ws, plan_store
    from app.preset_engine import compose_prompt_context
    pid, sid, shot_id = _seed(pid="p_ws2", sid="sc_ws2", shot_id="sh_ws2")
    plan_store.save(pid, {"format": "ref2va", "workType": "domestic", "styleNote": "雨夜霓虹"})
    shot = {"id": shot_id, "project_id": pid, "script_id": sid, "title": "天台对峙", "description": "林岚与黑衣人交手，雨夜对峙", "dialogue": "", "duration": "9s"}
    ctx = compose_prompt_context("prompt", rules={}, shot=shot, script={"title": "第1集", "content": "雨夜天台对峙"}, model="h3", extra={"text": ""})
    assert "【写法 SKILL" in ctx["text"]
    sk = ctx["trace"].get("skills") or {}
    ids = {x["id"] for x in sk.get("sent") or []}
    assert "builtin:continuity" in ids and "builtin:auto:combat" in ids
    assert sk.get("chars", 0) > 0
    # 预览接口：文本 + 生效设置 + sent/skipped
    pv = client.post("/api/write-skills/preview", json={"project_id": pid, "script_id": sid, "shot_id": shot_id}).json()
    assert pv["sent"] and pv["text"].startswith("【写法 SKILL")
    assert pv["effective"]["modes"]["builtin:continuity"] == "on"


def test_plan_episode_override_and_versions(client):
    from app import plan_store
    pid = "p_plan_ws"
    _seed(pid=pid, sid="sc_ws3", shot_id="sh_ws3")
    r = client.post("/api/projects/%s/plan" % pid, json={"aspect": "9:16", "format": "ref2va", "styleNote": "冷调", "visualBrief": "统一雨夜质感", "output": {"resolution": "720p", "steps": "8"}}).json()
    assert r["ok"] and r["version"] == 1
    # 改结构化字段 → 版本 +1
    r2 = client.post("/api/projects/%s/plan" % pid, json={"visualBrief": "统一雨夜质感·加强", "aspect": "9:16", "format": "ref2va", "styleNote": "冷调"}).json()
    assert r2["version"] == 2
    # 非结构化字段不产生版本
    r3 = client.post("/api/projects/%s/plan" % pid, json={"mode": "full", "text": "原文"}).json()
    assert r3["version"] == 2
    # 本集覆盖
    ep = client.post("/api/projects/%s/plan/episode" % pid, json={"script_id": "sc_ws3", "values": {"aspect": "16:9", "episodeGuide": "本集节奏更快"}}).json()
    assert ep["ok"] and ep["plan"]["aspect"] == "16:9" and ep["base"]["aspect"] == "9:16"
    eff = client.get("/api/projects/%s/plan/effective?script_id=sc_ws3" % pid).json()
    assert eff["plan"]["episodeGuide"] == "本集节奏更快" and eff["base"]["aspect"] == "9:16"
    # 清除本集覆盖
    cl = client.delete("/api/projects/%s/plan/episode/sc_ws3" % pid).json()
    assert cl["ok"] and cl["plan"]["aspect"] == "9:16"
    # 版本列表 & 恢复第 1 版（恢复后 visualBrief 回到旧值、版本号 +1）
    vs = client.get("/api/projects/%s/plan/versions" % pid).json()
    assert vs["current"] == 2 and len(vs["versions"]) == 2
    rs = client.post("/api/projects/%s/plan/restore" % pid, json={"version": 1}).json()
    assert rs["ok"] and rs["version"] == 3
    raw = plan_store.load(pid)
    assert raw.get("visualBrief") == "统一雨夜质感"
    # 新旧字段清洗：未知键被丢弃
    client.post("/api/projects/%s/plan" % pid, json={"evil": "x", "__scope": "project"})
    assert "evil" not in plan_store.load(pid)
