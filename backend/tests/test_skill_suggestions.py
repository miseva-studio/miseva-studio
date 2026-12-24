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
    return pid


def _cleanup(pid="p_sk1"):
    from app import db
    for k in ("autocheck_last", "autocheck_history", "autocheck_auto_at", "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))


def test_skill_suggestions_mapping_and_format_base(client):
    from app import autocheck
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
