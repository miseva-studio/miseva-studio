"""写法配方库管理回归：自建 / 覆盖内置 / 停用 / 恢复 / 版本冲突 / 导入导出 + 画风兼容跳过表与路由联动。"""
import pytest

KEYS = ("recipes_user", "recipes_compat")


def _cleanup():
    from app import db, recipe_engine
    for k in KEYS:
        try:
            db.execute("DELETE FROM settings WHERE key=?", (k,))
        except Exception:
            pass
    recipe_engine.invalidate()


def _cam_by_cue(client, cue):
    for x in client.get("/api/recipes").json()["camera"]:
        if cue in (x.get("cues") or []):
            return x
    raise AssertionError("找不到含触发词 %s 的运镜配方" % cue)


def test_manage_user_recipe_lifecycle(client):
    from app import db, recipe_engine
    _cleanup()
    try:
        m = client.get("/api/recipes/manage").json()
        assert m["ok"] and m["revision"] == 0
        assert set(m["counts"].keys()) == {"camera", "acting", "relation", "lighting", "composition"}
        cat0 = client.get("/api/recipes").json()
        assert m["counts"]["camera"]["active"] == len(cat0["camera"])
        assert m["counts"]["camera"]["total"] == len(cat0["camera"])
        assert not any(r["source"] != "builtin" for r in m["byKind"]["camera"])

        raw = {
            "id": "usr-pan-tea", "name": "茶壶慢摇", "family": "摇", "scale": "中景",
            "zh": "镜头从茶壶慢慢摇向窗边的人。", "en": "A slow pan from the steaming teapot to the old man by the window.",
            "cues": ["茶壶", "慢摇"], "avoid": ["特写"], "lens": "50mm", "risk": "不要抢人物动作。",
        }
        r = client.post("/api/recipes/manage/save", json={"kind": "camera", "recipe": raw, "create_only": True})
        assert r.status_code == 200, r.text
        j = r.json()
        assert j["ok"] and j["id"] == "usr-pan-tea" and j["revision"] == 1 and not j["builtinOverridden"]
        cat = client.get("/api/recipes").json()
        assert cat["revision"] == 1
        hit = next(x for x in cat["camera"] if x["id"] == "usr-pan-tea")
        assert hit["name"] == "茶壶慢摇" and hit["group"] == "摇" and "茶壶" in hit["cues"]
        m2 = client.get("/api/recipes/manage").json()
        row = next(x for x in m2["byKind"]["camera"] if x["id"] == "usr-pan-tea")
        assert row["builtin"] is False and row["source"] == "user" and row["disabled"] is False
        assert m2["counts"]["camera"]["user"] == 1

        # create_only 重复编号 → 409；非法内容 → 400；过期 revision → 409
        dup = client.post("/api/recipes/manage/save", json={"kind": "camera", "recipe": raw, "create_only": True})
        assert dup.status_code == 409 and "已存在" in dup.json()["detail"]
        bad = client.post("/api/recipes/manage/save", json={"kind": "camera", "recipe": {"id": "X", "name": "", "cues": []}})
        assert bad.status_code == 400 and "校验未通过" in bad.json()["detail"]
        stale = client.post("/api/recipes/manage/save", json={
            "kind": "lighting", "recipe": {"id": "usr-lit-x", "name": "测试光", "zh": "顶光", "en": "Top light.", "cues": ["顶光"]},
            "expected_revision": 0,
        })
        assert stale.status_code == 409 and "刷新" in stale.json()["detail"]
        assert client.get("/api/recipes/manage").json()["revision"] == 1

        # 自建配方参与自动挑选
        rt = recipe_engine.route(text="桌上的茶壶冒着热气，老人坐在窗边发呆。")
        assert rt["camera"] and rt["camera"][0]["id"] == "usr-pan-tea"

        # 停用 → 不参与挑选 / 不在目录里；再启用
        off = client.post("/api/recipes/manage/enabled", json={"kind": "camera", "id": "usr-pan-tea", "enabled": False, "expected_revision": 1}).json()
        assert off["ok"] and off["enabled"] is False and off["revision"] == 2
        assert not any(x["id"] == "usr-pan-tea" for x in client.get("/api/recipes").json()["camera"])
        rt2 = recipe_engine.route(text="桌上的茶壶冒着热气，老人坐在窗边发呆。")
        assert not (rt2["camera"] and rt2["camera"][0]["id"] == "usr-pan-tea")
        on = client.post("/api/recipes/manage/enabled", json={"kind": "camera", "id": "usr-pan-tea", "enabled": True}).json()
        assert on["ok"] and on["revision"] == 3
        assert any(x["id"] == "usr-pan-tea" for x in client.get("/api/recipes").json()["camera"])

        # 编辑保存（覆盖名字）→ 仍是同一条
        raw2 = dict(raw, name="茶壶摇镜·改")
        e = client.post("/api/recipes/manage/save", json={"kind": "camera", "recipe": raw2}).json()
        assert e["ok"] and e["revision"] == 4
        assert next(x for x in client.get("/api/recipes").json()["camera"] if x["id"] == "usr-pan-tea")["name"] == "茶壶摇镜·改"

        # 删除自建 → 消失；再删 → 404
        d = client.post("/api/recipes/manage/delete", json={"kind": "camera", "id": "usr-pan-tea"}).json()
        assert d["ok"] and d["builtin"] is False and d["revision"] == 5
        assert not any(x["id"] == "usr-pan-tea" for x in client.get("/api/recipes").json()["camera"])
        assert client.post("/api/recipes/manage/delete", json={"kind": "camera", "id": "usr-pan-tea"}).status_code == 404
        assert client.post("/api/recipes/manage/save", json={"kind": "nope", "recipe": raw}).status_code == 400
        assert client.post("/api/recipes/manage/enabled", json={"kind": "camera", "id": "usr-pan-tea", "enabled": True}).status_code == 404
    finally:
        _cleanup()


