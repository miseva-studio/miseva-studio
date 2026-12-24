"""后期工作台：逐句配音录音、字幕、配乐/环境音、整集连续配乐、批量套用、按后期设置导出整集 SRT。

数据只写 shots.params.post 与 settings post_<pid>；上传的配音文件保存在 data/assets/post/<shot_id>/ 下。
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import time

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from .. import config as cfg, db, subtitle_style as st, workflows
from ..common import add_asset, create_task, update_task
from . import review as rv

router = APIRouter()

AUDIO_EXT = (".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".opus", ".webm")
MAX_UPLOAD = 30 * 1024 * 1024
MEDIA_KINDS = ("music", "ambience")
TONE_OPTIONS = ["", "平静", "疑问", "质问", "坚定", "严肃", "愤怒", "激动", "惊讶", "恐惧", "紧张", "犹豫", "无奈", "悲伤", "温柔", "低语", "轻快", "冷淡", "嘲讽"]


def _shot(sid):
    s = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not s:
        raise HTTPException(404, "镜头不存在")
    return s


def _params(shot):
    try:
        p = json.loads(shot.get("params") or "{}")
    except Exception:
        p = {}
    return p if isinstance(p, dict) else {}


def _save_params(sid, p):
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), sid))


def _post_of(p):
    post = p.get("post") if isinstance(p.get("post"), dict) else {}
    return dict(post)


def _clean_ref(raw):
    raw = raw if isinstance(raw, dict) else {}
    return {"assetId": str(raw.get("assetId") or "")[:40], "name": str(raw.get("name") or "")[:120],
            "url": str(raw.get("url") or "")[:600], "file": str(raw.get("file") or "")[:300]}


def _clean_refs(raw):
    if not isinstance(raw, dict):
        return {}
    out = {}
    for sp, v in list(raw.items())[:30]:
        if not isinstance(v, dict):
            continue
        r = _clean_ref(v)
        if r.get("url") or r.get("assetId"):
            out[str(sp)[:24]] = r
    return out


def _clean_style_safe(v):
    try:
        return st.clean_style(v)
    except Exception:
        return st.clean_style({})


def _proj_style(proj):
    """项目级字幕样式（校验并展开；坏数据回退默认样式）。"""
    return _clean_style_safe((proj or {}).get("subtitleStyle"))


def _proj_post(pid):
    v = db.get_setting("post_" + str(pid or ""), {}) or {}
    if not isinstance(v, dict):
        v = {}
    return {"music": _clean_media(v.get("music"), project=None), "ambience": _clean_media(v.get("ambience"), project=None),
            "voice_ref": _clean_ref(v.get("voice_ref")), "voice_refs": _clean_refs(v.get("voice_refs")),
            "subtitleStyle": _clean_style_safe(v.get("subtitleStyle"))}


def _audio_assets(pid, limit=80):
    try:
        rows = db.query(
            "SELECT id,name,kind,path,meta,created_at FROM assets WHERE (project_id=? OR IFNULL(project_id,'')='') ORDER BY created_at DESC LIMIT 400",
            (pid or "",)) or []
    except Exception:
        rows = []
    out = []
    for r in rows:
        k = str(r.get("kind") or "").lower()
        path = str(r.get("path") or "")
        low = path.lower()
        if k in ("audio", "aud", "voice", "tts", "music", "sfx") or low.endswith(AUDIO_EXT):
            if not path:
                continue
            out.append({"id": r.get("id"), "name": r.get("name") or path.split("/")[-1], "url": "/media/" + path.lstrip("/"), "kind": k or "audio"})
    return out[:limit]


def _audio_asset(aid):
    if not aid:
        return None
    a = db.one("SELECT id,name,kind,path FROM assets WHERE id=?", (aid,))
    if not a or not str(a.get("path") or "").strip():
        return None
    return {"assetId": a.get("id"), "name": a.get("name") or str(a.get("path")).split("/")[-1], "url": "/media/" + str(a.get("path")).lstrip("/")}


def _clean_media(raw, project=None):
    raw = raw if isinstance(raw, dict) else {}
    out = {
        "enabled": bool(raw.get("enabled")),
        "prompt": str(raw.get("prompt") or "")[:1000],
        "assetId": str(raw.get("assetId") or "")[:40],
        "name": str(raw.get("name") or "")[:120],
        "url": str(raw.get("url") or "")[:600],
    }
    if raw.get("mode") in ("follow", "custom"):
        out["mode"] = raw.get("mode")
    return out


def _apply_asset(block, b):
    """b 里给了 assetId 时回填 name/url；传空串清除。"""
    if "assetId" in b:
        aid = str(b.get("assetId") or "").strip()
        if not aid:
            block["assetId"] = ""
            block["name"] = ""
            block["url"] = ""
        else:
            a = _audio_asset(aid)
            if not a:
                raise HTTPException(400, "素材库里找不到这个音频素材")
            block["assetId"] = a["assetId"]
            block["name"] = a["name"]
            block["url"] = a["url"]
    return block


def _merge_media(cur, patch):
    cur = _clean_media(cur)
    b = patch if isinstance(patch, dict) else {}
    block = dict(cur)
    if "mode" in b and b.get("mode") in ("follow", "custom"):
        block["mode"] = b.get("mode")
    if "enabled" in b:
        block["enabled"] = bool(b.get("enabled"))
    if "prompt" in b:
        block["prompt"] = str(b.get("prompt") or "")[:1000]
    block = _apply_asset(block, b)
    block.pop("mode", None) if block.get("mode") not in ("follow", "custom") else None
    if "mode" not in block:
        block["mode"] = cur.get("mode") or "follow"
    return block


def _media_effective(kind, own, proj):
    own_c = _clean_media(own)
    mode = own_c.get("mode") if own_c.get("mode") in ("follow", "custom") else "follow"
    pj = _clean_media((proj or {}).get(kind))
    src = own_c if mode == "custom" else pj
    return {
        "mode": mode, "enabled": bool(src.get("enabled")), "prompt": str(src.get("prompt") or ""),
        "assetId": str(src.get("assetId") or ""), "name": str(src.get("name") or ""), "url": str(src.get("url") or ""),
        "own": own_c, "project": pj,
    }


def _voice_of(post):
    v = post.get("voice") if isinstance(post.get("voice"), dict) else {}
    out = {}
    for k, x in v.items():
        if isinstance(x, dict) and (x.get("url") or x.get("assetId")):
            out[str(k)] = {
                "url": str(x.get("url") or "")[:600], "name": str(x.get("name") or "")[:120],
                "assetId": str(x.get("assetId") or "")[:40], "file": str(x.get("file") or "")[:300],
                "dur": float(x.get("dur") or 0), "at": int(x.get("at") or 0),
                "source": str(x.get("source") or "")[:12],
            }
    return out


def _auto_subtitle_lines(shot, p, dlg=None):
    dlg = dlg or rv._dialogue_view(shot, p)
    dur = float(dlg.get("duration") or 0)
    speak = [l for l in dlg.get("lines") or [] if l.get("speak")]
    if not speak:
        return []
    total = sum(float(l.get("est") or 0) for l in speak) or 1.0
    scale = (dur * 0.98 / total) if (dur > 0 and total > dur) else 1.0
    cur = 0.0
    out = []
    for l in speak:
        d = max(0.4, float(l.get("est") or 0) * scale)
        st = round(cur, 2)
        en = round(cur + d, 2)
        cur += d
        out.append({"idx": l.get("idx"), "speaker": l.get("speaker") or "", "kind": l.get("kind") or "on", "text": l.get("text") or "", "start": st, "end": en})
    return out


def _clean_sub_lines(lines, dur=0.0):
    out = []
    if not isinstance(lines, list):
        return out
    for i, x in enumerate(lines[:60]):
        if not isinstance(x, dict):
            continue
        txt = str(x.get("text") or "").strip()[:200]
        if not txt:
            continue
        try:
            st = max(0.0, float(x.get("start") or 0))
            en = max(st + 0.1, float(x.get("end") or (st + 1.0)))
        except Exception:
            st, en = 0.0, 1.0
        if dur > 0:
            st = min(st, max(0.0, dur - 0.1))
            en = min(en, dur)
        out.append({"idx": int(x.get("idx") if str(x.get("idx", "")).isdigit() else i), "speaker": str(x.get("speaker") or "")[:24],
                    "kind": str(x.get("kind") or "on")[:12], "text": txt, "start": round(st, 2), "end": round(max(en, st + 0.1), 2)})
    out.sort(key=lambda x: (x["start"], x["idx"]))
    return out


def _shot_view(shot):
    p = _params(shot)
    post = _post_of(p)
    pid = shot.get("project_id") or ""
    dlg = rv._dialogue_view(shot, p)
    dur = float(dlg.get("duration") or 0)
    voices = _voice_of(post)
    lines = []
    for l in dlg.get("lines") or []:
        v = voices.get(str(l["idx"])) or {}
        lines.append({**l, "voice": v})
    auto = _auto_subtitle_lines(shot, p, dlg)
    sub_saved = post.get("subtitle") if isinstance(post.get("subtitle"), dict) else {}
    sub_mode = sub_saved.get("mode") if sub_saved.get("mode") in ("auto", "custom", "off") else "auto"
    saved_lines = _clean_sub_lines(sub_saved.get("lines"), dur) if sub_saved.get("lines") else []
    if sub_mode == "off":
        eff_lines = []
    elif sub_mode in ("auto", "custom") and saved_lines:
        eff_lines = saved_lines
    else:
        eff_lines = auto
    proj = _proj_post(pid)
    chosen = rv._chosen(shot.get("id"))
    return {
        "shot_id": shot.get("id"), "project_id": pid, "script_id": shot.get("script_id") or "", "idx": shot.get("idx"),
        "title": shot.get("title") or "", "duration": dur,
        "has_video": bool(chosen), "chosen_number": (chosen or {}).get("number") or 0,
        "dialogue": {"lines": lines, "total_est": dlg.get("total_est"), "over_by": dlg.get("over_by"), "overflow": dlg.get("overflow"),
                     "kinds": dlg.get("kinds"), "duration": dur},
        "auto_subtitle": auto,
        "subtitle": {"mode": sub_mode, "lines": eff_lines, "saved": bool(saved_lines), "saved_lines": saved_lines, "count": len(eff_lines)},
        "mix": _clean_mix(post.get("mix")),
        "subtitle_style": _proj_style(proj),
        "music": _media_effective("music", post.get("music"), proj),
        "ambience": _media_effective("ambience", post.get("ambience"), proj),
        "project_post": proj,
        "voice_ref": proj.get("voice_ref") or {},
        "voice_refs": proj.get("voice_refs") or {},
        "audio_assets": _audio_assets(pid),
        "tone_options": TONE_OPTIONS,
    }


def _episode_view(sid):
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    pid = sc.get("project_id") or ""
    proj = _proj_post(pid)
    rows = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx ASC, rowid ASC", (sid,)) or []
    shots = []
    total = 0.0
    for r in rows:
        p = _params(r)
        post = _post_of(p)
        dlg = rv._dialogue_view(r, p)
        dur = float(dlg.get("duration") or 0) or rv._parse_dur(r.get("duration")) or 5.0
        total += dur
        voices = _voice_of(post)
        n_lines = len([l for l in dlg.get("lines") or [] if l.get("speak")])
        voiced = len([k for k in voices if k in {str(l["idx"]) for l in (dlg.get("lines") or []) if l.get("speak")}])
        sub_saved = post.get("subtitle") if isinstance(post.get("subtitle"), dict) else {}
        sub_mode = sub_saved.get("mode") if sub_saved.get("mode") in ("auto", "custom", "off") else "auto"
        auto = _auto_subtitle_lines(r, p, dlg)
        saved_lines = _clean_sub_lines(sub_saved.get("lines"), dur) if sub_saved.get("lines") else []
        sub_count = 0 if sub_mode == "off" else (len(saved_lines) if (sub_mode in ("auto", "custom") and saved_lines) else len(auto))
        mu = _media_effective("music", post.get("music"), proj)
        am = _media_effective("ambience", post.get("ambience"), proj)
        ch = rv._chosen(r.get("id"))
        pstale = str(r.get("prompt_stale") or "")
        vstale_raw = str(r.get("video_stale") or "")
        vstale = vstale_raw or ("提示词已更新，现有成片需重新生成" if (ch and pstale) else "")
        archive = ("故事档案" in pstale) or ("故事档案" in vstale_raw)
        prompt_txt = str(r.get("prompt") or "")
        shots.append({
            "id": r.get("id"), "idx": r.get("idx") or (len(shots) + 1), "title": r.get("title") or "",
            "duration": round(dur, 2), "dialogue_count": n_lines, "voiced_count": voiced,
            "subtitle_mode": sub_mode, "subtitle_count": sub_count,
            "music_on": bool(mu.get("enabled")), "music_mode": mu.get("mode"), "ambience_on": bool(am.get("enabled")), "ambience_mode": am.get("mode"),
            "has_video": bool(ch), "review": str(p.get("review") or "pending"),
            "status": str(r.get("status") or "idle"), "prompt_chars": len(prompt_txt.strip()),
            "has_prompt": bool(prompt_txt.strip()), "prompt_locked": bool(r.get("prompt_locked")),
            "prompt_stale": pstale, "video_stale": vstale, "archive_review": archive,
        })
    return {"script_id": sid, "project_id": pid, "title": sc.get("title") or "", "shots": shots,
            "project_post": proj, "subtitle_style": _proj_style(proj), "voice_ref": proj.get("voice_ref") or {}, "voice_refs": proj.get("voice_refs") or {}, "audio_assets": _audio_assets(pid), "total_duration": round(total, 2)}


# ---------------- 读 ----------------
@router.get("/api/scripts/{sid}/post")
def script_post_get(sid: str):
    return _episode_view(sid)


@router.get("/api/shots/{sid}/post")
def shot_post_get(sid: str):
    return _shot_view(_shot(sid))


@router.get("/api/projects/{pid}/post")
def project_post_get(pid: str):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    return _proj_post(pid)


@router.get("/api/post/subtitle/fonts")
def post_subtitle_fonts():
    """字幕样式可选项：字体（登记镜像内中文字体）/ 预设 / 默认样式与字号档位。"""
    st.ensure_fonts()
    return {"fonts": st.fonts_list(), "presets": st.presets_view(), "defaults": st.clean_style({}),
            "size_pct": st.SIZE_PCT, "positions": list(st.POSITIONS)}


# ---------------- 写：单段后期设置 ----------------
@router.post("/api/shots/{sid}/post")
async def shot_post_save(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    p = _params(shot)
    post = _post_of(p)
    if "music" in b or "ambience" in b:
        for k in MEDIA_KINDS:
            if isinstance(b.get(k), dict):
                post[k] = _merge_media(post.get(k), b[k])
    if "subtitle" in b and isinstance(b.get("subtitle"), dict):
        sb = b["subtitle"]
        cur = post.get("subtitle") if isinstance(post.get("subtitle"), dict) else {}
        mode = sb.get("mode") if sb.get("mode") in ("auto", "custom", "off") else (cur.get("mode") or "auto")
        dur = rv._parse_dur(shot.get("duration"))
        if sb.get("lines") is not None:
            lines = _clean_sub_lines(sb.get("lines"), dur)
        else:
            lines = cur.get("lines") if isinstance(cur.get("lines"), list) else []
        if mode == "off":
            lines = lines if sb.get("lines") is not None else []
        post["subtitle"] = {"mode": mode, "lines": lines}
    if "mix" in b and isinstance(b.get("mix"), dict):
        post["mix"] = _clean_mix(b["mix"])
    p["post"] = post
    _save_params(sid, p)
    return {"ok": True, **_shot_view(db.one("SELECT * FROM shots WHERE id=?", (sid,)))}


# ---------------- 写：逐句配音（上传 / 素材库选 / 清除） ----------------
def _probe_dur(path):
    exe = shutil.which("ffprobe") or "/usr/bin/ffprobe"
    try:
        pr = subprocess.run([exe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8)
        return round(float((pr.stdout or b"0").decode() or 0), 2)
    except Exception:
        return 0.0


def _voice_dir(sid):
    return os.path.join(cfg.ASSET_DIR, "post", sid)


def _voice_rm_file(v):
    f = str((v or {}).get("file") or "")
    if f and f.startswith("post/"):
        try:
            fp = os.path.join(cfg.ASSET_DIR, f)
            if os.path.isfile(fp):
                os.remove(fp)
        except Exception:
            pass


@router.post("/api/shots/{sid}/post/voice/upload")
async def post_voice_upload(sid: str, file: UploadFile = File(...), idx: int = Form(0)):
    shot = _shot(sid)
    orig = os.path.basename(str(file.filename or "rec.mp3"))
    ext = os.path.splitext(orig)[1].lower()
    if ext not in AUDIO_EXT:
        raise HTTPException(400, "只支持音频文件：" + " / ".join(AUDIO_EXT))
    data = await file.read()
    if not data:
        raise HTTPException(400, "上传的音频是空文件")
    if len(data) > MAX_UPLOAD:
        raise HTTPException(400, "音频文件不能超过 30 MB")
    d = _voice_dir(sid)
    os.makedirs(d, exist_ok=True)
    name = "v_%d_%s%s" % (int(idx), db.uid()[:8], ext)
    fp = os.path.join(d, name)
    with open(fp, "wb") as f:
        f.write(data)
    rel = "post/%s/%s" % (sid, name)
    dur = _probe_dur(fp)
    p = _params(shot)
    post = _post_of(p)
    voices = post.get("voice") if isinstance(post.get("voice"), dict) else {}
    old = voices.get(str(idx))
    if isinstance(old, dict) and old.get("source") == "upload" and old.get("file") != rel:
        _voice_rm_file(old)
    voices[str(idx)] = {"file": rel, "url": "/media/" + rel, "name": orig[:120], "assetId": "", "dur": dur, "source": "upload", "at": int(time.time() * 1000)}
    post["voice"] = voices
    p["post"] = post
    _save_params(sid, p)
    return {"ok": True, "idx": int(idx), **_shot_view(db.one("SELECT * FROM shots WHERE id=?", (sid,)))}


@router.post("/api/shots/{sid}/post/voice")
async def post_voice_set(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    try:
        idx = int(b.get("idx"))
    except Exception:
        raise HTTPException(400, "缺少台词序号 idx")
    action = str(b.get("action") or "pick")
    p = _params(shot)
    post = _post_of(p)
    voices = post.get("voice") if isinstance(post.get("voice"), dict) else {}
    key = str(idx)
    if action == "clear":
        old = voices.pop(key, None)
        if isinstance(old, dict):
            _voice_rm_file(old)
    elif action == "pick":
        a = _audio_asset(str(b.get("asset_id") or b.get("assetId") or ""))
        if not a:
            raise HTTPException(400, "请选择一个素材库里的音频素材")
        old = voices.get(key)
        if isinstance(old, dict):
            _voice_rm_file(old)
        voices[key] = {"file": "", "url": a["url"], "name": a["name"], "assetId": a["assetId"], "dur": 0, "source": "asset", "at": int(time.time() * 1000)}
    else:
        raise HTTPException(400, "action 必须是 pick / clear")
    post["voice"] = voices
    p["post"] = post
    _save_params(sid, p)
    return {"ok": True, **_shot_view(db.one("SELECT * FROM shots WHERE id=?", (sid,)))}


# ---------------- 整集 / 批量 ----------------
@router.post("/api/projects/{pid}/post")
async def project_post_save(pid: str, req: Request):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    cur = _proj_post(pid)
    for k in MEDIA_KINDS:
        if isinstance(b.get(k), dict):
            cur[k] = _merge_media(cur.get(k), b[k])
    if "subtitleStyle" in b:
        try:
            cur["subtitleStyle"] = st.clean_style(b.get("subtitleStyle"))
        except ValueError as e:
            raise HTTPException(400, str(e))
    db.set_setting("post_" + pid, cur)
    return {"ok": True, **cur}


@router.post("/api/projects/{pid}/post/apply")
async def project_post_apply(pid: str, req: Request):
    """让目标段跟随整集设置：scope=all（全项目） | episode（指定集）；可只选 kind。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    scope = str(b.get("scope") or "episode")
    kinds = [k for k in (b.get("kinds") or list(MEDIA_KINDS)) if k in MEDIA_KINDS] or list(MEDIA_KINDS)
    if scope == "all":
        rows = db.query("SELECT * FROM shots WHERE project_id=?", (pid,)) or []
    else:
        sid = str(b.get("script_id") or "")
        if not sid:
            raise HTTPException(400, "缺少 script_id")
        rows = db.query("SELECT * FROM shots WHERE project_id=? AND script_id=?", (pid, sid)) or []
    n = 0
    for r in rows:
        p = _params(r)
        post = _post_of(p)
        for k in kinds:
            m = _clean_media(post.get(k))
            m["mode"] = "follow"
            post[k] = m
        p["post"] = post
        _save_params(r["id"], p)
        n += 1
    return {"ok": True, "updated": n, "kinds": kinds}


