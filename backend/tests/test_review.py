"""审片闭环回归：逐秒问题标注 / 新版待复核 / 通过返工 / 对白核对 / 黑帧静音扫描。"""
import json
import os
import subprocess

import pytest


def _seed(pid="p_rv", sid="s_rv", seg_id="seg_rv", shot_id="sh_rv", take_id="tk_rv", file_rel=""):
    from app import db
    t = db.now()
    db.execute("DELETE FROM shot_takes WHERE shot_id=?", (shot_id,))
    db.execute("DELETE FROM shots WHERE id=?", (shot_id,))
    db.execute("DELETE FROM script_segments WHERE id=?", (seg_id,))
    db.execute("DELETE FROM scripts WHERE id=?", (sid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "审片测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
               (sid, pid, "第1集", "林岚：你到底是谁？\n黑衣人：取你命的人。\n旁白：那一夜，雨没有停。", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg_id, pid, sid, 1, "第1段", 6, "林岚在雨夜天台与黑衣人交手。", "idle", t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot_id, pid, sid, seg_id, 1, "天台对峙", "雨夜天台", "中景", "6s", "两人交手", "林岚：你到底是谁？\n黑衣人：取你命的人。\n旁白：那一夜，雨没有停。", "跟拍", "prompt", "idle", "{}", "{}"))
    db.execute("CREATE TABLE IF NOT EXISTS shot_takes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, number INTEGER, asset_id TEXT DEFAULT '', file TEXT DEFAULT '', url TEXT DEFAULT '', source TEXT DEFAULT '', duration REAL DEFAULT 0, status TEXT DEFAULT 'pending', chosen INTEGER DEFAULT 0, starred INTEGER DEFAULT 0, shelved INTEGER DEFAULT 0, params TEXT DEFAULT '{}', prompt TEXT DEFAULT '', seed INTEGER DEFAULT 0, task_id TEXT DEFAULT '', error TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER)")
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (take_id, shot_id, pid, 1, file_rel, ("/media/" + file_rel) if file_rel else "", "test", 1.5, "done", 1, "{}", t, t))
    return pid, sid, seg_id, shot_id, take_id


def _swap_take(shot_id, pid, new_id, number=2):
    from app import db
    t = db.now()
    db.execute("UPDATE shot_takes SET chosen=0 WHERE shot_id=?", (shot_id,))
    db.execute("INSERT INTO shot_takes(id,shot_id,project_id,number,file,url,source,duration,status,chosen,params,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (new_id, shot_id, pid, number, "", "", "test", 1.5, "done", 1, "{}", t, t))
    shot = db.one("SELECT params FROM shots WHERE id=?", (shot_id,))
    p = json.loads((shot or {}).get("params") or "{}")
    p["chosenTakeId"] = new_id
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), shot_id))


def test_review_decision_and_new_version_pending(client):
    pid, sid, seg_id, shot_id, take_id = _seed(pid="p_rv1", sid="s_rv1", seg_id="seg_rv1", shot_id="sh_rv1", take_id="tk_rv1")
    r = client.get("/api/shots/%s/review" % shot_id).json()
    assert r["state"] == "pending" and r["chosen_id"] == take_id and not r["new_version_pending"]
    # 通过：记录 reviewedTakeId
    r = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "accepted"}).json()
    assert r["ok"] and r["state"] == "accepted" and r["reviewed_take_id"] == take_id
    # 换成第 2 版：已通过 + 采用版变化 → 新版待复核
    _swap_take(shot_id, pid, "tk_rv2", 2)
    r = client.get("/api/shots/%s/review" % shot_id).json()
    assert r["new_version_pending"] and r["chosen"]["number"] == 2 and r["reviewed_number"] == 1
    # 复看并核对当前采用版 → 清零
    r = client.post("/api/shots/%s/review/seen" % shot_id, json={}).json()
    assert not r["new_version_pending"] and r["reviewed_take_id"] == "tk_rv2" and r["state"] == "accepted"
    # 需返工必须写原因（或已有问题标注）
    resp = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "rework"})
    assert resp.status_code == 400
    r = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "rework", "reason": "第3秒人物穿模"}).json()
    assert r["state"] == "rework" and r["rework_reason"] == "第3秒人物穿模"
    r = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "pending"}).json()
    assert r["state"] == "pending" and r["reviewed_take_id"] == ""
    # 没有采用成片不能通过
    from app import db
    db.execute("UPDATE shot_takes SET chosen=0 WHERE shot_id=?", (shot_id,))
    resp = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "accepted"})
    assert resp.status_code == 400


