"""服务注册表路由：GET /api/services（只读，密钥零回显；?probe=0 跳过网络与显卡探测）。
GET /api/services/export：导出可交接 / 排障的 JSON 清单（密钥脱敏，附件下载）。"""
from datetime import datetime, timezone

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from .. import services_catalog

router = APIRouter()


@router.get("/api/services")
async def services_catalog_get(probe: int = Query(1)):
    return await services_catalog.catalog(include_probe=bool(probe))


@router.get("/api/services/export")
async def services_catalog_export(probe: int = Query(0)):
    """导出服务注册表 JSON 清单：仅配置摘要与状态；密钥字段 / sk-xxx / Bearer 令牌全部脱敏。"""
    cat = await services_catalog.catalog(include_probe=bool(probe))
    now = datetime.now(timezone.utc)
    payload = {
        "app": "miseva",
        "kind": "services_registry",
        "version": 1,
        "exportedAt": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "note": "服务注册表清单：仅含配置摘要与状态，密钥已脱敏（零回显），不含任何 API Key / 口令明文。",
        "registry": services_catalog.scrub(cat),
    }
    fname = "miseva-services-%s.json" % now.strftime("%Y%m%d-%H%M%S")
    return JSONResponse(payload, headers={"Content-Disposition": 'attachment; filename="%s"' % fname})