@router.post("/api/scripts/{sid}/post/batch")
async def script_post_batch(sid: str, req: Request):
    """批量：把配乐/环境音的提示词、开关、素材套用到选中段（设为本段自定义）。"""
    if not db.one("SELECT id FROM scripts WHERE id=?", (sid,)):
        raise HTTPException(404, "剧本不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    kind = str(b.get("kind") or "")
    if kind not in MEDIA_KINDS:
        raise HTTPException(400, "kind 必须是 music / ambience")
    ids = [str(x) for x in (b.get("shot_ids") or []) if x]
    patch = b.get("patch") if isinstance(b.get("patch"), dict) else {}
    patch = {**patch, "mode": "custom"}
    if ids:
        q = ",".join("?" for _ in ids)
        rows = db.query("SELECT * FROM shots WHERE script_id=? AND id IN (%s)" % q, (sid,) + tuple(ids)) or []
    else:
        rows = db.query("SELECT * FROM shots WHERE script_id=?", (sid,)) or []
    n = 0
    for r in rows:
        p = _params(r)
        post = _post_of(p)
        post[kind] = _merge_media(post.get(kind), patch)
        p["post"] = post
        _save_params(r["id"], p)
        n += 1
    return {"ok": True, "updated": n, "kind": kind}


# ---------------- 按后期设置导出整集字幕（SRT / VTT / ASS 带样式） ----------------
def _fmt_srt(t):
    return st.fmt_srt(t)


def _episode_cues(sid, shot_ids=None):
    """整集字幕时间轴：逐段按后期字幕设置（自动/自定义/不加）累加时长，返回绝对时间的 cues。
    shot_ids：只取选中的段（按整集顺序重新从 0 累加，供按筛选混音时字幕对齐）。"""
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    rows = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx ASC, rowid ASC", (sid,)) or []
    clean = [str(x) for x in (shot_ids or []) if str(x or "").strip()]
    keep = set(clean) if (shot_ids is not None and len(clean)) else None
    cursor = 0.0
    cues = []
    segs = []
    for r in rows:
        if keep is not None and r.get("id") not in keep:
            continue
        p = _params(r)
        post = _post_of(p)
        dlg = rv._dialogue_view(r, p)
        dur = float(dlg.get("duration") or 0) or rv._parse_dur(r.get("duration")) or 5.0
        sub = post.get("subtitle") if isinstance(post.get("subtitle"), dict) else {}
        mode = sub.get("mode") if sub.get("mode") in ("auto", "custom", "off") else "auto"
        lines = []
        if mode != "off":
            saved = _clean_sub_lines(sub.get("lines"), dur) if sub.get("lines") else []
            lines = saved if (mode in ("auto", "custom") and saved) else _auto_subtitle_lines(r, p, dlg)
        n_cues = 0
        for ln in lines:
            t0 = cursor + max(0.0, float(ln.get("start") or 0))
            t1 = cursor + min(dur, float(ln.get("end") or dur))
            txt = str(ln.get("text") or "").strip()
            if t1 <= t0 or not txt:
                continue
            n_cues += 1
            cues.append({"start": round(t0, 3), "end": round(t1, 3), "text": txt})
        segs.append({"idx": r.get("idx"), "title": r.get("title") or "", "start": round(cursor, 2), "end": round(cursor + dur, 2), "cues": n_cues, "mode": mode})
        cursor += dur
    return {"project_id": sc.get("project_id") or "", "title": sc.get("title") or "", "cues": cues, "segments": segs, "duration": round(cursor, 2)}


@router.get("/api/scripts/{sid}/post/srt")
def script_post_srt(sid: str, format: str = "srt"):
    """按后期字幕设置导出整集字幕：format=srt（默认，兼容旧返回）/ vtt / ass（带项目字幕样式）。"""
    info = _episode_cues(sid)
    cues = info["cues"]
    fmt = str(format or "srt").strip().lower()
    if fmt not in ("srt", "vtt", "ass"):
        raise HTTPException(400, "字幕格式只支持 srt / vtt / ass")
    if fmt == "ass":
        proj = _proj_post(info.get("project_id") or "")
        style = _proj_style(proj)
        text = st.to_ass(cues, style, 1280, 720, title=info.get("title") or "觅映字幕")
    elif fmt == "vtt":
        text = st.to_vtt(cues)
    else:
        text = st.to_srt(cues)
    out = {"format": fmt, "ext": fmt, "text": text, "count": len(cues), "duration": info["duration"], "segments": info["segments"]}
    if fmt == "srt":
        out["srt"] = text
    if fmt == "ass":
        out["style"] = _proj_style(_proj_post(info.get("project_id") or ""))
    return out


# ---------------- 配乐 / 环境音一键生成并绑定（ACE-Step / Stable Audio） ----------------
async def _audio_wf_items():
    try:
        cat = await workflows.catalog()
    except Exception:
        cat = []
    items = cat if isinstance(cat, list) else ((cat or {}).get("workflows") or [])
    out = []
    for w in items:
        if not isinstance(w, dict) or w.get("use") != "audio":
            continue
        req = w.get("required") or {}
        wid = str(w.get("id") or "")
        # 配音（零样本克隆）需要参考音频，不属于配乐/环境音生成
        if req.get("audios") or "tts" in wid.lower():
            continue
        catg = str(w.get("category") or "")
        if catg not in ("music", "sfx") and not w.get("durationMax"):
            continue
        out.append({k: w.get(k) for k in ("id", "name", "category", "description", "durationMin", "durationMax", "defaultSeconds", "runnable")})
    return out


@router.get("/api/post/audio-workflows")
async def post_audio_workflows():
    wfs = await _audio_wf_items()
    return {"workflows": wfs,
            "music": [w for w in wfs if w.get("category") == "music" ] or wfs,
            "ambience": [w for w in wfs if w.get("category") == "sfx" ] or wfs}


def _pick_wf(wfs, wid):
    for w in wfs:
        if str(w.get("id")) == str(wid):
            return w
    return None


def _clamp_seconds(wf, want, fallback=8.0):
    lo = wf.get("durationMin") or 1
    hi = wf.get("durationMax") or 60
    try:
        v = float(want if want not in (None, "") else (wf.get("defaultSeconds") or fallback))
    except Exception:
        v = float(wf.get("defaultSeconds") or fallback)
    v = max(float(lo), min(float(hi), v))
    return int(round(v)) if abs(v - round(v)) < 0.01 else round(v, 1)


def _task_get(tid):
    return db.one("SELECT * FROM tasks WHERE id=?", (tid,)) or {}


def _bind_generated_audio(tid, pid, target, kind, wid, prompt, shot_id=""):
    """从已完成的任务结果里取音频产出，绑定到段（custom）或整集设置（project）。"""
    t = _task_get(tid)
    try:
        res = json.loads(t.get("result") or "{}")
    except Exception:
        res = {}
    assets = res.get("assets") or []
    audio = next((a for a in assets if str(a.get("kind") or "").lower() in ("audio", "aud")), None)
    if not audio:
        raise RuntimeError("音频工作流完成但没有音频输出")
    a = db.one("SELECT id,name,path FROM assets WHERE id=?", (audio.get("id"),))
    if not a or not str(a.get("path") or "").strip():
        raise RuntimeError("音频输出没有登记到素材库")
    block = {"enabled": True, "prompt": prompt, "assetId": a.get("id"), "name": a.get("name") or "", "url": "/media/" + str(a.get("path")).lstrip("/")}
    bound = {"target": target, "shot_id": shot_id, "media_kind": kind, "asset_id": a.get("id"), "name": a.get("name") or "", "url": block["url"], "workflow": wid}
    if target == "shot" and shot_id:
        shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,))
        if not shot:
            raise RuntimeError("目标段不存在（可能已被删除）")
        p = _params(shot)
        post = _post_of(p)
        post[kind] = _merge_media(post.get(kind), {**block, "mode": "custom"})
        p["post"] = post
        _save_params(shot_id, p)
    else:
        cur = _proj_post(pid)
        cur[kind] = _merge_media(cur.get(kind), block)
        db.set_setting("post_" + str(pid or ""), cur)
    res["post_bound"] = bound
    db.execute("UPDATE tasks SET result=?, progress=100 WHERE id=?", (json.dumps(res, ensure_ascii=False), tid))
    return bound


