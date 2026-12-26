#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地 AI 服务（OpenAI 兼容）：写作模型 Qwen3-4B + 识图模型 Qwen3-VL-4B + Qwen4 写作脑（llama.cpp 本机受管）。
- 权重复用公共模型库 /.autodl-model/data，不额外占用本地硬盘。
- 开机不预热，首次使用时按需加载；空闲 10 分钟或 ComfyUI 有任务时自动释放显存。
"""
import os, sys, json, time, base64, io, threading, gc, argparse, uuid, re, asyncio, subprocess, atexit, sqlite3


os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import torch
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
import uvicorn

TEXT_PATH = os.environ.get("LOCAL_TEXT_MODEL", "/.autodl-model/data/Qwen/Qwen3-4B")
VL_PATH = os.environ.get("LOCAL_VL_MODEL", "/.autodl-model/data/Qwen/Qwen3-VL-4B-Instruct")
IDLE_SECONDS = int(os.environ.get("LOCAL_AI_IDLE", "600"))
TEXT_ID = "qwen3-4b"
VL_ID = "qwen3-vl-4b"
COMFY_QUEUE_URL = os.environ.get("COMFY_QUEUE_URL", "http://127.0.0.1:6008/queue")

# ---- Qwen4 写作脑（llama.cpp 本机受管，按需加载；默认 IQ4_XS + 256K 上下文（262144，f16 KV）+ PLE 懒加载）----
QWEN4_MODEL_ID = "qwen4-local"
QWEN4_HOME = os.environ.get("QWEN4_HOME", "/opt/aistudio/deploy/qwen4-runtime")
QWEN4_MODEL_DIR = os.environ.get("QWEN4_MODEL_DIR", "/opt/aistudio/models/qwen4")
QWEN4_MODEL = os.environ.get("QWEN4_MODEL", os.path.join(QWEN4_MODEL_DIR, "Qwen4-35B-A3B-abliterated-UD-IQ4_XS-00001-of-00002.gguf"))
QWEN4_PLE = os.environ.get("QWEN4_PLE", os.path.join(QWEN4_MODEL_DIR, "ple-Qwen4-35B-A3B-Q4_0.gguf"))
QWEN4_MMPROJ = os.environ.get("QWEN4_MMPROJ", os.path.join(QWEN4_MODEL_DIR, "mmproj-BF16.gguf"))
QWEN4_PORT = int(os.environ.get("QWEN4_PORT", "6012"))
QWEN4_CTX = int(os.environ.get("QWEN4_CTX", "262144"))
QWEN4_IDLE = int(os.environ.get("QWEN4_IDLE", "900"))
QWEN4_VISION = os.environ.get("QWEN4_VISION", "1") in ("1", "true", "yes")
QWEN4_MIN_FREE_MB = int(os.environ.get("QWEN4_MIN_FREE_MB", "28000"))
QWEN4_LOG = os.environ.get("QWEN4_LOG", "/opt/aistudio/logs/qwen4-server.log")
# 上下文长度可从设置页配置（settings.qwen4.ctx）：≤256K 用 f16 KV；>256K 自动切 q4_0 KV + FlashAttention
QWEN4_CTX_CHOICES = (8192, 32768, 65536, 131072, 262144, 524288, 1048576)
_q4_ctx_cache = {"ts": 0.0, "ctx": QWEN4_CTX}


def _q4_db_path():
    data = os.environ.get("AISTUDIO_DATA") or "/opt/aistudio/data"
    return os.path.join(data, "app.db")


def _q4_ctx():
    now = time.time()
    if _q4_ctx_cache.get("ctx") and now - _q4_ctx_cache.get("ts", 0.0) < 2.0:
        return int(_q4_ctx_cache["ctx"])
    ctx = QWEN4_CTX
    try:
        con = sqlite3.connect("file:%s?mode=ro" % _q4_db_path(), uri=True, timeout=2)
        row = con.execute("SELECT value FROM settings WHERE key='qwen4'").fetchone()
        con.close()
        if row and row[0]:
            v = json.loads(row[0]) if isinstance(row[0], str) else row[0]
            c = int((v or {}).get("ctx") or 0)
            if c in QWEN4_CTX_CHOICES:
                ctx = c
    except Exception:
        pass
    _q4_ctx_cache["ts"] = now
    _q4_ctx_cache["ctx"] = ctx
    return ctx


def _q4_min_free(ctx):
    # 1M（q4_0 KV）实测需要 ~30GB，阈值提到 31000 MiB，避免加载中途 OOM
    if int(ctx) > 262144:
        return max(QWEN4_MIN_FREE_MB, 31000)
    return QWEN4_MIN_FREE_MB


def _q4_kv_argv(ctx):
    if int(ctx) > 262144:
        return ["-ctk", "q4_0", "-ctv", "q4_0", "-fa", "on"]
    return ["-ctk", "f16", "-ctv", "f16"]

_lock = threading.RLock()
_slot_locks = {"text": threading.RLock(), "vision": threading.RLock()}
_slots = {
    "text": {"model": None, "tok": None, "last": 0.0, "loading": False},
    "vision": {"model": None, "proc": None, "last": 0.0, "loading": False},
}
_comfy_busy_prev = False
_q4 = {"proc": None, "phase": "stopped", "error": "", "loading": False, "last": 0.0, "started_at": 0.0}
_q4_lock = threading.RLock()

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
    if s["model"] is None:
        _q4_stop("qwen3-load")
    with _slot_locks["text"]:
        if s["model"] is not None:
            s["last"] = time.time()
            return s["tok"], s["model"]
        s["loading"] = True
        try:
            from transformers import AutoTokenizer, AutoModelForCausalLM
            tok = AutoTokenizer.from_pretrained(TEXT_PATH, local_files_only=True)
            model = AutoModelForCausalLM.from_pretrained(TEXT_PATH, dtype=torch.bfloat16, use_kernels=False, local_files_only=True)
            model = model.to("cuda")
            model.eval()
            s.update(tok=tok, model=model, last=time.time())
            return tok, model
        finally:
            s["loading"] = False


def _load_vl():
    s = _slots["vision"]
    if s["model"] is None:
        _q4_stop("qwen3-load")
    with _slot_locks["vision"]:
        if s["model"] is not None:
            s["last"] = time.time()
            return s["proc"], s["model"]
        s["loading"] = True
        try:
            from transformers import AutoProcessor, AutoModelForImageTextToText
            proc = AutoProcessor.from_pretrained(VL_PATH, local_files_only=True)
            model = AutoModelForImageTextToText.from_pretrained(VL_PATH, dtype=torch.bfloat16, use_kernels=False, local_files_only=True)
            model = model.to("cuda")
            model.eval()
            s.update(proc=proc, model=model, last=time.time())
            return proc, model
        finally:
            s["loading"] = False


def _comfy_busy():
    try:
        r = httpx.get(COMFY_QUEUE_URL, timeout=1.0)
        if r.status_code != 200:
            return False
        j = r.json()
        return bool((j.get("queue_running") or []) or (j.get("queue_pending") or []))
    except Exception:
        return False


# ---------------- Qwen4 写作脑受管生命周期 ----------------
def _q4_alive():
    p = _q4.get("proc")
    if p is None:
        return False
    try:
        if p.poll() is not None:
            return False
    except Exception:
        return False
    return True


def _q4_log_tail(n=400):
    try:
        with open(QWEN4_LOG, "rb") as f:
            f.seek(0, 2)
            sz = f.tell()
            f.seek(max(0, sz - n))
            return f.read().decode("utf-8", "ignore").replace("\n", " | ")[-n:]
    except Exception:
        return ""


def _q4_stop(reason=""):
    with _q4_lock:
        p = _q4.get("proc")
        _q4["proc"] = None
        _q4["phase"] = "stopped"
        _q4["loading"] = False
        if p is not None and p.poll() is None:
            try:
                p.terminate()
                p.wait(timeout=8)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
        try:
            _free_vram()
        except Exception:
            pass


def _q4_vram_free_mb():
    try:
        free, _total = torch.cuda.mem_get_info()
        return int(free // (1024 * 1024))
    except Exception:
        return None


def _q4_argv():
    vs = os.path.join(QWEN4_HOME, "compat-noble/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2")
    lm = os.path.join(QWEN4_HOME, "llama-b13005")
    cf = os.path.join(QWEN4_HOME, "compat-noble/usr/lib/x86_64-linux-gnu")
    cu = os.path.join(QWEN4_HOME, "cuda13")
    lib = ":".join([cu, lm, cf, "/usr/lib/x86_64-linux-gnu"])
    exe = os.path.join(lm, "llama-server")
    ctx = _q4_ctx()
    args = [
        vs, "--library-path", lib, exe,
        "-m", QWEN4_MODEL, "--alias", QWEN4_MODEL_ID,
        "--host", "127.0.0.1", "--port", str(QWEN4_PORT),
        "-c", str(ctx), "-np", "1", "-ngl", "999", "--fit", "off",
        "--jinja", "--reasoning", "auto", "--no-context-shift", "-lv", "4",
    ] + _q4_kv_argv(ctx) + [
        "-b", "512", "-ub", "128",
        "--spec-type", "none",
    ]
    if QWEN4_PLE and os.path.isfile(QWEN4_PLE):
        args += ["--load-mode", "dio", "--lazy-mode", "on",
                 "-ot", r"^per_layer_token_embd\.weight$=CPU", "-ot", ".*=CUDA0",
                 "--ple", QWEN4_PLE]
    else:
        args += ["--load-mode", "none", "--lazy-mode", "off", "-ot", ".*=CUDA0"]
    if QWEN4_VISION and QWEN4_MMPROJ and os.path.isfile(QWEN4_MMPROJ):
        args += ["--mmproj", QWEN4_MMPROJ, "--mmproj-device", "CUDA0", "--image-max-tokens", "512", "--mtmd-batch-max-tokens", "512"]
    return args, lib, lm


def _q4_wait_ready(proc, timeout=240):
    deadline = time.time() + timeout
    url = "http://127.0.0.1:%d/v1/models" % QWEN4_PORT
    last_err = ""
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("Qwen4 进程提前退出：" + (_q4_log_tail(500) or "（无日志）"))
        try:
            r = httpx.get(url, timeout=2.0)
            if r.status_code == 200 and QWEN4_MODEL_ID in (r.text or ""):
                return True
        except Exception as e:
            last_err = str(e)[:120]
        time.sleep(1.0)
    raise RuntimeError("Qwen4 加载超时：" + (last_err or _q4_log_tail(300)))


def _q4_ensure():
    """按需启动 llama-server；启动前卸载 Qwen3 模型、检查 ComfyUI 队列与空闲显存。"""
    if _q4_alive():
        _q4["last"] = time.time()
        return
    _unload()  # 释放 Qwen3 文本/视觉占用的显存
    with _q4_lock:
        if _q4_alive():
            _q4["last"] = time.time()
            return
        if _q4.get("loading"):
            # 另一个请求正在加载：等它完成
            _q4["loading"] = False
        _q4["loading"] = True
        _q4["phase"] = "loading"
        _q4["error"] = ""
        proc = None
        try:
            if not os.path.isfile(QWEN4_MODEL):
                raise RuntimeError("未找到 Qwen4 权重：" + QWEN4_MODEL)
            if _comfy_busy():
                raise RuntimeError("ComfyUI 正在使用显卡，Qwen4 暂不加载，请稍后重试")
            free_mb = _q4_vram_free_mb()
            min_free = _q4_min_free(_q4_ctx())
            if free_mb is not None and free_mb < min_free:
                raise RuntimeError("显存不足：当前空闲 %d MiB，至少需要 %d MiB" % (free_mb, min_free))
            args, lib, lm = _q4_argv()
            os.makedirs(os.path.dirname(QWEN4_LOG), exist_ok=True)
            env = dict(os.environ)
            env["LD_LIBRARY_PATH"] = lib
            env["CUDA_VISIBLE_DEVICES"] = "0"
            env["LANG"] = "C.UTF-8"
            logf = open(QWEN4_LOG, "ab", buffering=0)
            try:
                proc = subprocess.Popen(args, cwd=lm, env=env, stdout=logf, stderr=subprocess.STDOUT)
            finally:
                try:
                    logf.close()
                except Exception:
                    pass
            _q4["proc"] = proc
            _q4["started_at"] = time.time()
            _q4["last"] = time.time()
            _q4_wait_ready(proc)
            _q4["last"] = time.time()
            _q4["phase"] = "ready"
        except Exception as e:
            _q4["error"] = str(e)[:400]
            _q4["phase"] = "error"
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
            if _q4.get("proc") is proc:
                _q4["proc"] = None
            raise
        finally:
            _q4["loading"] = False


def _q4_status():
    alive = _q4_alive()
    phase = "ready" if (alive and _q4.get("phase") != "loading") else (_q4.get("phase") or "stopped")
    ctx = _q4_ctx()
    return {"model": QWEN4_MODEL_ID, "running": alive, "phase": phase, "loading": bool(_q4.get("loading")),
            "port": QWEN4_PORT, "error": _q4.get("error") or "", "vision": bool(QWEN4_VISION), "ctx": ctx,
            "kv": "q4_0" if int(ctx) > 262144 else "f16",
            "model_file": os.path.basename(QWEN4_MODEL)}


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
                if _q4_alive():
                    _q4_stop("comfy-busy")
                _comfy_busy_prev = True
                continue
            now = time.time()
            for k in ("text", "vision"):
                s = _slots[k]
                if s["model"] is not None and now - s["last"] > IDLE_SECONDS:
                    _unload(k)
            if _q4_alive() and now - _q4.get("last", 0.0) > QWEN4_IDLE:
                _q4_stop("idle")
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
            "text_path": TEXT_PATH, "vision_path": VL_PATH, "qwen4": _q4_status()}


@app.post("/unload")
def unload():
    _unload()
    _q4_stop("manual")
    return {"ok": True}


@app.get("/v1/models")
def models():
    now = int(time.time())
    return {"object": "list", "data": [
        {"id": TEXT_ID, "object": "model", "created": now, "owned_by": "local"},
        {"id": VL_ID, "object": "model", "created": now, "owned_by": "local"},
        {"id": QWEN4_MODEL_ID, "object": "model", "created": now, "owned_by": "local"},
    ]}


async def _q4_proxy(body, stream):
    try:
        await asyncio.to_thread(_q4_ensure)
    except Exception as e:
        return JSONResponse({"error": {"message": "本机 Qwen4 加载失败：" + str(e)[:300]}}, status_code=503)
    payload = {k: v for k, v in (body or {}).items()
               if k in ("messages", "temperature", "top_p", "max_tokens", "stream_options", "tools", "tool_choice", "response_format", "stop")}
    payload["model"] = QWEN4_MODEL_ID
    payload["stream"] = bool(stream)
    _q4["last"] = time.time()
    url = "http://127.0.0.1:%d/v1/chat/completions" % QWEN4_PORT
    timeout = httpx.Timeout(connect=10, read=600, write=60, pool=10)
    if stream:
        async def gen():
            try:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    async with client.stream("POST", url, json=payload) as r:
                        if r.status_code >= 400:
                            txt = (await r.aread()).decode("utf-8", "ignore")[:400]
                            yield "data: " + json.dumps({"error": {"message": "本机 Qwen4 返回 HTTP %d：%s" % (r.status_code, txt)}}, ensure_ascii=False) + "\n\n"
                            yield "data: [DONE]\n\n"
                            return
                        async for chunk in r.aiter_raw():
                            yield chunk
            except Exception as e:
                yield "data: " + json.dumps({"error": {"message": "本机 Qwen4 流式错误：" + str(e)[:200]}}, ensure_ascii=False) + "\n\n"
                yield "data: [DONE]\n\n"
            finally:
                _q4["last"] = time.time()
        return StreamingResponse(gen(), media_type="text/event-stream")
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.post(url, json=payload)
        if r.status_code >= 400:
            return JSONResponse({"error": {"message": "本机 Qwen4 返回 HTTP %d：%s" % (r.status_code, r.text[:300])}}, status_code=502)
        _q4["last"] = time.time()
        return r.json()
    except Exception as e:
        return JSONResponse({"error": {"message": "本机 Qwen4 请求失败：" + str(e)[:300]}}, status_code=502)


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
    if model_name.startswith("qwen4"):
        return await _q4_proxy(body, stream)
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
    atexit.register(_q4_stop)
    threading.Thread(target=_watch, daemon=True).start()
    if os.environ.get("LOCAL_AI_WARMUP", "0") in ("1", "true", "yes"):
        threading.Thread(target=_warmup, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")
