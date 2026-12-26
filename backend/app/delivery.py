"""觅映交付中心（后端逻辑）：时间线、剪辑工程导出（EDL / FCPXML / Premiere XML / 剪映草稿）、
交付审计、开工准备度门禁、自动接尾帧。

原则：
- 时间线只认「已采用成片」（shots.params.chosenTakeId 或 chosen=1 的 done 版本）；
- 所有切点按整数帧累加，各导出格式切点完全一致；
- 审计与门禁只读不写（除显式触发的自动接尾帧）；
- 与项目 / 段 / 资产 / 关键帧表联动：接尾帧写 assets + shot_keyframes + shots.slots.img[0]。
"""
import io
import json
import os
import re
import subprocess
import time
import zipfile

from . import config as cfg, db

ASSET_DIR = cfg.ASSET_DIR
_PROBE_CACHE = {}
_FPS_TABLE = [
    (23.976, 1001, 24000, 24),
    (24, 100, 2400, 24),
    (25, 100, 2500, 25),
    (29.97, 1001, 30000, 30),
    (30, 100, 3000, 30),
    (50, 100, 5000, 50),
    (59.94, 1001, 60000, 60),
    (60, 100, 6000, 60),
]


# ---------------- 基础 helpers ----------------
def _jobj(v, default=None):
    if isinstance(v, (dict, list)):
        return v
    try:
        return json.loads(v) if v else (default if default is not None else {})
    except Exception:
        return default if default is not None else {}


def shot_params(shot):
    p = _jobj((shot or {}).get("params"), {})
    return p if isinstance(p, dict) else {}


def shot_slots(shot):
    s = _jobj((shot or {}).get("slots"), {})
    if not isinstance(s, dict):
        s = {}
    for k, n in (("img", 9), ("aud", 3), ("vid", 3)):
        arr = s.get(k) if isinstance(s.get(k), list) else []
        s[k] = (arr + [""] * n)[:n]
    return s


def _safe(v, n=40):
    return re.sub(r"[^\w\u4e00-\u9fff-]+", "_", str(v or ""))[:n].strip("_") or "untitled"


def safe_filename(v, n=60):
    s = re.sub(r'[\\/:*?"<>|\r\n]+', "_", str(v or "")).strip() or "觅映"
    return s[:n]


def _ensure_tables():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS shot_takes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, number INTEGER, asset_id TEXT DEFAULT '', file TEXT DEFAULT '', url TEXT DEFAULT '', source TEXT DEFAULT '', duration REAL DEFAULT 0, status TEXT DEFAULT 'pending', chosen INTEGER DEFAULT 0, starred INTEGER DEFAULT 0, shelved INTEGER DEFAULT 0, params TEXT DEFAULT '{}', prompt TEXT DEFAULT '', seed INTEGER DEFAULT 0, task_id TEXT DEFAULT '', error TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER)")
    except Exception:
        pass
    try:
        db.execute("CREATE TABLE IF NOT EXISTS shot_keyframes (id TEXT PRIMARY KEY, shot_id TEXT, project_id TEXT, take_id TEXT, t REAL DEFAULT 0, asset_id TEXT, active INTEGER DEFAULT 0, created_at INTEGER)")
        cols = [r.get("name") for r in db.query("PRAGMA table_info(shot_keyframes)")]
        if "kind" not in cols:
            db.execute("ALTER TABLE shot_keyframes ADD COLUMN kind TEXT DEFAULT 'start'")
    except Exception:
        pass


def scope(pid, script_id=""):
    """定位交付范围：指定剧本或项目最新剧本；返回 (script, shots)。"""
    script = None
    if script_id:
        script = db.one("SELECT id, title, project_id FROM scripts WHERE id=? AND project_id=?", (script_id, pid))
    if not script:
        script = db.one("SELECT s.id, s.title, s.project_id FROM scripts s WHERE s.project_id=? AND EXISTS(SELECT 1 FROM shots sh WHERE sh.script_id=s.id) ORDER BY s.updated_at DESC, s.rowid DESC LIMIT 1", (pid,))
    if not script:
        script = db.one("SELECT id, title, project_id FROM scripts WHERE project_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 1", (pid,))
    if script:
        shots = db.query("SELECT * FROM shots WHERE project_id=? AND script_id=? ORDER BY idx ASC, rowid ASC", (pid, script["id"])) or []
    else:
        shots = db.query("SELECT * FROM shots WHERE project_id=? ORDER BY idx ASC, rowid ASC", (pid,)) or []
    return script, shots


def chosen_take(shot):
    _ensure_tables()
    if not shot:
        return None
    sid = shot.get("id") or ""
    p = shot_params(shot)
    ch = str(p.get("chosenTakeId") or "").strip()
    take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (ch, sid)) if ch else None
    if not take:
        take = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 AND status='done' ORDER BY number DESC LIMIT 1", (sid,))
    return take


def media_path(take):
    """取已采用成片的真实文件路径（takes.file / takes.url / asset_id 三种来源）。"""
    if not take:
        return ""
    s = str(take.get("file") or "").strip()
    if s:
        if os.path.isabs(s) and os.path.isfile(s):
            return s
        p = os.path.join(ASSET_DIR, s)
        if os.path.isfile(p):
            return p
    u = str(take.get("url") or "").strip()
    if u.startswith("/media/"):
        try:
            base = os.path.realpath(ASSET_DIR)
            p = os.path.realpath(os.path.join(base, u[len("/media/"):]))
            if (p == base or p.startswith(base + os.sep)) and os.path.isfile(p):
                return p
        except Exception:
            pass
    aid = str(take.get("asset_id") or "").strip()
    if aid:
        a = db.one("SELECT path FROM assets WHERE id=?", (aid,))
        if a and a.get("path"):
            p = os.path.join(ASSET_DIR, a["path"])
            if os.path.isfile(p):
                return p
    return ""