async def _run_post_audio(tid, pid, target, kind, wid, prompt, seconds, shot_id=""):
    """提交音频工作流，完成后把产出绑定到段（custom）或整集设置（project）。"""
    try:
        await workflows.run_workflow(tid, wid, pid, {"prompt": prompt, "seconds": seconds})
        t = _task_get(tid)
        if str(t.get("status") or "") != "done":
            return
        _bind_generated_audio(tid, pid, target, kind, wid, prompt, shot_id)
    except Exception as e:
        try:
            db.execute("UPDATE tasks SET status='failed', error=?, progress=100 WHERE id=?", (str(e)[:400], tid))
        except Exception:
            pass


@router.post("/api/shots/{sid}/post/audio/generate")
async def post_audio_generate_shot(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    kind = str(b.get("kind") or "")
    if kind not in MEDIA_KINDS:
        raise HTTPException(400, "kind 必须是 music / ambience")
    wfs = await _audio_wf_items()
    wid = str(b.get("workflow_id") or "")
    wf = _pick_wf(wfs, wid)
    if not wf:
        raise HTTPException(400, "请选择一个可用的音频工作流")
    if not wf.get("runnable"):
        raise HTTPException(400, "这个音频工作流当前不可运行（缺节点或模型）")
    p = _params(shot)
    post = _post_of(p)
    proj = _proj_post(shot.get("project_id"))
    own = post.get(kind) if isinstance(post.get(kind), dict) else {}
    eff = _media_effective(kind, own, proj)
    prompt = str(b.get("prompt") if b.get("prompt") is not None else (own.get("prompt") if own.get("mode") == "custom" else eff.get("prompt")) or "").strip()[:1000]
    if not prompt:
        raise HTTPException(400, "请先填写" + ("配乐" if kind == "music" else "环境音") + "提示词")
    dur = rv._parse_dur(shot.get("duration")) or 8.0
    seconds = _clamp_seconds(wf, b.get("seconds"), fallback=dur)
    pid = shot.get("project_id") or ""
    tid = create_task(pid, "workflow", {"kind": "post_audio", "shot_id": sid, "media_kind": kind, "workflow": wid, "prompt": prompt[:80]})
    asyncio.create_task(_run_post_audio(tid, pid, "shot", kind, wid, prompt, seconds, shot_id=sid))
    return {"ok": True, "task_id": tid, "kind": kind, "workflow_id": wid, "seconds": seconds, "prompt": prompt}


@router.post("/api/projects/{pid}/post/audio/generate")
async def post_audio_generate_project(pid: str, req: Request):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    kind = str(b.get("kind") or "")
    if kind not in MEDIA_KINDS:
        raise HTTPException(400, "kind 必须是 music / ambience")
    wfs = await _audio_wf_items()
    wid = str(b.get("workflow_id") or "")
    wf = _pick_wf(wfs, wid)
    if not wf:
        raise HTTPException(400, "请选择一个可用的音频工作流")
    if not wf.get("runnable"):
        raise HTTPException(400, "这个音频工作流当前不可运行（缺节点或模型）")
    cur = _proj_post(pid)
    prompt = str(b.get("prompt") if b.get("prompt") is not None else cur[kind].get("prompt") or "").strip()[:1000]
    if not prompt:
        raise HTTPException(400, "请先填写" + ("配乐" if kind == "music" else "环境音") + "提示词")
    want = b.get("seconds")
    if want in (None, ""):
        # 默认取本集总时长
        tot = 0.0
        for r in db.query("SELECT duration FROM shots WHERE project_id=?", (pid,)) or []:
            tot += rv._parse_dur(r.get("duration"))
        want = tot or 30
    seconds = _clamp_seconds(wf, want, fallback=30)
    tid = create_task(pid, "workflow", {"kind": "post_audio", "target": "project", "media_kind": kind, "workflow": wid, "prompt": prompt[:80]})
    asyncio.create_task(_run_post_audio(tid, pid, "project", kind, wid, prompt, seconds))
    return {"ok": True, "task_id": tid, "kind": kind, "workflow_id": wid, "seconds": seconds, "prompt": prompt}


# ---------------- 逐句 AI 配音（IndexTTS 零样本克隆：文本 + 音色参考音频；语气→情感向量、语速→duration_factor） ----------------
async def _tts_wf_items():
    try:
        cat = await workflows.catalog()
    except Exception:
        cat = []
    items = cat if isinstance(cat, list) else ((cat or {}).get("workflows") or [])
    out = []
    for w in items:
        if not isinstance(w, dict) or w.get("use") != "audio":
            continue
        req = w.get("required") or {}
        wid = str(w.get("id") or "")
        if req.get("audios") or "tts" in wid.lower():
            out.append({"id": wid, "name": w.get("name") or wid, "runnable": bool(w.get("runnable")), "required_audios": int(req.get("audios") or 1)})
    return out


@router.get("/api/post/tts-workflows")
async def post_tts_workflows():
    return {"workflows": await _tts_wf_items()}


def _voice_ref_resolve(pid, body=None, speaker=""):
    """优先级：请求里指定的参考音频 > 该说话人的专属音色参考 > 项目默认音色参考。返回 url 或空串。"""
    b = body if isinstance(body, dict) else {}
    aid = str(b.get("ref_asset_id") or "").strip()
    if aid:
        a = _audio_asset(aid)
        if a and a.get("url"):
            return a["url"]
    rurl = str(b.get("ref_url") or "").strip()
    if rurl:
        return rurl[:600]
    pj = _proj_post(pid)
    sp = str(speaker or "").strip()[:24]
    if sp:
        vr = (pj.get("voice_refs") or {}).get(sp) or {}
        if vr.get("url"):
            return vr["url"]
        if vr.get("assetId"):
            a = _audio_asset(vr["assetId"])
            if a and a.get("url"):
                return a["url"]
    vr = pj.get("voice_ref") or {}
    if vr.get("url"):
        return vr["url"]
    if vr.get("assetId"):
        a = _audio_asset(vr["assetId"])
        if a and a.get("url"):
            return a["url"]
    return ""


@router.post("/api/projects/{pid}/post/voice-ref")
async def post_voice_ref_pick(pid: str, req: Request):
    """设置/清除音色参考音频（素材库选用）。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    raw = db.get_setting("post_" + pid, {}) or {}
    if not isinstance(raw, dict):
        raw = {}
    sp = str(b.get("speaker") or "").strip()[:24]
    action = str(b.get("action") or "pick")
    if action == "clear":
        if sp:
            refs = raw.get("voice_refs") if isinstance(raw.get("voice_refs"), dict) else {}
            refs = dict(refs)
            old = _clean_ref(refs.pop(sp, None))
            _voice_rm_file(old)
            raw["voice_refs"] = refs
            db.set_setting("post_" + pid, raw)
            return {"ok": True, "voice_ref": _clean_ref(raw.get("voice_ref")), "voice_refs": _clean_refs(refs), "speaker": sp}
        old = _clean_ref(raw.get("voice_ref"))
        _voice_rm_file(old)
        raw.pop("voice_ref", None)
        db.set_setting("post_" + pid, raw)
        return {"ok": True, "voice_ref": {}, "voice_refs": _clean_refs(raw.get("voice_refs"))}
    a = _audio_asset(str(b.get("asset_id") or b.get("assetId") or ""))
    if not a:
        raise HTTPException(400, "请选择素材库里的音频素材作为音色参考")
    item = {"assetId": a["assetId"], "name": a["name"], "url": a["url"], "file": "", "at": int(time.time() * 1000)}
    if sp:
        refs = raw.get("voice_refs") if isinstance(raw.get("voice_refs"), dict) else {}
        refs = dict(refs)
        _voice_rm_file(_clean_ref(refs.get(sp)))
        refs[sp] = item
        raw["voice_refs"] = refs
        db.set_setting("post_" + pid, raw)
        return {"ok": True, "voice_ref": _clean_ref(raw.get("voice_ref")), "voice_refs": _clean_refs(refs), "speaker": sp, "item": _clean_ref(item)}
    old = _clean_ref(raw.get("voice_ref"))
    _voice_rm_file(old)
    raw["voice_ref"] = item
    db.set_setting("post_" + pid, raw)
    return {"ok": True, "voice_ref": _clean_ref(raw["voice_ref"]), "voice_refs": _clean_refs(raw.get("voice_refs"))}


@router.post("/api/projects/{pid}/post/voice-ref/upload")
async def post_voice_ref_upload(pid: str, file: UploadFile = File(...), speaker: str = Form("")):
    """上传一段参考人声（建议 3~15 秒清晰单人说话），存作本项目的音色参考。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    orig = os.path.basename(str(file.filename or "ref.wav"))
    ext = os.path.splitext(orig)[1].lower()
    if ext not in AUDIO_EXT:
        raise HTTPException(400, "只支持音频文件：" + " / ".join(AUDIO_EXT))
    data = await file.read()
    if not data:
        raise HTTPException(400, "上传的音频是空文件")
    if len(data) > MAX_UPLOAD:
        raise HTTPException(400, "音频文件不能超过 30 MB")
    d = os.path.join(cfg.ASSET_DIR, "post", "voice_ref", pid)
    os.makedirs(d, exist_ok=True)
    fn = "ref_%s%s" % (db.uid()[:10], ext)
    fp = os.path.join(d, fn)
    with open(fp, "wb") as f:
        f.write(data)
    rel = "post/voice_ref/%s/%s" % (pid, fn)
    dur = _probe_dur(fp)
    raw = db.get_setting("post_" + pid, {}) or {}
    if not isinstance(raw, dict):
        raw = {}
    sp = str(speaker or "").strip()[:24]
    item = {"assetId": "", "name": orig[:120], "url": "/media/" + rel, "file": rel, "dur": dur, "at": int(time.time() * 1000)}
    if sp:
        refs = raw.get("voice_refs") if isinstance(raw.get("voice_refs"), dict) else {}
        refs = dict(refs)
        _voice_rm_file(_clean_ref(refs.get(sp)))
        refs[sp] = item
        raw["voice_refs"] = refs
        db.set_setting("post_" + pid, raw)
        return {"ok": True, "voice_ref": _clean_ref(raw.get("voice_ref")), "voice_refs": _clean_refs(refs), "speaker": sp, "item": _clean_ref(item), "dur": dur}
    _voice_rm_file(_clean_ref(raw.get("voice_ref")))
    raw["voice_ref"] = item
    db.set_setting("post_" + pid, raw)
    return {"ok": True, "voice_ref": _clean_ref(raw["voice_ref"]), "dur": dur}


def _bind_generated_voice(tid, shot_id, idx, wid, text):
    """把配音任务的音频产出绑定到该段该句（post.voice[idx]）。"""
    t = _task_get(tid)
    try:
        res = json.loads(t.get("result") or "{}")
    except Exception:
        res = {}
    assets = res.get("assets") or []
    audio = next((a for a in assets if str(a.get("kind") or "").lower() in ("audio", "aud")), None)
    if not audio:
        raise RuntimeError("配音工作流完成但没有音频输出")
    a = db.one("SELECT id,name,path FROM assets WHERE id=?", (audio.get("id"),))
    if not a or not str(a.get("path") or "").strip():
        raise RuntimeError("配音输出没有登记到素材库")
    shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,))
    if not shot:
        raise RuntimeError("目标段不存在（可能已被删除）")
    rel = str(a.get("path")).lstrip("/")
    dur = 0.0
    try:
        dur = _probe_dur(os.path.join(cfg.ASSET_DIR, rel))
    except Exception:
        dur = 0.0
    p = _params(shot)
    post = _post_of(p)
    voices = post.get("voice") if isinstance(post.get("voice"), dict) else {}
    old = voices.get(str(idx))
    if isinstance(old, dict):
        _voice_rm_file(old)
    voices[str(idx)] = {"file": rel, "url": "/media/" + rel, "name": a.get("name") or "AI配音.mp3", "assetId": a.get("id"), "dur": dur, "source": "tts", "at": int(time.time() * 1000)}
    post["voice"] = voices
    p["post"] = post
    _save_params(shot_id, p)
    bound = {"target": "voice", "shot_id": shot_id, "idx": int(idx), "media_kind": "voice", "asset_id": a.get("id"), "name": a.get("name") or "", "url": "/media/" + rel, "workflow": wid, "text": text[:80]}
    res["post_bound"] = bound
    db.execute("UPDATE tasks SET result=?, progress=100 WHERE id=?", (json.dumps(res, ensure_ascii=False), tid))
    return bound


