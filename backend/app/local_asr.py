"""觅映 · 本机 Whisper 语音转写字幕（零新依赖）。

镜像自带 openai-whisper 与 /opt/ComfyUI/models/stt/whisper 模型（tiny / base / medium / large-v3 等软链到公共模型库）。
转写在独立子进程（whisper_worker.py --serve）里跑：模型只加载一次并常驻复用（同一档位连续转写不用等二次加载），
不阻塞事件循环；空闲 3 分钟自动结束子进程释放显存，不与 ComfyUI 长期争抢显存；显存放不下时子进程自动退回 CPU。
同一时间只允许一个转写任务（GPU 串行）。

引擎选择由 settings.active_asr 决定：
  {"engine": "local", "local_model": "medium"}   本机 Whisper（默认档位 medium）
  {"engine": "api"}                              使用已配置的 OpenAI 兼容 /audio/transcriptions 接口
未设置时：有 API 音频接口优先走 API（兼容旧行为），没有则自动用本机 Whisper。
"""
import importlib.util
import json
import os
import select
import subprocess
import threading
import time

from . import config as cfg

WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "whisper_worker.py")
DEFAULT_DIR = "/opt/ComfyUI/models/stt/whisper"
IDLE_SEC = 180          # 子进程空闲多久后退出并释放显存
LOAD_TIMEOUT = 300      # 首次加载模型（含冷盘读取）等待上限
RUN_TIMEOUT = 3600      # 单次转写等待上限

# (id, 显示名, 说明) —— 顺序即推荐顺序
CATALOG = [
    ("medium", "Whisper medium", "推荐 · 中文准确率与速度均衡（约 1.5G 显存）"),
    ("base", "Whisper base", "轻量 · 速度快，适合清晰人声（约 0.5G 显存）"),
    ("large-v3", "Whisper large-v3", "最准 · 多语言最强，耗时与显存最高（约 3G）"),
    ("tiny", "Whisper tiny", "极速 · 草稿 / 粗字幕用（约 0.3G 显存）"),
    ("large-v2", "Whisper large-v2", "上一代大模型"),
    ("base.en", "Whisper base.en", "英文专用 · base"),
    ("tiny.en", "Whisper tiny.en", "英文专用 · tiny"),
    ("medium.en", "Whisper medium.en", "英文专用 · medium"),
]

_LOCK = threading.Lock()          # 串行化转写请求
_STATE = {"proc": None, "model": "", "device": "", "at": 0.0}


def model_dir():
    return os.environ.get("MISEVA_WHISPER_DIR") or DEFAULT_DIR


def whisper_installed():
    try:
        return importlib.util.find_spec("whisper") is not None
    except Exception:
        return False


def available_models():
    """扫描本机可用的 Whisper .pt 模型（只读软链指向的模型文件）。"""
    d = model_dir()
    out = []
    for mid, name, note in CATALOG:
        fp = os.path.join(d, mid + ".pt")
        if os.path.isfile(fp):
            try:
                mb = int(os.path.getsize(fp) / 1048576)
            except Exception:
                mb = 0
            out.append({"id": mid, "name": name, "note": note, "file": fp, "size_mb": mb})
    return out


def default_model():
    ids = [m["id"] for m in available_models()]
    for k in ("medium", "base", "tiny"):
        if k in ids:
            return k
    return ids[0] if ids else ""


def status():
    mods = available_models()
    installed = whisper_installed()
    proc = _STATE.get("proc")
    alive = bool(proc and proc.poll() is None)
    return {"available": bool(installed and mods), "installed": installed, "dir": model_dir(),
            "models": [{"id": m["id"], "name": m["name"], "note": m["note"], "size_mb": m["size_mb"]} for m in mods],
            "default": default_model(), "busy": _LOCK.locked(), "loaded": (str(_STATE.get("model") or "") if alive else ""),
            "device": (str(_STATE.get("device") or "") if alive else ""), "idle_sec": IDLE_SEC}