def probe(path):
    """ffprobe 读取时长 / 宽高 / 帧率 / 音轨（按 mtime+size 缓存）。"""
    try:
        st = os.stat(path)
        key = (path, int(st.st_mtime), int(st.st_size))
    except Exception:
        return {"ok": False, "duration": 0.0, "width": 0, "height": 0, "fps": 0.0, "has_audio": False, "channels": 0, "sample_rate": 0, "error": "文件不存在"}
    if key in _PROBE_CACHE:
        return _PROBE_CACHE[key]
    info = {"ok": False, "duration": 0.0, "width": 0, "height": 0, "fps": 0.0, "has_audio": False, "channels": 0, "sample_rate": 0, "error": ""}
    try:
        pr = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
                            capture_output=True, text=True, timeout=40)
        d = json.loads(pr.stdout or "{}")
        fmt = d.get("format") or {}
        try:
            info["duration"] = round(float(fmt.get("duration") or 0), 3)
        except Exception:
            info["duration"] = 0.0
        for s in d.get("streams") or []:
            ct = s.get("codec_type")
            if ct == "video" and not info["width"] and s.get("width"):
                info["width"] = int(s.get("width") or 0)
                info["height"] = int(s.get("height") or 0)
                try:
                    fr = s.get("avg_frame_rate") or s.get("r_frame_rate") or "0/1"
                    a, b = [float(x) for x in str(fr).split("/")[:2]]
                    info["fps"] = round(a / b, 3) if b else 0.0
                except Exception:
                    pass
                info["ok"] = True
            elif ct == "audio":
                info["has_audio"] = True
                info["channels"] = int(s.get("channels") or 0)
                info["sample_rate"] = int(s.get("sample_rate") or 0)
    except Exception as e:
        info["error"] = str(e)[:120]
    if info["duration"] <= 0 and info["fps"] > 0:
        info["duration"] = 0.0
    _PROBE_CACHE[key] = info
    return info


def fps_info(fps):
    try:
        f = float(fps)
    except Exception:
        f = 0.0
    for real, fn, fd, nom in _FPS_TABLE:
        if abs(real - f) < 0.02:
            return {"fps": real, "num": fn, "den": fd, "nominal": nom}
    if 1 <= f <= 120 and abs(f - round(f)) < 0.01:
        n = int(round(f))
        return {"fps": float(n), "num": 1, "den": n, "nominal": n}
    return {"fps": 24.0, "num": 100, "den": 2400, "nominal": 24}


def _parse_dur(v):
    try:
        return float(str(v).replace("s", "").replace("秒", "").strip())
    except Exception:
        return 0.0


