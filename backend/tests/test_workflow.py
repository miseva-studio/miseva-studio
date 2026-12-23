def test_scripts_light_and_lazy_content(client):
    pid = client.post("/api/projects", json={"name": "T"}).json()["id"]
    sid = client.post(f"/api/projects/{pid}/scripts", json={"title": "第1集 测试", "content": "第一段。\n第二段。"}).json()["id"]
    lst = client.get(f"/api/projects/{pid}/scripts?light=1").json()
    assert len(lst) == 1 and lst[0]["content"] == "" and lst[0]["chars"] > 0
    full = client.get(f"/api/scripts/{sid}").json()
    assert "第一段" in full["content"]
    r = client.patch(f"/api/scripts/{sid}", json={"title": "第2集 测试改名", "content": "新正文"})
    assert r.status_code == 200 and r.json()["title"] == "第2集 测试改名"


def test_outline_roundtrip(client):
    pid = client.post("/api/projects", json={"name": "T2"}).json()["id"]
    assert client.get(f"/api/projects/{pid}/outline").json() == {}
    client.post(f"/api/projects/{pid}/outline", json={"synopsis": "梗概", "worldview": "世界观", "characters": "", "outline": "", "notes": ""})
    o = client.get(f"/api/projects/{pid}/outline").json()
    assert o["synopsis"] == "梗概" and o["worldview"] == "世界观"


def test_segments_auto_create_shots_and_cascade(client):
    pid = client.post("/api/projects", json={"name": "T3"}).json()["id"]
    content = "场景1｜天台｜夜\n△ 夜很静。\n叶筱哲：谁？\n" * 12
    sid = client.post(f"/api/projects/{pid}/scripts", json={"title": "第1集", "content": content}).json()["id"]
    r = client.post(f"/api/scripts/{sid}/segments/generate", json={})
    assert r.status_code == 200
    segs = client.get(f"/api/projects/{pid}/segments").json()
    assert len(segs) >= 1
    shots = client.get(f"/api/projects/{pid}/shots?script_id={sid}&segmented=1").json()
    assert len(shots) == len(segs)
    assert shots[0]["description"].strip() != ""
    # 只读接口不应产生额外数据
    client.get(f"/api/projects/{pid}/segments")
    assert len(client.get(f"/api/projects/{pid}/shots?segmented=1").json()) == len(shots)
    # 删除剧本级联清理
    client.delete(f"/api/scripts/{sid}")
    assert client.get(f"/api/projects/{pid}/segments").json() == []
    assert client.get(f"/api/projects/{pid}/shots").json() == []


def test_upload_script_text(client):
    r = client.post("/api/uploads/script", files={"file": ("a.txt", "第1集 内容".encode("utf-8"), "text/plain")})
    assert r.status_code == 200 and "第1集" in r.json()["content"]
