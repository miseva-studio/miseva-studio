"""画布连线引用：分镜出图接口接收连线传入的参考图（images）与拼接提示词（prompt），并写入任务负载。"""
import json


def _seed(pid="p_cvr", sid="s_cvr", seg="seg_cvr", shot="sh_cvr"):
    from app import db
    t = db.now()
    for tb, i in (("shots", shot), ("script_segments", seg), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "画布引用测试", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "雨夜重逢", t, t))
    db.execute("INSERT INTO script_segments(id,project_id,script_id,idx,title,duration,content,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
               (seg, pid, sid, 1, "第1段", 4, "内容", "idle", t))
    db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,duration,description,prompt,status,params,slots) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
               (shot, pid, sid, seg, 1, "雨夜街头", "4s", "雨夜", "原始提示词", "idle", "{}", "{}"))
    return pid, sid, seg, shot


def test_shot_generate_accepts_linked_refs(client):
    from app import db
    pid, sid, seg, shot = _seed()
    ref = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    r = client.post("/api/shots/%s/generate" % shot, json={"prompt": "原始提示词，连线提示词 @林夏", "images": [ref]})
    assert r.status_code == 200, r.text
    tid = r.json()["task_id"]
    row = db.one("SELECT * FROM tasks WHERE id=?", (tid,))
    assert row is not None
    p = json.loads(row.get("payload") or "{}")
    assert p.get("shot_id") == shot
    assert p.get("prompt") == "原始提示词，连线提示词 @林夏"
    assert isinstance(p.get("images"), list) and p["images"] and p["images"][0].startswith("data:image/png;base64,")


def test_canvas_store_upsert_accepts_project_layer_meta(client):
    """项目层级画布（固定 id）保存时带 source_type / source_id / project_id，供面包屑与来源识别。"""
    cid = "cv_root_test_meta"
    r = client.put("/api/canvases/" + cid, json={
        "title": "测试项目 · 画布", "project_id": "p_x", "source_type": "project", "source_id": "p_x",
        "nodes": [{"id": "pf_p_x", "type": "folder", "target": "cv_tree_p_x"}], "edges": [],
    })
    assert r.status_code == 200
    g = client.get("/api/canvases/" + cid).json()
    assert g["project_id"] == "p_x" and g["source_type"] == "project" and g["source_id"] == "p_x"
    assert g["nodes"] and g["nodes"][0]["type"] == "folder"
    client.delete("/api/canvases/" + cid)
