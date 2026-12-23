import json, re
import httpx
from . import db


def chat_url(base_url: str) -> str:
    u = (base_url or "").strip().rstrip("/")
    if u.endswith("/chat/completions"):
        return u
    if re.search(r"/v\d+$", u):
        return u + "/chat/completions"
    return u + "/v1/chat/completions"


def image_url(base_url: str) -> str:
    u = (base_url or "").strip().rstrip("/")
    if u.endswith("/images/generations"):
        return u
    if re.search(r"/v\d+$", u):
        return u + "/images/generations"
    return u + "/v1/images/generations"


def get_provider(pid: str):
    if not pid:
        return None
    p = db.one("SELECT * FROM providers WHERE id=?", (pid,))
    if p:
        p["models"] = db.jload(p.get("models"), [])
        p["api_key"] = db.dec_secret(p.get("api_key") or "")
    return p


def resolve_llm(provider_id=None, model=None):
    active = db.get_setting("active_llm", {}) or {}
    pid = provider_id or active.get("provider_id")
    p = get_provider(pid)
    if not p:
        return None, None
    m = model or (active.get("model") if pid == active.get("provider_id") else "") or (p["models"][0] if p["models"] else "")
    return p, m


def resolve_image(provider_id=None, model=None):
    active = db.get_setting("active_image", {}) or {}
    pid = provider_id or active.get("provider_id")
    p = get_provider(pid)
    if not p:
        return None, None
    m = model or (active.get("model") if pid == active.get("provider_id") else "") or ""
    return p, m


def resolve_video(provider_id=None, model=None):
    """云端视频接口：settings.active_video（provider_id + model），支持显式覆盖。"""
    active = db.get_setting("active_video", {}) or {}
    pid = provider_id or active.get("provider_id")
    p = get_provider(pid)
    if not p:
        return None, None
    m = model or (active.get("model") if pid == active.get("provider_id") else "") or (p["models"][0] if p.get("models") else "")
    return p, m


def _add_thinking(body, thinking):
    if thinking == "on":
        body["enable_thinking"] = True
    elif thinking == "off":
        body["enable_thinking"] = False
    return body


async def chat_stream(provider, model, messages, temperature=0.7, thinking=None):
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    th = (provider.get("thinking") if thinking is None else thinking) or ""
    for attempt in range(2):
        body = {"model": model, "messages": messages, "stream": True, "temperature": temperature}
        if attempt == 0 and th:
            _add_thinking(body, th)
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=300, write=30, pool=15)) as client:
            async with client.stream("POST", chat_url(provider["base_url"]), headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    if attempt == 0 and th and r.status_code == 400:
                        continue
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line or not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    ch = (obj.get("choices") or [{}])[0]
                    delta = ch.get("delta") or {}
                    if delta.get("content"):
                        yield delta["content"]
                return


async def chat_stream_events(provider, model, messages, temperature=0.7, thinking=None):
    """同 chat_stream，但同时返回推理过程：yield ('reasoning'|'content', text)"""
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    th = (provider.get("thinking") if thinking is None else thinking) or ""
    for attempt in range(2):
        body = {"model": model, "messages": messages, "stream": True, "temperature": temperature}
        if attempt == 0 and th:
            _add_thinking(body, th)
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=300, write=30, pool=15)) as client:
            async with client.stream("POST", chat_url(provider["base_url"]), headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    if attempt == 0 and th and r.status_code == 400:
                        continue
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line or not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    ch = (obj.get("choices") or [{}])[0]
                    delta = ch.get("delta") or {}
                    rc = delta.get("reasoning_content") or delta.get("reasoning")
                    if isinstance(rc, str) and rc:
                        yield ("reasoning", rc)
                    if delta.get("content"):
                        yield ("content", delta["content"])
                return


async def chat_once(provider, model, messages, temperature=0.4, max_tokens=4096, thinking=None):
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    th = (provider.get("thinking") if thinking is None else thinking) or ""
    for attempt in range(2):
        body = {"model": model, "messages": messages, "stream": False, "temperature": temperature, "max_tokens": max_tokens}
        if attempt == 0 and th:
            _add_thinking(body, th)
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=300, write=30, pool=15)) as client:
            r = await client.post(chat_url(provider["base_url"]), headers=headers, json=body)
            if r.status_code >= 400:
                if attempt == 0 and th and r.status_code == 400:
                    continue
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json()
            ch = (obj.get("choices") or [{}])[0]
            return (ch.get("message") or {}).get("content") or ""


async def test_provider(provider):
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.get(provider["base_url"].strip().rstrip("/").removesuffix("/chat/completions") + "/models", headers=headers)
        return r.status_code, r.text[:200]


def backup_model():
    """统一读取备用接口配置，返回 (provider, model, usable)。"""
    bk = db.get_setting("backup_llm", {}) or {}
    p = get_provider(bk.get("provider_id")) if bk.get("provider_id") else None
    model = (bk.get("model") or (p["models"][0] if p and p.get("models") else "")) if p else ""
    return p, model, bool(bk.get("enabled") and p and model)