TONE_VEC = {
    "平静": {"Neutral": 0.5}, "疑问": {"Surprise": 0.35, "Neutral": 0.25}, "质问": {"Angry": 0.55, "Neutral": 0.15},
    "坚定": {"Neutral": 0.45, "Angry": 0.2}, "严肃": {"Neutral": 0.45, "Low": 0.15}, "愤怒": {"Angry": 0.85, "Hate": 0.15},
    "激动": {"Happy": 0.4, "Angry": 0.35, "Surprise": 0.25}, "惊讶": {"Surprise": 0.75, "Happy": 0.1}, "恐惧": {"Fear": 0.8, "Sad": 0.15},
    "紧张": {"Fear": 0.45, "Surprise": 0.2}, "犹豫": {"Low": 0.35, "Neutral": 0.2}, "无奈": {"Low": 0.5, "Sad": 0.2},
    "悲伤": {"Sad": 0.8, "Low": 0.15}, "温柔": {"Happy": 0.35, "Neutral": 0.25}, "低语": {"Low": 0.35, "Neutral": 0.25},
    "轻快": {"Happy": 0.7, "Neutral": 0.1}, "冷淡": {"Low": 0.35, "Neutral": 0.3}, "嘲讽": {"Hate": 0.3, "Happy": 0.25, "Angry": 0.2},
}
EMO_DIMS = ("Happy", "Angry", "Sad", "Fear", "Hate", "Low", "Surprise", "Neutral")
TTS_LANGS = ("ZH", "EN", "JA", "ES", "AR", "ZH/EN")


