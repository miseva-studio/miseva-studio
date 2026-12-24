"""混音导出回归：成片 + 逐句配音 + 配乐 + 环境音 + 软字幕轨（真实 ffmpeg 生成小样验证）。"""
import asyncio
import json
import os
import subprocess

import pytest


def _mk_video(path, dur=1.5, color="blue", freq=440):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "color=c=%s:s=320x180:r=24:d=%.2f" % (color, dur),
                    "-f", "lavfi", "-i", "sine=frequency=%d:duration=%.2f" % (freq, dur),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path], check=True, timeout=40)


def _mk_audio(path, dur=0.6, freq=660):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "sine=frequency=%d:duration=%.2f" % (freq, dur),
                    "-c:a", "libmp3lame", "-q:a", "6", path], check=True, timeout=40)


def _seed(pid="p_mix", sid="s_mix"):
    from app import db, config as cfgmod
    from app.routers import team as _tm
    _tm._ensure()
    t = db.now()
    for tb, i in (("shots", "sh_mix1"), ("shots", "sh_mix2"), ("script_segments", "seg_mix1"), ("script_segments", "seg_mix2"),
                  ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM shot_takes WHERE shot_id IN (?,?)", ("sh_mix1", "sh_mix2"))
    db.execute("DELETE FROM assets WHERE project_id=? OR id IN (?,?)", (pid, "as_mix_bgm", "as_mix_amb"))
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("post_" + pid, "plan_" + pid))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "混音测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("seg_mix1", pid, sid, 1, "第1段", 1.5, "内容一", "idle", t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("seg_mix2", pid, sid, 2, "第2段", 1.5, "内容二", "idle", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               ("sh_mix1", pid, sid, "seg_mix1", 1, "第一段", "内景", "中景", "1.5s", "d", "林岚：你是谁？", "固定", "p", "idle", "{}", "{}"))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               ("sh_mix2", pid, sid, "seg_mix2", 2, "第二段", "内景", "中景", "1.5s", "d", "黑衣人：取你命。", "固定", "p", "idle", "{}", "{}"))
    # 两个成片（蓝色/红色小视频）+ 一条待混入的配音/配乐/环境音
    v1_rel = os.path.join(pid, "v1.mp4")
    v2_rel = os.path.join(pid, "v2.mp4")
    _mk_video(os.path.join(cfgmod.ASSET_DIR, v1_rel), 1.5, "blue")
    _mk_video(os.path.join(cfgmod.ASSET_DIR, v2_rel), 1.5, "red")
    _mk_audio(os.path.join(cfgmod.ASSET_DIR, pid, "voice1.mp3"), 0.5, 880)
    _mk_audio(os.path.join(cfgmod.ASSET_DIR, pid, "bgm.mp3"), 1.0, 220)
    _mk_audio(os.path.join(cfgmod.ASSET_DIR, pid, "amb.mp3"), 0.8, 150)
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               ("as_mix_bgm", pid, "audio", "配乐.mp3", os.path.join(pid, "bgm.mp3"), "", "{}", t))
    db.execute("INSERT INTO assets(id,project_id,kind,name,path,prompt,meta,created_at) VALUES(?,?,?,?,?,?,?,?)",
               ("as_mix_amb", pid, "audio", "环境音.mp3", os.path.join(pid, "amb.mp3"), "", "{}", t))
    p1 = {"chosenTakeId": "tk_mix1", "review": "accepted",
          "post": {"voice": {"0": {"url": "/media/%s/voice1.mp3" % pid, "name": "v1.mp3", "source": "tts", "dur": 0.5}},
                   "ambience": {"mode": "custom", "enabled": True, "assetId": "as_mix_amb", "prompt": "rain"},
                   "subtitle": {"mode": "auto"}}}
    p2 = {"chosenTakeId": "tk_mix2", "review": "pending", "post": {"subtitle": {"mode": "auto"}}}
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p1, ensure_ascii=False), "sh_mix1"))
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p2, ensure_ascii=False), "sh_mix2"))
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               ("tk_mix1", "sh_mix1", pid, 1, v1_rel, "/media/" + v1_rel, "test", 1.5, "done", 1, "{}", t, t))
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               ("tk_mix2", "sh_mix2", pid, 2, v2_rel, "/media/" + v2_rel, "test", 1.5, "done", 1, "{}", t, t))
    db.set_setting("post_" + pid, {"music": {"enabled": True, "prompt": "piano", "assetId": "as_mix_bgm", "name": "配乐.mp3", "url": "/media/%s/bgm.mp3" % pid}})
    return pid, sid


