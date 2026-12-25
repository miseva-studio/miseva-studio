"""AutoDL 应用实例 API：用开发者 Token 查询实例、详情、开机 / 关机。

文档：https://www.autodl.art/docs/app_api/
- HOST: https://www.autodl.art
- 鉴权：headers {"Authorization": "<AutoDL 控制台 → 账号 → 设置 → 开发者Token>"}
- 返回：{"code": "Success", "data": ..., "msg": "", "request_id": ...}
Token 存于 settings 键 autodl_cloud（db.enc_secret 加密，接口不回显明文）。
"""
import httpx
from fastapi import APIRouter, HTTPException, Request

from .. import db

HOST = "https://www.autodl.art"
PREFIX = "/api/v1/adl_dev/dev/instance/pro"
TIMEOUT = 25

router = APIRouter()


def _token():
    s = db.get_setting("autodl_cloud", {}) or {}
    t = s.get("token") or ""
    try:
        t = db.dec_secret(t) if t else ""
    except Exception:
        t = ""
    return (t or "").strip()


async def _call(method, path, body=None, token=None, params=None):
    tok = (token if token is not None else _token()) or ""
    tok = tok.strip()
    if not tok:
        raise HTTPException(400, "请先填写 AutoDL 开发者 Token")
    headers = {"Authorization": tok, "Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            r = await client.request(method, HOST + PREFIX + path, headers=headers, json=body, params=params)
    except Exception as e:
        raise HTTPException(502, "连接 AutoDL API 失败：" + str(e)[:160])
    try:
        j = r.json()
    except Exception:
        j = {}
    if r.status_code >= 400:
        msg = j.get("msg") or j.get("detail") or (r.text or "")[:200]
        raise HTTPException(400 if 400 <= r.status_code < 500 else 502, "AutoDL API HTTP %d：%s" % (r.status_code, str(msg)[:200]))
    code = str(j.get("code") or "")
    if code and code.lower() not in ("success", "ok"):
        raise HTTPException(400, "AutoDL API 返回 %s：%s" % (code, str(j.get("msg") or "")[:200]))
    return j.get("data")


@router.get("/api/autodl/status")
def autodl_status():
    return {"configured": bool(_token())}


@router.post("/api/autodl/token")
async def autodl_save_token(req: Request):
    b = await req.json()
    tok = (b.get("token") or "").strip()
    if not tok:
        raise HTTPException(400, "请填写 AutoDL 开发者 Token")
    # 用一页列表请求校验 Token，无效不落库
    try:
        await _call("POST", "/list", {"page_index": 1, "page_size": 1}, token=tok)
    except HTTPException as e:
        raise HTTPException(400, "Token 校验失败：" + str(e.detail)[:200])
    db.set_setting("autodl_cloud", {"token": db.enc_secret(tok)})
    return {"ok": True, "configured": True}


@router.delete("/api/autodl/token")
def autodl_clear_token():
    db.set_setting("autodl_cloud", {})
    return {"ok": True}


@router.get("/api/autodl/instances")
async def autodl_instances(page_index: int = 1, page_size: int = 10):
    idx = max(1, int(page_index or 1))
    size = max(1, min(100, int(page_size or 10)))
    data = await _call("POST", "/list", {"page_index": idx, "page_size": size})
    return data or {}


@router.get("/api/autodl/instances/{uuid}/snapshot")
async def autodl_snapshot(uuid: str):
    data = await _call("GET", "/snapshot", {"instance_uuid": uuid})
    return data or {}


@router.post("/api/autodl/instances/{uuid}/status")
async def autodl_instance_status(uuid: str):
    data = await _call("GET", "/status", {"instance_uuid": uuid})
    return {"status": data}


@router.post("/api/autodl/instances/{uuid}/power_on")
async def autodl_power_on(uuid: str, req: Request):
    try:
        b = await req.json()
    except Exception:
        b = {}
    body = {"instance_uuid": uuid, "payload": "gpu"}
    sc = str(b.get("start_command") or "").strip()
    if sc:
        body["start_command"] = sc
    await _call("POST", "/power_on", body)
    return {"ok": True}


@router.post("/api/autodl/instances/{uuid}/power_off")
async def autodl_power_off(uuid: str):
    await _call("POST", "/power_off", {"instance_uuid": uuid})
    return {"ok": True}