def _tone_vec(tone):
    """语气 → IndexTTS 8 维情感向量 [高兴/愤怒/悲伤/恐惧/反感/低落/惊讶/平静]。"""
    t = str(tone or "").strip()
    if not t:
        return None
    v = TONE_VEC.get(t) or {"Neutral": 0.3}
    return {k: round(float(v.get(k, 0.0)), 2) for k in EMO_DIMS}


def _tts_lang(text):
    t = str(text or "")
    if re.search(r"[\u3040-\u30ff]", t):
        return "JA"
    if re.search(r"[\u4e00-\u9fff]", t):
        return "ZH"
    if re.search(r"[A-Za-z]", t):
        return "EN"
    return "ZH"


def _voice_rate_df(rate):
    """语速百分比 → IndexTTS duration_factor（>1 变慢、<1 变快，范围 0.5~2.0）。"""
    try:
        r = max(-40, min(60, int(rate or 0)))
    except Exception:
        r = 0
    df = 1.0 / (1.0 + r / 100.0) if r else 1.0
    return round(max(0.5, min(2.0, df)), 2), r


def _pick_emo_wid(wfs, wid):
    ids = [str(w.get("id") or "") for w in wfs if w.get("runnable")]
    if not ids:
        return ""
    cands = []
    if wid:
        cands.append(str(wid) + "-emo")
    cands += [x for x in ids if "emo" in x.lower()]
    for c in cands:
        if c in ids:
            return c
    return ""


