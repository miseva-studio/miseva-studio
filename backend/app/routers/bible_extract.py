"""故事档案：AI 分集增量抽取路由（后台任务 / 进度 / 缓存 / 停止）。"""
import asyncio

from fastapi import APIRouter, HTTPException, Request

from .. import bible_extract as be
from ..common import _llm_task
from .bible import _episodes, _project

router = APIRouter()


@router.get("/api/projects/{pid}/bible/extract/info")
def bible_extract_info(pid: str):
    _project(pid)
    return be.extract_info(pid)


@router.post("/api/projects/{pid}/bible/extract")
async def bible_extract_start(pid: str, req: Request):
    _project(pid)
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    if pid in be._RUNNING:
        return {"ok": True, "running": True, "task_id": be._RUNNING[pid], "total": len(_episodes(pid)), "model": be.model_info()}
    eps = _episodes(pid)
    if not eps:
        raise HTTPException(400, "项目还没有剧本，无法抽取故事档案")
    provider, model, _src = be.extract_model_pair()
    if not provider or not model:
        raise HTTPException(400, "还没有可用的抽取模型：请到「服务与接口 → 模型服务商与密钥」添加文本模型（本机 Qwen3-4B 或公网 API）")
    mode = "full" if str(b.get("mode") or "") == "full" else "incremental"
    sids = b.get("script_ids") if isinstance(b.get("script_ids"), list) else None
    info = be.extract_info(pid)
    if mode == "incremental" and not sids and info.get("changed") == 0:
        return {"ok": True, "noop": True, "total": info.get("total") or 0, "model": info.get("model"),
                "message": "全部集已抽取且未变更（已缓存）；如需重抽请用「全量重抽」"}
    tid = _llm_task(pid, "bible_extract", "故事档案：AI 分集抽取", {"total": len(eps), "mode": mode, "changed": info.get("changed")})
    if not tid:
        raise HTTPException(500, "创建后台任务失败")
    be._RUNNING[pid] = tid
    asyncio.create_task(be.run_extract(pid, tid, mode=mode, script_ids=sids))
    return {"ok": True, "task_id": tid, "total": len(eps), "mode": mode, "model": info.get("model"), "changed": info.get("changed")}


@router.post("/api/projects/{pid}/bible/extract/stop")
def bible_extract_stop(pid: str):
    _project(pid)
    return be.stop_extract(pid)
