"""智能调度：GPU 任务排队闸门（暂停派发 / 并发上限 / 优先级排序）+ 调度规则配置。

闸门包在真正向 ComfyUI 提交任务的外层（comfy._run 与 workflows.run_workflow）：
- paused=true 时，等待中的任务不会提交，直到恢复（每 0.6s 自检一次，无需额外通知）；
- 同时执行数受 max_gpu_jobs 限制；
- 多个任务同时等待时，按 priority 顺序（高→低）+ 先来先到出队；
- 排队中的任务被取消（task_id 在 _CANCELLED）会直接退出队列。
"""
import asyncio
import copy
import time

from . import db

KINDS = {"video": "视频", "image": "图片", "audio": "音频/音乐", "workflow": "其他工作流"}
DEFAULT_PRIORITY = ["video", "image", "audio", "workflow"]

DEFAULT_RULES = {
    "paused": False,
    "paused_at": 0,
    "pause_note": "",
    "max_gpu_jobs": 1,
    "priority": list(DEFAULT_PRIORITY),
    "autocheck": {
        "enabled": True,
        "interval_min": 0,
        "disabled_rules": [],
        "thresholds": {
            "segment_max_chars": 140,
            "segment_max_sec": 15,
            "prompt_max_chars": 6000,
            "thread_stale": 3,
            "min_script_chars": 100,
        },
    },
}

_THRESHOLD_RANGE = {
    "segment_max_chars": (20, 2000),
    "segment_max_sec": (2, 120),
    "prompt_max_chars": (500, 20000),
    "thread_stale": (1, 50),
    "min_script_chars": (10, 5000),
}


def _merge(base, over):
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def _clamp(v, lo, hi, default):
    try:
        n = int(float(v))
    except Exception:
        return default
    return max(lo, min(hi, n))


def get_rules():
    raw = db.get_setting("dispatch_rules", {}) or {}
    if not isinstance(raw, dict):
        raw = {}
    r = _merge(DEFAULT_RULES, raw)
    r["max_gpu_jobs"] = _clamp(r.get("max_gpu_jobs"), 1, 4, 1)
    prio = [x for x in (r.get("priority") or []) if isinstance(x, str) and x in KINDS]
    for k in KINDS:
        if k not in prio:
            prio.append(k)
    r["priority"] = prio
    ac = r.get("autocheck") if isinstance(r.get("autocheck"), dict) else {}
    ac["enabled"] = bool(ac.get("enabled", True))
    ac["interval_min"] = _clamp(ac.get("interval_min"), 0, 720, 0)
    dr = ac.get("disabled_rules") if isinstance(ac.get("disabled_rules"), list) else []
    ac["disabled_rules"] = [str(x)[:40] for x in dr][:120]
    th = ac.get("thresholds") if isinstance(ac.get("thresholds"), dict) else {}
    clean_th = {}
    for k, (lo, hi) in _THRESHOLD_RANGE.items():
        clean_th[k] = _clamp(th.get(k), lo, hi, DEFAULT_RULES["autocheck"]["thresholds"][k])
    ac["thresholds"] = clean_th
    r["autocheck"] = ac
    return r


def save_rules(body):
    body = body if isinstance(body, dict) else {}
    cur = get_rules()
    if "max_gpu_jobs" in body:
        cur["max_gpu_jobs"] = _clamp(body.get("max_gpu_jobs"), 1, 4, cur["max_gpu_jobs"])
    if isinstance(body.get("priority"), list):
        prio = []
        for x in body["priority"]:
            if isinstance(x, str) and x in KINDS and x not in prio:
                prio.append(x)
        for k in KINDS:
            if k not in prio:
                prio.append(k)
        cur["priority"] = prio
    if isinstance(body.get("autocheck"), dict):
        b = body["autocheck"]
        ac = cur["autocheck"]
        if "enabled" in b:
            ac["enabled"] = bool(b.get("enabled"))
        if "interval_min" in b:
            ac["interval_min"] = _clamp(b.get("interval_min"), 0, 720, ac["interval_min"])
        if isinstance(b.get("disabled_rules"), list):
            ac["disabled_rules"] = [str(x)[:40] for x in b["disabled_rules"] if isinstance(x, str)][:120]
        if isinstance(b.get("thresholds"), dict):
            for k, (lo, hi) in _THRESHOLD_RANGE.items():
                if k in b["thresholds"]:
                    ac["thresholds"][k] = _clamp(b["thresholds"][k], lo, hi, ac["thresholds"][k])
    db.set_setting("dispatch_rules", cur)
    return cur


def set_paused(paused, note=None):
    cur = get_rules()
    cur["paused"] = bool(paused)
    cur["paused_at"] = int(time.time() * 1000) if paused else 0
    if note is not None:
        cur["pause_note"] = str(note)[:120]
    db.set_setting("dispatch_rules", cur)
    return cur


# ---------------- 排队闸门 ----------------
_cond = None
_cond_loop = None
_active_jobs = []
_waiters = []
_seq = 0


