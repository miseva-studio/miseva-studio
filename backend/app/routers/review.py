"""审片闭环：逐秒问题标注、问题类型、新版待复核、对白核对、黑帧/近静音扫描。

数据只写 shots.params 的 reviewNotes / reviewedTakeId / reworkReason / dialogueMeta / reviewScan，
不改表结构、不改原台词与剧本。
"""
import json
import os
import re
import shutil
import subprocess
import time

from fastapi import APIRouter, HTTPException, Request

from .. import config as cfg, db

router = APIRouter()

NOTE_KINDS = [("visual", "画面"), ("subtitle", "字幕"), ("sound", "声音")]
DIALOGUE_KINDS = [("on", "画内对白"), ("off", "画外人物声"), ("inner", "内心独白"), ("narration", "旁白")]
MAX_NOTES = 80
_SPEAKER_RE = re.compile(r"^([^\s：:（(]{1,12})(?:[（(]([^）)]*)[）)])?\s*[：:]\s*(.+)$")
_PUNCT_RE = re.compile(r"[，。！？、；：…—,.!?;:\-]")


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


def _take_public(r):
    if not r:
        return None
    d = dict(r)
    if not d.get("url") and d.get("file"):
        d["url"] = "/media/" + str(d.get("file")).lstrip("/")
    try:
        d["params"] = json.loads(d.get("params") or "{}")
    except Exception:
        d["params"] = {}
    return d


def _chosen(sid):
    row = db.query("SELECT * FROM shot_takes WHERE shot_id=? AND chosen=1 ORDER BY updated_at DESC LIMIT 1", (sid,)) or []
    return _take_public(row[0]) if row else None


def _take_by_id(tid):
    if not tid:
        return None
    return _take_public(db.one("SELECT * FROM shot_takes WHERE id=?", (tid,)))


def _notes(p):
    arr = p.get("reviewNotes") if isinstance(p.get("reviewNotes"), list) else []
    out = []
    for x in arr:
        if isinstance(x, dict) and x.get("id"):
            out.append({"id": x.get("id"), "at": float(x.get("at") or 0), "kind": x.get("kind") or "visual",
                        "text": str(x.get("text") or "")[:300], "createdAt": x.get("createdAt") or 0})
    out.sort(key=lambda x: (x["at"], x["createdAt"]))
    return out


def _summary(shot):
    sid = shot.get("id")
    p = _params(shot)
    chosen = _chosen(sid)
    reviewed_id = str(p.get("reviewedTakeId") or "")
    reviewed = _take_by_id(reviewed_id) if reviewed_id else None
    review = str(p.get("review") or "pending")
    if review not in ("pending", "accepted", "rework"):
        review = "pending"
    # 旧数据的「已通过」没有 reviewedTakeId：视为已核对当前版本，不误报新版待复核
    new_pending = bool(review == "accepted" and chosen and reviewed_id and reviewed_id != chosen.get("id"))
    scan = p.get("reviewScan") if isinstance(p.get("reviewScan"), dict) else None
    if scan and chosen and scan.get("take_id") != chosen.get("id"):
        scan = None
    return {
        "shot_id": sid,
        "state": review,
        "review_at": int(p.get("reviewAt") or 0),
        "rework_reason": str(p.get("reworkReason") or "")[:300],
        "chosen": chosen,
        "chosen_id": (chosen or {}).get("id") or "",
        "reviewed_take_id": reviewed_id,
        "reviewed_at": int(p.get("reviewedAt") or 0),
        "reviewed_number": (reviewed or {}).get("number") or 0,
        "new_version_pending": new_pending,
        "notes": _notes(p),
        "note_kinds": [{"key": k, "label": lb} for k, lb in NOTE_KINDS],
        "scan": scan,
    }


@router.get("/api/shots/{sid}/review")
def review_get(sid: str):
    return _summary(_shot(sid))


