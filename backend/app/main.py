import asyncio, base64, glob, hashlib, hmac, json, logging, os, re, secrets, sqlite3, subprocess, threading, time, uuid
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
from .routers import chat as chat_router, events as events_router, images as images_router, outline as outline_router, projects as projects_router, providers as providers_router, scripts as scripts_router, segments as segments_router, system as system_router, tasks as tasks_router, uploads as uploads_router, canvas as canvas_router, kb as kb_router, skills as skills_router, asset_studio as asset_studio_router, director as director_router, write_skills as write_skills_router, review as review_router, post as post_router, team as team_router, wizard as wizard_router, bible as bible_router, dispatch as dispatch_router, recipes as recipes_router, services as services_router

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

for _r in (providers_router.router, uploads_router.router, events_router.router, outline_router.router, chat_router.router, scripts_router.router, projects_router.router, tasks_router.router, images_router.router, segments_router.router, system_router.router, canvas_router.router, kb_router.router, skills_router.router, asset_studio_router.router, director_router.router, write_skills_router.router, review_router.router, post_router.router, team_router.router, wizard_router.router, bible_router.router, dispatch_router.router, recipes_router.router, services_router.router):
    app.include_router(_r)
app.include_router(assets_lib.router)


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


# ---------------- 访问口令（访问控制） ----------------
def _access_cfg():
    return db.get_setting("access", {}) or {}


def _pw_hash(pw, salt):
    return hashlib.pbkdf2_hmac("sha256", (pw or "").encode("utf-8"), bytes.fromhex(salt or "00"), 120000).hex()


def _access_token(secret):
    return hmac.new((secret or "").encode("utf-8"), b"aistudio-access-v1", hashlib.sha256).hexdigest()


@app.middleware("http")
async def _access_guard(request: Request, call_next):
    try:
        path = request.url.path
        if path.startswith("/api/") and not path.startswith("/api/access/") and path != "/api/health":
            cfg = _access_cfg()
            if cfg.get("enabled"):
                tok = request.cookies.get("as_token") or ""
                if not hmac.compare_digest(tok, _access_token(cfg.get("token_secret") or "")):
                    return JSONResponse({"detail": "需要访问口令"}, status_code=401)
    except Exception:
        pass
    return await call_next(request)


@app.get("/api/access/status")
def access_status(request: Request):
    cfg = _access_cfg()
    if not cfg.get("enabled"):
        return {"enabled": False, "authed": True}
    tok = request.cookies.get("as_token") or ""
    return {"enabled": True, "authed": hmac.compare_digest(tok, _access_token(cfg.get("token_secret") or ""))}


@app.post("/api/access/login")
async def access_login(req: Request, response: Response):
    b = await req.json()
    cfg = _access_cfg()
    if not cfg.get("enabled"):
        return {"ok": True}
    want = cfg.get("pw_hash") or ""
    if not want or not hmac.compare_digest(_pw_hash(b.get("password") or "", cfg.get("pw_salt") or ""), want):
        raise HTTPException(401, "访问口令不正确")
    response.set_cookie("as_token", _access_token(cfg.get("token_secret") or ""), max_age=30 * 86400, httponly=True, samesite="lax")
    return {"ok": True}


@app.post("/api/access/logout")
def access_logout(response: Response):
    response.delete_cookie("as_token")
    return {"ok": True}


def _access_bootstrap():
    """访问口令随镜像分发：首次启动且尚未配置口令时，按环境变量 / 镜像文件初始化。"""
    cfg = _access_cfg()
    if cfg.get("pw_hash"):
        return False
    pw = (os.environ.get("AISTUDIO_ACCESS_PASSWORD") or "").strip()
    if not pw:
        for p in (os.path.join(cfg.APP_DIR, "deploy", "access_password.txt"), os.path.join(db.DATA_DIR, "access_password.txt")):
            try:
                if os.path.isfile(p):
                    pw = open(p, encoding="utf-8").read().strip()
                    if pw:
                        break
            except Exception:
                pass
    if not pw and (os.environ.get("AISTUDIO_ACCESS_AUTO") or "").lower() in ("1", "true", "yes"):
        pw = secrets.token_urlsafe(9)
        try:
            os.makedirs(db.DATA_DIR, exist_ok=True)
            p = os.path.join(db.DATA_DIR, "access_password.txt")
            fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(pw + "\n")
            LOG.info("access password generated", extra={"file": p})
        except Exception as ex:
            LOG.warning("access password file write failed: %s", str(ex)[:120])
    if not pw:
        return False
    salt = secrets.token_hex(16)
    cfg["pw_salt"] = salt
    cfg["pw_hash"] = _pw_hash(pw, salt)
    cfg["enabled"] = True
    if not cfg.get("token_secret"):
        cfg["token_secret"] = secrets.token_hex(32)
    db.set_setting("access", cfg)
    LOG.info("access bootstrapped from image config", extra={"enabled": True})
    return True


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


@app.post("/api/access/set")
async def access_set(req: Request, response: Response):
    b = await req.json()
    cfg = _access_cfg()
    if cfg.get("enabled"):
        tok = req.cookies.get("as_token") or ""
        if not hmac.compare_digest(tok, _access_token(cfg.get("token_secret") or "")):
            raise HTTPException(401, "需要先登录")
    enabled = bool(b.get("enabled"))
    pw = (b.get("password") or "").strip()
    if enabled and not pw and not cfg.get("pw_hash"):
        raise HTTPException(400, "请设置访问口令")
    if pw:
        salt = secrets.token_hex(16)
        cfg["pw_salt"] = salt
        cfg["pw_hash"] = _pw_hash(pw, salt)
    cfg["enabled"] = enabled
    if not cfg.get("token_secret"):
        cfg["token_secret"] = secrets.token_hex(32)
    db.set_setting("access", cfg)
    if enabled:
        response.set_cookie("as_token", _access_token(cfg["token_secret"]), max_age=30 * 86400, httponly=True, samesite="lax")
    else:
        response.delete_cookie("as_token")
    return {"ok": True, "enabled": enabled}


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
        _access_bootstrap()
    except Exception:
        LOG.exception("access bootstrap failed")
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
def health():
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
    if not (b.get("prompt") or "").strip() and not b.get("images"):
        raise HTTPException(400, "请输入提示词")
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