async def _run_post_voice(tid, pid, wid, text, ref_url, shot_id, idx, graph_sets=None):
    try:
        payload = {"prompt": text, "audios": [ref_url]}
        if graph_sets:
            payload["graphSets"] = graph_sets
        await workflows.run_workflow(tid, wid, pid, payload)
        t = _task_get(tid)
        if str(t.get("status") or "") != "done":
            return
        _bind_generated_voice(tid, shot_id, idx, wid, text)
    except Exception as e:
        try:
            db.execute("UPDATE tasks SET status='failed', error=?, progress=100 WHERE id=?", (str(e)[:400], tid))
        except Exception:
            pass


@router.post("/api/shots/{sid}/post/voice/generate")
async def post_voice_generate(sid: str, req: Request):
    """逐句 AI 配音：用台词文本 + 音色参考音频调用零样本配音工作流，完成后绑定到该句。"""
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    try:
        idx = int(b.get("idx"))
    except Exception:
        raise HTTPException(400, "缺少台词序号 idx")
    p = _params(shot)
    pid = shot.get("project_id") or ""
    dlg = rv._dialogue_view(shot, p)
    line = next((l for l in (dlg.get("lines") or []) if l.get("idx") == idx), None)
    if not line:
        raise HTTPException(400, "台词序号不存在")
    text = str(b.get("text") if b.get("text") is not None else (line.get("text") or "")).strip()[:500]
    if not text:
        raise HTTPException(400, "这一句没有台词文本，无法生成配音")
    wfs = await _tts_wf_items()
    wid = str(b.get("workflow_id") or "")
    wf = _pick_wf(wfs, wid)
    if not wf and not wid and wfs:
        wf = wfs[0]
        wid = str(wf.get("id") or "")
    if not wf:
        raise HTTPException(400, "请选择一个可用的配音工作流（如 IndexTTS 2.5 零样本克隆）")
    if not wf.get("runnable"):
        raise HTTPException(400, "这个配音工作流当前不可运行（缺节点或模型）")
    ref_url = _voice_ref_resolve(pid, b, line.get("speaker") or "")
    if not ref_url:
        raise HTTPException(400, "请先设置音色参考音频（从素材库选或上传一段 3~15 秒清晰人声）")
    # 语气/语速/语言 → IndexTTS 参数（graphSets 覆盖节点 2 的输入）
    tone = str(b.get("tone") if b.get("tone") is not None else (line.get("tone") or "")).strip()[:12]
    try:
        rate_in = b.get("rate") if b.get("rate") is not None else (line.get("rate") or 0)
    except Exception:
        rate_in = 0
    df, rate = _voice_rate_df(rate_in)
    try:
        strength_in = b.get("strength") if b.get("strength") is not None else (line.get("strength") if line.get("strength") is not None else 1.0)
        strength = round(max(0.0, min(1.0, float(strength_in))), 2)
    except Exception:
        strength = 1.0
    lang = str(b.get("lang") or "").strip().upper()[:5]
    if lang not in TTS_LANGS:
        lang = _tts_lang(text)
    gs = [{"target": "2:duration_factor", "value": df}, {"target": "2:lang", "value": lang}]
    applied = {"lang": lang, "duration_factor": df, "rate": rate, "tone": tone, "tone_applied": False, "emotion_strength": strength}
    if tone and strength > 0:
        ewid = _pick_emo_wid(wfs, wid)
        if ewid:
            wid = ewid
            wf = _pick_wf(wfs, wid) or wf
            vec = _tone_vec(tone) or {}
            if strength != 1.0:
                vec = {_k: round(_val * strength, 2) for _k, _val in vec.items()}
            for _k, _val in vec.items():
                gs.append({"target": "2:" + _k, "value": _val})
            applied["tone_applied"] = True
            applied["emotion_vector"] = vec
        else:
            applied["tone_note"] = "当前没有可用的情感向量配音工作流，语气未生效（语速/语言仍生效）"
    elif tone:
        applied["tone_note"] = "语气强度为 0，按无语气处理（语速/语言仍生效）"
    try:
        if b.get("seed") not in (None, ""):
            gs.append({"target": "2:seed", "value": int(b.get("seed")) % (2 ** 32)})
    except Exception:
        pass
    tid = create_task(pid, "workflow", {"kind": "post_voice", "shot_id": sid, "idx": idx, "workflow": wid, "prompt": text[:80]})
    asyncio.create_task(_run_post_voice(tid, pid, wid, text, ref_url, sid, idx, gs))
    return {"ok": True, "task_id": tid, "idx": idx, "workflow_id": wid, "text": text, "ref": ref_url, "speaker": line.get("speaker") or "", "applied": applied}


# ---------------- 混音导出：成片 + 逐句配音 + 配乐 + 环境音（+ 可选软字幕轨） ----------------
def _resolve_media_path(url_or_file):
    s = str(url_or_file or "").strip()
    if not s:
        return ""
    if s.startswith("/media/"):
        try:
            base = os.path.realpath(cfg.ASSET_DIR)
            p = os.path.realpath(os.path.join(base, s[len("/media/"):]))
            if (p == base or p.startswith(base + os.sep)) and os.path.isfile(p):
                return p
        except Exception:
            pass
        return ""
    if os.path.isabs(s):
        return s if os.path.isfile(s) else ""
    p = os.path.join(cfg.ASSET_DIR, s)
    return p if os.path.isfile(p) else ""