def test_builtin_override_disable_restore_and_export_import(client):
    from app import db
    _cleanup()
    try:
        cam = _cam_by_cue(client, "空旷")
        cid = cam["id"]
        orig_name = cam["name"]
        # 覆盖内置字段
        ov = client.post("/api/recipes/manage/save", json={
            "kind": "camera", "recipe": {"id": cid, "name": "空旷广场·改", "cues": ["空旷", "广场"],
                                         "en": "A wide locked shot of the empty square, rewritten for test."},
        }).json()
        assert ov["ok"] and ov["builtinOverridden"] is True
        cat = client.get("/api/recipes").json()
        assert next(x for x in cat["camera"] if x["id"] == cid)["name"] == "空旷广场·改"
        m = client.get("/api/recipes/manage").json()
        row = next(x for x in m["byKind"]["camera"] if x["id"] == cid)
        assert row["builtin"] and row["overridden"] and row["source"] == "override"
        assert m["counts"]["camera"]["overridden"] == 1

        # 停用内置
        client.post("/api/recipes/manage/enabled", json={"kind": "camera", "id": cid, "enabled": False})
        assert not any(x["id"] == cid for x in client.get("/api/recipes").json()["camera"])
        m2 = client.get("/api/recipes/manage").json()
        assert m2["counts"]["camera"]["disabled"] == 1
        row2 = next(x for x in m2["byKind"]["camera"] if x["id"] == cid)
        assert row2["disabled"] and row2["overridden"]

        # 导出：只含非纯内置（被覆盖 / 停用的内置 + 自建 / 导入）
        exp = client.get("/api/recipes/manage/export?kind=camera").json()
        assert exp["ok"] and exp["schema"] == "miseva-recipes/v1"
        items = {x["id"]: x for x in exp["items"]}
        assert cid in items and items[cid]["_meta"]["disabled"] is True and items[cid]["name"] == "空旷广场·改"

        # 恢复出厂：覆盖与停用一起清掉
        rs = client.post("/api/recipes/manage/restore", json={"kind": "camera", "id": cid}).json()
        assert rs["ok"]
        m3 = client.get("/api/recipes/manage").json()
        row3 = next(x for x in m3["byKind"]["camera"] if x["id"] == cid)
        assert not row3["overridden"] and not row3["disabled"] and row3["name"] == orig_name
        exp2 = client.get("/api/recipes/manage/export?kind=camera").json()
        assert cid not in {x["id"] for x in exp2["items"]}
        assert client.post("/api/recipes/manage/restore", json={"kind": "camera", "id": "usr-nope"}).status_code == 400

        # 删除内置 = 停用（不真删）
        dl = client.post("/api/recipes/manage/delete", json={"kind": "camera", "id": cid}).json()
        assert dl["ok"] and dl["builtin"] is True
        assert next(x for x in client.get("/api/recipes/manage").json()["byKind"]["camera"] if x["id"] == cid)["disabled"] is True
        client.post("/api/recipes/manage/restore", json={"kind": "camera", "id": cid})

        # 导入：dry_run → 校验 + 不改库
        payload = {"schema": "miseva-recipes/v1", "items": [
            {"kind": "camera", "id": "usr-imp-pan", "name": "导入运镜", "cues": ["茶壶"], "en": "A slow pan over the teapot."},
            {"kind": "lighting", "id": "lit-rembrandt", "name": "导入覆盖伦勃朗", "zh": "覆盖的伦勃朗", "en": "Overridden Rembrandt lighting.", "cues": ["油灯"]},
            {"kind": "unknown", "id": "xx", "name": "坏条目"},
            {"kind": "composition", "id": "bad id!", "name": "非法编号", "zh": "x", "en": "y", "cues": ["三分"]},
        ]}
        dry = client.post("/api/recipes/manage/import", json={"payload": payload, "conflictPolicy": "rename", "dry_run": True}).json()
        assert dry["ok"] and dry["valid"] == 2 and len(dry["errors"]) == 2
        assert not any(x["id"] == "usr-imp-pan" for x in client.get("/api/recipes").json()["camera"])

        # 导入：rename 冲突时另存副本（内置 id 冲突也另存副本）
        imp = client.post("/api/recipes/manage/import", json={"payload": payload, "conflictPolicy": "rename"}).json()
        assert imp["ok"] is False and len(imp["imported"]) == 2 and len(imp["errors"]) == 2
        ids = [x["id"] for x in imp["imported"]]
        assert ids == ["usr-imp-pan", "lit-rembrandt-1"]
        assert imp["imported"][1]["reason"] == "另存副本"
        cat2 = client.get("/api/recipes").json()
        assert any(x["id"] == "usr-imp-pan" for x in cat2["camera"])
        assert any(x["id"] == "lit-rembrandt-1" for x in cat2["lighting"])
        assert next(x for x in cat2["lighting"] if x["id"] == "lit-rembrandt")["zh"] != "覆盖的伦勃朗"
        # 再导入一次（冲突策略 rename → 副本；skip → 跳过; overwrite → 覆盖内置）
        imp2 = client.post("/api/recipes/manage/import", json={"payload": {"items": payload["items"][:1]}, "conflictPolicy": "rename"}).json()
        assert imp2["imported"][0]["id"] == "usr-imp-pan-1" and imp2["imported"][0]["reason"] == "另存副本"
        imp3 = client.post("/api/recipes/manage/import", json={"payload": {"items": payload["items"][:1]}, "conflictPolicy": "skip"})
        assert imp3.status_code == 400 and "已跳过" in imp3.json()["detail"]
        imp4 = client.post("/api/recipes/manage/import", json={"payload": {"items": [payload["items"][1]]}, "conflictPolicy": "overwrite"}).json()
        assert imp4["ok"] is True and imp4["imported"][0]["id"] == "lit-rembrandt" and imp4["imported"][0]["reason"] == "覆盖已有条目"
        cat_ov = client.get("/api/recipes").json()
        assert next(x for x in cat_ov["lighting"] if x["id"] == "lit-rembrandt")["zh"] == "覆盖的伦勃朗"
        m_ov = client.get("/api/recipes/manage").json()
        assert next(x for x in m_ov["byKind"]["lighting"] if x["id"] == "lit-rembrandt")["overridden"] is True
        # 字符串 payload / 空清单 / 错误策略
        as_str = client.post("/api/recipes/manage/import", json={"payload": '{"items":[{"kind":"acting","id":"usr-emo-calm","name":"平静","cues":["平静"],"restrained":"Still.","medium":"Calm.","expressive":"Loud."}]}', "conflictPolicy": "rename"}).json()
        assert as_str["ok"] is True and as_str["imported"][0]["id"] == "usr-emo-calm"
        assert client.post("/api/recipes/manage/import", json={"payload": {"items": []}}).status_code == 400
        assert client.post("/api/recipes/manage/import", json={"payload": {"items": []}, "conflictPolicy": "weird"}).status_code == 400
        # 导入的表演配方进入目录且三档齐全
        cat3 = client.get("/api/recipes").json()
        emo = next(x for x in cat3["acting"] if x["id"] == "usr-emo-calm")
        assert len(emo["levels"]) == 3 and emo["levels"][0]["text"] == "Still."

        # raw 回填
        raw_cam = client.get("/api/recipes/manage/raw?kind=camera&id=" + cid).json()
        assert raw_cam["recipe"]["id"] == cid and raw_cam["recipe"]["name"] == orig_name
        raw_usr = client.get("/api/recipes/manage/raw?kind=camera&id=usr-imp-pan").json()
        assert raw_usr["recipe"]["name"] == "导入运镜"
        assert client.get("/api/recipes/manage/raw?kind=camera&id=nope-nope").status_code == 404
    finally:
        _cleanup()


