import asyncio, base64, glob, json, logging, os, re, sqlite3, subprocess, threading, time, uuid
from typing import Optional

import httpx
from fastapi import FastAPI, HTTPException, Request, Response, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import assets_lib, comfy, config as cfg, db, llm, workflows
from .logging_setup import setup_logging, new_rid, set_rid, current_rid
from .common import LOG as _COMMON_LOG, _CANCELLED, _is_cancelled, _chk_cancel, _llm_task, _llm_done, _llm_fail, create_task, update_task, sse, extract_json, add_asset
from .routers.segments import _seg_shot_sync
from .routers.system import _apply_network
from .routers import chat as chat_router, events as events_router, images as images_router, outline as outline_router, projects as projects_router, providers as providers_router, scripts as scripts_router, segments as segments_router, system as system_router, tasks as tasks_router, uploads as uploads_router, canvas as canvas_router, kb as kb_router, skills as skills_router, asset_studio as asset_studio_router, director as director_router, write_skills as write_skills_router, review as review_router, post as post_router, team as team_router, wizard as wizard_router, bible as bible_router, dispatch as dispatch_router, recipes as recipes_router, services as services_router, video_studio as video_studio_router, delivery as delivery_router, maintenance as maintenance_router, sound as sound_router, web_search as web_search_router, assets_ext as assets_ext_router, mv as mv_router, bible_extract as bible_extract_router

setup_logging()
LOG = logging.getLogger("aistudio")

APP_DIR = cfg.APP_DIR
DATA_DIR = db.DATA_DIR
ASSET_DIR = cfg.ASSET_DIR
FRONTEND_DIST = cfg.FRONTEND_DIST
os.makedirs(ASSET_DIR, exist_ok=True)

app = FastAPI(title="AI Studio")


@app.exception_handler(json.JSONDecodeError)
async def _bad_json(request: Request, exc: json.JSONDecodeError):
    # 请求体不是合法 JSON 时返回 400，而不是 500 + 整屏 traceback
    return JSONResponse({"detail": "请求体不是合法的 JSON"}, status_code=400)

for _r in (providers_router.router, uploads_router.router, events_router.router, outline_router.router, chat_router.router, scripts_router.router, projects_router.router, tasks_router.router, images_router.router, segments_router.router, system_router.router, canvas_router.router, kb_router.router, skills_router.router, asset_studio_router.router, director_router.router, write_skills_router.router, review_router.router, post_router.router, team_router.router, wizard_router.router, bible_router.router, dispatch_router.router, recipes_router.router, services_router.router, video_studio_router.router, delivery_router.router, maintenance_router.router, sound_router.router, web_search_router.router, assets_ext_router.router, mv_router.router, bible_extract_router.router):
    app.include_router(_r)
app.include_router(assets_lib.router)


@app.on_event("startup")
async def _startup_maintenance_loop():
    """后台维护：定时检查自动备份（轻包，默认每 24 小时一次，保留 5 份）。"""
    async def _auto_backup_loop():
        await asyncio.sleep(20)
        while True:
            try:
                from . import backup as _bk
                await asyncio.to_thread(_bk.auto_tick)
            except Exception:
                pass
            await asyncio.sleep(1800)
    try:
        asyncio.create_task(_auto_backup_loop())
    except Exception:
        pass


@app.middleware("http")
async def _req_log(request: Request, call_next):
    rid = set_rid(request.headers.get("x-request-id") or "")
    t0 = time.time()
    try:
        resp = await call_next(request)
    except Exception:
        LOG.exception("request unhandled", extra={"method": request.method, "path": request.url.path, "ms": round((time.time() - t0) * 1000, 1)})
        raise
    if request.url.path.startswith("/api/"):
        LOG.info("request", extra={"method": request.method, "path": request.url.path, "status": resp.status_code, "ms": round((time.time() - t0) * 1000, 1)})
    resp.headers["X-Request-Id"] = rid
    return resp
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def _apply_image_defaults():
    """镜像内置的版本号 / 更新源（环境变量），用于发布构建与更新检查。"""
    a = db.get_setting("app", {}) or {}
    changed = False
    ver = (os.environ.get("AISTUDIO_VERSION") or "").strip()
    if ver and a.get("version") != ver:
        a["version"] = ver
        changed = True
    man = (os.environ.get("AISTUDIO_UPDATE_MANIFEST") or "").strip()
    if man and a.get("update_manifest") != man:
        a["update_manifest"] = man
        changed = True
    if changed:
        db.set_setting("app", a)


# ---------------- 数据库自动备份（启动时 + 每 24h，保留最近 7 份） ----------------
def _db_backup_once():
    bdir = os.path.join(DATA_DIR, "backups")
    os.makedirs(bdir, exist_ok=True)
    dst = os.path.join(bdir, "app-%s.db" % time.strftime("%Y%m%d-%H%M%S"))
    src = sqlite3.connect(db.DB_PATH)
    out = sqlite3.connect(dst)
    try:
        with out:
            src.backup(out)
    finally:
        out.close()
        src.close()
    files = sorted(glob.glob(os.path.join(bdir, "app-*.db")), reverse=True)
    for f in files[7:]:
        try:
            os.remove(f)
        except Exception:
            pass
    return dst


