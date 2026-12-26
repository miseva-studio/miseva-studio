"""声音链路由：ASR 语音转写字幕、从提示词推导配乐 / 环境音、ASR 状态。"""
from fastapi import APIRouter, HTTPException, Request

from .. import db, sound_chain as sc

router = APIRouter()


@router.get("/api/asr/status")
def asr_status():
    return sc.asr_status()


@router.post("/api/shots/{sid}/post/transcribe")
async def shot_transcribe(sid: str, req: Request):
    """用本段已采用成片的音轨（或音频素材）调用语音转文字接口，写入本段自定义字幕（带时间轴）。"""
    if not db.one("SELECT id FROM shots WHERE id=?", (sid,)):
        raise HTTPException(404, "镜头不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    try:
        return await sc.transcribe_shot(sid, b if isinstance(b, dict) else {})
    except Exception as e:
        raise HTTPException(400, "语音转写失败：" + str(e)[:240])


@router.post("/api/shots/{sid}/post/derive-sound")
async def shot_derive_sound(sid: str, req: Request):
    """从本段提示词推导配乐 / 环境音并写入本段后期设置（已有自定义提示词不覆盖）。"""
    if not db.one("SELECT id FROM shots WHERE id=?", (sid,)):
        raise HTTPException(404, "镜头不存在")
    try:
        r = sc.derive_sound(shot_id=sid)
        return r["shots"][0] if r.get("shots") else r
    except Exception as e:
        raise HTTPException(400, "推导失败：" + str(e)[:200])


@router.post("/api/projects/{pid}/post/derive-sound")
async def project_derive_sound(pid: str, req: Request):
    """整集从提示词推导配乐 / 环境音（可传 script_id）；返回每段推导结果与写回数量。"""
    if not db.one("SELECT id FROM projects WHERE id=?", (pid,)):
        raise HTTPException(404, "项目不存在")
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    try:
        return sc.derive_sound(pid=pid, script_id=str(b.get("script_id") or ""))
    except Exception as e:
        raise HTTPException(400, "推导失败：" + str(e)[:200])
