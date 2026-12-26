"""交付中心路由：时间线 / 剪辑工程导出 / 交付审计 / 开工门禁 / 自动接尾帧 / 项目制作设置。"""
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from .. import delivery as dlv, db

router = APIRouter()


def _not_found_pid(pid):
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")


@router.get("/api/projects/{pid}/delivery/timeline")
def delivery_timeline(pid: str, script_id: str = "", accepted_only: int = 0):
    _not_found_pid(pid)
    return dlv.timeline(pid, script_id, accepted_only=bool(accepted_only))


@router.get("/api/projects/{pid}/delivery/audit")
def delivery_audit(pid: str, script_id: str = ""):
    _not_found_pid(pid)
    return dlv.audit(pid, script_id)


@router.get("/api/projects/{pid}/delivery/export")
def delivery_export(pid: str, format: str = "zip", script_id: str = "", media: int = 0, accepted_only: int = 0):
    """导出剪辑工程：edl / fcpxml / premiere / jianying / srt / zip；media=1 时把成片一并打进 zip。"""
    _not_found_pid(pid)
    fmt = (format or "zip").strip().lower()
    if fmt not in ("edl", "fcpxml", "premiere", "jianying", "srt", "zip"):
        raise HTTPException(400, "不支持的导出格式：" + fmt)
    tl = dlv.timeline(pid, script_id, accepted_only=bool(accepted_only))
    if not tl.get("clips"):
        raise HTTPException(400, "还没有可导出的成片：请先为各段采用成片")
    data, filename, media_type = dlv.export_pack(tl, fmt, include_media=bool(media) and fmt == "zip")
    return Response(content=data, media_type=media_type,
                    headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename)})


@router.get("/api/projects/{pid}/readiness")
def project_readiness(pid: str, script_id: str = ""):
    _not_found_pid(pid)
    return dlv.readiness(pid, script_id)


@router.get("/api/projects/{pid}/production")
def get_production(pid: str):
    _not_found_pid(pid)
    return dlv.prod_settings(pid)


@router.post("/api/projects/{pid}/production")
async def set_production(pid: str, req: Request):
    _not_found_pid(pid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    return dlv.save_prod_settings(pid, b if isinstance(b, dict) else {})


@router.post("/api/shots/{sid}/tail-frame")
async def shot_tail_frame(sid: str, req: Request):
    """本段自动接上一段已采用成片的尾帧（写入资产卡图 1 / 关键帧）。"""
    shot = db.one("SELECT * FROM shots WHERE id=?", (sid,))
    if not shot:
        raise HTTPException(404, "镜头不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    r = dlv.auto_tail_for(sid, force=bool(b.get("force")))
    if not r.get("ok") and not r.get("skipped"):
        raise HTTPException(400, r.get("error") or "接尾帧失败")
    return r


@router.post("/api/projects/{pid}/tail-frame/apply")
async def project_tail_frame(pid: str, req: Request):
    """整集按顺序自动接尾帧（第 2 段起，沿用上一段已采用成片尾帧）。"""
    _not_found_pid(pid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    return dlv.auto_tail_all(pid, str(b.get("script_id") or ""), force=bool(b.get("force")))