def _media_path_from(block):
    if not isinstance(block, dict):
        return ""
    p = _resolve_media_path(block.get("url")) or _resolve_media_path(block.get("file"))
    if p:
        return p
    aid = str(block.get("assetId") or "").strip()
    if aid:
        try:
            a = _audio_asset(aid)
            if a:
                return _resolve_media_path(a.get("url"))
        except Exception:
            pass
    return ""


def _probe_av(path):
    try:
        from .canvas import _ffprobe_info
        dur, has_a = _ffprobe_info(path)
        return float(dur or 0), bool(has_a)
    except Exception:
        return 0.0, False


def _probe_size(path):
    """读首个视频流的宽高（向下取偶），失败回退 1280x720。"""
    try:
        pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
                            capture_output=True, text=True, timeout=20)
        parts = (pr.stdout or "").strip().split(",")
        w, h = int(float(parts[0])), int(float(parts[1]))
        if w >= 64 and h >= 64:
            return (w - w % 2, h - h % 2)
    except Exception:
        pass
    return (1280, 720)


def _clean_shot_ids(raw):
    """筛选段 id 列表：去空、去重、保序，最多 60 段。"""
    out, seen = [], set()
    if not isinstance(raw, list):
        return out
    for x in raw:
        x = str(x or "").strip()
        if x and x not in seen:
            seen.add(x); out.append(x)
    return out[:60]


def _mix_opts(b):
    b = b if isinstance(b, dict) else {}
    def _f(k, d, lo=0.0, hi=3.0):
        try:
            return max(lo, min(hi, float(b.get(k) if b.get(k) is not None else d)))
        except Exception:
            return d
    # 字幕处理：subtitle_export = none / soft（MP4 内软字幕轨，不依赖字体）/ burn（按项目字幕样式烧录进画面，需中文字体）
    se = str(b.get("subtitle_export") or "").strip().lower()
    if se not in ("none", "soft", "burn"):
        if b.get("burn_subtitles") is True:
            se = "burn"
        elif b.get("embed_subtitles") is False:
            se = "none"
        else:
            se = "soft"
    # shot_ids：按筛选只混音选中的段（保持整集顺序）；传空数组视为范围为空（避免误混整集）
    raw_ids = b.get("shot_ids")
    scoped = isinstance(raw_ids, list)
    return {
        "only_accepted": bool(b.get("only_accepted")) if b.get("only_accepted") is not None else False,
        "keep_original": bool(b.get("keep_original")) if b.get("keep_original") is not None else True,
        "orig_volume": _f("orig_volume", 0.35),
        "voice_volume": _f("voice_volume", 1.0),
        "music_volume": _f("music_volume", 0.35),
        "ambience_volume": _f("ambience_volume", 0.5),
        "embed_subtitles": se == "soft",
        "burn_subtitles": se == "burn",
        "subtitle_export": se,
        "keep_resolution": bool(b.get("keep_resolution")) if b.get("keep_resolution") is not None else False,
        "scoped": scoped,
        "shot_ids": _clean_shot_ids(raw_ids) if scoped else [],
    }


def _clean_mix(raw):
    """按段混音微调（存 shots.params.post.mix）；None/空 = 跟随全局混音选项。"""
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    if "skip" in raw:
        out["skip"] = bool(raw.get("skip"))
    if "keep_original" in raw:
        out["keep_original"] = None if raw.get("keep_original") is None else bool(raw.get("keep_original"))
    for k in ("orig_volume", "voice_volume", "music_volume", "ambience_volume"):
        if k in raw:
            v = raw.get(k)
            if v in (None, ""):
                out[k] = None
            else:
                try:
                    out[k] = round(max(0.0, min(2.0, float(v))), 3)
                except Exception:
                    pass
    if "voice_offset" in raw:
        v = raw.get("voice_offset")
        if v in (None, ""):
            out["voice_offset"] = None
        else:
            try:
                out["voice_offset"] = round(max(-3.0, min(3.0, float(v))), 2)
            except Exception:
                pass
    return out


def _mix_plan(sid, opts):
    """按段组装混音计划：每段采纳成片 + 配音（按字幕估算时间戳延时）+ 生效的配乐/环境音；支持按段微调。"""
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,)) or {}
    pid = sc.get("project_id") or ""
    proj = _proj_post(pid)
    rows = db.query("SELECT * FROM shots WHERE script_id=? ORDER BY idx ASC, rowid ASC", (sid,)) or []
    keep = set(opts.get("shot_ids") or []) if opts.get("scoped") else None
    segs, skipped = [], []
    for sh in rows:
        if keep is not None and sh.get("id") not in keep:
            continue
        title = sh.get("title") or ("片段 " + str(sh.get("idx") or ""))
        p = _params(sh)
        post = _post_of(p)
        mx = _clean_mix(post.get("mix"))
        if mx.get("skip"):
            skipped.append(title + "（按段设置跳过）")
            continue
        if opts.get("only_accepted") and str(p.get("review") or "pending") != "accepted":
            skipped.append(title + "（未通过审核）")
            continue
        take = None
        ch = str(p.get("chosenTakeId") or "")
        if ch:
            take = db.one("SELECT * FROM shot_takes WHERE id=? AND shot_id=?", (ch, sh.get("id")))
        if not take:
            take = db.one("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY number DESC LIMIT 1", (sh.get("id"),))
        if not take or str(take.get("status") or "") != "done":
            skipped.append(title + "（未出片/未采用）")
            continue
        path = _resolve_media_path(take.get("file")) or _resolve_media_path(take.get("url"))
        if not path:
            skipped.append(title + "（成片文件不在本机）")
            continue
        pdur, has_a = _probe_av(path)
        dlg = rv._dialogue_view(sh, p)
        dur = pdur if pdur > 0.5 else (float(dlg.get("duration") or 0) or rv._parse_dur(sh.get("duration")) or float(take.get("duration") or 0) or 5.0)
        voices = _voice_of(post)
        auto = _auto_subtitle_lines(sh, p, dlg)
        starts = {str(x.get("idx")): float(x.get("start") or 0) for x in auto}
        voff = float(mx.get("voice_offset") or 0.0)
        vclips = []
        for k, v in voices.items():
            if str(k) not in starts:
                continue
            vp = _resolve_media_path(v.get("url")) or _resolve_media_path(v.get("file"))
            if not vp:
                continue
            vclips.append({"idx": int(k), "path": vp, "start": max(0.0, min(dur - 0.2, float(starts.get(str(k), 0.0)) + voff))})
        vclips = vclips[:12]
        mu = _media_effective("music", post.get("music"), proj)
        am = _media_effective("ambience", post.get("ambience"), proj)
        mpath = _media_path_from(mu) if mu.get("enabled") else ""
        apath = _media_path_from(am) if am.get("enabled") else ""
        segs.append({"shot_id": sh.get("id"), "idx": sh.get("idx"), "title": title, "path": path, "dur": round(float(dur), 3),
                     "has_audio": bool(has_a), "voices": vclips, "music": mpath, "ambience": apath, "mix": mx})
        if len(segs) >= 20:
            break
    return {"pid": pid, "script_title": sc.get("title") or "本集", "segments": segs, "skipped": skipped}