def _get_cond():
    global _cond, _cond_loop
    loop = asyncio.get_running_loop()
    if _cond is None or _cond_loop is not loop:
        _cond = asyncio.Condition()
        _cond_loop = loop
    return _cond


def _next_seq():
    global _seq
    _seq += 1
    return _seq


async def notify_all():
    try:
        cond = _get_cond()
        async with cond:
            cond.notify_all()
    except Exception:
        pass


def notify():
    """同步上下文里唤醒等待者（已暂停时它们也会 0.6s 自检，不依赖唤醒）。"""
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(notify_all())
    except Exception:
        pass


def _rank(kind, prio):
    try:
        return prio.index(kind)
    except ValueError:
        return len(prio)


async def acquire(kind="workflow", task_id=""):
    """等待轮到本任务执行：返回槽位 token；排队期间被取消会抛 asyncio.CancelledError。"""
    kind = kind if kind in KINDS else "workflow"
    from .common import _CANCELLED
    cond = _get_cond()
    me = {"kind": kind, "task_id": str(task_id or ""), "at": time.time(), "seq": _next_seq(), "state": "waiting"}
    async with cond:
        _waiters.append(me)
        try:
            while True:
                if me["task_id"] and me["task_id"] in _CANCELLED:
                    raise asyncio.CancelledError("task cancelled while queued")
                rules = get_rules()
                if not rules.get("paused"):
                    max_jobs = max(1, int(rules.get("max_gpu_jobs") or 1))
                    prio = rules.get("priority") or DEFAULT_PRIORITY
                    if len(_active_jobs) < max_jobs:
                        head = min(_waiters, key=lambda w: (_rank(w["kind"], prio), w["seq"]))
                        if head is me:
                            _waiters.remove(me)
                            me["state"] = "running"
                            me["started"] = time.time()
                            me["waited"] = round(me["started"] - me["at"], 2)
                            _active_jobs.append(me)
                            return me
                try:
                    await asyncio.wait_for(cond.wait(), timeout=0.6)
                except asyncio.TimeoutError:
                    pass
        except BaseException:
            if me in _waiters:
                try:
                    _waiters.remove(me)
                except ValueError:
                    pass
            raise


async def release(token):
    if not token:
        return
    try:
        cond = _get_cond()
        async with cond:
            if token in _active_jobs:
                _active_jobs.remove(token)
            cond.notify_all()
    except Exception:
        try:
            if token in _active_jobs:
                _active_jobs.remove(token)
        except Exception:
            pass


class slot:
    """async with dispatch.slot(kind, task_id): ... （整个 ComfyUI 提交 + 轮询期间占槽）"""

    def __init__(self, kind="workflow", task_id=""):
        self.kind = kind
        self.task_id = task_id
        self.token = None

    async def __aenter__(self):
        self.token = await acquire(self.kind, self.task_id)
        return self.token

    async def __aexit__(self, exc_type, exc, tb):
        await release(self.token)
        return False


def classify_workflow(wid, entry=None):
    """把工作流归入调度类别：video / image / audio / workflow。"""
    e = entry if isinstance(entry, dict) else {}
    use = str(e.get("use") or "").lower()
    cat = str(e.get("category") or "").lower()
    w = str(wid or "").lower()
    if "video" in use or "video" in cat or "video" in w or any(x in w for x in ("t2v", "i2v", "fl2v", "ref2v", "h3-flex", "vhs")):
        return "video"
    if ("audio" in use or "tts" in use or "audio" in cat or "music" in cat
            or any(x in w for x in ("ace", "sfx", "tts", "music", "cin-core-a0", "a02-", "a03-", "a04-", "a05-"))):
        return "audio"
    if "image" in use or "image" in cat or "image" in w or any(x in w for x in ("t2i", "edit", "upscale", "qwen")):
        return "image"
    return "workflow"


def snapshot():
    rules = get_rules()
    prio = rules.get("priority") or DEFAULT_PRIORITY
    ws = sorted(_waiters, key=lambda w: (_rank(w["kind"], prio), w["seq"]))
    return {
        "paused": bool(rules.get("paused")),
        "pausedAt": rules.get("paused_at") or 0,
        "pauseNote": rules.get("pause_note") or "",
        "maxGpuJobs": int(rules.get("max_gpu_jobs") or 1),
        "priority": prio,
        "active": [{"kind": j["kind"], "taskId": j.get("task_id") or "", "at": j.get("at"), "startedAt": j.get("started"),
                    "waitedSec": j.get("waited", 0)} for j in _active_jobs],
        "waiting": [{"kind": w["kind"], "taskId": w.get("task_id") or "", "at": w.get("at"), "rank": _rank(w["kind"], prio),
                     "pos": i + 1, "waitedSec": round(time.time() - w.get("at", time.time()), 1)} for i, w in enumerate(ws)],
    }


def reset_state_for_tests():
    global _active_jobs, _waiters, _seq, _cond, _cond_loop
    _active_jobs = []
    _waiters = []
    _seq = 0
    _cond = None
    _cond_loop = None
