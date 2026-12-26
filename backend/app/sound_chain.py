"""声音链补齐（觅映）：语音转写字幕（ASR）与从提示词推导配乐 / 环境音。

- derive_sound：从每段英文/中文提示词里读 non_diegetic_music / overall_soundscape 字段（或中文关键词句），
  写回本段后期设置（配乐/环境音提示词 + 启用），并记录 shots.params.soundPlan，可被后期台与整集推导复用；
- transcribe_shot：对已采用成片音轨（或指定音频素材）做语音转写，把带时间轴的 segments 按成片时长缩放后
  写成本段「自定义字幕」，与后期字幕/混音/整集 SRT 完全联动。转写引擎二选一（settings.active_asr）：
  本机 Whisper（local_asr.py，镜像自带 openai-whisper + /opt/ComfyUI/models/stt/whisper 模型）或
  OpenAI 兼容 /audio/transcriptions 接口。
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import time

import httpx

from . import config as cfg, db

_FIELDS = ["subject_definitions", "summary", "retention_analysis", "detailed_description",
           "integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"]
_EMPTY = {"", "n/a", "na", "none", "null", "-", "—", "无", "无配乐", "无音乐", "无环境音", "no non-diegetic music.",
          "no non-diegetic music", "no sound", "no ambience", "no ambience.", "no music", "no music."}


def _params(shot):
    try:
        p = json.loads(shot.get("params") or "{}")
    except Exception:
        p = {}
    return p if isinstance(p, dict) else {}


def _field(text, name):
    m = re.search(r"(?im)^\s*%s\s*[:：]\s*(.*)$" % name, text or "")
    if not m:
        return ""
    lines = []
    first = (m.group(1) or "").strip()
    if first:
        lines.append(first)
    rest = (text or "")[m.end():]
    for ln in rest.splitlines():
        s = ln.strip()
        if not s:
            if lines:
                break
            continue
        if re.match(r"(?i)^(%s)\s*[:：]" % "|".join(_FIELDS), s):
            break
        if re.match(r"^(\[|<|\(S\d+\)|subject_definitions|summary|detailed|integrated|retention|overall|non_diegetic)", s):
            break
        lines.append(s)
        if len(lines) >= 3:
            break
    return " ".join(lines).strip()


def _clean_val(v):
    s = re.sub(r"\s+", " ", str(v or "")).strip().strip('"“”\'')
    if not s or s.lower() in _EMPTY:
        return ""
    return s[:400]


def _cn_find(text, kind):
    """中文提示词兜底：找包含关键词的短句（配乐 / 环境音 / 音效）。"""
    if not text:
        return ""
    pats = (r"(?:配乐|背景音乐|音乐|BGM)[^。；;\n]{0,60}") if kind == "music" else r"(?:环境音|环境声|氛围声|音效|背景声|雨声|风声|街道声|人群声)[^。；;\n]{0,60}"
    m = re.search(pats, text, re.I)
    return _clean_val(m.group(0)) if m else ""


def derive_for_shot(shot, apply=True):
    """推导单段配乐/环境音并（可选）写回本段后期设置。"""
    text = str(shot.get("prompt") or "") + "\n" + str(shot.get("description") or "")
    music = _clean_val(_field(text, "non_diegetic_music")) or _cn_find(text, "music")
    amb = _clean_val(_field(text, "overall_soundscape")) or _cn_find(text, "ambience")
    p = _params(shot)
    post = p.get("post") if isinstance(p.get("post"), dict) else {}
    post = dict(post)
    media = post.get("media") if isinstance(post.get("media"), dict) else {}
    media = dict(media)
    applied_music = applied_amb = False
    now = int(time.time())
    if apply and (music or amb):
        for kind, val in (("music", music), ("ambience", amb)):
            if not val:
                continue
            cur = media.get(kind) if isinstance(media.get(kind), dict) else {}
            cur = dict(cur)
            # 已有自定义且写了提示词的段不覆盖（尊重人工编辑）
            if cur.get("mode") == "custom" and str(cur.get("prompt") or "").strip():
                continue
            cur.update({"mode": "custom", "enabled": True, "prompt": val[:1000]})
            cur.pop("assetId", None) if not cur.get("assetId") else None
            cur.setdefault("assetId", "")
            media[kind] = cur
            if kind == "music":
                applied_music = True
            else:
                applied_amb = True
        post["media"] = media
        p["post"] = post
        p["soundPlan"] = {"music": music or "", "ambience": amb or "", "at": now, "source": "prompt"}
        db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), shot.get("id")))
    return {"shot_id": shot.get("id"), "idx": shot.get("idx"), "title": shot.get("title") or "",
            "music": music, "ambience": amb, "applied_music": applied_music, "applied_ambience": applied_amb,
            "source": "prompt" if (music or amb) else "none"}


def derive_sound(pid="", script_id="", shot_id=""):
    """项目级 / 整集级 / 单段级推导配乐与环境音。"""
    from . import delivery as dlv
    if shot_id:
        shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,))
        if not shot:
            raise RuntimeError("镜头不存在")
        shots = [shot]
        script_id = shot.get("script_id") or script_id
        pid = shot.get("project_id") or pid
    else:
        _script, shots = dlv.scope(pid, script_id)
        script_id = (_script or {}).get("id") or script_id
    rows = [derive_for_shot(s, apply=True) for s in shots]
    return {"ok": True, "project_id": pid, "script_id": script_id, "shots": rows,
            "count": len(rows), "derived": sum(1 for r in rows if r["source"] == "prompt"),
            "applied_music": sum(1 for r in rows if r["applied_music"]),
            "applied_ambience": sum(1 for r in rows if r["applied_ambience"]), "at": int(time.time() * 1000)}


# ---------------- ASR 语音转写字幕 ----------------
def asr_pref():
    """ASR 引擎偏好（settings.active_asr）：
    {"engine": "local"|"api", "local_model": "medium", "provider_id": "...", "model": "..."}。"""
    act = db.get_setting("active_asr", {}) or {}
    return act if isinstance(act, dict) else {}


def _api_asr():
    """可用的 OpenAI 兼容语音转文字接口：(provider, model) 或 (None, "")。"""
    act = asr_pref()
    if act.get("provider_id"):
        p = db.one("SELECT * FROM providers WHERE id=?", (act.get("provider_id"),))
        if p:
            ms = db.jload(p.get("models"), [])
            model = str(act.get("model") or (ms[0] if ms else "") or "").strip()
            if model:
                return p, model
    rows = db.query("SELECT * FROM providers WHERE kind='audio' AND enabled=1 ORDER BY created_at LIMIT 5") or []
    for p in rows:
        ms = db.jload(p.get("models"), [])
        model = str(ms[0] if ms else "").strip()
        if model:
            return p, model
    return None, ""


def _local_model(act=None):
    """本机 Whisper 档位：settings.active_asr.local_model → 缺省 medium（不在本机则取首个可用）。"""
    from . import local_asr
    act = act if isinstance(act, dict) else asr_pref()
    ids = [m["id"] for m in local_asr.available_models()]
    want = str(act.get("local_model") or "").strip()
    if want in ids:
        return want
    return local_asr.default_model()


def resolve_asr():
    """按偏好选转写引擎：返回 (engine, provider, model)，engine ∈ local / api / none。
    未指定引擎时：已配置的 API 音频接口优先（兼容旧行为），没有则自动用本机 Whisper。"""
    from . import local_asr
    act = asr_pref()
    eng = str(act.get("engine") or "").strip().lower()
    p, pm = _api_asr()
    loc = local_asr.status()
    if eng == "local":
        return ("local", None, _local_model(act)) if loc["available"] else ("none", None, "")
    if eng == "api":
        return ("api", p, pm) if (p and pm) else ("none", None, "")
    if p and pm:
        return "api", p, pm
    if loc["available"]:
        return "local", None, _local_model(act)
    return "none", None, ""


def asr_status():
    from . import local_asr
    act = asr_pref()
    eng, p, m = resolve_asr()
    p_api, m_api = _api_asr()
    loc = local_asr.status()
    hint = ""
    if eng == "none":
        if not loc["available"]:
            hint = "本机 Whisper 不可用（%s）；可在「服务与接口 → 模型服务商与密钥」新增 OpenAI 兼容语音转文字接口（如 Whisper），类型选音频" % loc["dir"]
        else:
            hint = "还没有可用的语音转文字引擎"
    return {"configured": eng != "none", "engine": eng,
            "provider_id": (p or {}).get("id") or "", "provider": (p or {}).get("name") or "", "model": m,
            "local": {"available": loc["available"], "dir": loc["dir"], "models": loc["models"],
                      "model": _local_model(act), "selected": str(act.get("local_model") or ""), "busy": loc["busy"]},
            "api": {"configured": bool(p_api and m_api), "provider": (p_api or {}).get("name") or "",
                    "provider_id": (p_api or {}).get("id") or "", "model": m_api},
            "hint": hint}


def _extract_wav(src, dst):
    try:
        pr = subprocess.run(["/usr/bin/ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vn",
                             "-ac", "1", "-ar", "16000", "-f", "wav", dst], capture_output=True, timeout=180)
        return pr.returncode == 0 and os.path.isfile(dst) and os.path.getsize(dst) > 512
    except Exception:
        return False


def _parse_asr(data):
    cues = []
    if isinstance(data, dict):
        segs = data.get("segments")
        if isinstance(segs, list):
            for s in segs:
                if not isinstance(s, dict):
                    continue
                txt = str(s.get("text") or "").strip()
                if not txt:
                    continue
                try:
                    a = float(s.get("start") or 0)
                    b = float(s.get("end") or (a + 1.0))
                except Exception:
                    a, b = 0.0, 1.0
                cues.append({"start": max(0.0, a), "end": max(a + 0.1, b), "text": txt[:200]})
        txt = str(data.get("text") or "").strip()
        if not cues and txt:
            cues.append({"start": 0.0, "end": 0.0, "text": txt[:200]})
    return cues


async def _run_asr_wav(wav, engine, provider, model, lang):
    """对抽好的 wav 执行转写，返回 (data, provider_label, model_label)。"""
    if engine == "local":
        from . import local_asr
        res = await asyncio.to_thread(local_asr.transcribe, wav, model, lang)
        data_j = {"text": res.get("text") or "", "segments": res.get("segments") or []}
        return data_j, "本机 Whisper", "whisper-" + str(res.get("model") or model)
    data = open(wav, "rb").read()
    base = str(provider.get("base_url") or "").rstrip("/")
    url = base if base.endswith("/audio/transcriptions") else (base + "/audio/transcriptions")
    headers = {"Authorization": "Bearer " + str(provider.get("api_key") or "")}
    payload = {"model": model, "response_format": "verbose_json"}
    if lang:
        payload["language"] = lang
    async with httpx.AsyncClient(timeout=600) as client:
        r = await client.post(url, headers=headers, data=payload, files={"file": ("audio.wav", data, "audio/wav")})
        if r.status_code in (400, 404, 415, 422) and payload.get("response_format") == "verbose_json":
            # 部分兼容接口只支持 json / srt
            payload["response_format"] = "json"
            r = await client.post(url, headers=headers, data=payload, files={"file": ("audio.wav", data, "audio/wav")})
        if r.status_code >= 400:
            raise RuntimeError("语音转写接口返回 %d：%s" % (r.status_code, (r.text or "")[:200]))
        try:
            data_j = r.json()
        except Exception:
            data_j = {"text": (r.text or "").strip()}
    return data_j, provider.get("name") or "", model


async def transcribe_shot(sid, body=None):
    from . import delivery as dlv
    body = body if isinstance(body, dict) else {}
    shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not shot:
        raise RuntimeError("镜头不存在")
    engine, provider, model = resolve_asr()
    if engine == "none":
        raise RuntimeError(asr_status().get("hint") or "还没有可用的语音转文字引擎")
    src = ""
    take_dur = 0.0
    source = str(body.get("source") or "take").lower()
    if source == "asset" and body.get("asset_id"):
        a = db.one("SELECT path, name FROM assets WHERE id=?", (body.get("asset_id"),))
        if a and a.get("path"):
            p = os.path.join(cfg.ASSET_DIR, a["path"])
            if os.path.isfile(p):
                src = p
    if not src:
        take = dlv.chosen_take(shot)
        if not take or str(take.get("status") or "") != "done":
            raise RuntimeError("本段还没有已采用成片，无法抽取音轨转写（可先出片并采用，或改用音频素材）")
        src = dlv.media_path(take)
        try:
            take_dur = float(take.get("duration") or 0) or float(dlv.probe(src).get("duration") or 0)
        except Exception:
            take_dur = float(take.get("duration") or 0)
    if not src or not os.path.isfile(src):
        raise RuntimeError("找不到音频来源文件（成片可能不在本机）")
    lang = str(body.get("language") or "").strip()
    tmpdir = tempfile.mkdtemp(prefix="miseva_asr_")
    wav = os.path.join(tmpdir, "audio.wav")
    try:
        if not _extract_wav(src, wav):
            raise RuntimeError("音频抽取失败（ffmpeg）：来源文件可能没有音轨")
        data_j, prov_label, model_label = await _run_asr_wav(wav, engine, provider, model, lang)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    cues = _parse_asr(data_j)
    if not cues:
        raise RuntimeError("语音转写没有返回可用文本（音频里可能没有人声；可换更高档位的模型，或检查成片音轨）")
    # 时间轴按成片时长缩放（ASR 时长可能与成片时长有偏差）
    end_max = max(c["end"] for c in cues) or 0.0
    if take_dur > 0.2 and end_max > 0.2:
        k = take_dur / end_max
        for c in cues:
            c["start"] = round(max(0.0, c["start"] * k), 2)
            c["end"] = round(max(c["start"] + 0.1, min(take_dur, c["end"] * k)), 2)
    else:
        for c in cues:
            c["start"] = round(c["start"], 2)
            c["end"] = round(max(c["start"] + 0.1, c["end"]), 2)
    lines = [{"idx": i, "speaker": "", "kind": "on", "text": c["text"], "start": c["start"], "end": c["end"]} for i, c in enumerate(cues)]
    p = _params(shot)
    post = p.get("post") if isinstance(p.get("post"), dict) else {}
    post = dict(post)
    post["subtitle"] = {"mode": "custom", "lines": lines, "source": "asr", "at": int(time.time())}
    p["post"] = post
    db.execute("UPDATE shots SET params=? WHERE id=?", (json.dumps(p, ensure_ascii=False), sid))
    return {"ok": True, "shot_id": sid, "count": len(lines), "cues": lines, "duration": round(take_dur, 2),
            "provider": prov_label, "model": model_label, "engine": engine, "source": source}