def test_review_notes_add_delete(client):
    pid, sid, seg_id, shot_id, take_id = _seed(pid="p_rv2", sid="s_rv2", seg_id="seg_rv2", shot_id="sh_rv2", take_id="tk_rv3")
    r = client.post("/api/shots/%s/review/notes" % shot_id, json={"action": "add", "at": 3.26, "kind": "sound", "text": "配乐盖住台词"}).json()
    assert r["ok"] and len(r["notes"]) == 1 and r["note"]["at"] == 3.26 and r["note"]["kind"] == "sound"
    nid = r["note"]["id"]
    r = client.post("/api/shots/%s/review/notes" % shot_id, json={"action": "add", "at": 0.4, "kind": "visual", "text": "左眼穿帮"}).json()
    assert len(r["notes"]) == 2
    # 按时间排序
    r = client.get("/api/shots/%s/review" % shot_id).json()
    assert [n["kind"] for n in r["notes"]] == ["visual", "sound"]
    # 有问题标注后，需返工可不写原因
    d = client.post("/api/shots/%s/review/decision" % shot_id, json={"decision": "rework"}).json()
    assert d["ok"] and d["state"] == "rework" and "左眼穿帮" in d["rework_reason"]
    # 删除
    r = client.post("/api/shots/%s/review/notes" % shot_id, json={"action": "delete", "id": nid}).json()
    assert len(r["notes"]) == 1
    # 非法 kind 回退 visual；空文本拒绝
    assert client.post("/api/shots/%s/review/notes" % shot_id, json={"action": "add", "text": ""}).status_code == 400
    r = client.post("/api/shots/%s/review/notes" % shot_id, json={"action": "add", "at": 1, "kind": "xx", "text": "x"}).json()
    assert r["note"]["kind"] == "visual"


def test_dialogue_check_and_meta(client):
    pid, sid, seg_id, shot_id, take_id = _seed(pid="p_rv3", sid="s_rv3", seg_id="seg_rv3", shot_id="sh_rv3", take_id="tk_rv4")
    d = client.get("/api/shots/%s/dialogue" % shot_id).json()
    lines = d["lines"]
    assert len(lines) == 3
    assert lines[0]["speaker"] == "林岚" and lines[0]["text"] == "你到底是谁？" and lines[0]["kind"] == "on"
    assert lines[2]["speaker"] == "旁白" and lines[2]["kind"] == "narration"
    assert d["duration"] == 6.0 and d["total_est"] > 0
    # 保存类别/说话人/不出声
    r = client.post("/api/shots/%s/dialogue" % shot_id, json={"meta": {"0": {"kind": "off", "speaker": "林岚(画外)", "speak": False}, "1": {"kind": "inner"}}}).json()
    l0 = r["lines"][0]
    assert l0["kind"] == "off" and l0["speaker"] == "林岚(画外)" and l0["speak"] is False
    # 不出声的句子不计入总时长
    full = client.get("/api/shots/%s/dialogue" % shot_id).json()
    assert full["total_est"] < d["total_est"]
    # 时长很短时提示超时长
    from app import db
    db.execute("UPDATE shots SET duration=? WHERE id=?", ("2s", shot_id))
    d2 = client.get("/api/shots/%s/dialogue" % shot_id).json()
    assert d2["overflow"] and any(x["overflow"] for x in d2["lines"])


def test_scan_black_and_silence(client, tmp_path):
    from app import config as cfgmod
    rel_dir = "_test_review_scan"
    abs_dir = os.path.join(cfgmod.ASSET_DIR, rel_dir)
    os.makedirs(abs_dir, exist_ok=True)
    out = os.path.join(abs_dir, "black.mp4")
    try:
        subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-f", "lavfi", "-i", "color=c=black:s=64x64:r=8:d=1.6",
                        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1.6",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out], check=True, timeout=30)
    except Exception as e:
        pytest.skip("ffmpeg unavailable: %s" % e)
    rel = rel_dir + "/black.mp4"
    pid, sid, seg_id, shot_id, take_id = _seed(pid="p_rv4", sid="s_rv4", seg_id="seg_rv4", shot_id="sh_rv4", take_id="tk_rv5", file_rel=rel)
    r = client.post("/api/shots/%s/review/scan" % shot_id).json()
    assert r["ok"] and len(r["black"]) >= 1 and len(r["silence"]) >= 1
    # 结果缓存进 reviewScan，GET review 返回
    s = client.get("/api/shots/%s/review" % shot_id).json()
    assert s["scan"] and s["scan"]["take_id"] == take_id
