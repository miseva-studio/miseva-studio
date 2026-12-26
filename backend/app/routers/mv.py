"""MV 工作室路由：分析音频分段 / 创建 MV 段落 / 读取 MV 状态 / 批量生成镜头提示词。"""
from fastapi import APIRouter, HTTPException, Request

from .. import db, mv

router = APIRouter()


@router.post("/api/mv/analyze")
async def mv_analyze(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    asset_id = str((b or {}).get("asset_id") or "").strip()
    if not asset_id:
        raise HTTPException(400, "请选择音频素材")
    try:
        return mv.analyze_audio(asset_id)
    except Exception as e:
        raise HTTPException(400, "音频分析失败：" + str(e)[:200])


@router.post("/api/mv/projects")
async def mv_create(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    try:
        return mv.create_mv(str(b.get("project_id") or ""), b)
    except Exception as e:
        raise HTTPException(400, "创建 MV 段落失败：" + str(e)[:220])


@router.get("/api/mv/projects/{pid}")
def mv_get(pid: str):
    try:
        return mv.mv_status(pid)
    except Exception as e:
        raise HTTPException(404, str(e)[:160])


@router.post("/api/mv/prompt")
async def mv_prompt(req: Request):
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    pid = str(b.get("project_id") or "").strip()
    if not pid:
        raise HTTPException(400, "缺少 project_id")
    try:
        return await mv.generate_prompts(pid, str(b.get("script_id") or ""))
    except Exception as e:
        raise HTTPException(400, "生成 MV 提示词失败：" + str(e)[:220])
