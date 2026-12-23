def test_canvas_crud_and_sync(client):
    r = client.post("/api/canvases", json={"id": "cvtest01", "title": "测试画布", "project_id": "p1",
                                           "nodes": [{"id": "n1", "type": "text", "x": 1, "y": 2, "text": "hi"}],
                                           "edges": []})
    assert r.status_code == 200 and r.json()["id"] == "cvtest01"
    r = client.get("/api/canvases/cvtest01")
    assert r.status_code == 200
    d = r.json()
    assert d["title"] == "测试画布" and len(d["nodes"]) == 1 and d["nodes"][0]["text"] == "hi"
    lst = client.get("/api/canvases?project_id=p1").json()
    assert any(x["id"] == "cvtest01" for x in lst)
    light = client.get("/api/canvases?project_id=p1&light=1").json()
    hit = [x for x in light if x["id"] == "cvtest01"][0]
    assert hit["nodes_count"] == 1 and "nodes" not in hit
    # PUT 更新节点与连线
    r = client.put("/api/canvases/cvtest01", json={"nodes": [{"id": "n1", "type": "text", "x": 9, "y": 8}, {"id": "n2", "type": "image", "x": 3, "y": 4}],
                                                   "edges": [{"id": "e1", "from": "n1", "to": "n2"}]})
    assert r.status_code == 200
    d = client.get("/api/canvases/cvtest01").json()
    assert len(d["nodes"]) == 2 and d["edges"][0]["from"] == "n1"
    # PUT 不存在的画布自动创建
    r = client.put("/api/canvases/cvtest02", json={"title": "自动创建", "nodes": [], "edges": []})
    assert r.status_code == 200 and client.get("/api/canvases/cvtest02").status_code == 200
    # 本地迁移同步：已存在的 id 不覆盖
    r = client.post("/api/canvases/sync", json={"canvases": [
        {"id": "cvtest01", "title": "不会覆盖", "nodes": [], "edges": []},
        {"id": "cvtest03", "title": "迁移画布", "nodes": [{"id": "n9", "type": "text", "x": 0, "y": 0}], "edges": [], "at": 1700000000000},
    ]})
    assert r.status_code == 200 and r.json()["added"] == 1
    assert client.get("/api/canvases/cvtest01").json()["title"] == "测试画布"
    assert len(client.get("/api/canvases/cvtest03").json()["nodes"]) == 1
    # 删除
    assert client.delete("/api/canvases/cvtest01").status_code == 200
    assert client.get("/api/canvases/cvtest01").status_code == 404
    client.delete("/api/canvases/cvtest02")
    client.delete("/api/canvases/cvtest03")


def test_canvas_op_validation(client):
    assert client.post("/api/canvas/op", json={"op": "nope"}).status_code == 400
    assert client.post("/api/canvas/op", json={"op": "upscale"}).status_code == 400
    assert client.post("/api/canvas/op", json={"op": "cutout", "image": ""}).status_code == 400
    # 局部重绘必须同时有图片与蒙版（校验在创建任务前，不产生孤儿任务）
    assert client.post("/api/canvas/op", json={"op": "inpaint", "image": "/media/x.png"}).status_code == 400
    assert client.post("/api/canvas/op", json={"op": "inpaint", "mask": "data:image/png;base64,AA"}).status_code == 400
    # 拼接导出：空列表 400
    assert client.post("/api/canvas/concat", json={"videos": []}).status_code == 400


def test_canvas_snapshots(client):
    client.post("/api/canvases", json={"id": "cvsnap1", "title": "S", "nodes": [], "edges": []})
    r = client.post("/api/canvases/cvsnap1/snapshots", json={"nodes": [{"id": "n1", "type": "text", "x": 0, "y": 0}], "edges": []})
    assert r.status_code == 200
    sid = r.json()["id"]
    lst = client.get("/api/canvases/cvsnap1/snapshots").json()
    assert len(lst) >= 1 and lst[0]["id"] == sid and lst[0]["nodes_count"] == 1
    full = client.get(f"/api/canvas-snapshots/{sid}").json()
    assert full["nodes"][0]["id"] == "n1"
    assert client.delete(f"/api/canvas-snapshots/{sid}").status_code == 200
    assert client.get(f"/api/canvas-snapshots/{sid}").status_code == 404
    client.delete("/api/canvases/cvsnap1")