def _probe_streams(path):
    r = subprocess.run(["/usr/bin/ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name:format=duration", "-of", "json", path],
                       capture_output=True, text=True, timeout=20)
    d = json.loads(r.stdout or "{}")
    types = sorted([(s.get("codec_type"), s.get("codec_name")) for s in (d.get("streams") or [])])
    dur = float((d.get("format") or {}).get("duration") or 0)
    return types, dur


def test_mix_plan_and_run(client, tmp_path):
    from app import db
    from app.common import create_task
    from app.routers import post as post_mod
    pid, sid = _seed()
    plan = post_mod._mix_plan(sid, post_mod._mix_opts({}))
    assert len(plan["segments"]) == 2
    s1, s2 = plan["segments"]
    assert s1["voices"] and s1["voices"][0]["start"] == 0.0 and s1["ambience"].endswith("amb.mp3") and s1["music"].endswith("bgm.mp3")
    assert s2["voices"] == [] and s2["ambience"] == "" and s2["music"].endswith("bgm.mp3")   # 整集配乐 follow
    # 仅已通过审核：第2段被跳过
    plan2 = post_mod._mix_plan(sid, post_mod._mix_opts({"only_accepted": True}))
    assert len(plan2["segments"]) == 1 and len(plan2["skipped"]) == 1
    # 接口校验：仅通过审核时若只有未通过段 → 400
    assert client.post("/api/scripts/%s/post/mix" % sid, json={"only_accepted": True, "embed_subtitles": False}).status_code in (200, 400)

    # 直接跑混音（两段 + 配音 + 整集配乐 + 环境音 + 软字幕）
    tid = create_task(pid, "canvas", {"kind": "post_mix", "script_id": sid, "count": 2})
    opts = post_mod._mix_opts({"embed_subtitles": True})
    asyncio.new_event_loop().run_until_complete(post_mod._run_mix(tid, pid, sid, opts, "测试混音.mp4"))
    t = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
    assert t["status"] == "done", t.get("error")
    res = json.loads(t.get("result") or "{}")
    assert res["parts"] == 2 and res["voices"] == 1 and res["subtitles"] is True
    out = os.path.join(post_mod.cfg.ASSET_DIR, res["path"])
    assert os.path.isfile(out) and os.path.getsize(out) > 1000
    types, dur = _probe_streams(out)
    assert ("video", "h264") in types and ("audio", "aac") in types and ("subtitle", "mov_text") in types
    assert 2.4 <= dur <= 4.0   # 两段各 1.5s
    a = db.one("SELECT * FROM assets WHERE id=?", (res["asset_id"],))
    assert a and a["kind"] == "video" and a["name"] == "测试混音.mp4"
    # 不带软字幕
    tid2 = create_task(pid, "canvas", {"kind": "post_mix", "script_id": sid, "count": 2})
    asyncio.new_event_loop().run_until_complete(post_mod._run_mix(tid2, pid, sid, post_mod._mix_opts({"embed_subtitles": False}), "无字幕.mp4"))
    t2 = db.one("SELECT * FROM tasks WHERE id=?", (tid2,))
    assert t2["status"] == "done", t2.get("error")
    res2 = json.loads(t2.get("result") or "{}")
    types2, _ = _probe_streams(os.path.join(post_mod.cfg.ASSET_DIR, res2["path"]))
    assert ("subtitle", "mov_text") not in types2


