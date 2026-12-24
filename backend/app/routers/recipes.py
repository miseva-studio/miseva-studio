"""写法配方五维（运镜 / 表演 / 关系 / 光线 / 构图）：目录 + 路由预览 + 配方库管理（自建 / 停用 / 导入导出）+ 画风兼容跳过表。"""
from fastapi import APIRouter, HTTPException, Request

from .. import db, plan_store, recipe_engine, recipe_store

router = APIRouter()


@router.get("/api/recipes")
def recipes_catalog():
    cat = recipe_engine.catalog()
    return {"ok": True, **cat, "budget": recipe_engine.BUDGET, "revision": recipe_store.revision()}


@router.get("/api/recipes/manage")
def recipes_manage():
    return {"ok": True, **recipe_store.list_managed()}


@router.post("/api/recipes/manage/save")
async def recipes_manage_save(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    kind = str(b.get("kind") or "").strip()
    raw = b.get("recipe") if isinstance(b.get("recipe"), dict) else None
    try:
        res = recipe_store.save_recipe(kind, raw, create_only=bool(b.get("create_only")), expected_revision=b.get("expected_revision"))
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **res}


@router.post("/api/recipes/manage/delete")
async def recipes_manage_delete(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    try:
        res = recipe_store.delete_recipe(str(b.get("kind") or ""), b.get("id"), expected_revision=b.get("expected_revision"))
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **res}


@router.post("/api/recipes/manage/enabled")
async def recipes_manage_enabled(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    try:
        res = recipe_store.set_enabled(str(b.get("kind") or ""), b.get("id"), b.get("enabled"), expected_revision=b.get("expected_revision"))
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **res}


@router.post("/api/recipes/manage/restore")
async def recipes_manage_restore(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    try:
        res = recipe_store.restore_recipe(str(b.get("kind") or ""), b.get("id"), expected_revision=b.get("expected_revision"))
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **res}


@router.get("/api/recipes/manage/raw")
def recipes_manage_raw(kind: str = "", id: str = ""):
    raw = recipe_store.raw_recipe(str(kind or "").strip(), str(id or "").strip())
    if raw is None:
        raise HTTPException(404, "找不到这条配方")
    return {"ok": True, "kind": kind, "id": id, "recipe": raw}


@router.get("/api/recipes/manage/export")
def recipes_manage_export(kind: str = ""):
    payload = recipe_store.export_recipes(str(kind or "").strip())
    return {"ok": True, **payload}


@router.post("/api/recipes/manage/import")
async def recipes_manage_import(req: Request):
    b = await req.json()
    b = b if isinstance(b, dict) else {}
    payload = b.get("payload") if b.get("payload") is not None else b.get("items")
    if payload is None:
        payload = b
    try:
        res = recipe_store.import_recipes(payload, conflict_policy=str(b.get("conflictPolicy") or b.get("conflict_policy") or "rename"),
                                          dry_run=bool(b.get("dry_run") or b.get("dryRun")), expected_revision=b.get("expected_revision"))
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **res}


@router.get("/api/recipes/compat")
def recipes_compat():
    return {"ok": True, **recipe_store.compat_view()}


@router.post("/api/recipes/compat")
async def recipes_compat_save(req: Request):
    b = await req.json()
    try:
        view = recipe_store.save_compat(b if isinstance(b, dict) else {})
    except recipe_store.StoreError as e:
        raise HTTPException(e.status, str(e))
    return {"ok": True, **view}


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
            "compat": res.get("compat") or {"ids": [], "labels": [], "rules": []},
            "conflict": rt.get("conflict"), "fight": bool(res.get("fight")), "budget": recipe_engine.BUDGET}
