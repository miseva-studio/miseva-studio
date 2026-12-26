"""画布节点 AI 生成提示词（/api/canvas/prompt）：视频 / 图片两种系统提示、上下文拼接、缺参校验、清洗输出。"""


def test_canvas_prompt_video_and_image(client, monkeypatch):
    from app import llm
    calls = []

    async def fake_once(provider, model, messages, temperature=0.4, max_tokens=4096, **kw):
        calls.append(messages)
        return "```\n雨夜街头，林夏撑着旧伞缓步前行，镜头缓慢推近，冷蓝色电影光。\n```"

    monkeypatch.setattr(llm, "resolve_llm", lambda *a, **k: ({"id": "p1", "name": "写作", "base_url": "http://x"}, "m1"))
    monkeypatch.setattr(llm, "chat_once", fake_once)
    r = client.post("/api/canvas/prompt", json={
        "kind": "video", "subject": "片段 01 · 雨夜街头", "brief": "雨夜，林夏撑旧伞", "context": "剧本：林夏在公交站牌下等车",
    })
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["prompt"] == "雨夜街头，林夏撑着旧伞缓步前行，镜头缓慢推近，冷蓝色电影光。"
    assert "视频提示词" in calls[-1][0]["content"] and "视频生成模型" in calls[-1][0]["content"]
    user = calls[-1][1]["content"]
    assert "片段 01" in user and "林夏撑旧伞" in user and "公交站牌" in user
    # 图片模式
    r2 = client.post("/api/canvas/prompt", json={"kind": "image", "brief": "人物三视图"})
    assert r2.status_code == 200 and r2.json()["prompt"]
    assert "图片生成模型" in calls[-1][0]["content"]
    # 没有任何描述 → 400
    r3 = client.post("/api/canvas/prompt", json={"kind": "video"})
    assert r3.status_code == 400
    # 没有写作模型 → 400
    monkeypatch.setattr(llm, "resolve_llm", lambda *a, **k: (None, ""))
    r4 = client.post("/api/canvas/prompt", json={"kind": "video", "brief": "x"})
    assert r4.status_code == 400