def _kill():
    p = _STATE.get("proc")
    _STATE.update({"proc": None, "model": "", "device": "", "at": 0.0})
    if p is not None:
        try:
            p.kill()
        except Exception:
            pass
        try:
            p.wait(timeout=5)
        except Exception:
            pass


def _readline(proc, timeout):
    """带超时读子进程 stdout 一行（Linux select 对管道有效）。"""
    r, _, _ = select.select([proc.stdout], [], [], timeout)
    if not r:
        raise TimeoutError("timeout")
    return proc.stdout.readline()


def _ensure(model_id, model_file):
    proc = _STATE.get("proc")
    if proc is not None and proc.poll() is None and _STATE.get("model") == model_id:
        return proc
    _kill()
    py = cfg.PYTHON_BIN if os.path.isfile(cfg.PYTHON_BIN) else "python3"
    env = dict(os.environ)
    env.setdefault("PYTHONIOENCODING", "utf-8")
    proc = subprocess.Popen([py, WORKER, "--serve", "--model", model_file, "--model-id", model_id],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            text=True, bufsize=1, env=env)
    try:
        line = _readline(proc, LOAD_TIMEOUT)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        raise RuntimeError("本机 Whisper 加载超时（%s）" % model_id)
    try:
        hello = json.loads(line or "{}")
    except Exception:
        hello = {}
    if not hello.get("ok") or not hello.get("ready"):
        try:
            proc.kill()
        except Exception:
            pass
        raise RuntimeError("本机 Whisper 加载失败（%s）：%s" % (model_id, hello.get("error") or "子进程无响应"))
    _STATE.update({"proc": proc, "model": model_id, "device": hello.get("device") or "", "at": time.time()})
    return proc


def _idle_reaper():
    """空闲超时后结束常驻子进程，释放显存（只在有模型驻留时每秒看一眼）。"""
    while True:
        time.sleep(5)
        if not _LOCK.locked():
            with _LOCK:
                p = _STATE.get("proc")
                if p is not None and (p.poll() is not None or (time.time() - float(_STATE.get("at") or 0)) > IDLE_SEC):
                    _kill()


def transcribe(wav, model="", language="", prompt=""):
    """同步转写 wav（常驻子进程）。
    返回 {"ok", "text", "segments": [{start,end,text}], "language", "device", "model", "cached"}；失败抛 RuntimeError。"""
    if not whisper_installed():
        raise RuntimeError("本机未安装 openai-whisper")
    mods = available_models()
    if not mods:
        raise RuntimeError("本机没有 Whisper 模型文件（%s）" % model_dir())
    by_id = {m["id"]: m for m in mods}
    mid = str(model or "").strip()
    if mid not in by_id:
        mid = default_model()
    if not _LOCK.acquire(blocking=False):
        raise RuntimeError("本机语音转写正忙（上一次转写还没结束），请稍候再试")
    try:
        cached = bool(_STATE.get("proc") and _STATE["proc"].poll() is None and _STATE.get("model") == mid)
        proc = _ensure(mid, by_id[mid]["file"])
        req = {"wav": wav, "language": language or "", "prompt": prompt or ""}
        try:
            proc.stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
            proc.stdin.flush()
            line = _readline(proc, RUN_TIMEOUT)
        except TimeoutError:
            _kill()
            raise RuntimeError("本机 Whisper 转写超时")
        except Exception as e:
            _kill()
            raise RuntimeError("本机 Whisper 子进程异常：%s" % str(e)[:120])
        _STATE["at"] = time.time()
        try:
            res = json.loads(line or "{}")
        except Exception:
            res = {}
        if not res.get("ok"):
            raise RuntimeError(str(res.get("error") or "本机 Whisper 转写失败（子进程无响应）")[:240])
        res["model"] = mid
        res["cached"] = cached
        return res
    finally:
        _LOCK.release()


threading.Thread(target=_idle_reaper, name="whisper-idle-reaper", daemon=True).start()
