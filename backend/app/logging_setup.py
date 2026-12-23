"""结构化日志（JSON Lines）与请求 ID 上下文。

- 默认每条日志一行 JSON：ts / level / logger / rid / msg，以及 extra 里的自定义字段（method、path、status、ms 等）。
- 异常日志自动带 exc 字段（堆栈文本）。
- 设环境变量 AISTUDIO_LOG_FORMAT=text 可回退到传统单行文本格式（便于本地阅读）。
"""
import contextvars
import json
import logging
import os
import sys
import time
import traceback
import uuid

_rid = contextvars.ContextVar("rid", default="-")

_STD_ATTRS = {
    "name", "msg", "args", "levelname", "levelno", "pathname", "filename", "module",
    "exc_info", "exc_text", "stack_info", "lineno", "funcName", "created", "msecs",
    "relativeCreated", "thread", "threadName", "processName", "process", "taskName",
    "message", "asctime", "rid",
}


class RidFilter(logging.Filter):
    def filter(self, record):
        record.rid = _rid.get()
        return True


def new_rid():
    v = uuid.uuid4().hex[:8]
    _rid.set(v)
    return v


def set_rid(v):
    """绑定本请求上下文请求 ID（合法字符 4~32 位，否则忽略）。"""
    if not v:
        return new_rid()
    v = str(v).strip()
    if not (4 <= len(v) <= 32) or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for c in v):
        return new_rid()
    _rid.set(v)
    return v


def current_rid():
    return _rid.get()


def _iso_ts(created):
    lt = time.localtime(created)
    return time.strftime("%Y-%m-%dT%H:%M:%S", lt) + ".%03d%s" % (
        int((created - int(created)) * 1000),
        time.strftime("%z", lt) or time.strftime("%z"),
    )


class JsonFormatter(logging.Formatter):
    def format(self, record):
        obj = {
            "ts": _iso_ts(record.created),
            "level": record.levelname,
            "logger": record.name,
            "rid": getattr(record, "rid", "-") or "-",
            "msg": record.getMessage(),
        }
        for k, v in record.__dict__.items():
            if k in _STD_ATTRS or k.startswith("_"):
                continue
            if v is None or isinstance(v, (str, int, float, bool)):
                obj[k] = v
            else:
                try:
                    json.dumps(v)
                    obj[k] = v
                except Exception:
                    obj[k] = str(v)
        if record.exc_info:
            obj["exc"] = "".join(traceback.format_exception(*record.exc_info)).rstrip()
        elif record.exc_text:
            obj["exc"] = record.exc_text
        if record.stack_info:
            obj["stack"] = record.stack_info
        return json.dumps(obj, ensure_ascii=False)


class TextFormatter(logging.Formatter):
    def format(self, record):
        base = "%(asctime)s %(levelname)s %(name)s rid=%(rid)s %(message)s" % {
            "asctime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(record.created)),
            "levelname": record.levelname, "name": record.name,
            "rid": getattr(record, "rid", "-"), "message": record.getMessage(),
        }
        extra = {k: v for k, v in record.__dict__.items() if k not in _STD_ATTRS and not k.startswith("_")}
        if extra:
            base += " " + " ".join("%s=%s" % (k, v) for k, v in sorted(extra.items()))
        if record.exc_info:
            base += "\n" + "".join(traceback.format_exception(*record.exc_info)).rstrip()
        return base


def setup_logging(level=None):
    if level is None:
        lv = (os.environ.get("AISTUDIO_LOG_LEVEL") or "INFO").upper()
        level = getattr(logging, lv, logging.INFO)
    root = logging.getLogger()
    if getattr(root, "_aistudio_configured", False):
        return
    root._aistudio_configured = True
    use_text = (os.environ.get("AISTUDIO_LOG_FORMAT") or "json").lower() == "text"
    formatter = TextFormatter() if use_text else JsonFormatter()
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(formatter)
    handler.addFilter(RidFilter())
    root.handlers = [handler]
    root.setLevel(level)
    # 关闭 uvicorn 自带 access log，改由应用中间件输出带 rid / 耗时 的结构化日志
    logging.getLogger("uvicorn.access").disabled = True
    for name in ("uvicorn", "uvicorn.error"):
        lg = logging.getLogger(name)
        lg.handlers = [handler]
        lg.propagate = False
