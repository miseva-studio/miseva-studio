"""交付按筛选范围串接 / 混音：shot_ids 过滤（后端串接 concat + 混音 mix + 字幕时间轴重排）。"""
import json
import os


def _seed():
    from app import db, config as cfgmod
    pid, sid = "p_ds1", "s_ds1"
    shots = ["sh_ds1", "sh_ds2", "sh_ds3"]
    takes = ["tk_ds1", "tk_ds2", "tk_ds3"]
    for tb, i in (("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM shots WHERE script_id=?", (sid,))
    db.execute("DELETE FROM shot_takes WHERE shot_id IN (?,?,?)", tuple(shots))
    db.execute("DELETE FROM tasks WHERE project_id=?", (pid,))
    for k in ("post_" + pid, "plan_" + pid):
        db.execute("DELETE FROM settings WHERE key=?", (k,))
    t = db.now()
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "筛选范围测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    rows = [
        ("sh_ds1", 1, "第一段", json.dumps({"chosenTakeId": "tk_ds1", "review": "accepted"}, ensure_ascii=False), "林岚：第一句台词。"),
        ("sh_ds2", 2, "第二段", json.dumps({"chosenTakeId": "tk_ds2", "review": "pending"}, ensure_ascii=False), "黑衣人：第二句台词。"),
        ("sh_ds3", 3, "第三段", json.dumps({"chosenTakeId": "tk_ds3", "review": "accepted"}, ensure_ascii=False), "林岚：第三句台词。"),
    ]
    for i, (shid, idx, title, params, dlg) in enumerate(rows, 1):
        db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
                   (shid, pid, sid, "", idx, title, "内景", "中景", "2s", "描述", dlg, "固定", "prompt text", "idle", params, "{}"))
        rel = os.path.join(pid, "v%d.mp4" % i)
        full = os.path.join(cfgmod.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as f:
            f.write("dummy")
        db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (takes[i - 1], shid, pid, 1, rel, "/media/" + rel, "test", 2.0, "done", 0, "{}", t, t))
    return pid, sid, shots


def _cleanup():
    from app import db
    db.execute("DELETE FROM shots WHERE script_id=?", ("s_ds1",))
    db.execute("DELETE FROM shot_takes WHERE shot_id IN (?,?,?)", ("sh_ds1", "sh_ds2", "sh_ds3"))
    db.execute("DELETE FROM tasks WHERE project_id=?", ("p_ds1",))
    for tb, i in (("scripts", "s_ds1"), ("projects", "p_ds1")):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    for k in ("post_p_ds1", "plan_p_ds1"):
        db.execute("DELETE FROM settings WHERE key=?", (k,))


def test_mix_scope_shot_ids_and_cues(client):
    from app.routers import post as post_mod
    pid, sid, shots = _seed()
    try:
        # _mix_opts：shot_ids 去重保序；不传 = 整集
        o_all = post_mod._mix_opts({})
        assert o_all["scoped"] is False and o_all["shot_ids"] == []
        o_scope = post_mod._mix_opts({"shot_ids": ["sh_ds3", "sh_ds1", "sh_ds3", " "]})
        assert o_scope["scoped"] is True and o_scope["shot_ids"] == ["sh_ds3", "sh_ds1"]
        # 空数组 = 显式范围为空
        assert post_mod._mix_opts({"shot_ids": []})["scoped"] is True

        # 整集：3 段按 idx 顺序
        plan_all = post_mod._mix_plan(sid, o_all)
        assert [s["shot_id"] for s in plan_all["segments"]] == shots

        # 按筛选：只含选中的 2 段，且保持整集顺序（sh_ds1 → sh_ds3）
        plan_scope = post_mod._mix_plan(sid, o_scope)
        assert [s["shot_id"] for s in plan_scope["segments"]] == ["sh_ds1", "sh_ds3"]
        assert plan_scope["skipped"] == []
        # 筛选 + 仅已通过：未通过的 sh_ds2 被跳过
        o_scope_acc = post_mod._mix_opts({"shot_ids": ["sh_ds1", "sh_ds2", "sh_ds3"], "only_accepted": True})
        plan_acc = post_mod._mix_plan(sid, o_scope_acc)
        assert [s["shot_id"] for s in plan_acc["segments"]] == ["sh_ds1", "sh_ds3"]
        assert len(plan_acc["skipped"]) == 1 and "未通过审核" in plan_acc["skipped"][0]

        # 字幕时间轴：整集 3 句；筛选后只剩 2 句，且从 0 起连续累计（第二句 start = 第一段时长）
        full = post_mod._episode_cues(sid)
        assert len(full["cues"]) == 3 and full["duration"] >= 6.0
        scoped = post_mod._episode_cues(sid, ["sh_ds1", "sh_ds3"])
        assert len(scoped["cues"]) == 2
        assert scoped["cues"][0]["start"] == 0.0
        assert scoped["cues"][1]["start"] >= 1.9 and scoped["cues"][1]["start"] < scoped["cues"][0]["end"] + 2.5
        assert scoped["duration"] <= full["duration"] - 1.5
        # 空数组不会退化成整集
        none_cues = post_mod._episode_cues(sid, [])
        assert len(none_cues["cues"]) == 3

        # 接口：空 shot_ids 列表 → 400（避免误混整集）
        r = client.post("/api/scripts/%s/post/mix" % sid, json={"shot_ids": [], "embed_subtitles": False})
        assert r.status_code == 400 and "筛选范围" in r.text
        # 筛选到只有未通过段 + only_accepted → 400
        r2 = client.post("/api/scripts/%s/post/mix" % sid, json={"shot_ids": ["sh_ds2"], "only_accepted": True})
        assert r2.status_code == 400
    finally:
        _cleanup()


