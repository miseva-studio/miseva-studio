"""字幕样式 + 中文字体烧录回归：样式 CRUD/校验、SRT/VTT/ASS 导出、ASS 样式与折行、ffmpeg 真实烧录。"""
import os
import shutil
import subprocess
import tempfile

import pytest


def _seed(pid="p_su", sid="s_su", shot1="sh_su1", shot2="sh_su2"):
    from app import db
    t = db.now()
    for tb, i in (("shots", shot1), ("shots", shot2), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("post_" + pid, "plan_" + pid))
    db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)", (pid, "字幕测试项目", "", "", t, t))
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, "第1集", "台词", t, t))
    cols = "id,project_id,script_id,segment_id,idx,title,scene,shot_size,duration,description,dialogue,camera,prompt,status,params,slots"
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot1, pid, sid, "", 1, "天台对峙", "雨夜天台", "中景", "6s", "交手", "林岚：你到底是谁？\n黑衣人：取你命的人。\n旁白：那一夜，雨没有停。", "跟拍", "p", "idle", "{}", "{}"))
    db.execute("INSERT INTO shots(%s) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % cols,
               (shot2, pid, sid, "", 2, "雨夜离开", "雨夜天台", "远景", "4s", "离开", "林岚：我会回来的。", "固定", "p", "idle", "{}", "{}"))
    return pid, sid, shot1, shot2


def _cleanup(pid="p_su", sid="s_su", shot1="sh_su1", shot2="sh_su2"):
    from app import db
    for tb, i in (("shots", shot1), ("shots", shot2), ("scripts", sid), ("projects", pid)):
        db.execute("DELETE FROM %s WHERE id=?" % tb, (i,))
    db.execute("DELETE FROM settings WHERE key IN (?,?)", ("post_" + pid, "plan_" + pid))


def test_subtitle_fonts_and_style_api(client):
    pid, sid, shot1, shot2 = _seed("p_su1", "s_su1", "sh_su1a", "sh_su1b")
    try:
        j = client.get("/api/post/subtitle/fonts").json()
        fmap = {f["id"]: f for f in j["fonts"]}
        assert set(["simhei", "simkai", "alipuhui", "yrdzst", "system"]).issubset(fmap.keys())
        assert fmap["system"]["available"] is True
        # 镜像内自带字体 → ensure_fonts 登记后可用
        assert fmap["simhei"]["available"] is True and "SimHei" in fmap["simhei"]["family"]
        assert len(j["presets"]) >= 8 and any(p["id"] == "drama" and p["style"]["color"] == "#FFD84D" for p in j["presets"])
        assert j["defaults"]["font"] == "simhei" and j["defaults"]["color"] == "#FFFFFF" and j["size_pct"]["large"] == 6.5

        # 默认样式（未保存过也能读到默认）
        pr = client.get("/api/projects/%s/post" % pid).json()
        assert pr["subtitleStyle"]["preset"] == "classic" and pr["subtitleStyle"]["stroke"] == 2
        ov = client.get("/api/scripts/%s/post" % sid).json()
        assert ov["subtitle_style"]["preset"] == "classic"
        sv = client.get("/api/shots/%s/post" % shot1).json()
        assert sv["subtitle_style"]["font"] == "simhei"

        # 非法样式 → 400
        for bad, kw in (
            ({"color": "red"}, "RRGGBB"),
            ({"color": "#FFF"}, "RRGGBB"),
            ({"font": "nope"}, "字体"),
            ({"preset": "nope"}, "预设"),
            ({"sizePct": 99}, "字号"),
            ({"posX": 50}, "横向和纵向"),
            ({"box": "yes"}, "底框"),
            ({"bold": 1}, "粗体"),
            ({"stroke": 9}, "描边"),
        ):
            r = client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": bad})
            assert r.status_code == 400, (bad, r.text)
            assert kw in r.json()["detail"]

        # 保存预设（展开全部字段）
        r = client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {"preset": "drama"}}).json()
        st = r["subtitleStyle"]
        assert st["preset"] == "drama" and st["font"] == "simhei" and st["color"] == "#FFD84D" and st["bold"] is True and st["stroke"] == 2
        assert st["size"] == "medium" and st["sizePct"] == 5.2 and st["posX"] is None and st["posY"] is None and st["box"] is False
        pr2 = client.get("/api/projects/%s/post" % pid).json()
        assert pr2["subtitleStyle"]["color"] == "#FFD84D"
        assert client.get("/api/scripts/%s/post" % sid).json()["subtitle_style"]["preset"] == "drama"
        assert client.get("/api/shots/%s/post" % shot2).json()["subtitle_style"]["bold"] is True

        # 局部微调 + 自定义位置
        st2 = client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {
            "preset": "guofeng", "sizePct": 7.5, "color": "#00ffaa", "posX": 50, "posY": 80,
        }}).json()["subtitleStyle"]
        assert st2["font"] == "simkai" and st2["sizePct"] == 7.5 and st2["color"] == "#00FFAA" and st2["posX"] == 50 and st2["posY"] == 80

        # 只传 size 时换算 sizePct；显式 posX=posY=null 清除自定义位置
        st3 = client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {
            "preset": "guofeng", "size": "large", "posX": None, "posY": None,
        }}).json()["subtitleStyle"]
        assert st3["size"] == "large" and st3["sizePct"] == 6.5 and st3["posX"] is None and st3["posY"] is None

        # 保存样式不影响既有配乐/环境音字段
        client.post("/api/projects/%s/post" % pid, json={"music": {"enabled": True, "prompt": "钢琴"}})
        pr3 = client.get("/api/projects/%s/post" % pid).json()
        assert pr3["music"]["enabled"] is True and pr3["subtitleStyle"]["preset"] == "guofeng"
    finally:
        _cleanup("p_su1", "s_su1", "sh_su1a", "sh_su1b")


