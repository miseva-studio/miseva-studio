"""服务注册表路由：GET /api/services（只读，密钥零回显；?probe=0 跳过网络与显卡探测）。"""
from fastapi import APIRouter, Query

from .. import services_catalog

router = APIRouter()


@router.get("/api/services")
async def services_catalog_get(probe: int = Query(1)):
    return await services_catalog.catalog(include_probe=bool(probe))
