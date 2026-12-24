"""写法配方五维回归：内置库、auto/fixed/off 路由、显式运镜/光线/构图保护、对白语气、预算、plan 持久化与注入预览。"""
import json


def test_catalog_counts_and_dims(client):
    r = client.get("/api/recipes")
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["ok"] and j["budget"] == 900
    assert [d["id"] for d in j["dims"]] == ["camera", "acting", "relation", "lighting", "composition"]
    assert len(j["camera"]) >= 80 and len(j["acting"]) >= 40 and len(j["relation"]) >= 20
    assert len(j["lighting"]) >= 35 and len(j["composition"]) >= 20
    assert j["counts"]["camera"] == len(j["camera"])
    cam = next(x for x in j["camera"] if "空旷" in (x.get("cues") or []))
    assert cam["en"] and cam["zh"] and cam["group"]
    emo = next(x for x in j["acting"] if x["name"] == "愤怒")
    assert len(emo["levels"]) == 3 and emo["levels"][0]["label"] == "克制"


def test_engine_auto_pick_and_explicit_guards():
    from app import recipe_engine as re_
    # 自动运镜：空旷/广场 → 固定全景交代
    r = re_.route(text="空旷的广场上，少年独自站在中央，风吹动衣角。")
    assert r["camera"] and "空旷" in r["trace"][0]["why"]
    assert r["camera"][0]["group"] == "固定"
    tail, rows, dup = re_.assemble_tail(r)
    assert "运镜参考" in tail and len(tail) <= 1100
    # 剧本写明运镜/景别 → 不叠加运镜配方
    r = re_.route(text="镜头慢慢推近，他握紧拳头，额头冒汗。")
    assert not r["camera"] and any("已写明运镜" in s for s in r["skipped"])
    # 动作强度=R1/R2/R3 或打斗文本 → 动作段：不给运镜与双人关系
    r = re_.route(text="空旷的广场上，两人挥拳打斗，尘土飞扬。", fight=True)
    assert not r["camera"] and r["relation"] is None
    assert any("动作/打戏段" in s for s in r["skipped"])
    # 剧本写明光线 → 不叠加光线配方；写明构图 → 不叠加构图配方
    r = re_.route(text="夕阳逆光下，她回头看向画面左侧，构图对称。")
    assert r["lighting"] is None and r["composition"] is None
    assert any("已写明光线" in s for s in r["skipped"]) and any("已写明构图" in s for s in r["skipped"])
    # 命中光线 / 构图 cue → 自动挑选（避开显式光线/构图词）
    r = re_.route(text="深夜的书房，台灯亮着，他低头写信。")
    assert r["lighting"] and "实景" in r["lighting"]["name"]
    r = re_.route(text="画面用三分线构图，人物偏向一侧。")
    # 含「构图」二字属于显式保护；换不含显式词的 cue
    r2 = re_.route(text="人物站在画面一侧，留出空间给远处的山。")
    assert r2["composition"] is not None and "三分" in r2["composition"]["name"]


def test_engine_acting_relation_and_dialogue_tone():
    from app import recipe_engine as re_
    # 场景情绪：怒视 + 拍桌 → 愤怒；默认中等强度
    r = re_.route(text="他怒视对方，一拍桌子站了起来。")
    assert r["acting"] and "怒" in r["acting"][0]["recipe"]["name"]
    assert r["acting"][0]["level"] == "medium"
    assert "表演参考" in re_.assemble_tail(r)[0]
    # 克制词 → restrained
    r = re_.route(text="他强忍怒火，默默攥紧了拳头。")
    assert r["acting"] and r["acting"][0]["level"] == "restrained"
    # fixed 表演：指定情绪 + 指定强度
    r = re_.route(text="他平静地坐着。", dims={"acting": {"mode": "fixed", "id": r["acting"][0]["recipe"]["id"] if r["acting"] else "emo-anger", "level": "expressive"}})
    assert r["acting"] and r["acting"][0]["level"] == "expressive" and "人工指定" in r["trace"][0]["why"]
    # 对白语气 → 绑定到具体对白
    r = re_.route(text="房间里很安静，两人对视。", dialogue=[{"spk": "林岚", "text": "你骗了我！", "tone": "愤怒"}])
    sp = [a for a in r["acting"] if a.get("speaker") == "林岚"]
    assert sp and sp[0]["dialogueNumber"] == 1
    tail = re_.assemble_tail(r)[0]
    assert "已有对白可参照语气" in tail and "林岚" in tail
    # 双人关系：重逢 → 恋人重逢
    r = re_.route(text="多年后两人重逢，相拥而泣，说好再也不分开。")
    assert r["relation"] and "重逢" in r["relation"]["name"]
    assert "双人关系参考" in re_.assemble_tail(r)[0]


