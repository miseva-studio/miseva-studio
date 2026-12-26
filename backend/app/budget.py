"""预算与费用台账（本地估算，不假装知道云端真实账单）。

口径：
- 每条记录带 basis：estimate=按价目估算；unknown=接口不提供费用时只计次数（amount=0）；
- 实际花费以你的云厂商账单为准；这里用于本地提醒与预算闸门；
- 预算闸门只拦「会产生费用且可估」的云端提交（开启时）。
"""
import time

from . import db

DEFAULTS = {"monthlyCap": 0.0, "dailyCap": 0.0, "warnAt": 80, "gate": False, "priceImage": 0.2, "priceVideo": 1.0}


def _ensure():
    try:
        db.execute("CREATE TABLE IF NOT EXISTS spend_ledger (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', kind TEXT DEFAULT '', provider_id TEXT DEFAULT '', model TEXT DEFAULT '', basis TEXT DEFAULT 'estimate', amount REAL DEFAULT 0, note TEXT DEFAULT '', created_at INTEGER)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_spend_created ON spend_ledger(created_at)")
    except Exception:
        pass


def get_settings():
    cur = db.get_setting("budget", {}) or {}
    if not isinstance(cur, dict):
        cur = {}
    out = dict(DEFAULTS)
    for k in DEFAULTS:
        if k in cur:
            try:
                out[k] = float(cur[k]) if k not in ("warnAt",) else int(cur[k])
            except Exception:
                pass
    out["gate"] = bool(out.get("gate"))
    return out


def save_settings(patch):
    s = get_settings()
    patch = patch if isinstance(patch, dict) else {}
    for k in ("monthlyCap", "dailyCap", "priceImage", "priceVideo"):
        if k in patch:
            try:
                s[k] = max(0.0, round(float(patch[k]), 4))
            except Exception:
                pass
    if "warnAt" in patch:
        try:
            s["warnAt"] = max(1, min(100, int(patch["warnAt"])))
        except Exception:
            pass
    if "gate" in patch:
        s["gate"] = bool(patch["gate"])
    db.set_setting("budget", s)
    return s


def _estimate(kind, b=None, amount=None):
    if amount is not None:
        try:
            return round(max(0.0, float(amount)), 4)
        except Exception:
            return 0.0
    s = get_settings()
    if kind == "image":
        return round(float(s.get("priceImage") or 0.0), 4), "estimate"
    if kind == "video":
        dur = 0.0
        try:
            dur = float((b or {}).get("duration") or 0)
        except Exception:
            dur = 0.0
        factor = max(1.0, dur / 5.0) if dur > 0 else 1.0
        return round(float(s.get("priceVideo") or 0.0) * factor, 4), "estimate"
    return 0.0, "unknown"


def record(project_id, kind, provider_id="", model="", amount=None, basis=None, note=""):
    _ensure()
    try:
        est, auto_basis = _estimate(kind, None, amount)
        real_basis = basis or auto_basis
        amt = est if real_basis != "unknown" else 0.0
        rid = db.uid(16)
        db.execute("INSERT INTO spend_ledger(id,project_id,kind,provider_id,model,basis,amount,note,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                   (rid, project_id or "", kind or "", provider_id or "", model or "", real_basis, amt, note or "", db.now()))
        return {"id": rid, "kind": kind, "amount": amt, "basis": real_basis}
    except Exception:
        return None


def ledger(limit=120):
    _ensure()
    rows = db.query("SELECT * FROM spend_ledger ORDER BY created_at DESC, rowid DESC LIMIT ?", (int(limit),)) or []
    return rows


def _start_of(now=None):
    now = now or time.time()
    t = time.localtime(now)
    day0 = time.mktime((t.tm_year, t.tm_mon, t.tm_mday, 0, 0, 0, 0, 0, -1))
    mon0 = time.mktime((t.tm_year, t.tm_mon, 1, 0, 0, 0, 0, 0, -1))
    return int(day0), int(mon0)


def summary():
    _ensure()
    s = get_settings()
    now = time.time()
    day0, mon0 = _start_of(now)
    def _sum(since):
        try:
            r = db.one("SELECT COALESCE(SUM(amount),0) amt, COUNT(*) cnt FROM spend_ledger WHERE created_at>=?", (since,)) or {}
        except Exception:
            r = {}
        return round(float(r.get("amt") or 0), 4), int(r.get("cnt") or 0)
    today, today_n = _sum(day0)
    month, month_n = _sum(mon0)
    try:
        by = db.query("SELECT kind, COALESCE(SUM(amount),0) amt, COUNT(*) cnt FROM spend_ledger WHERE created_at>=? GROUP BY kind", (mon0,)) or []
    except Exception:
        by = []
    by_kind = {str(r.get("kind")): {"amount": round(float(r.get("amt") or 0), 4), "count": int(r.get("cnt") or 0)} for r in by}
    month_cap = float(s.get("monthlyCap") or 0)
    day_cap = float(s.get("dailyCap") or 0)
    warn_at = float(s.get("warnAt") or 80) / 100.0
    ratio_m = (month / month_cap) if month_cap > 0 else 0.0
    ratio_d = (today / day_cap) if day_cap > 0 else 0.0
    ratio = max(ratio_m, ratio_d)
    over = (month_cap > 0 and month >= month_cap) or (day_cap > 0 and today >= day_cap)
    warn = (not over) and ratio >= warn_at and ratio > 0
    return {
        "today": today, "today_count": today_n, "month": month, "month_count": month_n,
        "by_kind": by_kind, "settings": s,
        "status": "over" if over else ("warn" if warn else "ok"),
        "ratio": round(ratio, 4),
        "remaining_month": round(max(0.0, month_cap - month), 4) if month_cap > 0 else None,
        "remaining_day": round(max(0.0, day_cap - today), 4) if day_cap > 0 else None,
    }


def precheck(kind, project_id="", b=None):
    """提交前预算闸门：返回 {ok, detail?, warn?}。"""
    s = get_settings()
    if not s.get("gate"):
        return {"ok": True}
    sm = summary()
    amount, _basis = _estimate(kind, b or {})
    if s.get("monthlyCap") and sm["month"] + amount > float(s["monthlyCap"]):
        return {"ok": False, "detail": "本月预算已用完（已用 ¥%.2f / 上限 ¥%.2f，本次约 ¥%.2f）。可到「服务与接口 → 预算与费用」调整上限或关闭预算闸门。" % (sm["month"], float(s["monthlyCap"]), amount)}
    if s.get("dailyCap") and sm["today"] + amount > float(s["dailyCap"]):
        return {"ok": False, "detail": "今日预算已用完（已用 ¥%.2f / 上限 ¥%.2f，本次约 ¥%.2f）。可到「服务与接口 → 预算与费用」调整上限或关闭预算闸门。" % (sm["today"], float(s["dailyCap"]), amount)}
    return {"ok": True, "amount": amount}


def clear_ledger(before_ts=None):
    """清理台账：before_ts 为空则清空全部（仅清历史记录，不影响任何项目数据）。"""
    _ensure()
    if before_ts:
        db.execute("DELETE FROM spend_ledger WHERE created_at<?", (int(before_ts),))
    else:
        db.execute("DELETE FROM spend_ledger")
    return {"ok": True}