def test_mix_endpoint_without_takes(client):
    from app import db
    pid, sid = _seed(pid="p_mix2", sid="s_mix2")
    # 删除成片 → 接口 400
    db.execute("DELETE FROM shot_takes WHERE shot_id IN (?,?)", ("sh_mix1", "sh_mix2"))
    r = client.post("/api/scripts/%s/post/mix" % sid, json={})
    assert r.status_code == 400 and "没有可混音" in r.json().get("detail", "")

def test_mix_keep_resolution(client):
    from app import db
    from app.common import create_task
    from app.routers import post as post_mod
    pid, sid = _seed(pid="p_mix3", sid="s_mix3")
    tid = create_task(pid, "canvas", {"kind": "post_mix", "script_id": sid, "count": 2})
    opts = post_mod._mix_opts({"keep_resolution": True, "embed_subtitles": False})
    asyncio.new_event_loop().run_until_complete(post_mod._run_mix(tid, pid, sid, opts, "原分辨率.mp4"))
    t = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
    assert t["status"] == "done", t.get("error")
    res = json.loads(t.get("result") or "{}")
    out = os.path.join(post_mod.cfg.ASSET_DIR, res["path"])
    r = subprocess.run(["/usr/bin/ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", out], capture_output=True, text=True, timeout=20)
    w, h = [int(x) for x in (r.stdout or "0,0").strip().split(",")[:2]]
    assert (w, h) == (320, 180)

def test_mix_segment_overrides_and_skip(client):
    from app import db
    from app.common import create_task
    from app.routers import post as post_mod
    pid, sid = _seed(pid="p_mix4", sid="s_mix4")
    mx = post_mod._clean_mix({"orig_volume": 5, "voice_offset": -9, "keep_original": None, "music_volume": ""})
    assert mx == {"keep_original": None, "orig_volume": 2.0, "voice_offset": -3.0, "music_volume": None}
    # 第1段：跳过；第2段：不保留原声 + 配乐音量 0 + 偏移 0.5
    p1 = json.loads(db.one("SELECT params FROM shots WHERE id=?", ("sh_mix1",))["params"])
    p1.setdefault("post", {})["mix"] = {"skip": True}
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p1, ensure_ascii=False), "sh_mix1"))
    p2 = json.loads(db.one("SELECT params FROM shots WHERE id=?", ("sh_mix2",))["params"])
    p2.setdefault("post", {})["mix"] = {"keep_original": False, "music_volume": 0, "voice_offset": 0.5}
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p2, ensure_ascii=False), "sh_mix2"))
    plan = post_mod._mix_plan(sid, post_mod._mix_opts({}))
    assert len(plan["segments"]) == 1 and plan["segments"][0]["shot_id"] == "sh_mix2"
    assert any("跳过" in x for x in plan["skipped"])
    m = plan["segments"][0]["mix"]
    assert m["keep_original"] is False and m["music_volume"] == 0
    tid = create_task(pid, "canvas", {"kind": "post_mix", "script_id": sid})
    asyncio.new_event_loop().run_until_complete(post_mod._run_mix(tid, pid, sid, post_mod._mix_opts({"embed_subtitles": False}), "按段微调.mp4"))
    t = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
    assert t["status"] == "done", t.get("error")
    res = json.loads(t.get("result") or "{}")
    assert res["parts"] == 1
    types, dur = _probe_streams(os.path.join(post_mod.cfg.ASSET_DIR, res["path"]))
    assert ("video", "h264") in types and ("audio", "aac") in types and 1.0 <= dur <= 2.2
    # 配音偏移：取消跳过第1段、偏移 0.5 → 配音起点后移 0.5
    p1["post"]["mix"] = {"voice_offset": 0.5}
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p1, ensure_ascii=False), "sh_mix1"))
    plan2 = post_mod._mix_plan(sid, post_mod._mix_opts({}))
    assert len(plan2["segments"]) == 2
    v = plan2["segments"][0]["voices"][0]
    assert abs(v["start"] - 0.5) < 0.01