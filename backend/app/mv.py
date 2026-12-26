"""MV（整曲音乐视频）工作室后端：音频分析分段 → 在当前项目里落成普通 MV 段落 → 批量生成镜头提示词。

不另起炉灶：MV 段落就是项目里的普通镜头段（同一个 project / script / shots），
每段自动挂上整曲音频到资产卡 aud[0]；直接进导演台、短剧工作室、后期工作台、交付中心与剪辑导出。
"""
import json
import math
import os
import re
import subprocess
import time

from . import config as cfg, db

FFMPEG = "/usr/bin/ffmpeg"
FFPROBE = "/usr/bin/ffprobe"


def _audio(asset_id):
    a = db.one("SELECT id, name, path, project_id FROM assets WHERE id=?", (asset_id,))
    if not a or not str(a.get("path") or "").strip():
        raise RuntimeError("音频素材不存在或没有文件")
    p = os.path.join(cfg.ASSET_DIR, a["path"])
    if not os.path.isfile(p):
        p2 = str(a["path"])
        if os.path.isabs(p2) and os.path.isfile(p2):
            p = p2
        else:
            raise RuntimeError("音频文件不在本机")
    return p, a


def probe_duration(path):
    try:
        pr = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
                            capture_output=True, text=True, timeout=40)
        return round(float((pr.stdout or "0").strip() or 0), 3)
    except Exception:
        return 0.0


def analyze_audio(asset_id):
    """分析音频时长与自然切点（静音段端点），过长/过碎时按 ~18s 回退等分。"""
    path, a = _audio(asset_id)
    dur = probe_duration(path)
    if dur <= 1.0:
        raise RuntimeError("音频时长无效，无法分析")
    pts = []
    method = "even"
    try:
        pr = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-i", path, "-af", "silencedetect=noise=-32dB:d=0.35", "-f", "null", "-"],
                            capture_output=True, text=True, timeout=420)
        log = pr.stderr or ""
        pts = sorted(set(round(float(m.group(1)), 2) for m in re.finditer(r"silence_end:\s*([\d.]+)", log)
                           if 6 < float(m.group(1)) < dur - 6))
    except Exception:
        pts = []
    segs = []
    if len(pts) >= 2:
        b = [0.0] + pts + [dur]
        merged = []
        for i in range(len(b) - 1):
            s, e = b[i], b[i + 1]
            if merged and (e - merged[-1][0]) < 8:
                merged[-1] = (merged[-1][0], e)
            else:
                merged.append((s, e))
        segs2 = []
        for s, e in merged:
            if e - s > 36:
                k = int(math.ceil((e - s) / 24.0))
                step = (e - s) / k
                for j in range(k):
                    segs2.append((s + j * step, s + (j + 1) * step))
            else:
                segs2.append((s, e))
        segs = segs2
        method = "silence"
    if len(segs) < 2 or len(segs) > 24:
        k = max(1, int(math.ceil(dur / 18.0)))
        step = dur / k
        segs = [(i * step, (i + 1) * step) for i in range(k)]
        method = "even"
    out = [{"idx": i, "start": round(s, 2), "end": round(e, 2), "duration": round(max(1.0, e - s), 2)}
           for i, (s, e) in enumerate(segs, start=1)]
    return {"ok": True, "asset_id": asset_id, "name": a.get("name") or "", "duration": round(dur, 2),
            "segments": out, "count": len(out), "method": method}