def test_aesthetic_compat_and_routing(client):
    from app import db, recipe_engine, recipe_store
    _cleanup()
    try:
        comp = client.get("/api/recipes/compat").json()
        assert comp["ok"] and comp["rules"]
        tag_ids = {t["id"] for t in comp["tags"]}
        assert "photo-optics" in tag_ids
        tag = next(t for t in comp["tags"] if t["id"] == "photo-optics")
        assert "cam-rack-focus" in tag["recipeIds"] and "lit-rembrandt" in tag["recipeIds"]
        assert any(r["id"] == "illustrated" and r["enabled"] for r in comp["rules"])

        # 画风词匹配：中文 / 英文 / 未列入 → 不跳过
        sk = recipe_store.aesthetic_skip("日漫", "水彩手绘、柔光")
        assert "cam-rack-focus" in sk["ids"] and "lit-rembrandt" in sk["ids"] and "cmp-reflection-compo" in sk["ids"]
        assert sk["labels"] and any("摄影光学" in x for x in sk["labels"])
        assert any(r["id"] == "illustrated" for r in sk["rules"])
        assert "cam-rack-focus" in recipe_store.aesthetic_skip("anime style", "")["ids"]
        assert recipe_store.aesthetic_skip("", "")["ids"] == []
        assert recipe_store.aesthetic_skip("冷冽悬疑", "冷色调、低饱和、雨夜霓虹")["ids"] == []
        assert recipe_store.aesthetic_skip("free", "写实电影感、浅景深")["ids"] == []

        # 路由：跳过的配方不进入候选池
        text = "她站在镜子前，背景虚化，水面上倒映着灯光。"
        r_free = recipe_engine.route(text=text)
        assert r_free["camera"] and r_free["camera"][0]["id"] in sk["ids"]
        r_skip = recipe_engine.route(text=text, skip_ids=sk["ids"], skip_labels=sk["labels"])
        assert not any(c["id"] in sk["ids"] for c in r_skip["camera"])
        assert all(not t["id"] in sk["ids"] for t in r_skip["trace"] if t["kind"] != "acting")
        assert any("画风不推荐" in s for s in r_skip["skipped"])
        # 人工指定命中冲突 → 不采用并说明
        r_fix = recipe_engine.route(text="他坐在窗边，沉默地看着雨。", dims={"lighting": {"mode": "fixed", "id": "lit-rembrandt"}},
                                    skip_ids=sk["ids"], skip_labels=sk["labels"])
        assert r_fix["lighting"] is None and any("与当前画风冲突" in s for s in r_fix["skipped"])

        # route_for_plan：按 plan.aesthetic + styleNote 自动跳过
        plan = {"aesthetic": "日漫", "styleNote": "水彩手绘、柔光"}
        res = recipe_engine.route_for_plan("", "", shot={"description": "深夜书房，台灯亮着，他低头写信。", "params": "{}"}, plan=plan)
        assert res["compat"]["ids"] and "cam-rack-focus" in res["compat"]["ids"]
        assert any("画风不推荐" in s for s in res["route"]["skipped"])
        # 写实画风不跳过：光线配方照常命中
        res2 = recipe_engine.route_for_plan("", "", shot={"description": "深夜书房，台灯亮着，他低头写信。", "params": "{}"},
                                            plan={"aesthetic": "冷冽悬疑", "styleNote": "冷色调、低饱和"})
        assert res2["compat"]["ids"] == [] and res2["route"]["lighting"] is not None

        # 停用全部兼容规则 → 不再跳过
        rules = [{"id": x["id"], "label": x["label"], "keywords": x["keywords"], "skipTags": x["skipTags"], "enabled": False} for x in comp["rules"]]
        saved = client.post("/api/recipes/compat", json={"rules": rules}).json()
        assert saved["ok"] and all(not x["enabled"] for x in saved["rules"])
        assert recipe_store.aesthetic_skip("日漫", "水彩")["ids"] == []

        # 改关键词（只提交一条规则；其它规则未提交则回到默认）→ 新词生效
        edited = client.post("/api/recipes/compat", json={"rules": [
            {"id": "illustrated", "label": comp["rules"][0]["label"], "keywords": ["水墨", "蒸汽波"], "skipTags": ["photo-optics"], "enabled": True},
        ]}).json()
        r0 = next(x for x in edited["rules"] if x["id"] == "illustrated")
        assert r0["enabled"] and "蒸汽波" in r0["keywords"] and "日漫" not in r0["keywords"]
        assert "cam-rack-focus" in recipe_store.aesthetic_skip("蒸汽波风格", "")["ids"]
        assert recipe_store.aesthetic_skip("日漫", "")["ids"] == []

        # 非法提交 → 400；reset → 恢复默认
        assert client.post("/api/recipes/compat", json={}).status_code == 400
        assert client.post("/api/recipes/compat", json={"rules": [{"id": "bad id!", "keywords": ["x"]}]}).status_code == 400
        rst = client.post("/api/recipes/compat", json={"reset": True}).json()
        assert rst["ok"] and all(x["enabled"] for x in rst["rules"])
        assert any("日漫" in x["keywords"] for x in rst["rules"])
        assert "cam-rack-focus" in recipe_store.aesthetic_skip("日漫", "")["ids"]
    finally:
        _cleanup()