# ---------------- 时间线 ----------------
def timeline(pid, script_id="", accepted_only=False):
    """按段顺序用已采用成片排时间线，切点按整数帧累加。"""
    _ensure_tables()
    script, shots = scope(pid, script_id)
    proj = db.one("SELECT name FROM projects WHERE id=?", (pid,)) or {}
    raw = []
    skipped = []
    base_fps = 0.0
    for s in shots:
        take = chosen_take(s)
        if not take or str(take.get("status") or "") != "done" or not (take.get("url") or take.get("file") or take.get("asset_id")):
            skipped.append({"shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "", "reason": "还没有已采用成片"})
            continue
        if accepted_only and str(shot_params(s).get("review") or "pending") != "accepted":
            skipped.append({"shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "", "reason": "成片未通过审核"})
            continue
        path = media_path(take)
        if not path:
            skipped.append({"shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "", "reason": "成片文件不在本机"})
            continue
        pr = probe(path)
        dur = float(take.get("duration") or 0) or float(pr.get("duration") or 0)
        if dur <= 0.05:
            skipped.append({"shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "", "reason": "成片时长无效"})
            continue
        if not base_fps and pr.get("fps"):
            base_fps = pr["fps"]
        raw.append({
            "shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "",
            "take_id": take.get("id"), "take_number": take.get("number"),
            "file": path, "url": "/media/" + os.path.relpath(path, ASSET_DIR).replace(os.sep, "/") if path.startswith(os.path.realpath(ASSET_DIR)) else (take.get("url") or ""),
            "duration": round(dur, 3), "width": int(pr.get("width") or 0), "height": int(pr.get("height") or 0),
            "fps": float(pr.get("fps") or 0), "has_audio": bool(pr.get("has_audio")),
            "channels": int(pr.get("channels") or 0), "sample_rate": int(pr.get("sample_rate") or 48000),
            "dialogue": (s.get("dialogue") or "").strip(), "prompt": (s.get("prompt") or "").strip(),
        })
    fps = base_fps or 24.0
    fi = fps_info(fps)
    at = 0
    for i, c in enumerate(raw):
        frames = max(1, int(round(float(c["duration"]) * fi["fps"])))
        c.update({"index": i + 1, "frames": frames, "start_frame": at, "end_frame": at + frames})
        at += frames
    width = next((c["width"] for c in raw if c.get("width")), 0) or 1920
    height = next((c["height"] for c in raw if c.get("height")), 0) or 1080
    return {
        "project_id": pid, "project_name": proj.get("name") or "",
        "script_id": (script or {}).get("id") or "", "title": (script or {}).get("title") or proj.get("name") or "时间线",
        "fps": fi["fps"], "nominal": fi["nominal"], "frame_num": fi["num"], "frame_den": fi["den"],
        "width": width, "height": height,
        "total_frames": at, "total_duration": round(at / fi["fps"], 3) if fi["fps"] else 0.0,
        "clips": raw, "skipped": skipped,
        "generated_at": int(time.time() * 1000),
    }


def _timecode(frames, nominal, start_hour=0):
    f = max(0, int(round(frames)))
    nom = max(1, int(nominal))
    total = f + start_hour * 3600 * nom
    return "%02d:%02d:%02d:%02d" % (total // (3600 * nom), (total % (3600 * nom)) // (60 * nom), (total % (60 * nom)) // nom, total % nom)


def _xml_esc(s):
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _file_uri(p):
    from urllib.parse import quote
    path = str(p or "").replace("\\", "/")
    if not path.startswith("/"):
        path = "/" + path
    return "file://" + quote(path)


def to_edl(tl):
    """CMX3600 EDL：录制时间码从 01:00:00:00 起，每段一条事件。"""
    nom = tl.get("nominal") or 24
    lines = ["TITLE: " + safe_filename(tl.get("title") or "时间线"), "FCM: NON-DROP FRAME", ""]
    for c in tl.get("clips") or []:
        n = "%03d" % c["index"]
        track = "B" if c.get("has_audio") else "V"
        tc = [_timecode(0, nom), _timecode(c["frames"], nom), _timecode(c["start_frame"], nom, 1), _timecode(c["end_frame"], nom, 1)]
        lines.append("%s  AX       %s     C        %s" % (n, track, " ".join(tc)))
        lines.append("* FROM CLIP NAME: " + safe_filename("_".join([x for x in [str(c.get("idx") or "").zfill(2), c.get("title") or ""] if x])))
        if c.get("file"):
            lines.append("* SOURCE FILE: " + c["file"])
        lines.append("")
    return "\r\n".join(lines)


def to_fcpxml(tl):
    """FCPXML 1.9（达芬奇 / Final Cut）。"""
    fi = fps_info(tl.get("fps"))
    rat = lambda f: "%d/%ds" % (int(f) * fi["num"], fi["den"])
    total = tl.get("total_frames") or 0
    out = ['<?xml version="1.0" encoding="UTF-8"?>', "<!DOCTYPE fcpxml>", '<fcpxml version="1.9">', "  <resources>"]
    out.append('    <format id="r1" name="FFVideoFormat%dp%d" frameDuration="%d/%ds" width="%d" height="%d"/>' % (
        tl.get("height") or 1080, fi["nominal"], fi["num"], fi["den"], tl.get("width") or 1920, tl.get("height") or 1080))
    for i, c in enumerate(tl.get("clips") or []):
        dur = max(1, int(round(float(c.get("duration") or 0) * fi["fps"])))
        au = ' audioSources="1" audioChannels="%d" audioRate="%d"' % (c.get("channels") or 2, c.get("sample_rate") or 48000) if c.get("has_audio") else ""
        out.append('    <asset id="a%d" name="%s" start="0s" duration="%s" hasVideo="1" hasAudio="%d" format="r1"%s>' % (
            i + 1, _xml_esc(safe_filename(c.get("title") or ("shot%d" % (i + 1)))), rat(dur), 1 if c.get("has_audio") else 0, au))
        out.append('      <media-rep kind="original-media" src="%s"/>' % _xml_esc(_file_uri(c.get("file"))))
        out.append("    </asset>")
    out += ["  </resources>", "  <library>", '    <event name="%s">' % _xml_esc(tl.get("title") or "觅映"), '      <project name="%s">' % _xml_esc(tl.get("title") or "时间线"),
            '        <sequence format="r1" duration="%s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">' % rat(total), "          <spine>"]
    for i, c in enumerate(tl.get("clips") or []):
        out.append('            <asset-clip name="%s" ref="a%d" offset="%s" duration="%s" start="0s" tcFormat="NDF"/>' % (
            _xml_esc(safe_filename(c.get("title") or ("shot%d" % (i + 1)))), i + 1, rat(c["start_frame"]), rat(c["frames"])))
    out += ["          </spine>", "        </sequence>", "      </project>", "    </event>", "  </library>", "</fcpxml>", ""]
    return "\n".join(out)


def to_premiere_xml(tl):
    """Premiere Pro 可导入的 Final Cut Pro 7 XML（xmeml v4）。"""
    fi = fps_info(tl.get("fps"))
    rate = "<rate><timebase>%d</timebase><ntsc>%s</ntsc></rate>" % (fi["nominal"], "TRUE" if fi["den"] == 1001 else "FALSE")
    timecode = "<timecode>%s<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>" % rate
    w, h = tl.get("width") or 1920, tl.get("height") or 1080
    picture = "<samplecharacteristics>%s<width>%d</width><height>%d</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>" % (rate, w, h)
    sound = "<samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics>"
    video_items, audio_items = [], []
    for i, c in enumerate(tl.get("clips") or []):
        cid = c["index"]
        name = _xml_esc(safe_filename(c.get("title") or ("shot%d" % (i + 1))))
        src_frames = max(1, int(round(float(c.get("duration") or 0) * fi["fps"])))
        link_v = '<link><linkclipref>clip-%d-v</linkclipref><mediatype>video</mediatype><trackindex>1</trackindex><clipindex>%d</clipindex></link>' % (cid, i + 1)
        link_a = ('<link><linkclipref>clip-%d-a</linkclipref><mediatype>audio</mediatype><trackindex>1</trackindex><clipindex>%d</clipindex></link>' % (cid, i + 1)) if c.get("has_audio") else ""
        file_xml = ('<file id="file-%d"><name>%s</name><pathurl>%s</pathurl>%s<duration>%d</duration>%s<media><video>%s</video>%s</media></file>' % (
            cid, name, _xml_esc(_file_uri(c.get("file"))), rate, src_frames, timecode, picture,
            ("<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>%d</channelcount></audio>" % (c.get("channels") or 2)) if c.get("has_audio") else ""))
        video_items.append('<clipitem id="clip-%d-v"><name>%s</name><enabled>TRUE</enabled><duration>%d</duration>%s<start>%d</start><end>%d</end><in>0</in><out>%d</out>%s%s</clipitem>' % (
            cid, name, src_frames, rate, c["start_frame"], c["end_frame"], src_frames, file_xml, link_v + link_a))
        if c.get("has_audio"):
            audio_items.append('<clipitem id="clip-%d-a"><name>%s</name><enabled>TRUE</enabled><duration>%d</duration>%s<start>%d</start><end>%d</end><in>0</in><out>%d</out><file id="file-%d"/><sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>%s</clipitem>' % (
                cid, name, src_frames, rate, c["start_frame"], c["end_frame"], src_frames, cid, link_v + link_a))
    out = ['<?xml version="1.0" encoding="UTF-8"?>', "<!DOCTYPE xmeml>", '<xmeml version="4"><sequence id="sequence-1">',
           "<name>%s</name><duration>%d</duration>%s%s" % (_xml_esc(tl.get("title") or "时间线"), tl.get("total_frames") or 0, rate, timecode),
           "<media><video><format>%s</format><track>%s<enabled>TRUE</enabled><locked>FALSE</locked></track></video>" % (picture, "\n".join(video_items)),
           "<audio><numOutputChannels>2</numOutputChannels><format>%s</format><track>%s<enabled>TRUE</enabled><locked>FALSE</locked></track></audio>" % (sound, "\n".join(audio_items)),
           "</media></sequence></xmeml>", ""]
    return "\n".join(out)


def _timeline_cues(tl):
    """按成片时间轴把每段台词拆成字幕 cue（与交付时间线严格对齐）。"""
    cues = []
    for c in tl.get("clips") or []:
        dlg = str(c.get("dialogue") or "").strip()
        if not dlg:
            continue
        parts = [x.strip() for x in re.split(r"[\r\n]+|(?<=[。！？!?])", dlg) if x.strip()]
        if not parts:
            continue
        base = c["start_frame"] / (tl.get("fps") or 24)
        dur = c["frames"] / (tl.get("fps") or 24)
        step = dur / len(parts)
        for i, txt in enumerate(parts):
            cues.append({"start": round(base + i * step, 3), "end": round(base + (i + 1) * step, 3), "text": txt})
    return cues


def to_srt(cues):
    def fmt(t):
        ms = int(round(max(0, t) * 1000))
        return "%02d:%02d:%02d,%03d" % (ms // 3600000, (ms % 3600000) // 60000, (ms % 60000) // 1000, ms % 1000)
    out = []
    for i, c in enumerate(cues or []):
        out.append("%d\n%s --> %s\n%s\n" % (i + 1, fmt(c["start"]), fmt(c["end"]), c["text"]))
    return "\n".join(out)


def to_jianying_draft(tl, cues=None):
    """剪映 / CapCut 草稿（draft_content.json + draft_meta_info.json），微秒时间轴。"""
    fps = float(tl.get("fps") or 24)
    frame_us = 1_000_000 / fps
    now_sec = int(time.time())
    draft_id = "miseva-%d" % now_sec
    videos, video_segs = [], []
    for c in tl.get("clips") or []:
        us = max(1, int(round(c["frames"] * frame_us)))
        videos.append({
            "id": "mat-v-%d" % c["index"], "type": "video", "path": c.get("file") or "",
            "material_name": safe_filename("%02d_%s" % (c["index"], c.get("title") or "")),
            "width": c.get("width") or tl.get("width") or 1920, "height": c.get("height") or tl.get("height") or 1080,
            "fps": fps, "duration": us,
        })
        video_segs.append({
            "id": "seg-v-%d" % c["index"], "material_id": "mat-v-%d" % c["index"],
            "source_timerange": {"start": 0, "duration": us},
            "target_timerange": {"start": int(round(c["start_frame"] * frame_us)), "duration": us},
            "volume": 1 if c.get("has_audio") else 0.0,
        })
    texts, text_segs = [], []
    for i, cue in enumerate(cues or []):
        s_us = max(0, int(round(cue["start"] * 1_000_000)))
        d_us = max(1000, int(round((cue["end"] - cue["start"]) * 1_000_000)))
        mid = "mat-t-%d" % (i + 1)
        texts.append({"id": mid, "type": "text", "content": json.dumps({"text": cue["text"], "styles": [{"fill": {"content": {"render_type": "solid", "solid": {"color": [1, 1, 1]}}}}]}, ensure_ascii=False)})
        text_segs.append({"id": "seg-t-%d" % (i + 1), "material_id": mid, "target_timerange": {"start": s_us, "duration": d_us}})
    total_us = int(round((tl.get("total_frames") or 0) * frame_us))
    tracks = [{"id": "track-video-main", "type": "video", "segments": video_segs}]
    if text_segs:
        tracks.append({"id": "track-text-main", "type": "text", "segments": text_segs})
    w, h = tl.get("width") or 1920, tl.get("height") or 1080
    draft_content = {
        "id": draft_id, "name": tl.get("title") or "觅映时间线", "version": 360000, "fps": fps, "duration": total_us,
        "canvas_config": {"width": w, "height": h, "ratio": "%d:%d" % (w, h)},
        "materials": {"videos": videos, "audios": [], "texts": texts},
        "tracks": tracks,
    }
    draft_meta = {"draft_id": draft_id, "draft_name": tl.get("title") or "觅映时间线", "tm_draft_create": now_sec * 1_000_000,
                  "tm_draft_modified": now_sec * 1_000_000, "tm_duration": total_us}
    return {"draft_content": draft_content, "draft_meta_info": draft_meta}


def _import_guide(tl, formats, has_media=False):
    lines = [
        "觅映 Miseva · 剪辑包使用指南",
        "时间线：%s（%d 段 · %.1fs · %sfps · %dx%d）" % (tl.get("title") or "", len(tl.get("clips") or []), tl.get("total_duration") or 0, tl.get("fps"), tl.get("width"), tl.get("height")),
        "切点按整数帧累加：EDL / FCPXML / Premiere XML / 剪映草稿的每个切点完全一致，不会越往后越飘。",
        "",
        "1) 先解压整个 ZIP 到同一文件夹" + ("；成片文件在 media/ 目录（按 01_标题.mp4 命名）。" if has_media else "；本包不含成片文件（可勾选「包含成片文件」重新导出，或自行把各段成片放到 media/ 并保持文件名）。"),
        "2) Premiere Pro：文件 → 导入 → 选择 Premiere.xml；若提示媒体离线，点「链接媒体」定位到 media/ 文件夹。",
        "3) 达芬奇：剪辑页 → 文件 → 导入 → 时间线 → 选择 timeline.fcpxml；Final Cut Pro：文件 → 导入 → XML。",
        "4) 剪映 / CapCut（实验格式）：把 jianying-draft 整个文件夹复制到剪映草稿目录（草稿名「%s」）；若素材离线请重新链接到 media/。" % (tl.get("title") or "觅映"),
        "5) timeline.edl（CMX3600）是通用备用剪辑表：不含独立音轨，源时间码从 0 起、录制时间码从 01:00:00:00 起。",
        "6) subtitles.srt 按本工程时间线（成片实际时长）生成，从第一帧开始放置；若成片已烧录字幕请勿重复导入。",
    ]
    return "\r\n".join(lines) + "\r\n"


def export_pack(tl, fmt, include_media=False):
    """生成导出文件：返回 (bytes, filename, media_type)。"""
    title = safe_filename(tl.get("title") or "觅映时间线")
    cues = _timeline_cues(tl)
    fmt = (fmt or "zip").lower()
    if fmt == "edl":
        return to_edl(tl).encode("utf-8"), title + ".edl", "text/plain; charset=utf-8"
    if fmt == "fcpxml":
        return to_fcpxml(tl).encode("utf-8"), title + ".fcpxml", "application/xml; charset=utf-8"
    if fmt == "premiere":
        return to_premiere_xml(tl).encode("utf-8"), title + "-Premiere.xml", "application/xml; charset=utf-8"
    if fmt == "srt":
        return to_srt(cues).encode("utf-8-sig"), title + ".srt", "text/plain; charset=utf-8"
    if fmt == "jianying":
        dj = to_jianying_draft(tl, cues)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("draft_content.json", json.dumps(dj["draft_content"], ensure_ascii=False, indent=1))
            z.writestr("draft_meta_info.json", json.dumps(dj["draft_meta_info"], ensure_ascii=False, indent=1))
            z.writestr("使用说明.txt", _import_guide(tl, {"jianying"}, False))
        return buf.getvalue(), title + "-剪映草稿.zip", "application/zip"
    # zip：全套工程 + 字幕 + 清单（可选带成片文件）
    buf = io.BytesIO()
    dj = to_jianying_draft(tl, cues)
    manifest = {
        "title": tl.get("title"), "fps": tl.get("fps"), "width": tl.get("width"), "height": tl.get("height"),
        "total_frames": tl.get("total_frames"), "total_duration": tl.get("total_duration"),
        "clips": [{"index": c["index"], "shot_id": c["shot_id"], "idx": c.get("idx"), "title": c.get("title"), "take_id": c.get("take_id"),
                   "take_number": c.get("take_number"), "file": c.get("file"), "duration": c.get("duration"),
                   "start_frame": c.get("start_frame"), "end_frame": c.get("end_frame")} for c in tl.get("clips") or []],
        "skipped": tl.get("skipped") or [],
    }
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("timeline.edl", to_edl(tl))
        z.writestr("timeline.fcpxml", to_fcpxml(tl))
        z.writestr("Premiere.xml", to_premiere_xml(tl))
        z.writestr("jianying-draft/draft_content.json", json.dumps(dj["draft_content"], ensure_ascii=False, indent=1))
        z.writestr("jianying-draft/draft_meta_info.json", json.dumps(dj["draft_meta_info"], ensure_ascii=False, indent=1))
        z.writestr("subtitles.srt", to_srt(cues))
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=1))
        z.writestr("README.txt", _import_guide(tl, {"edl", "fcpxml", "premiere", "jianying"}, bool(include_media)))
        if include_media:
            for c in tl.get("clips") or []:
                fp = c.get("file") or ""
                if fp and os.path.isfile(fp):
                    arc = "media/%02d_%s" % (c["index"], safe_filename(c.get("title") or "clip") + os.path.splitext(fp)[1])
                    z.write(fp, arc, compress_type=zipfile.ZIP_STORED)
    return buf.getvalue(), title + "-剪辑包.zip", "application/zip"


# ---------------- 交付审计 ----------------
def audit(pid, script_id=""):
    """逐段审计已采用成片：缺成片 / 文件缺失 / 时长 / 分辨率 / 音轨 / 过期提示。"""
    _ensure_tables()
    script, shots = scope(pid, script_id)
    rows = []
    errors = warnings = 0
    total_dur = 0.0
    sizes = {}
    # 第一遍取尺寸众数，便于判断分辨率不一致
    for s in shots:
        take = chosen_take(s)
        if take:
            p = media_path(take)
            if p:
                pr = probe(p)
                if pr.get("ok") and pr.get("width"):
                    k = "%dx%d" % (pr["width"], pr["height"])
                    sizes[k] = sizes.get(k, 0) + 1
    main_size = max(sizes.items(), key=lambda kv: kv[1])[0] if sizes else ""
    step = 0
    for i, s in enumerate(shots):
        step += 1
        p = shot_params(s)
        take = chosen_take(s)
        issues = []
        facts = {"duration": 0.0, "width": 0, "height": 0, "fps": 0.0, "has_audio": False, "file": ""}
        if not take or str(take.get("status") or "") != "done":
            issues.append({"level": "error", "code": "no_take", "message": "还没有已采用成片（先在「试拍与补拍 → 选片对比」里采用一版）"})
        else:
            fp = media_path(take)
            if not fp:
                issues.append({"level": "error", "code": "no_file", "message": "成片文件不在本机（可能已被清理），请重新出片或检查素材文件"})
            else:
                pr = probe(fp)
                facts.update({"duration": pr.get("duration") or 0.0, "width": pr.get("width") or 0, "height": pr.get("height") or 0,
                              "fps": pr.get("fps") or 0.0, "has_audio": bool(pr.get("has_audio")), "file": fp})
                if not pr.get("ok"):
                    issues.append({"level": "error", "code": "bad_file", "message": "成片无法解析（ffprobe 失败）：" + (pr.get("error") or "文件损坏")})
                else:
                    dur = float(facts["duration"] or 0)
                    if dur <= 0.2:
                        issues.append({"level": "error", "code": "zero_duration", "message": "成片时长无效（%.2fs）" % dur})
                    total_dur += dur
                    if not facts["has_audio"]:
                        issues.append({"level": "warn", "code": "no_audio", "message": "成片没有音轨（若为无声片段可忽略）"})
                    if main_size and facts["width"] and ("%dx%d" % (facts["width"], facts["height"])) != main_size:
                        issues.append({"level": "warn", "code": "size_mismatch", "message": "分辨率 %dx%d 与本集主画幅 %s 不一致" % (facts["width"], facts["height"], main_size)})
        vs = str(s.get("video_stale") or "").strip()
        if vs:
            issues.append({"level": "warn", "code": "video_stale", "message": "成片需更新：" + vs[:80]})
        locked = str(p.get("lockedPrompt") or "").strip()
        if locked and str(s.get("prompt") or "").strip() and locked != str(s.get("prompt") or "").strip():
            issues.append({"level": "warn", "code": "prompt_changed", "message": "提示词锁稿后被改动，建议复核成片"})
        # 段缝：同集第 2 段起，没有首帧/参考图也没有接尾帧 → 提示
        sl = shot_slots(s)
        if i > 0 and not any(sl.get("img") or []):
            issues.append({"level": "info", "code": "no_start_ref", "message": "本段没有绑定首帧/参考图，注意与上段衔接（可用「自动接尾帧」）"})
        errs = sum(1 for x in issues if x["level"] == "error")
        warns = sum(1 for x in issues if x["level"] == "warn")
        errors += errs
        warnings += warns
        rows.append({
            "shot_id": s.get("id"), "idx": s.get("idx"), "title": s.get("title") or "",
            "take_id": (take or {}).get("id"), "take_number": (take or {}).get("number"),
            "url": "/api/shots/%s/thumb?take_id=%s&t=0.1" % (s.get("id"), (take or {}).get("id") or "") if take else "",
            "facts": facts, "issues": issues, "errors": errs, "warnings": warns,
            "status": "ok" if errs == 0 and warns == 0 else ("error" if errs else "warn"),
            "review": p.get("review") or "pending",
        })
    return {
        "project_id": pid, "script_id": (script or {}).get("id") or "", "title": (script or {}).get("title") or "",
        "ok": errors == 0, "total": len(rows), "errors": errors, "warnings": warnings,
        "main_size": main_size, "total_duration": round(total_dur, 3), "rows": rows,
        "checked_at": int(time.time() * 1000),
    }


# ---------------- 项目制作设置（自动接尾帧 / 人工确认门禁） ----------------
def prod_settings(pid):
    d = db.get_setting("prod_" + str(pid), {}) or {}
    if not isinstance(d, dict):
        d = {}
    return {
        "project_id": pid,
        "autoTail": bool(d.get("autoTail", False)),
        "consistency": bool(d.get("consistency", False)),
        "costAck": bool(d.get("costAck", False)),
        "updatedAt": int(d.get("updatedAt") or 0),
    }


def save_prod_settings(pid, patch):
    cur = db.get_setting("prod_" + str(pid), {}) or {}
    if not isinstance(cur, dict):
        cur = {}
    for k in ("autoTail", "consistency", "costAck"):
        if k in (patch or {}):
            cur[k] = bool(patch.get(k))
    cur["updatedAt"] = int(time.time() * 1000)
    db.set_setting("prod_" + str(pid), cur)
    return prod_settings(pid)


# ---------------- 开工准备度门禁（G1–G7） ----------------
def _need_frames(params):
    """按工作流参数推断本段需要的图片帧位数量（0=文生视频无需参考图）。"""
    text = " ".join(str(x or "") for x in (params.get("workflow"), params.get("workflowId"), params.get("outlet"), params.get("videoWorkflow"))).lower()
    if any(k in text for k in ("t2v", "t2va", "文生视频", "text2video")):
        return 0
    if any(k in text for k in ("flf", "首尾帧", "first_last", "firstlast")):
        return 2
    return 1


def readiness(pid, script_id=""):
    """准备档（只读、零计费）：按 G1–G7 评估每一段是否具备开工条件。"""
    _ensure_tables()
    prod = prod_settings(pid)
    script, shots = scope(pid, script_id)
    au = audit(pid, (script or {}).get("id") or script_id)
    au_map = {r["shot_id"]: r for r in au.get("rows") or []}
    rows = []
    counts = {"ok": 0, "warn": 0, "bad": 0, "manual": 0, "wait": 0}
    ready = 0
    for i, s in enumerate(shots):
        p = shot_params(s)
        sl = shot_slots(s)
        sid = s.get("id")
        prompt = str(s.get("prompt") or "").strip()
        imgs = [x for x in (sl.get("img") or []) if x]
        dur = _parse_dur(s.get("duration"))
        gates = []

        # G1 提示词正文
        gates.append({"key": "prompt", "name": "提示词", "status": "ok" if prompt else "bad",
                      "note": "已填写（%d 字）" % len(prompt) if prompt else "还没有英文提示词，先去导演台/短剧工作室生成或填写"})

        # G2 帧位 / 参考图
        need = _need_frames(p)
        if need == 0:
            gates.append({"key": "frames", "name": "帧位", "status": "ok", "note": "文生视频无需参考图"})
        elif len(imgs) >= need:
            gates.append({"key": "frames", "name": "帧位", "status": "ok", "note": "已绑定 %d 张参考图（需要 %d）" % (len(imgs), need)})
        else:
            # 看上一段是否可自动接尾帧
            prev = db.one("SELECT * FROM shots WHERE script_id=? AND idx<? ORDER BY idx DESC LIMIT 1", (s.get("script_id"), s.get("idx") or 0))
            prev_take = chosen_take(prev) if prev else None
            hint = "已绑 %d 张，还需要 %d 张" % (len(imgs), need - len(imgs))
            if prev_take and not imgs:
                hint += "；可「自动接上段尾帧」补齐首帧"
            gates.append({"key": "frames", "name": "帧位", "status": "warn", "note": hint})

        # G3 时长
        if dur <= 0:
            gates.append({"key": "duration", "name": "时长", "status": "warn", "note": "本段时长未设置（按工作流默认）"})
        elif dur > 60:
            gates.append({"key": "duration", "name": "时长", "status": "warn", "note": "时长 %.1fs 偏长，确认工作流上限" % dur})
        else:
            gates.append({"key": "duration", "name": "时长", "status": "ok", "note": "%.1fs" % dur})

        # G4 段缝衔接（同集第 2 段起）
        if i == 0:
            gates.append({"key": "seam", "name": "段缝", "status": "ok", "note": "首段独立起镜"})
        else:
            tail_from = (p.get("tailFrom") if isinstance(p.get("tailFrom"), dict) else None)
            cont = bool(tail_from or any(sl.get("img") or []))
            if cont:
                gates.append({"key": "seam", "name": "段缝", "status": "ok",
                              "note": ("已承接上段尾帧" if tail_from else "已绑定首帧/参考图")})
            else:
                prev = db.one("SELECT * FROM shots WHERE script_id=? AND idx<? ORDER BY idx DESC LIMIT 1", (s.get("script_id"), s.get("idx") or 0))
                prev_take = chosen_take(prev) if prev else None
                if prod.get("autoTail") and prev_take:
                    gates.append({"key": "seam", "name": "段缝", "status": "ok", "note": "自动接尾帧已开启，上段成片可承接（执行「整集自动接尾帧」）"})
                else:
                    gates.append({"key": "seam", "name": "段缝", "status": "warn",
                                  "note": "还没有承接上段尾帧/首帧，注意连续性" + ("（可在交付中心开启自动接尾帧）" if not prod.get("autoTail") else "")})

        # G5 一致性确认（人工）
        gates.append({"key": "consistency", "name": "一致性确认", "status": "ok" if prod.get("consistency") else "manual",
                      "note": "已确认角色/场景一致性" if prod.get("consistency") else "人工项：在交付中心确认后勾选"})

        # G6 计费确认（人工）
        gates.append({"key": "cost", "name": "计费确认", "status": "ok" if prod.get("costAck") else "manual",
                      "note": "已确认云端计费" if prod.get("costAck") else "人工项：云端出片前在交付中心勾选"})

        # G7 成片校验
        ar = au_map.get(sid) or {}
        if not ar.get("take_id"):
            gates.append({"key": "output", "name": "成片校验", "status": "wait", "note": "待出片"})
        elif ar.get("errors"):
            gates.append({"key": "output", "name": "成片校验", "status": "bad", "note": "已采用成片有问题：%d 项错误" % ar["errors"], })
        else:
            gates.append({"key": "output", "name": "成片校验", "status": "ok", "note": "已采用成片通过校验" + ("（%d 项提醒）" % ar["warnings"] if ar.get("warnings") else "")})

        for g in gates:
            counts[g["status"]] = counts.get(g["status"], 0) + 1
        blocked = any(g["status"] == "bad" for g in gates)
        if not blocked and all(g["status"] in ("ok", "manual") for g in gates):
            ready += 1
        rows.append({
            "shot_id": sid, "idx": s.get("idx"), "title": s.get("title") or "",
            "status": "blocked" if blocked else ("ready" if all(g["status"] in ("ok", "skip") for g in gates) else "pending"),
            "gates": gates,
        })
    return {
        "project_id": pid, "script_id": (script or {}).get("id") or "", "title": (script or {}).get("title") or "",
        "production": prod, "total": len(shots), "ready": ready,
        "blocked": sum(1 for r in rows if r["status"] == "blocked"),
        "gate_counts": counts, "rows": rows, "audit": {"ok": au.get("ok"), "errors": au.get("errors"), "warnings": au.get("warnings")},
        "checked_at": int(time.time() * 1000),
    }


# ---------------- 自动接尾帧 ----------------
def _extract_last_frame(src, dur, out_full):
    seek = max(0.0, float(dur) - 0.12)
    tmp = out_full + ".tmp.jpg"
    ok = False
    try:
        pr = subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", "%.2f" % seek, "-i", src,
                             "-frames:v", "1", "-q:v", "2", tmp], capture_output=True, timeout=40)
        ok = pr.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 500
    except Exception:
        ok = False
    if not ok:
        try:
            if os.path.isfile(tmp):
                os.remove(tmp)
        except Exception:
            pass
        raise RuntimeError("尾帧提取失败（ffmpeg）")
    try:
        os.replace(tmp, out_full)
    except Exception:
        pass
    return round(seek, 2)


def auto_tail_for(sid, force=False):
    """给某一段自动接上一段已采用成片的尾帧（写入资产 + 关键帧 + 图1 起始图）。"""
    _ensure_tables()
    shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not shot:
        return {"ok": False, "error": "镜头不存在"}
    script_id = shot.get("script_id") or ""
    idx = shot.get("idx") or 0
    prev = db.one("SELECT * FROM shots WHERE script_id=? AND idx<? ORDER BY idx DESC LIMIT 1", (script_id, idx)) if script_id else None
    if not prev:
        return {"ok": False, "skipped": True, "reason": "首段无需接尾帧"}
    ptake = chosen_take(prev)
    if not ptake or str(ptake.get("status") or "") != "done":
        return {"ok": False, "skipped": True, "reason": "上一段还没有已采用成片"}
    psrc = media_path(ptake)
    if not psrc:
        return {"ok": False, "skipped": True, "reason": "上一段成片文件不在本机"}
    pr = probe(psrc)
    pdur = float(ptake.get("duration") or 0) or float(pr.get("duration") or 0)
    if pdur <= 0.3:
        return {"ok": False, "skipped": True, "reason": "上一段成片时长无效"}

    p = shot_params(shot)
    if (p.get("tailFrom") if isinstance(p.get("tailFrom"), dict) else None):
        p.pop("tailFrom", None)
    sl = shot_slots(shot)
    cur0 = (sl.get("img") or [""])[0]
    is_auto = isinstance(p.get("tailFrom"), dict) or bool(p.get("startFrameAuto"))
    if cur0 and not force and not is_auto:
        return {"ok": False, "skipped": True, "reason": "本段已手动设置了首帧/图1，未覆盖（如需替换请勾选强制）"}

    pid = shot.get("project_id") or "common"
    rel = os.path.join(pid, "tailframes", "tail_%s_%d.jpg" % (_safe(sid), int(time.time() * 1000)))
    full = os.path.join(ASSET_DIR, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    seek = _extract_last_frame(psrc, pdur, full)
    from .common import add_asset as _add_asset
    name = ((prev.get("title") or "上段")[:12] + " · 尾帧 %.2fs.jpg" % seek)
    aid = _add_asset(pid, "image", name, rel, "自动接尾帧：取自上一段已采用成片尾帧，用作本段起始图/首帧",
                     {"kind": "tailframe", "shot_id": sid, "from_shot_id": prev.get("id"), "from_take_id": ptake.get("id"), "t": seek})
    now = int(time.time())
    db.execute("UPDATE shot_keyframes SET active=0 WHERE shot_id=?", (sid,))
    kid = db.uid()
    db.execute("INSERT INTO shot_keyframes(id,shot_id,project_id,take_id,t,asset_id,active,created_at,kind) VALUES(?,?,?,?,?,?,?,?,?)",
               (kid, sid, pid, ptake.get("id") or "", seek, aid, 1, now, "tail"))
    imgs = [aid] + [x for x in (sl.get("img") or []) if x and x != aid]
    sl["img"] = (imgs + [""] * 9)[:9]
    p["tailFrom"] = {"shot_id": prev.get("id"), "take_id": ptake.get("id"), "t": seek, "asset_id": aid, "at": now}
    p["startFrameAuto"] = True
    db.execute("UPDATE shots SET slots=?, params=? WHERE id=?", (json.dumps(sl, ensure_ascii=False), json.dumps(p, ensure_ascii=False), sid))
    return {"ok": True, "shot_id": sid, "asset_id": aid, "url": "/media/" + rel.replace(os.sep, "/"), "keyframe_id": kid,
            "slots": sl, "from": {"shot_id": prev.get("id"), "title": prev.get("title") or "", "take_id": ptake.get("id"), "t": seek}}


def auto_tail_all(pid, script_id="", force=False):
    """整集按顺序自动接尾帧：第 2 段起，沿用同集上一段已采用成片的尾帧。"""
    script, shots = scope(pid, script_id)
    done, skipped, errors = [], [], []
    for i, s in enumerate(shots):
        if i == 0:
            skipped.append({"shot_id": s.get("id"), "title": s.get("title") or "", "reason": "首段无需接尾帧"})
            continue
        try:
            r = auto_tail_for(s.get("id"), force=force)
            if r.get("ok"):
                done.append({"shot_id": s.get("id"), "title": s.get("title") or "", "url": r.get("url"), "from": r.get("from")})
            else:
                skipped.append({"shot_id": s.get("id"), "title": s.get("title") or "", "reason": r.get("reason") or "已跳过"})
        except Exception as e:
            errors.append({"shot_id": s.get("id"), "title": s.get("title") or "", "error": str(e)[:160]})
    return {"ok": not errors, "script_id": (script or {}).get("id") or "", "done": done, "skipped": skipped, "errors": errors,
            "done_count": len(done), "skipped_count": len(skipped)}


def on_take_adopted(shot):
    """钩子：某段采用新成片后，若项目开启「自动接尾帧」，自动为同集下一段接上本段尾帧。"""
    if not shot:
        return None
    try:
        prod = prod_settings(shot.get("project_id") or "")
    except Exception:
        return None
    if not prod.get("autoTail"):
        return None
    nxt = db.one("SELECT * FROM shots WHERE script_id=? AND idx>? ORDER BY idx ASC LIMIT 1", (shot.get("script_id"), shot.get("idx") or 0))
    if not nxt:
        return None
    try:
        return auto_tail_for(nxt.get("id"), force=False)
    except Exception as e:
        return {"ok": False, "shot_id": nxt.get("id"), "error": str(e)[:160]}
