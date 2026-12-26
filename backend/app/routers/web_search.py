"""联网搜索路由：设置 / 测试 / 搜索 / 抓取公开网页。"""
from fastapi import APIRouter, HTTPException, Request

from .. import web_search as ws

router = APIRouter()


@router.get("/api/web-search/settings")
def web_search_settings():
    return ws.get_settings()


@router.post("/api/web-search/settings")
async def web_search_settings_set(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    if isinstance(b, dict) and b.get("base_url"):
        try:
            ws.check_url(b.get("base_url").replace("{query}", "q"))
        except Exception as e:
            raise HTTPException(400, "接口地址不合法：" + str(e)[:120])
    return ws.save_settings(b if isinstance(b, dict) else {})


@router.post("/api/web-search/test")
async def web_search_test():
    try:
        return await ws.test_search()
    except Exception as e:
        raise HTTPException(400, "联网搜索测试失败：" + str(e)[:200])


@router.post("/api/web-search")
async def web_search_run(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    try:
        items = await ws.search(str(b.get("query") or ""), b.get("max_results") or b.get("count"))
        return {"ok": True, "query": b.get("query") or "", "items": items, "count": len(items), "provider": ws.get_settings().get("provider")}
    except Exception as e:
        raise HTTPException(400, "联网搜索失败：" + str(e)[:240])


@router.post("/api/web-search/fetch")
async def web_search_fetch(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    url = str((b or {}).get("url") or "").strip()
    if not url:
        raise HTTPException(400, "缺少 url")
    try:
        return await ws.fetch_page(url)
    except Exception as e:
        raise HTTPException(400, "抓取失败：" + str(e)[:200])