def test_engine_fixed_conflict_and_off_and_budget():
    from app import recipe_engine as re_
    lib = re_.library()
    still = next(c for c in lib["camera"] if c["group"] == "固定")
    moving = next(c for c in lib["camera"] if c["group"] in ("推拉", "跟随", "摇", "环绕", "升降"))
    # 剧本写「固定镜头」+ 指定 push-in 运镜 → 冲突，保留剧本
    r = re_.route(text="固定镜头，女人站在窗前，雨滴敲打玻璃。", dims={"camera": {"mode": "fixed", "id": moving["id"]}})
    assert not r["camera"] and r.get("conflict") and r["conflict"]["id"] == moving["id"]
    # 指定固定类运镜 + 固定镜头 → 一致，采用（人工指定）
    r = re_.route(text="固定镜头，女人站在窗前，雨滴敲打玻璃。", dims={"camera": {"mode": "fixed", "id": still["id"]}})
    assert r["camera"] and r["camera"][0]["id"] == still["id"] and "人工指定" in r["trace"][0]["why"]
    # 单维关闭
    r = re_.route(text="空旷的广场，少年站在中央。", dims={"camera": {"mode": "off"}})
    assert not r["camera"] and any("已关闭运镜配方" in s for s in r["skipped"])
    # 整体关闭
    r = re_.route(text="空旷的广场，少年站在中央。", off=True)
    assert r["routing"] == "off" and not r["camera"] and any("整体关闭" in s for s in r["skipped"])
    # 固定维度在预算内优先保留：同时指定 5 维（用最长的 en）不超上限且 fixed 维度尽量保留
    cmp_long = sorted(lib["composition"], key=lambda x: -len(x["en"]))[0]
    lit_long = sorted(lib["lighting"], key=lambda x: -len(x["en"]))[0]
    rel_long = sorted(lib["relations"], key=lambda x: -len(x.get("en") or ""))[0]
    cam_long = sorted(lib["camera"], key=lambda x: -len(x["en"]))[0]
    dims = {"camera": {"mode": "fixed", "id": cam_long["id"]}, "relation": {"mode": "fixed", "id": rel_long["id"]},
            "lighting": {"mode": "fixed", "id": lit_long["id"]}, "composition": {"mode": "fixed", "id": cmp_long["id"]}}
    r = re_.route(text="他们站在安静的房间里。", dims=dims)
    tail, rows, dup = re_.assemble_tail(r)
    assert len(tail) <= re_.BUDGET + 200
    assert tail == "" or ("运镜参考" in tail or "光线参考" in tail or "构图参考" in tail)


