"""本机 Whisper 转写子进程（由 app/local_asr.py 调用，不直接对外）。

两种模式：
  --serve（常驻，local_asr 默认使用）：加载一次模型常驻显存，stdin 每行一个请求 JSON，
      {"wav": "/tmp/x.wav", "language": "zh", "prompt": ""}；stdout 每行一个结果 JSON。stdin EOF 即退出。
      常驻由 local_asr 管理：空闲超时会被杀掉释放显存；显存放不下自动退回 CPU。
  单次（调试用）：python whisper_worker.py --wav audio.wav --model /path/medium.pt [--language zh]

输出 JSON：
  {"ok": true, "text": "...", "segments": [{"start": 0.0, "end": 1.2, "text": "..."}], "language": "zh", "device": "cuda", "model": "medium"}
  {"ok": false, "error": "..."}
"""
import argparse
import json
import sys


def _out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# 简体提示词（中文不加提示词时 Whisper 常输出繁体）；极短音频偶发把提示词复述到尾部，这里剔除
_ZH_PROMPT = "以下是普通话的句子。"
_LEAKS = ("以下是普通话的句子。", "以下是普通话的句子", "使用简体中文。", "使用简体中文")


def _clean(txt):
    t = str(txt or "").strip()
    changed = True
    while changed and t:
        changed = False
        for lk in _LEAKS:
            if t.endswith(lk):
                t = t[:-len(lk)].rstrip("，,。. 、")
                changed = True
            elif t.startswith(lk):
                t = t[len(lk):].lstrip("，,。. 、")
                changed = True
    return t.strip()


def _run_one(whisper, torch, model, model_id, dev, wav, language="", prompt=""):
    lang = str(language or "").strip().lower()
    audio = whisper.load_audio(wav)
    use_lang = lang
    if not use_lang:
        # 先探测语种：中文补简体提示词，避免默认输出繁体
        mdev = next(model.parameters()).device
        mel = whisper.log_mel_spectrogram(whisper.pad_or_trim(audio), n_mels=model.dims.n_mels).to(mdev)
        _, probs = model.detect_language(mel)
        use_lang = str(max(probs, key=probs.get))
    pr = prompt or (_ZH_PROMPT if use_lang == "zh" else "")
    kw = {"language": use_lang, "fp16": dev.startswith("cuda"), "verbose": False}
    if pr:
        kw["initial_prompt"] = pr
    r = model.transcribe(audio, **kw)
    segs = []
    for s in (r.get("segments") or []):
        txt = _clean(s.get("text"))
        if not txt:
            continue
        segs.append({"start": float(s.get("start") or 0.0), "end": float(s.get("end") or 0.0), "text": txt})
    return {"ok": True, "text": _clean(r.get("text")), "segments": segs,
            "language": use_lang, "device": dev, "model": model_id}


def _load(whisper, torch, path, device):
    pref = (device or "").strip().lower() or ("cuda" if torch.cuda.is_available() else "cpu")
    last = None
    for dev in [pref] + [d for d in ("cuda", "cpu") if d != pref]:
        try:
            model = whisper.load_model(path, device=dev)
            return model, dev
        except Exception as e:
            last = e
            low = str(e).lower()
            oom = ("out of memory" in low) or ("cuda" in low and "alloc" in low) or type(e).__name__ == "OutOfMemoryError"
            if not (oom and dev != "cpu"):
                raise
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass
    raise last or RuntimeError("模型加载失败")


def _serve(a, whisper, torch):
    model_id = a.model_id or a.model
    try:
        model, dev = _load(whisper, torch, a.model, a.device)
    except Exception as e:
        _out({"ok": False, "error": "模型加载失败（%s）：%s" % (model_id, str(e)[:180])})
        return 3
    _out({"ok": True, "ready": True, "device": dev, "model": model_id})
    for line in sys.stdin:
        s = (line or "").strip()
        if not s:
            continue
        try:
            req = json.loads(s)
        except Exception:
            req = {}
        wav = str(req.get("wav") or "")
        try:
            res = _run_one(whisper, torch, model, model_id, dev, wav, req.get("language") or "", req.get("prompt") or "")
            _out(res)
        except Exception as e:
            low = str(e).lower()
            oom = ("out of memory" in low) or ("cuda" in low and "alloc" in low) or type(e).__name__ == "OutOfMemoryError"
            if oom and dev.startswith("cuda"):
                # 显存放不下：释放并改 CPU 重新加载
                try:
                    del model
                    torch.cuda.empty_cache()
                    model, dev = _load(whisper, torch, a.model, "cpu")
                    res = _run_one(whisper, torch, model, model_id, dev, wav, req.get("language") or "", req.get("prompt") or "")
                    _out(res)
                    continue
                except Exception as e2:
                    e = e2
            _out({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200])})
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", default="")
    ap.add_argument("--model", required=True)      # .pt 模型文件路径
    ap.add_argument("--model-id", default="")
    ap.add_argument("--language", default="")
    ap.add_argument("--prompt", default="")
    ap.add_argument("--device", default="")
    ap.add_argument("--serve", action="store_true")
    a = ap.parse_args()

    try:
        import torch
        import whisper
    except Exception as e:  # pragma: no cover - 依赖缺失时给出明确提示
        _out({"ok": False, "error": "本机未安装 openai-whisper / torch：%s" % str(e)[:160]})
        return 2

    if a.serve:
        return _serve(a, whisper, torch)
    try:
        model, dev = _load(whisper, torch, a.model, a.device)
        res = _run_one(whisper, torch, model, a.model_id or a.model, dev, a.wav, a.language, a.prompt)
        _out(res)
        return 0
    except Exception as e:
        _out({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200])})
        return 1


if __name__ == "__main__":
    sys.exit(main())