def test_concat_scope_shot_ids(client, monkeypatch):
    from app import db
    from app.routers import canvas as canvas_mod
    pid, sid, shots = _seed()

    async def _stub(tid, _pid, vids, name):
        db.execute("UPDATE tasks SET status='done', result=? WHERE id=?", (json.dumps({"vids": vids, "name": name}, ensure_ascii=False), tid))

    monkeypatch.setattr(canvas_mod, "_run_concat", _stub)
    try:
        # 空列表 → 400
        r0 = client.post("/api/scripts/%s/deliver/concat" % sid, json={"shot_ids": []})
        assert r0.status_code == 400 and "筛选范围" in r0.text

        # 按筛选：默认仅已通过，sh_ds2 未通过被跳过；只串 sh_ds1 / sh_ds3
        r = client.post("/api/scripts/%s/deliver/concat" % sid, json={"shot_ids": ["sh_ds1", "sh_ds2", "sh_ds3"], "only_accepted": True})
        assert r.status_code == 200
        j = r.json()
        assert j["scoped"] is True and j["count"] == 2 and j["skipped"] == 1
        assert j["shot_ids"] == ["sh_ds1", "sh_ds2", "sh_ds3"]
        import time
        for _ in range(40):
            t = db.one("SELECT * FROM tasks WHERE id=?", (j["task_id"],))
            if t and t.get("status") == "done":
                break
            time.sleep(0.05)
        res = json.loads((db.one("SELECT * FROM tasks WHERE id=?", (j["task_id"],)) or {}).get("result") or "{}")
        assert res.get("vids") == ["/media/%s/v1.mp4" % pid, "/media/%s/v3.mp4" % pid]

        # 仅筛选 sh_ds2 且不要求审核通过 → 只串这一段
        r2 = client.post("/api/scripts/%s/deliver/concat" % sid, json={"shot_ids": ["sh_ds2"], "only_accepted": False})
        assert r2.status_code == 200
        j2 = r2.json()
        assert j2["count"] == 1 and j2["scoped"] is True
        # 整集（不传 shot_ids）→ 3 段
        r3 = client.post("/api/scripts/%s/deliver/concat" % sid, json={"only_accepted": False})
        assert r3.status_code == 200
        j3 = r3.json()
        assert j3["count"] == 3 and j3["scoped"] is False and j3["shot_ids"] == []
    finally:
        _cleanup()


