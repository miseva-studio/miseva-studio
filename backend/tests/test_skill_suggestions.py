"""自动走查 → 写法 SKILL 联动建议：规则映射、已开启区分、格式底座动态附加、一键开启后刷新。"""
import json


def _seed():
    from app import db, plan_store
    pid = "p_sk1"
    t = db.now()
    for k in ("autocheck_last", "autocheck_history", "autocheck_auto_at", "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "联动建议测试项目", "", "", t, t))
    plan_store.save(pid, {"format": "ref2va", "aspect": "9:16"}, make_version=False)
    rep = {"at": t * 1000, "auto": False, "scope": "project", "projectIds": [pid],
           "summary": {"error": 2, "warn": 2, "info": 0, "total": 4},
           "projects": [{"id": pid, "name": "联动建议测试项目", "summary": {"error": 2, "warn": 2, "info": 0, "total": 4}, "issues": [
               {"rule": "prompt_missing", "ruleName": "段落缺提示词", "level": "error", "message": "缺提示词"},
               {"rule": "prompt_missing", "ruleName": "段落缺提示词", "level": "error", "message": "缺提示词"},
               {"rule": "segment_long", "ruleName": "段落过长", "level": "warn", "message": "段落过长"},
               {"rule": "script_short", "ruleName": "某集正文过短", "level": "warn", "message": "正文过短"},
               {"rule": "review_pending", "ruleName": "已出片待审核", "level": "info", "message": "不参与联动"},
           ]}]}
    db.set_setting("autocheck_last", rep)
    # 一条缺提示词的镜头：autofix.plan 会给出 fix_prompts，供与 SKILL 建议合并展示
    db.execute("DELETE FROM shots WHERE id=?", ("sh_sk1",))
    t2 = db.now()
    db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,prompt_locked,prompt_stale)"
               " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               ("sh_sk1", pid, "", "", 1, "待生成镜头", "天台", "中景", "5s", "desc", "", "", "", "idle", "{}", "{}", 0, ""))
    return pid


def _cleanup(pid="p_sk1"):
    from app import db
    for k in ("autocheck_last", "autocheck_history", "autocheck_auto_at", "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    db.execute("DELETE FROM shots WHERE id=?", ("sh_sk1",))
    db.execute("DELETE FROM shots WHERE id=?", ("sh_sk2",))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.execute("DELETE FROM projects WHERE id=?", ("p_sk2",))


def test_skill_suggestions_mapping_and_format_base(client):
    from app import autocheck, db
    pid = _seed()
    try:
        # 规则目录带 suggest_skills
        cat = {r["id"]: r for r in autocheck.catalog()}
        assert cat["script_short"]["suggest_skills"] == ["builtin:author:scene", "builtin:author:dialogue", "builtin:author:handoff"]
        assert cat["prompt_missing"]["suggest_skills"] == ["builtin:resident:cinematic", "builtin:visible-action"]
        assert cat["review_pending"]["suggest_skills"] == []

        j = client.get("/api/dispatch/skill-suggestions?project_id=%s" % pid).json()
        assert j["ok"] and j["generated"] is True and len(j["items"]) == 1
        it = j["items"][0]
        assert it["project_id"] == pid and it["format"] == "ref2va"
        rules = {r["rule"]: r for r in it["rules"]}
        assert rules["prompt_missing"]["count"] == 2 and rules["segment_long"]["count"] == 1 and "review_pending" not in rules
        # 可开启建议：格式底座（自动）+ 段内多镜拆解 + AI 编剧写剧本三条
        sids = [s["id"] for s in it["skills"]]
        assert set(sids) == {"builtin:base:ref2va", "builtin:scene:multishot-breakdown", "builtin:author:scene", "builtin:author:dialogue", "builtin:author:handoff"}
        assert j["total"] == len(sids) == 5
        # 默认已开启（on）的常驻项进入 already_on，不重复建议
        on_ids = {s["id"] for s in it["already_on"]}
        assert {"builtin:resident:cinematic", "builtin:visible-action", "builtin:speech-pace"} <= on_ids
        assert not (set(sids) & on_ids)
        base = next(s for s in it["skills"] if s["id"] == "builtin:base:ref2va")
        assert base["count"] == 2 and base["current"] == "auto" and "段落缺提示词" in base["from_rules"]
        assert base["kind"] == "base" and base["name"]
        # 排序：按命中次数降序（格式底座命中 2 次排最前）
        assert sids[0] == "builtin:base:ref2va"
        # 合并操作区：同一项目同时带一键修复计划（缺提示词镜头 → fix_prompts）
        fix = it["fix"]
        assert fix["total"] >= 1
        fp = next(a for a in fix["actions"] if a["id"] == "fix_prompts")
        assert fp["count"] == 1 and fp["needs"] == "llm" and fp["async"] is True and fp["title"]
        assert "待生成镜头" in fp["targets"][0]
        # 只有修复项、没有规则可联动 SKILL 的项目：仍出现在合并操作区（skills 为空）
        t3 = db.now()
        db.execute("DELETE FROM projects WHERE id=?", ("p_sk2",))
        db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", ("p_sk2", "仅修复项目", "", "", t3, t3))
        db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,prompt_locked,prompt_stale)"
                   " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   ("sh_sk2", "p_sk2", "", "", 1, "旧提示词镜头", "街道", "中景", "5s", "desc", "", "", "old prompt", "idle", "{}", "{}", 0, "剧本已修改，请核对并重新生成提示词"))
        db.set_setting("autocheck_last", {**db.get_setting("autocheck_last", {}), "projects": (db.get_setting("autocheck_last", {}).get("projects") or []) + [
            {"id": "p_sk2", "name": "仅修复项目", "issues": [{"rule": "prompt_stale", "ruleName": "提示词待更新", "level": "warn", "message": "待更新"}]}]})
        j2 = client.get("/api/dispatch/skill-suggestions?project_id=p_sk2").json()
        assert j2["generated"] and len(j2["items"]) == 1
        it2 = j2["items"][0]
        assert it2["skills"] == [] and it2["rules"] == []  # prompt_stale 不映射 SKILL
        assert any(a["id"] == "fix_prompts" and a["count"] == 1 for a in it2["fix"]["actions"])
        assert j2["total"] == 0
        # 不带 project_id → 返回报告里所有项目
        jall = client.get("/api/dispatch/skill-suggestions").json()
        assert jall["generated"] and jall["items"][0]["project_id"] == pid
        # 项目不在最近报告里
        jx = client.get("/api/dispatch/skill-suggestions?project_id=nope").json()
        assert jx["generated"] is False and jx["items"] == [] and "不包含" in jx["note"]
    finally:
        _cleanup(pid)


