"""项目大纲路由（梗概 / 世界观 / 人物 / 剧情主线 / 备注）。"""
from fastapi import APIRouter, HTTPException, Request

from .. import db

router = APIRouter()


@router.get("/api/projects/{pid}/outline")
def get_project_outline(pid: str):
    return db.get_setting("outline_" + pid, {}) or {}


@router.post("/api/projects/{pid}/outline")
async def set_project_outline(pid: str, req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    data = {k: str(b.get(k) or "")[:200000] for k in ("synopsis", "worldview", "characters", "outline", "notes")}
    db.set_setting("outline_" + pid, data)
    return {"ok": True, **data}