def test_subtitle_export_srt_vtt_ass(client):
    pid, sid, shot1, shot2 = _seed("p_su2", "s_su2", "sh_su2a", "sh_su2b")
    try:
        # SRT 默认（兼容旧返回）
        r = client.get("/api/scripts/%s/post/srt" % sid).json()
        assert r["format"] == "srt" and r["ext"] == "srt" and r["count"] == 4 and r["duration"] == 10.0
        assert "你到底是谁？" in r["srt"] and r["text"] == r["srt"] and "00:00:06" in r["srt"]
        assert [s["cues"] for s in r["segments"]] == [3, 1]
        # VTT
        v = client.get("/api/scripts/%s/post/srt?format=vtt" % sid).json()
        assert v["format"] == "vtt" and v["ext"] == "vtt" and v["count"] == 4
        assert v["text"].startswith("WEBVTT") and "00:00:06.000 -->" in v["text"] and "srt" not in v
        # ASS：按项目样式（国产剧黄字）
        client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {"preset": "drama"}})
        a = client.get("/api/scripts/%s/post/srt?format=ass" % sid).json()
        assert a["format"] == "ass" and a["ext"] == "ass" and a["count"] == 4
        txt = a["text"]
        assert "[V4+ Styles]" in txt and "[Events]" in txt
        # 720p medium 5.2% → 37px；黄字 #FFD84D → ASS &H004DD8FF；黑边 &H00000000
        assert "Style: Default,SimHei,37,&H004DD8FF,&H004DD8FF,&H00000000," in txt
        assert txt.count("Dialogue: 0,") == 4 and "Default,,0,0,0,,你到底是谁？" in txt
        assert "0:00:06.00,0:00:0" in txt
        assert a["style"]["preset"] == "drama"
        # 古风楷体 + 自定义位置（50%, 80% of 1280x720 → 640, 576）
        client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {"preset": "guofeng", "posX": 50, "posY": 80}})
        a2 = client.get("/api/scripts/%s/post/srt?format=ass" % sid).json()["text"]
        assert "Style: Default,KaiTi,37,&H00D6F4FF," in a2
        assert "{\\an5\\pos(640,576)}你到底是谁？" in a2
        # 底框样式：BorderStyle=3 + 底框 alpha（60% → 0x66）
        client.post("/api/projects/%s/post" % pid, json={"subtitleStyle": {"preset": "box", "outlineColor": "#102030", "boxOpacity": 60}})
        a3 = client.get("/api/scripts/%s/post/srt?format=ass" % sid).json()["text"]
        assert ",3," in a3 and "&H66302010," in a3  # BBGGRR: 10 20 30 → 302010
        # 无字幕段（关掉所有段）→ count 0 仍返回空文本
        client.post("/api/shots/%s/post" % shot1, json={"subtitle": {"mode": "off"}})
        client.post("/api/shots/%s/post" % shot2, json={"subtitle": {"mode": "off"}})
        e = client.get("/api/scripts/%s/post/srt?format=srt" % sid).json()
        assert e["count"] == 0 and e["srt"] == "" and e["text"] == ""
        # 错误格式 / 不存在的集
        assert client.get("/api/scripts/%s/post/srt?format=docx" % sid).status_code == 400
        assert client.get("/api/scripts/nope/post/srt").status_code == 404
    finally:
        _cleanup("p_su2", "s_su2", "sh_su2a", "sh_su2b")