def test_shot_thumb_ffmpeg_cache(client):
    """交付预检缩略图：后端 ffmpeg 抽帧 + 磁盘缓存（同 take 二次请求命中缓存；无成片 404）。"""
    import glob
    import subprocess
    from app import db, config as cfgmod
    pid, sid, sh, tk, sh2 = "p_th1", "s_th1", "sh_th1", "tk_th1", "sh_th2"
    rel = os.path.join(pid, "th.mp4")
    full = os.path.join(cfgmod.ASSET_DIR, rel)
    rel2 = os.path.join(pid, "th2.mp4")
    full2 = os.path.join(cfgmod.ASSET_DIR, rel2)
    tk2 = "tk_th2"
    tdir = os.path.join(cfgmod.DATA_DIR, "thumbs")

    def _clean():
        db.execute("DELETE FROM shots WHERE id IN (?,?)", (sh, sh2))
        db.execute("DELETE FROM shot_takes WHERE id IN (?,?)", (tk, tk2))
        for tb, i in (("scripts", sid), ("projects", pid)):
            db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
        for f in glob.glob(os.path.join(tdir, "%s_*.jpg" % sh)) + glob.glob(os.path.join(tdir, "%s_*.jpg" % sh2)):
            try:
                os.remove(f)
            except Exception:
                pass
        for fp in (full, full2):
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except Exception:
                pass

    _clean()
    try:
        os.makedirs(os.path.dirname(full), exist_ok=True)
        subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-f", "lavfi", "-i", "color=c=green:s=160x90:r=24:d=1.0",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", full], check=True, timeout=40)
        subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-f", "lavfi", "-i", "color=c=red:s=160x90:r=24:d=1.0",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", full2], check=True, timeout=40)
        t = db.now()
        db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "缩略图测试", "", "", t, t))
        db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
        cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
        db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
                   (sh, pid, sid, "", 1, "有片", "内景", "中景", "1s", "d", "", "", "p", "idle", json.dumps({"chosenTakeId": tk, "review": "accepted"}), "{}"))
        db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
                   (sh2, pid, sid, "", 2, "无片", "内景", "中景", "1s", "d", "", "", "p", "idle", "{}", "{}"))
        db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (tk, sh, pid, 1, rel, "/media/" + rel, "test", 1.0, "done", 0, "{}", t, t))
        # 第二个候选版本（非已采用；红色）供 ?take_id= 指定版本抽帧
        db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (tk2, sh, pid, 2, rel2, "/media/" + rel2, "test", 1.0, "done", 0, "{}", t + 1, t + 1))

        r = client.get("/api/shots/%s/thumb" % sh)
        assert r.status_code == 200, r.text
        assert r.headers.get("content-type", "").startswith("image/jpeg")
        assert r.content[:2] == b"\xff\xd8" and len(r.content) > 200
        assert "max-age" in (r.headers.get("cache-control") or "")
        cached = glob.glob(os.path.join(tdir, "%s_*.jpg" % sh))
        assert len(cached) == 1
        first_mtime = os.path.getmtime(cached[0])
        # 二次请求命中缓存（?k= 仅做前端缓存刷新，不影响服务端）
        r2 = client.get("/api/shots/%s/thumb?k=abc123" % sh)
        assert r2.status_code == 200 and r2.content == r.content
        assert os.path.getmtime(cached[0]) == first_mtime and len(glob.glob(os.path.join(tdir, "%s_*.jpg" % sh))) == 1
        # 候选版本指定：?take_id= 第二版 → 200，内容与已采用版不同；同样缓存到磁盘
        r4 = client.get("/api/shots/%s/thumb?take_id=%s" % (sh, tk2))
        assert r4.status_code == 200, r4.text
        assert r4.content[:2] == b"\xff\xd8" and r4.content != r.content
        assert len(glob.glob(os.path.join(tdir, "%s_*.jpg" % sh))) == 2
        assert client.get("/api/shots/%s/thumb" % sh).content == r.content  # 不传 take_id 仍取已采用版
        # 时间轴抽帧：?t= 秒偏移 → 额外缓存一帧，内容为合法 JPEG
        r5 = client.get("/api/shots/%s/thumb?take_id=%s&t=0.5" % (sh, tk))
        assert r5.status_code == 200 and r5.content[:2] == b"\xff\xd8" and len(r5.content) > 200
        caches = glob.glob(os.path.join(tdir, "%s_*.jpg" % sh))
        assert len(caches) == 3 and any("_t5.jpg" in os.path.basename(f) for f in caches)
        # 指定不存在 / 其它镜头的 take → 404（不回退已采用版）
        assert client.get("/api/shots/%s/thumb?take_id=nope_take" % sh).status_code == 404
        assert client.get("/api/shots/%s/thumb?take_id=%s" % (sh2, tk2)).status_code == 404
        # 无成片 → 404（前端回退参考图 / 占位）
        r3 = client.get("/api/shots/%s/thumb" % sh2)
        assert r3.status_code == 404
        # 镜头不存在 → 404
        assert client.get("/api/shots/nope_thumb/thumb").status_code == 404
    finally:
        _clean()