def test_skill_suggestions_apply_and_empty(client):
    from app import db
    pid = _seed()
    try:
        # 一键开启两条建议（走既有项目层覆盖接口）
        r = client.post("/api/write-skills/override", json={"project_id": pid, "scope": "project",
                                                            "modes": {"builtin:base:ref2va": "on", "builtin:author:scene": "on"}})
        assert r.status_code == 200
        j = client.get("/api/dispatch/skill-suggestions?project_id=%s" % pid).json()
        it = j["items"][0]
        sids = {s["id"] for s in it["skills"]}
        ons = {s["id"] for s in it["already_on"]}
        assert "builtin:base:ref2va" not in sids and "builtin:author:scene" not in sids
        assert "builtin:base:ref2va" in ons and "builtin:author:scene" in ons
        assert j["total"] == 3
        # 把剩下的也开了 → 没有可开启项（skills 为空，already_on 仍列出因规则命中）
        rest = {s["id"]: "on" for s in it["skills"]}
        client.post("/api/write-skills/override", json={"project_id": pid, "scope": "project", "modes": rest})
        j2 = client.get("/api/dispatch/skill-suggestions?project_id=%s" % pid).json()
        it2 = j2["items"][0]
        assert j2["total"] == 0 and it2["skills"] == [] and len(it2["already_on"]) >= 8
        # 项目格式不同 → 附加对应底座（base:ref2va 已开，base:fl2va 尚未开启，作为新建议出现）
        db.set_setting("plan_" + pid, {"format": "fl2va", "aspect": "9:16"})
        j4 = client.get("/api/dispatch/skill-suggestions?project_id=%s" % pid).json()
        assert j4["items"][0]["format"] == "fl2va"
        assert any(s["id"] == "builtin:base:fl2va" for s in j4["items"][0]["skills"])
        # 没有走查报告
        db.execute("DELETE FROM settings WHERE key='autocheck_last'")
        j5 = client.get("/api/dispatch/skill-suggestions").json()
        assert j5["generated"] is False and "还没有" in j5["note"]
    finally:
        _cleanup(pid)
