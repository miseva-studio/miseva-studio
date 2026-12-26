"""声音链路由：ASR 语音转写字幕（本机 Whisper / OpenAI 兼容接口）、从提示词推导配乐 / 环境音、ASR 状态。"""
from fastapi import APIRouter, HTTPException, Request, Response

from .. import db, sound_chain as sc

router = APIRouter()


@router.get("/api/asr/status")
def asr_status(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return sc.asr_status()


@router.post("/api/asr/engine")
async def set_asr_engine(req: Request):
    """设置语音转写引擎：{"engine": "local", "local_model": "medium"} 或 {"engine": "api"}；返回最新状态。"""
    from .. import local_asr
    b = {}
    try:
        b = await req.json()
    except Exception:
        pass
    b = b if isinstance(b, dict) else {}
    eng = str(b.get("engine") or "").strip().lower()
    if eng not in ("local", "api"):
        raise HTTPException(400, "engine 只能是 local 或 api")
    cur = db.get_setting("active_asr", {}) or {}
    cur = dict(cur) if isinstance(cur, dict) else {}
    if eng == "local":
        ids = [m["id"] for m in local_asr.available_models()]
        if not local_asr.status().get("available"):
            raise HTTPException(400, "本机 Whisper 不可用（未安装 openai-whisper 或缺少模型文件）")
        want = str(b.get("local_model") or "").strip()
        if want and want not in ids:
            raise HTTPException(400, "本机没有这个 Whisper 档位：%s（可用：%s）" % (want, " / ".join(ids)))
        cur["engine"] = "local"
        if want:
            cur["local_model"] = want
        elif not cur.get("local_model"):
            cur["local_model"] = local_asr.default_model()
    else:
        cur["engine"] = "api"
        if not sc.asr_status().get("api", {}).get("configured"):
            raise HTTPException(400, "还没有配置 API 语音转文字接口（服务与接口 → 模型服务商与密钥，类型选音频）")
    db.set_setting("active_asr", cur)
    return sc.asr_status()


@router.post("/api/shots/{sid}/post/transcribe")
async def shot_transcribe(sid: str, req: Request):
    """用本段已采用成片的音轨（或音频素材）做语音转写，写入本段自定义字幕（带时间轴）。"""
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