def _fmt_t(sec):
    sec = max(0.0, float(sec or 0))
    return "%02d:%05.2f" % (int(sec // 60), sec % 60)


def create_mv(pid, body):
    """在当前项目（或新建项目）里创建 MV 分段：新 script + 每段一个 shots 行，自动挂上整曲音频。"""
    body = body if isinstance(body, dict) else {}
    pid = str(body.get("project_id") or pid or "").strip()
    asset_id = str(body.get("asset_id") or "").strip()
    if not asset_id:
        raise RuntimeError("请先选择一首音频素材")
    path, a = _audio(asset_id)
    dur = probe_duration(path)
    if dur <= 1.0:
        raise RuntimeError("音频时长无效")
    raw_segs = body.get("segments") if isinstance(body.get("segments"), list) and body.get("segments") else analyze_audio(asset_id)["segments"]
    clean = []
    for s in raw_segs[:30]:
        try:
            st = max(0.0, float(s.get("start") or 0))
            en = min(dur, max(st + 1.0, float(s.get("end") or 0)))
        except Exception:
            continue
        if en - st < 0.8:
            continue
        clean.append({"idx": 0, "start": round(st, 2), "end": round(en, 2), "duration": round(en - st, 2)})
    if not clean:
        raise RuntimeError("没有有效的音乐段落")
    for i, s in enumerate(clean, start=1):
        s["idx"] = i
    now = db.now()
    name = str(body.get("name") or (a.get("name") or "MV") + " · MV").strip()[:40]
    concept = str(body.get("concept") or "").strip()[:300]
    style = str(body.get("style") or "").strip()[:120]
    proj = db.one("SELECT * FROM projects WHERE id=?", (pid,)) if pid else None
    if not proj:
        pid = db.uid()
        db.execute("INSERT INTO projects(id,name,description,cover,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                   (pid, name, "MV · 整曲音乐视频", "", now, now))
    sid = db.uid()
    title = "MV · " + (concept[:16] if concept else (a.get("name") or "整曲")[:16])
    db.execute("INSERT INTO scripts(id,project_id,title,content,created_at,updated_at) VALUES(?,?,?,?,?,?)", (sid, pid, title, "", now, now))
    slots = {"img": [""] * 9, "aud": [asset_id, "", ""], "vid": ["", "", ""]}
    out_shots = []
    for s in clean:
        shid = db.uid()
        params = {"mv": True, "mvStart": s["start"], "mvEnd": s["end"], "workflow": "pika-h3-flex-t2v"}
        desc = ("MV 第 %02d 段 · %s–%s · %s；%s" % (s["idx"], _fmt_t(s["start"]), _fmt_t(s["end"]),
                ("主题：" + concept) if concept else "整曲音乐视频", ("风格：" + style) if style else "电影感")).strip("；")
        db.execute("INSERT INTO shots(id,project_id,script_id,segment_id,idx,title,duration,description,status,params,slots,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                   (shid, pid, sid, "", s["idx"], "音乐段落 %02d · %s–%s" % (s["idx"], _fmt_t(s["start"]), _fmt_t(s["end"])),
                    str(s["duration"]), desc, "idle", json.dumps(params, ensure_ascii=False), json.dumps(slots, ensure_ascii=False), now))
        out_shots.append({"id": shid, "idx": s["idx"], "title": "音乐段落 %02d" % s["idx"], "duration": s["duration"]})
    db.set_setting("mv_" + pid, {"asset_id": asset_id, "audio_name": a.get("name") or "", "duration": round(dur, 2),
                                 "segments": clean, "style": style, "concept": concept, "script_id": sid, "at": int(time.time() * 1000)})
    return {"ok": True, "project_id": pid, "script_id": sid, "count": len(out_shots), "shots": out_shots,
            "segments": clean, "audio": {"asset_id": asset_id, "name": a.get("name") or "", "duration": round(dur, 2)}}


def mv_status(pid):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise RuntimeError("项目不存在")
    mv = db.get_setting("mv_" + pid, {}) or {}
    sid = mv.get("script_id") or ""
    shots = db.query("SELECT id, idx, title, duration, prompt, status, params FROM shots WHERE project_id=? AND script_id=? ORDER BY idx", (pid, sid)) if sid else []
    script = db.one("SELECT id, title, project_id, updated_at FROM scripts WHERE id=?", (sid,)) if sid else None
    return {"ok": True, "project_id": pid, "mv": mv, "script": script, "shots": shots, "count": len(shots)}


async def generate_prompts(pid, script_id=""):
    """为 MV 各段批量生成英文镜头提示词（使用默认写作接口；逐段按时间范围与主题/风格生成）。"""
    from . import llm
    mv = db.get_setting("mv_" + pid, {}) or {}
    sid = script_id or mv.get("script_id") or ""
    shots = db.query("SELECT * FROM shots WHERE project_id=? AND script_id=? ORDER BY idx", (pid, sid)) if sid else []
    if not shots:
        raise RuntimeError("还没创建 MV 段落：请先分析音频并创建 MV 段落")
    provider, model = llm.resolve_llm()
    if not provider or not model:
        raise RuntimeError("还没配置写作模型：请先到「服务与接口 → 写作与分镜」设置默认写作接口")
    concept = mv.get("concept") or ""
    style = mv.get("style") or ""
    updated, errors = 0, []
    sys_msg = ("你是音乐视频（MV）导演与分镜师。根据整曲主题/风格与当前音乐段落的时间范围，写这一段的镜头画面英文提示词（用于文生视频模型）。"
               "要求：单段画面连贯、有镜头运动与光线氛围、与歌曲情绪匹配；只输出英文提示词正文，不要标题、解释或 Markdown。")
    for sh in shots:
        p = json.loads(sh.get("params") or "{}")
        st, en = p.get("mvStart"), p.get("mvEnd")
        user = ("整曲主题/概念：%s\n风格：%s\n整曲时长：%ss\n当前段落：第 %s 段，%s 秒 → %s 秒（%s 秒）\n"
                "请输出这一段的英文镜头提示词（60~110 个英文单词），包含主体、场景、光线、镜头运动与情绪。") % (
            concept or "（未填写：请围绕音乐氛围设定一个连贯的视觉主题）", style or "电影感", mv.get("duration") or "?",
            sh.get("idx"), st, en, sh.get("duration"))
        try:
            msg = await llm.chat_once_raw(provider, model, [{"role": "system", "content": sys_msg}, {"role": "user", "content": user}],
                                          temperature=0.7, max_tokens=520)
            text = str((msg or {}).get("content") or "").strip()
            text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text).strip()
            if not text:
                raise RuntimeError("模型没有返回内容")
            db.execute("UPDATE shots SET prompt=? WHERE id=?", (text[:4000], sh["id"]))
            updated += 1
        except Exception as e:
            errors.append({"idx": sh.get("idx"), "error": str(e)[:120]})
    if updated:
        db.execute("UPDATE projects SET updated_at=? WHERE id=?", (db.now(), pid))
    return {"ok": updated > 0, "updated": updated, "errors": errors, "script_id": sid, "count": len(shots), "provider": provider.get("name") or "", "model": model}
