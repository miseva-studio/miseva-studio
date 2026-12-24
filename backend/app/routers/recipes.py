"""写法配方五维（运镜 / 表演 / 关系 / 光线 / 构图）：目录 + 路由预览。"""
from fastapi import APIRouter, HTTPException, Request

from .. import db, plan_store, recipe_engine

router = APIRouter()


@router.get("/api/recipes")
def recipes_catalog():
    cat = recipe_engine.catalog()
    return {"ok": True, **cat, "budget": recipe_engine.BUDGET}


@router.post("/api/recipes/route")
async def recipes_route(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    shot_id = str(b.get("shot_id") or "").strip()
    pid = str(b.get("project_id") or "").strip()
    sid = str(b.get("script_id") or "").strip()
    shot = None
    if shot_id:
        shot = db.one("SELECT * FROM shots WHERE id=?", (shot_id,))
        if not shot:
            raise HTTPException(404, "镜头不存在")
        if not pid:
            pid = shot.get("project_id") or ""
        if not sid:
            sid = shot.get("script_id") or ""
    if pid and not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    plan = None
    if pid:
        try:
            plan = plan_store.effective(pid, sid)
        except Exception:
            plan = {}
    dims_in = b.get("dims") if isinstance(b.get("dims"), dict) else None
    res = recipe_engine.route_for_plan(
        pid, sid, shot=shot, plan=plan, dims_override=dims_in,
        text_override=b.get("text") if isinstance(b.get("text"), str) else None,
        mode_override=b.get("mode") if isinstance(b.get("mode"), str) else None,
    )
    rt = res["route"]
    return {"ok": True, "tail": res.get("tail") or "", "chars": len(res.get("tail") or ""),
            "routing": rt.get("routing") or "auto", "dims": res.get("dims_used") or {},
            "picked": rt.get("trace") or [], "skipped": rt.get("skipped") or [],
            "conflict": rt.get("conflict"), "fight": bool(res.get("fight")), "budget": recipe_engine.BUDGET}