async def _run_mix(tid, pid, sid, opts, name):
    srt_path = ""
    ass_path = ""
    try:
        update_task(tid, status="running", progress=10)
        plan = _mix_plan(sid, opts)
        segs = plan["segments"]
        if not segs:
            raise RuntimeError("没有可混音的成片：请先出片并在选片采用" + ("，且通过本段审核" if opts.get("only_accepted") else "") + ("；" + "、".join(plan["skipped"][:5]) if plan.get("skipped") else ""))
        W, H, FPS = 1280, 720, 24
        if opts.get("keep_resolution"):
            W, H = _probe_size(segs[0]["path"])
        inputs, fc = [], []

        def add_in(path, loop=False):
            inputs.append((path, loop))
            return len(inputs) - 1

        added_any_audio = False
        for i, sg in enumerate(segs):
            dur = sg["dur"]
            mx = sg.get("mix") or {}

            def _vol(k, dflt):
                v = mx.get(k)
                return v if isinstance(v, (int, float)) else dflt

            keep_orig = mx.get("keep_original")
            if keep_orig is None:
                keep_orig = bool(opts.get("keep_original"))
            vi = add_in(sg["path"])
            fc.append("[%d:v]scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=%d,format=yuv420p,trim=duration=%.3f,setpts=PTS-STARTPTS[v%d]" % (vi, W, H, W, H, FPS, dur, i))
            alabels = []
            has_added = bool(sg["voices"] or sg["music"] or sg["ambience"])
            if has_added:
                added_any_audio = True
            # 原声：有配音/配乐/环境音时用较低音量，否则保留原声（可按段覆盖）
            if sg["has_audio"] and (keep_orig or not has_added):
                ov = _vol("orig_volume", (opts.get("orig_volume") if has_added else 1.0))
                fc.append("[%d:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=%.3f,asetpts=PTS-STARTPTS,volume=%.3f[ao%d]" % (vi, dur, ov, i))
                alabels.append("[ao%d]" % i)
            for n, vc in enumerate(sg["voices"]):
                ai = add_in(vc["path"])
                ms = int(round(max(0.0, vc["start"]) * 1000))
                vv = _vol("voice_volume", opts.get("voice_volume", 1.0))
                fc.append("[%d:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=%d|%d,volume=%.3f[av%d_%d]" % (ai, ms, ms, vv, i, n))
                alabels.append("[av%d_%d]" % (i, n))
            if sg["music"]:
                mi = add_in(sg["music"], True)
                mv = _vol("music_volume", opts.get("music_volume", 0.35))
                fc.append("[%d:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=%.3f,asetpts=PTS-STARTPTS,volume=%.3f[am%d]" % (mi, dur, mv, i))
                alabels.append("[am%d]" % i)
            if sg["ambience"]:
                bi = add_in(sg["ambience"], True)
                av = _vol("ambience_volume", opts.get("ambience_volume", 0.5))
                fc.append("[%d:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=%.3f,asetpts=PTS-STARTPTS,volume=%.3f[ab%d]" % (bi, dur, av, i))
                alabels.append("[ab%d]" % i)
            if not alabels:
                fc.append("anullsrc=r=48000:cl=stereo,atrim=duration=%.3f,asetpts=PTS-STARTPTS[a%d]" % (dur, i))
            else:
                fc.append("".join(alabels) + "amix=inputs=%d:normalize=0:duration=longest,apad,atrim=duration=%.3f,asetpts=PTS-STARTPTS[a%d]" % (len(alabels), dur, i))
        N = len(segs)
        sub_mode = opts.get("subtitle_export") or ("soft" if opts.get("embed_subtitles") else "none")
        cues = []
        if sub_mode in ("soft", "burn"):
            try:
                cues = _episode_cues(sid, opts.get("shot_ids") if opts.get("scoped") else None).get("cues") or []
            except Exception:
                cues = []
        burn = False
        style_used = None
        if sub_mode == "burn" and cues:
            try:
                proj = _proj_post(pid or plan.get("pid") or "")
                style_used = _proj_style(proj)
                st.ensure_fonts()
                ass_path = os.path.join(tempfile.gettempdir(), "miseva_sub_%s.ass" % tid)
                with open(ass_path, "w", encoding="utf-8") as f:
                    f.write(st.to_ass(cues, style_used, W, H, title=str(plan.get("script_title") or "觅映字幕")))
                burn = True
            except Exception:
                burn = False
                ass_path = ""
        if burn:
            fc.append("".join("[v%d][a%d]" % (i, i) for i in range(N)) + "concat=n=%d:v=1:a=1[vcat][aout]" % N)
            fdir = st.fonts_dir().replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
            fpath = ass_path.replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
            fc.append("[vcat]subtitles=filename='%s':fontsdir='%s'[vout]" % (fpath, fdir))
        else:
            fc.append("".join("[v%d][a%d]" % (i, i) for i in range(N)) + "concat=n=%d:v=1:a=1[vout][aout]" % N)
        si = -1
        if sub_mode == "soft" and cues:
            srt_text = st.to_srt(cues)
            if srt_text.strip():
                rel_srt = os.path.join(pid or "common", "mix_%s.srt" % tid)
                srt_path = os.path.join(cfg.ASSET_DIR, rel_srt)
                os.makedirs(os.path.dirname(srt_path), exist_ok=True)
                with open(srt_path, "w", encoding="utf-8") as f:
                    f.write(srt_text)
                si = add_in(srt_path)
        rel = os.path.join(pid or "common", "mix_%s.mp4" % tid)
        full = os.path.join(cfg.ASSET_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        args = [shutil.which("ffmpeg") or "/usr/bin/ffmpeg", "-y", "-loglevel", "error"]
        for pth, loop in inputs:
            if loop:
                args += ["-stream_loop", "-1"]
            args += ["-i", pth]
        args += ["-filter_complex", ";".join(fc), "-map", "[vout]", "-map", "[aout]"]
        if si >= 0:
            args += ["-map", "%d:s" % si, "-c:s", "mov_text", "-metadata:s:s:0", "language=chi"]
        args += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", str(FPS),
                 "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", full]
        update_task(tid, progress=30)
        r = await asyncio.to_thread(subprocess.run, args, capture_output=True, text=True, timeout=1500)
        if r.returncode != 0 or not os.path.isfile(full) or os.path.getsize(full) == 0:
            raise RuntimeError("ffmpeg 混音失败：" + ((r.stderr or "")[-400:] or "无输出"))
        try:
            if srt_path and os.path.isfile(srt_path):
                os.remove(srt_path)
            if ass_path and os.path.isfile(ass_path):
                os.remove(ass_path)
        except Exception:
            pass
        out_name = name or (str(plan.get("script_title") or "本集") + " · 混音成片.mp4")
        has_subs = bool(si >= 0 or burn)
        aid = add_asset(pid, "video", out_name, rel, "", {"task_id": tid, "op": "mix", "parts": N, "subtitles": has_subs, "burned": burn,
                                                      "subtitle_export": sub_mode, "subtitle_preset": (style_used or {}).get("preset") if burn else ""})
        voice_n = sum(len(s.get("voices") or []) for s in segs)
        result = {"asset_id": aid, "path": rel, "parts": N, "voices": voice_n, "subtitles": has_subs, "burned": burn, "subtitle_export": sub_mode,
                  "subtitle_style": ({k: style_used.get(k) for k in ("preset", "font", "sizePct", "color", "outlineColor", "stroke", "bold", "box")} if burn and style_used else None),
                  "skipped": len(plan.get("skipped") or []),
                  "assets": [{"id": aid, "kind": "video", "url": "/media/" + rel, "name": out_name}]}
        update_task(tid, status="done", progress=100, result=json.dumps(result, ensure_ascii=False))
    except Exception as ex:
        try:
            if srt_path and os.path.isfile(srt_path):
                os.remove(srt_path)
            if ass_path and os.path.isfile(ass_path):
                os.remove(ass_path)
        except Exception:
            pass
        update_task(tid, status="failed", error=str(ex)[:500])


@router.post("/api/scripts/{sid}/post/mix")
async def script_post_mix(sid: str, req: Request):
    """混音导出成片：采纳成片 + 逐句配音 + 配乐 + 环境音（可选软字幕轨），输出到项目素材。"""
    sc = db.one("SELECT * FROM scripts WHERE id=?", (sid,))
    if not sc:
        raise HTTPException(404, "剧本不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    opts = _mix_opts(b)
    if opts.get("scoped") and not opts.get("shot_ids"):
        raise HTTPException(400, "筛选范围内没有段落：请调整筛选或选择「全部」")
    plan = _mix_plan(sid, opts)
    if not plan["segments"]:
        raise HTTPException(400, "没有可混音的成片：请先出片并在选片采用" + ("，且通过本段审核" if opts.get("only_accepted") else "") + ("（当前筛选范围）" if opts.get("scoped") else "") + (("（跳过：" + "、".join(plan["skipped"][:5]) + "）") if plan.get("skipped") else ""))
    pid = plan["pid"]
    name = str((b or {}).get("name") or "").strip()[:120] or (str(plan.get("script_title") or "本集") + (" · 筛选段混音.mp4" if opts.get("scoped") else " · 混音成片.mp4"))
    tid = create_task(pid, "canvas", {"kind": "post_mix", "script_id": sid, "count": len(plan["segments"]), "skipped": len(plan["skipped"]), "scoped": bool(opts.get("scoped")), "options": opts})
    asyncio.create_task(_run_mix(tid, pid, sid, opts, name))
    return {"ok": True, "task_id": tid, "count": len(plan["segments"]), "skipped": len(plan["skipped"]),
            "scoped": bool(opts.get("scoped")), "shot_ids": opts.get("shot_ids") or [],
            "voices": sum(len(s.get("voices") or []) for s in plan["segments"]), "options": opts}