@router.post("/api/shots/{sid}/review/decision")
async def review_decision(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    decision = str(b.get("decision") or "").strip().lower()
    if decision not in ("accepted", "rework", "pending"):
        raise HTTPException(400, "decision 必须是 accepted / rework / pending")
    p = _params(shot)
    now_ms = int(time.time() * 1000)
    chosen = _chosen(sid)
    if decision == "accepted":
        if not chosen:
            raise HTTPException(400, "本段还没有采用成片，无法通过；请先在导演台生成并采用一版")
        p["review"] = "accepted"
        p["reviewAt"] = now_ms
        p["reviewedTakeId"] = chosen.get("id") or ""
        p["reviewedAt"] = now_ms
        p["reworkReason"] = ""
    elif decision == "rework":
        reason = str(b.get("reason") or "").strip()[:300]
        _ns = _notes(p)
        if not reason and not _ns:
            raise HTTPException(400, "请先写下要改的问题（或先记录一条问题标注）")
        if not reason:
            reason = "；".join(("%.1fs %s" % (n["at"], n["text"])) for n in _ns)[:300]
        p["review"] = "rework"
        p["reviewAt"] = 0
        p["reworkReason"] = reason
        p["reworkAt"] = now_ms
    else:
        p["review"] = "pending"
        p["reviewAt"] = 0
        p["reviewedTakeId"] = ""
        p["reviewedAt"] = 0
        p["reworkReason"] = ""
    _save_params(sid, p)
    return {"ok": True, **_summary(db.one("SELECT * FROM shots WHERE id=?", (sid,)))}


@router.post("/api/shots/{sid}/review/seen")
async def review_seen(sid: str, req: Request):
    """复看当前采用成片：新版待复核状态清零（记录已核对到当前采用版本）。"""
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    chosen = _chosen(sid)
    if not chosen:
        raise HTTPException(400, "本段还没有采用成片")
    p = _params(shot)
    p["reviewedTakeId"] = chosen.get("id") or ""
    p["reviewedAt"] = int(time.time() * 1000)
    _save_params(sid, p)
    return {"ok": True, **_summary(db.one("SELECT * FROM shots WHERE id=?", (sid,)))}


@router.post("/api/shots/{sid}/review/notes")
async def review_notes(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    action = str(b.get("action") or "add").strip().lower()
    p = _params(shot)
    arr = [x for x in (p.get("reviewNotes") if isinstance(p.get("reviewNotes"), list) else []) if isinstance(x, dict)]
    if action == "add":
        text = str(b.get("text") or "").strip()[:200]
        if not text:
            raise HTTPException(400, "请填写问题描述")
        kind = str(b.get("kind") or "visual")
        if kind not in [k for k, _ in NOTE_KINDS]:
            kind = "visual"
        try:
            at = round(max(0.0, min(3600.0, float(b.get("at") or 0))), 2)
        except Exception:
            at = 0.0
        if len(arr) >= MAX_NOTES:
            raise HTTPException(400, "本段问题标注已满 %d 条，请先删除不用的" % MAX_NOTES)
        note = {"id": db.uid()[:10], "at": at, "kind": kind, "text": text, "createdAt": int(time.time() * 1000)}
        arr.append(note)
        p["reviewNotes"] = arr
        _save_params(sid, p)
        return {"ok": True, "note": note, "notes": _notes(p)}
    if action == "delete":
        nid = str(b.get("id") or "")
        arr = [x for x in arr if x.get("id") != nid]
        p["reviewNotes"] = arr
        _save_params(sid, p)
        return {"ok": True, "notes": _notes(p)}
    raise HTTPException(400, "action 必须是 add / delete")


# ---------------- 对白核对 ----------------
def _parse_dur(v):
    m = re.search(r"(\d+(?:\.\d+)?)", str(v or ""))
    try:
        return float(m.group(1)) if m else 0.0
    except Exception:
        return 0.0


def _dialogue_fallback(shot):
    """shot.dialogue 为空时，从本段剧本文本里找「说话人：台词」行（最多 8 行）。"""
    seg_id = shot.get("segment_id") or ""
    if not seg_id:
        return ""
    seg = db.one("SELECT content FROM script_segments WHERE id=?", (seg_id,)) or {}
    text = str(seg.get("content") or "")
    if not text:
        return ""
    hits = []
    for line in text.splitlines():
        ln = line.strip()
        if ln and _SPEAKER_RE.match(ln):
            hits.append(ln)
        if len(hits) >= 8:
            break
    return "\n".join(hits)


def _dialogue_view(shot, p):
    raw = str(shot.get("dialogue") or "").strip() or _dialogue_fallback(shot)
    lines_raw = [x.strip() for x in re.split(r"\n+", raw) if x.strip()]
    seg = db.one("SELECT duration FROM script_segments WHERE id=?", (shot.get("segment_id") or "",)) or {}
    dur = _parse_dur(shot.get("duration")) or _parse_dur(seg.get("duration"))
    meta = p.get("dialogueMeta") if isinstance(p.get("dialogueMeta"), dict) else {}
    out = []
    used = 0.0
    total_est = 0.0
    for i, ln in enumerate(lines_raw):
        m = _SPEAKER_RE.match(ln)
        if m:
            speaker, tone, text = m.group(1).strip(), (m.group(2) or "").strip(), m.group(3).strip()
        else:
            speaker, tone, text = "", "", ln
        mm = meta.get(str(i)) if isinstance(meta.get(str(i)), dict) else {}
        kind = str(mm.get("kind") or "")
        if kind not in [k for k, _ in DIALOGUE_KINDS]:
            guess = (speaker + " " + tone + " " + text[:6])
            if re.search(r"旁白|解说|画外音|OS\b|VO\b", guess, re.I):
                kind = "narration"
            elif re.search(r"心声|内心|独白", guess):
                kind = "inner"
            else:
                kind = "on"
        speak = bool(mm.get("speak", True))
        dspk = str(mm.get("speaker") or speaker or "未指定")[:24]
        tone = str(mm.get("tone") or tone or "")[:12]
        try:
            rate = max(-40, min(60, int(mm.get("rate") or 0)))
        except Exception:
            rate = 0
        try:
            strength = max(0.0, min(1.0, float(mm.get("strength") if mm.get("strength") is not None else 1.0)))
        except Exception:
            strength = 1.0
        chars = len(re.sub(r"\s+", "", text))
        punct = len(_PUNCT_RE.findall(text))
        est = round(max(0.8, chars / 4.5 + punct * 0.25), 1)
        overflow = False
        suggest_max = 0
        if speak:
            total_est += est
            if dur > 0:
                remain = round(dur - used, 1)
                if remain < est:
                    overflow = True
                    suggest_max = max(0, int(max(0.0, dur - used) * 4.5))
                used += est
        out.append({
            "idx": i, "raw": ln, "speaker": dspk, "speaker_raw": speaker, "tone": tone, "rate": rate, "strength": round(strength, 2), "text": text,
            "kind": kind, "speak": speak, "chars": chars, "est": est,
            "overflow": overflow, "suggest_max": suggest_max,
        })
    return {
        "lines": out, "duration": dur, "total_est": round(total_est, 1),
        "over_by": round(max(0.0, total_est - dur), 1) if dur > 0 else 0.0,
        "overflow": bool(dur > 0 and total_est > dur + 0.05),
        "kinds": [{"key": k, "label": lb} for k, lb in DIALOGUE_KINDS],
        "meta": meta,
    }


@router.get("/api/shots/{sid}/dialogue")
def dialogue_get(sid: str):
    shot = _shot(sid)
    return {**_dialogue_view(shot, _params(shot)), "shot_id": sid}


@router.post("/api/shots/{sid}/dialogue")
async def dialogue_save(sid: str, req: Request):
    shot = _shot(sid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    p = _params(shot)
    view = _dialogue_view(shot, p)
    incoming = b.get("meta") if isinstance(b.get("meta"), dict) else {}
    cur = p.get("dialogueMeta") if isinstance(p.get("dialogueMeta"), dict) else {}
    cur = dict(cur)
    valid_idx = {str(x["idx"]) for x in view["lines"]}
    for k, v in incoming.items():
        k = str(k)
        if k not in valid_idx or not isinstance(v, dict):
            continue
        item = dict(cur.get(k) or {}) if isinstance(cur.get(k), dict) else {}
        if "kind" in v and str(v.get("kind")) in [kk for kk, _ in DIALOGUE_KINDS]:
            item["kind"] = str(v["kind"])
        if "speak" in v:
            item["speak"] = bool(v.get("speak"))
        if "speaker" in v:
            item["speaker"] = str(v.get("speaker") or "").strip()[:24]
        if "tone" in v:
            item["tone"] = str(v.get("tone") or "").strip()[:12]
        if "rate" in v:
            try:
                item["rate"] = max(-40, min(60, int(v.get("rate") or 0)))
            except Exception:
                pass
        if "strength" in v:
            try:
                item["strength"] = round(max(0.0, min(1.0, float(v.get("strength") if v.get("strength") is not None else 1.0))), 2)
            except Exception:
                pass
        cur[k] = item
    p["dialogueMeta"] = cur
    _save_params(sid, p)
    return {"ok": True, **_dialogue_view(db.one("SELECT * FROM shots WHERE id=?", (sid,)), p), "shot_id": sid}


# ---------------- 黑帧 / 近静音扫描（ffmpeg） ----------------
def _ffmpeg():
    return shutil.which("ffmpeg") or "/usr/bin/ffmpeg"


def _take_path(take):
    if not take:
        return ""
    f = str(take.get("file") or "").strip()
    u = str(take.get("url") or "").strip()
    cands = []
    if f:
        cands.append(f if os.path.isabs(f) else os.path.join(cfg.ASSET_DIR, f))
    if u.startswith("/media/"):
        cands.append(os.path.join(cfg.ASSET_DIR, u[len("/media/"):]))
    for c in cands:
        if os.path.isfile(c):
            return c
    return ""


_BLACK_RE = re.compile(r"black_start:\s*([0-9.]+)\s+black_end:\s*([0-9.]+)\s+black_duration:\s*([0-9.]+)")
_SIL_START = re.compile(r"silence_start:\s*(-?[0-9.]+)")
_SIL_END = re.compile(r"silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)")


def _run_ff(path, args, timeout=30):
    exe = _ffmpeg()
    cmd = [exe, "-hide_banner", "-nostats", "-i", path] + args + ["-f", "null", "-"]
    try:
        pr = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout)
        return (pr.stderr or b"").decode("utf-8", "ignore")
    except Exception:
        return ""


@router.post("/api/shots/{sid}/review/scan")
def review_scan(sid: str):
    shot = _shot(sid)
    chosen = _chosen(sid)
    if not chosen:
        raise HTTPException(400, "本段还没有采用成片，无法扫描")
    fp = _take_path(chosen)
    if not fp:
        return {"ok": False, "error": "找不到本段成片的本地文件（远程 URL 版本的成片暂不支持扫描）"}
    black = []
    err_black = _run_ff(fp, ["-vf", "blackdetect=d=0.4:pix_th=0.10", "-an"])
    for m in _BLACK_RE.finditer(err_black):
        try:
            black.append({"start": round(float(m.group(1)), 2), "end": round(float(m.group(2)), 2), "duration": round(float(m.group(3)), 2)})
        except Exception:
            pass
        if len(black) >= 20:
            break
    silence = []
    err_sil = _run_ff(fp, ["-af", "silencedetect=noise=-38dB:d=1.2", "-vn"])
    pend = None
    for line in err_sil.splitlines():
        ms = _SIL_START.search(line)
        if ms:
            pend = max(0.0, float(ms.group(1)))
            continue
        me = _SIL_END.search(line)
        if me:
            try:
                end = float(me.group(1))
                start = pend if pend is not None else max(0.0, end - float(me.group(2)))
                silence.append({"start": round(start, 2), "end": round(end, 2), "duration": round(float(me.group(2)), 2)})
            except Exception:
                pass
            pend = None
        if len(silence) >= 20:
            break
    scan = {"at": int(time.time() * 1000), "take_id": chosen.get("id"), "number": chosen.get("number") or 0,
            "black": black, "silence": silence, "file": str(chosen.get("file") or "")}
    p = _params(shot)
    p["reviewScan"] = scan
    _save_params(sid, p)
    return {"ok": True, **scan}