def test_subtitle_style_unit_and_wrap():
    from app import subtitle_style as st
    # 默认与预设
    d = st.clean_style({})
    assert d["preset"] == "classic" and d["font"] == "simhei" and d["sizePct"] == 5.2 and d["posX"] is None
    assert st.clean_style({"size": "small"})["sizePct"] == 4.0
    with pytest.raises(ValueError):
        st.clean_style({"preset": "nope"})
    with pytest.raises(ValueError):
        st.clean_style({"posY": 10})
    # 预设全部可展开
    for p in st.PRESET_MAP:
        s = st.clean_style({"preset": p})
        assert s["preset"] == p and s["font"] in st.FONT_IDS
    # 折行：不丢字、中文按 1、西文约 0.55
    lines = st.wrap_text("夜色温柔，剑来！这是一句比较长的中文字幕测试文本", 18, 2)
    assert len(lines) == 2 and "".join(lines) == "夜色温柔，剑来！这是一句比较长的中文字幕测试文本"
    assert st.wrap_text("hello world this is a long english subtitle line for wrap test", 20, 2)[0].startswith("hello")
    assert st.wrap_text("", 10) == []
    # ASS 文本转义：花括号改全角，反斜杠改全角，避免 libass 覆盖指令注入
    style = st.clean_style({"preset": "classic"})
    ass = st.to_ass([{"start": 0.0, "end": 1.5, "text": "测试{\\pos(0,0)}注入"}], style, 1280, 720)
    assert "{\\pos(0,0)}" not in ass and "（＼pos(0,0)）注入" in ass
    # 时间格式
    assert st.fmt_srt(3661.234) == "01:01:01,234"
    assert st.fmt_vtt(1.5) == "00:00:01,500".replace(",", ".")
    assert st.fmt_ass(3661.23) == "1:01:01.23"
    # 竖屏：字号按高度换算（1280 高 large 6.5% → 83），预设带自定义位置 50%/78% → \pos(360,998)
    ass_v = st.to_ass([{"start": 0, "end": 1, "text": "竖屏"}], st.clean_style({"preset": "vertical"}), 720, 1280)
    assert "Style: Default,Alibaba PuHuiTi Heavy,83," in ass_v and ",5,0,0,0,1" in ass_v
    assert "{\\an5\\pos(360,998)}竖屏" in ass_v
    # 竖屏底边距更大（17%）：不指定自定义位置时 MarginV=218
    ass_v2 = st.to_ass([{"start": 0, "end": 1, "text": "竖屏"}], st.clean_style({"preset": "classic", "size": "large"}), 720, 1280)
    assert ",2,22,22,218,1" in ass_v2
    # 负/零时长 cue 被跳过
    assert "Dialogue:" not in st.to_ass([{"start": 2, "end": 2, "text": "无效"}], style)


def test_burn_in_with_ffmpeg(tmp_path):
    """真实调用 ffmpeg libass + fontsdir 烧录中文 ASS，确认产出可播放视频（无 ffmpeg 则跳过）。"""
    ff = shutil.which("ffmpeg")
    if not ff:
        pytest.skip("ffmpeg 不可用")
    from app import subtitle_style as st
    ready = st.ensure_fonts()
    style = st.clean_style({"preset": "drama", "sizePct": 7.0})
    ass = st.to_ass([{"start": 0.05, "end": 0.9, "text": "夜色温柔，剑来！字幕烧录测试"}], style, 320, 180, title="烧录测试")
    ap = os.path.join(tempfile.gettempdir(), "miseva_test_burn.ass")
    out = os.path.join(tempfile.gettempdir(), "miseva_test_burn.mp4")
    try:
        with open(ap, "w", encoding="utf-8") as f:
            f.write(ass)
        vf = "subtitles=filename='%s':fontsdir='%s'" % (ap, st.fonts_dir())
        r = subprocess.run([ff, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x203040:s=320x180:d=1",
                            "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", out],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr[-300:]
        assert os.path.isfile(out) and os.path.getsize(out) > 1000
        pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", out],
                            capture_output=True, text=True, timeout=20)
        assert pr.stdout.strip().startswith("320,180")
        # 任何可用中文字体都没登记时给出明确状态（字体来自镜像内已有文件）
        assert any(ready.values()), "未找到任何可登记的中文字体"
    finally:
        for p in (ap, out):
            try:
                if os.path.isfile(p):
                    os.remove(p)
            except Exception:
                pass
