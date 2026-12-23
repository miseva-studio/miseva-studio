#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地 AI 服务（OpenAI 兼容）：写作模型 Qwen3-4B + 识图模型 Qwen3-VL-4B。
- 权重复用公共模型库 /.autodl-model/data，不额外占用本地硬盘。
- 开机不预热，首次使用时按需加载；空闲 10 分钟或 ComfyUI 有任务时自动释放显存。
"""
import os, sys, json, time, base64, io, threading, gc, argparse, uuid, re

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import torch
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
import uvicorn

TEXT_PATH = os.environ.get("LOCAL_TEXT_MODEL", "/.autodl-model/data/Qwen/Qwen3-4B")
VL_PATH = os.environ.get("LOCAL_VL_MODEL", "/.autodl-model/data/Qwen/Qwen3-VL-4B-Instruct")
IDLE_SECONDS = int(os.environ.get("LOCAL_AI_IDLE", "600"))
TEXT_ID = "qwen3-4b"
VL_ID = "qwen3-vl-4b"
COMFY_QUEUE_URL = os.environ.get("COMFY_QUEUE_URL", "http://127.0.0.1:6008/queue")

_lock = threading.RLock()
_slot_locks = {"text": threading.RLock(), "vision": threading.RLock()}
_slots = {
    "text": {"model": None, "tok": None, "last": 0.0, "loading": False},
    "vision": {"model": None, "proc": None, "last": 0.0, "loading": False},
}
_comfy_busy_prev = False

app = FastAPI(title="Local AI")


def _free_vram():
    try:
        gc.collect()
        torch.cuda.empty_cache()
        torch.cuda.ipc_collect()
    except Exception:
        pass


def _vram_gb():
    try:
        return round(torch.cuda.memory_allocated() / 1e9, 2)
    except Exception:
        return 0.0


def _unload(kind=None):
    """按模型槽位卸载；同一槽位的锁保证不会在推理中途释放模型。"""
    kinds = [kind] if kind else ["text", "vision"]
    changed = False
    for k in kinds:
        with _slot_locks[k]:
            s = _slots[k]
            if s["model"] is not None:
                s["model"] = None
                s["tok"] = None
                s["proc"] = None
                changed = True
    if changed:
        _free_vram()


def _load_text():
    s = _slots["text"]
    with _slot_locks["text"]:
        if s["model"] is not None:
            s["last"] = time.time()
            return s["tok"], s["model"]
        s["loading"] = True
        try:
            from transformers import AutoTokenizer, AutoModelForCausalLM
            tok = AutoTokenizer.from_pretrained(TEXT_PATH, local_files_only=True)
            model = AutoModelForCausalLM.from_pretrained(TEXT_PATH, dtype=torch.bfloat16, device_map="cuda", use_kernels=False, local_files_only=True)
            model.eval()
            s.update(tok=tok, model=model, last=time.time())
            return tok, model
        finally:
            s["loading"] = False


def _load_vl():
    s = _slots["vision"]
    with _slot_locks["vision"]:
        if s["model"] is not None:
            s["last"] = time.time()
            return s["proc"], s["model"]
        s["loading"] = True
        try:
            from transformers import AutoProcessor, AutoModelForImageTextToText
            proc = AutoProcessor.from_pretrained(VL_PATH, local_files_only=True)
            model = AutoModelForImageTextToText.from_pretrained(VL_PATH, dtype=torch.bfloat16, device_map="cuda", use_kernels=False, local_files_only=True)
            model.eval()
            s.update(proc=proc, model=model, last=time.time())
            return proc, model
        finally:
            s["loading"] = False


def _comfy_busy():
    try:
        import httpx
        r = httpx.get(COMFY_QUEUE_URL, timeout=1.0)
        if r.status_code != 200:
            return False
        j = r.json()
        return bool((j.get("queue_running") or []) or (j.get("queue_pending") or []))
    except Exception:
        return False


def _watch():
    global _comfy_busy_prev
    while True:
        time.sleep(2)
        try:
            busy = _comfy_busy()
            if busy:
                # ComfyUI 有任务时让出显存，避免 OOM（延迟加载下一回约几秒）
                if _slots["text"]["model"] is not None or _slots["vision"]["model"] is not None:
                    _unload()
                _comfy_busy_prev = True
                continue
            now = time.time()
            for k in ("text", "vision"):
                s = _slots[k]
                if s["model"] is not None and now - s["last"] > IDLE_SECONDS:
                    _unload(k)
        except Exception:
            pass


def _warmup():
    time.sleep(2)
    try:
        _load_text()
    except Exception as e:
        print("[warmup] text load failed:", str(e)[:200], flush=True)
    try:
        _load_vl()
    except Exception as e:
        print("[warmup] vision load failed:", str(e)[:200], flush=True)


def _data_url_to_image(url):
    from PIL import Image
    if isinstance(url, str) and url.startswith("data:"):
        b64 = url.split(",", 1)[1]
        return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
    if isinstance(url, str) and (url.startswith("http://") or url.startswith("https://")):
        import httpx
        r = httpx.get(url, timeout=20, follow_redirects=True)
        r.raise_for_status()
        return Image.open(io.BytesIO(r.content)).convert("RGB")
    if isinstance(url, str) and os.path.isfile(url):
        return Image.open(url).convert("RGB")
    raise ValueError("unsupported image")


def _to_vl_messages(messages):
    out = []
    for m in messages or []:
        role = m.get("role", "user")
        c = m.get("content")
        if isinstance(c, str):
            out.append({"role": role, "content": [{"type": "text", "text": c}]})
        elif isinstance(c, list):
            parts = []
            for p in c:
                if not isinstance(p, dict):
                    continue
                if p.get("type") == "text":
                    parts.append({"type": "text", "text": p.get("text") or ""})
                elif p.get("type") in ("image_url", "image"):
                    u = p.get("image_url")
                    if isinstance(u, dict):
                        u = u.get("url")
                    if not u:
                        u = p.get("image")
                    parts.append({"type": "image", "image": _data_url_to_image(u)})
            if not parts:
                parts.append({"type": "text", "text": ""})
            out.append({"role": role, "content": parts})
        else:
            out.append({"role": role, "content": [{"type": "text", "text": ""}]})
    return out


def _has_image(messages):
    for m in messages or []:
        c = m.get("content")
        if isinstance(c, list) and any(isinstance(p, dict) and p.get("type") in ("image_url", "image") for p in c):
            return True
    return False


def _text_inputs(tok, messages, enable_thinking):
    try:
        s = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=bool(enable_thinking))
    except TypeError:
        s = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    return tok(s, return_tensors="pt").to("cuda")


def _gen_params(body, default_max=1024):
    max_new = int(body.get("max_tokens") or body.get("max_completion_tokens") or default_max)
    max_new = max(16, min(8192, max_new))
    temp = body.get("temperature")
    try:
        temp = float(temp) if temp is not None else 0.0
    except Exception:
        temp = 0.0
    kw = {"max_new_tokens": max_new}
    if temp and temp > 0:
        kw.update(do_sample=True, temperature=temp, top_p=float(body.get("top_p") or 0.9))
    else:
        kw.update(do_sample=False)
    return kw


@app.get("/health")
def health():
    tl = _slots["text"]["model"] is not None
    vl = _slots["vision"]["model"] is not None
    loaded = "text+vision" if (tl and vl) else ("text" if tl else ("vision" if vl else None))
    return {"ok": True, "loaded": loaded, "text_loaded": tl, "vision_loaded": vl,
            "loading": "text" if _slots["text"]["loading"] else ("vision" if _slots["vision"]["loading"] else None),
            "vram_gb": _vram_gb(), "text_model": TEXT_ID, "vision_model": VL_ID,
            "text_path": TEXT_PATH, "vision_path": VL_PATH}


@app.post("/unload")
def unload():
    _unload()
    return {"ok": True}


@app.get("/v1/models")
def models():
    now = int(time.time())
    return {"object": "list", "data": [
        {"id": TEXT_ID, "object": "model", "created": now, "owned_by": "local"},
        {"id": VL_ID, "object": "model", "created": now, "owned_by": "local"},
    ]}


@app.post("/v1/chat/completions")
async def chat_completions(req: Request):
    try:
        body = await req.json()
    except Exception:
        return JSONResponse({"error": {"message": "bad json"}}, status_code=400)
    messages = body.get("messages") or []
    model_name = str(body.get("model") or "").lower()
    use_vl = ("vl" in model_name) or _has_image(messages)
    stream = bool(body.get("stream"))
    enable_thinking = body.get("enable_thinking")
    if enable_thinking is None:
        enable_thinking = ("thinking" in model_name)
    cid = "chatcmpl-" + uuid.uuid4().hex[:16]
    created = int(time.time())
    if use_vl:
        try:
            with _slot_locks["vision"]:
                proc, model = _load_vl()
                vl_msgs = _to_vl_messages(messages)
                inputs = proc.apply_chat_template(vl_msgs, add_generation_prompt=True, tokenize=True, return_dict=True, return_tensors="pt").to("cuda")
                _slots["vision"]["last"] = time.time()
                n_in = inputs["input_ids"].shape[1]
                kw = _gen_params(body, 768)
                with torch.no_grad():
                    out = model.generate(**inputs, **kw)
                _slots["vision"]["last"] = time.time()
                text = proc.batch_decode(out[:, n_in:], skip_special_tokens=True)[0]
        except Exception as e:
            return JSONResponse({"error": {"message": "local vision error: " + str(e)[:300]}}, status_code=500)
        if not stream:
            return {"id": cid, "object": "chat.completion", "created": created, "model": VL_ID,
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}
        async def gen_vl():
            yield "data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": created, "model": VL_ID,
                                          "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
            yield "data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": created, "model": VL_ID,
                                          "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}) + "\n\n"
            yield "data: [DONE]\n\n"
        return StreamingResponse(gen_vl(), media_type="text/event-stream")
    try:
        tok, model = _load_text()
        inputs = _text_inputs(tok, messages, enable_thinking)
        _slots["text"]["last"] = time.time()
        n_in = inputs["input_ids"].shape[1]
        kw = _gen_params(body, 1024)
    except Exception as e:
        return JSONResponse({"error": {"message": "local text error: " + str(e)[:300]}}, status_code=500)
    if not stream:
        try:
            with _slot_locks["text"]:
                with torch.no_grad():
                    out = model.generate(**inputs, **kw)
                _slots["text"]["last"] = time.time()
                text = tok.decode(out[0][n_in:], skip_special_tokens=True)
        except Exception as e:
            return JSONResponse({"error": {"message": "local text generate error: " + str(e)[:300]}}, status_code=500)
        return {"id": cid, "object": "chat.completion", "created": created, "model": TEXT_ID,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}
    async def gen_text():
        from transformers import TextIteratorStreamer
        streamer = TextIteratorStreamer(tok, skip_prompt=True, skip_special_tokens=True)
        err = {}

        def run():
            try:
                with _slot_locks["text"]:
                    with torch.no_grad():
                        model.generate(**inputs, **kw, streamer=streamer)
                    _slots["text"]["last"] = time.time()
            except Exception as e:
                err["e"] = str(e)
                try:
                    streamer.end()
                except Exception:
                    pass
        t = threading.Thread(target=run, daemon=True)
        t.start()
        for piece in streamer:
            if piece:
                yield "data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": created, "model": TEXT_ID,
                                              "choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}]}, ensure_ascii=False) + "\n\n"
        if err.get("e"):
            yield "data: " + json.dumps({"error": {"message": "local text stream error: " + err["e"][:200]}}) + "\n\n"
        yield "data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": created, "model": TEXT_ID,
                                      "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}) + "\n\n"
        yield "data: [DONE]\n\n"
    return StreamingResponse(gen_text(), media_type="text/event-stream")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=int(os.environ.get("LOCAL_AI_PORT", "6010")))
    args = ap.parse_args()
    threading.Thread(target=_watch, daemon=True).start()
    if os.environ.get("LOCAL_AI_WARMUP", "0") in ("1", "true", "yes"):
        threading.Thread(target=_warmup, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")
