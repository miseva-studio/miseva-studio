def test_writing_spec_is_single_source():
    from app import writing_spec
    from app.routers import segments
    # 路由里的旧别名必须指向统一规格，不能各写一套
    assert segments._parse_dur_sec is not writing_spec.parse_duration_sec  # 包装函数
    assert segments._parse_dur_sec("10s") == writing_spec.parse_duration_sec("10s") == 10.0
    assert segments._h3_multishot_rule(10) == writing_spec.multishot_rule(10)
    assert writing_spec.MAX_PROMPT_CHARS == 12000
    assert writing_spec.MULTISHOT_THRESHOLD_SEC == 8.0


def test_writing_spec_clip_and_info():
    from app import writing_spec
    long_text = "x" * 20000
    assert len(writing_spec.clip_prompt(long_text)) == 12000
    assert writing_spec.clip_prompt("abc", 2) == "ab"
    info = writing_spec.spec_info()
    assert info["version"] == writing_spec.SPEC_VERSION
    assert info["build"].startswith("writing-spec-")
    assert info["max_prompt_chars"] == 12000
    assert "subject_definitions" in info["h3_six_fields"]
    assert len(info["h3_six_fields"]) == 6 and len(info["h3_three_fields"]) == 3


def test_rules_models_exposes_writing_spec(client):
    r = client.get("/api/rules/models")
    assert r.status_code == 200
    d = r.json()
    assert "writing_spec" in d and d["writing_spec"]["max_prompt_chars"] == 12000
    assert isinstance(d.get("models"), list)