async def _db_backup_loop():
    while True:
        try:
            await asyncio.to_thread(_db_backup_once)
        except Exception:
            LOG.exception("db backup failed")
        await asyncio.sleep(86400)


@app.on_event("startup")
async def _startup():
    db.init()
    try:
        asyncio.create_task(_db_backup_loop())
    except Exception:
        pass
    try:
        _apply_image_defaults()
    except Exception:
        pass
    try:
        providers_router.ensure_local_providers()
    except Exception:
        pass
    try:
        # 启动自检：历史遗留的非 API AGENT 配置自动清空，并写入提示供接口配置页展示
        llm.sanitize_agent_purpose()
    except Exception:
        pass
    try:
        asyncio.create_task(events_router.sse_broadcast())
    except Exception:
        pass
    try:
        # 上次进程退出时未完成的任务标记为失败，避免永久“进行中”
        db.execute("UPDATE tasks SET status='failed', progress=100, error='服务重启，任务已中断', updated_at=? WHERE status IN ('running','pending')", (db.now(),))
    except Exception:
        pass
    try:
        _CANCELLED.clear()
        for _pr in db.query("SELECT id FROM projects"):
            _seg_shot_sync(_pr["id"])
    except Exception:
        pass


# ---------------- health ----------------
@app.get("/api/health")
def health(response: Response):
    response.headers["Cache-Control"] = "no-store"
    app_s = db.get_setting("app", {}) or {}
    counts = {r["status"]: r["n"] for r in db.query("SELECT status, COUNT(*) n FROM tasks GROUP BY status")}
    return {"ok": True, "name": app_s.get("name"), "version": app_s.get("version"), "tasks": counts}


# ---------------- conversations / chat ----------------
# ---------------- tasks / assets ----------------



# ---------------- scripts & storyboard ----------------
# ---------------- workflow catalog warmup ----------------
@app.on_event("startup")
async def _warmup_workflows():
    async def _w():
        await asyncio.sleep(4)
        try:
            await workflows.warm()
        except Exception:
            pass
    asyncio.create_task(_w())

    async def _autocheck_loop():
        await asyncio.sleep(20)
        while True:
            try:
                from . import autocheck
                await asyncio.to_thread(autocheck.maybe_auto_run)
            except Exception:
                pass
            await asyncio.sleep(60)
    asyncio.create_task(_autocheck_loop())


# ---------------- workflows (workflow-pack runner) ----------------
@app.get("/api/workflows")
async def workflow_catalog():
    return await workflows.catalog()


@app.post("/api/workflows/{wid}/run")
async def workflow_run(wid: str, req: Request):
    b = await req.json()
    e, g = workflows.load_entry(wid)
    if not e or not g:
        raise HTTPException(404, "工作流不存在")
    if not (b.get("prompt") or "").strip() and not b.get("images") and not b.get("audios") and not b.get("videos"):
        raise HTTPException(400, "请输入提示词")
    # 视频工坊工作台参数（studio）：按工作流适配地生成分辨率 / 二采 / 低清等 graphSets
    st = b.get("studio")
    if isinstance(st, dict) and st:
        try:
            from . import model_catalog as _mc
            gsets = _mc.resolution_overrides(wid, st)
            if gsets:
                b["graphSets"] = gsets
        except Exception:
            pass
        for _ks, _kd in (("ratio", "aspect"), ("duration", "seconds"), ("seed", "seed"),
                         ("unetFile", "unetFile"), ("clipFile", "clipFile"), ("steps", "steps")):
            if b.get(_kd) in (None, "") and st.get(_ks) not in (None, ""):
                b[_kd] = st.get(_ks)
    pid = b.get("project_id")
    payload = dict(b)
    payload["workflow"] = wid
    tid = create_task(pid, "workflow", payload)
    asyncio.create_task(workflows.run_workflow(tid, wid, pid, b))
    return {"task_id": tid}


# ---------------- static ----------------
app.mount("/media", StaticFiles(directory=ASSET_DIR), name="media")
if os.path.isdir(os.path.join(FRONTEND_DIST, "assets")):
    app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND_DIST, "assets")), name="assets")


@app.get("/{full_path:path}")
def spa(full_path: str):
    if full_path.startswith("api/"):
        return JSONResponse({"detail": "Not Found"}, status_code=404)
    # 仅允许返回前端构建目录内的真实文件（防路径穿越，如 /../../etc/passwd）
    try:
        base = os.path.realpath(FRONTEND_DIST)
        target = os.path.realpath(os.path.join(base, full_path)) if full_path else os.path.join(base, "index.html")
        inside = target == base or target.startswith(base + os.sep)
    except Exception:
        inside, target = False, ""
    if full_path and inside and os.path.isfile(target):
        return FileResponse(target)
    index = os.path.join(base, "index.html")
    if os.path.isfile(index):
        return FileResponse(index, headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
    return JSONResponse({"detail": "frontend not built"})


# 启动时应用一次学术加速配置（HF_ENDPOINT / git 代理 / supervisor.ini）
try:
    _apply_network(bool((db.get_setting("network", {}) or {}).get("academic", True)))
except Exception:
    pass