def test_plan_store_recipe_and_preview(client):
    from app import db
    pid, sid, shid = "p_rec1", "s_rec1", "sh_rec1"
    for tb, ids in (("projects", [pid]), ("scripts", [sid]), ("shots", [shid])):
        for i in ids:
            try:
                db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
            except Exception:
                pass
    db.execute("DELETE FROM settings WHERE key=?", ("plan_" + pid,))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "配方测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集 广场", "空旷的广场上，少年独自站在中央。", t, t))
    db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (shid, pid, sid, "", 1, "广场", "广场", "全景", "5s", "空旷的广场，少年独自站在中央，风吹过衣角。", "林岚：你终于来了。", "", "", "idle", "{}", "{}", t))

    # 1) 方案保存 recipe：非法 mode / level 被清洗，全 auto 归空
    r = client.post("/api/projects/%s/plan" % pid, json={"recipe": {"routing": "auto", "dims": {"camera": {"mode": "bad"}, "acting": {"mode": "auto", "level": "wild"}}}}).json()
    eff = client.get("/api/projects/%s/plan/effective?script_id=%s" % (pid, sid)).json()["plan"]
    assert eff.get("recipe", {}) == {}
    # 2) 合法的指定光线 + 自动运镜
    client.post("/api/projects/%s/plan" % pid, json={"recipe": {"routing": "auto", "dims": {"lighting": {"mode": "fixed", "id": "lit-rembrandt"}, "camera": {"mode": "auto"}}}})
    eff = client.get("/api/projects/%s/plan/effective" % pid).json()["plan"]
    assert eff["recipe"]["dims"]["lighting"] == {"mode": "fixed", "id": "lit-rembrandt"}
    assert eff["recipe"]["routing"] == "auto"
    # 3) 注入预览：命中运镜（空旷）+ 指定光线，trace.recipe 记录来源与命中词
    pv = client.get("/api/rules/preview?task=prompt&shot_id=%s" % shid).json()
    rt = pv["trace"].get("recipe")
    assert rt and rt["routing"] == "auto" and rt["chars"] > 0
    kinds = {p["kind"]: p for p in rt["picked"]}
    assert "camera" in kinds and "lighting" in kinds
    assert kinds["lighting"]["id"] == "lit-rembrandt" and "人工指定" in kinds["lighting"]["why"]
    assert "空旷" in kinds["camera"]["why"]
    assert "候选写法（本地配方库" in pv["text"] and "光线参考「伦勃朗光」" in pv["text"]
    # 4) 本集覆盖：关闭运镜 → 预览 trace.dims.camera.mode=off
    r = client.post("/api/projects/%s/plan/episode" % pid, json={"script_id": sid, "values": {"recipe": {"routing": "auto", "dims": {"camera": {"mode": "off"}}}}}).json()
    assert r.get("ok")
    pv2 = client.get("/api/rules/preview?task=prompt&shot_id=%s" % shid).json()
    rt2 = pv2["trace"]["recipe"]
    assert rt2["dims"]["camera"]["mode"] == "off"
    assert any("已关闭运镜配方" in s for s in rt2["skipped"])
    assert not any(p["kind"] == "camera" for p in rt2["picked"])
    # 5) 整体关闭：先清掉上一步的本集覆盖，再把项目默认设为整体关闭 → 不注入候选写法块
    client.delete("/api/projects/%s/plan/episode/%s" % (pid, sid))
    client.post("/api/projects/%s/plan" % pid, json={"recipe": {"routing": "off"}})
    pv3 = client.get("/api/rules/preview?task=prompt&shot_id=%s" % shid).json()
    assert pv3["trace"]["recipe"]["routing"] == "off" and pv3["trace"]["recipe"]["chars"] == 0
    assert "候选写法（本地配方库" not in pv3["text"]
    # 6) /api/recipes/route 独立预览（文本覆盖 + 无分镜回退剧本文本）
    client.post("/api/projects/%s/plan" % pid, json={"recipe": {}})
    r = client.post("/api/recipes/route", json={"project_id": pid, "script_id": sid, "shot_id": shid, "text": "空旷的广场，少年独自站在中央。"}).json()
    assert r["ok"] and r["picked"] and any(p["kind"] == "camera" for p in r["picked"])
    assert "候选写法（本地配方库" in r["tail"]
    r2 = client.post("/api/recipes/route", json={"project_id": pid, "script_id": sid}).json()
    assert r2["ok"] and isinstance(r2["tail"], str)
    assert client.post("/api/recipes/route", json={"shot_id": "nope"}).status_code == 404
    assert client.post("/api/recipes/route", json={"project_id": "nope"}).status_code == 404
    # 清理
    for tb in ("shots", "scripts", "projects"):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (pid if tb == "projects" else (sid if tb == "scripts" else shid),))
    db.execute("DELETE FROM settings WHERE key=?", ("plan_" + pid,))
