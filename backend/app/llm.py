import ipaddress, json, re
from urllib.parse import quote, urlparse
import httpx
from . import db


class ToolUnsupported(RuntimeError):
    """当前接口不支持 OpenAI tools / tool_calls 调用。"""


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


def _is_internal_host(h) -> bool:
    """本机 / 内网 / 非公网主机名或 IP。"""
    h = str(h or "").strip("[]").lower()
    if not h:
        return False
    if h == "localhost" or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal") \
            or h.endswith(".lan") or h.endswith(".home") or h.endswith(".intranet"):
        return True
    if h in ("0.0.0.0", "::", "::1"):
        return True
    if h.startswith("127."):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return not ip.is_global
    except Exception:
        return False


def is_local_url(url) -> bool:
    """是否为本机 / 内网 / 非公网地址（localhost、127.*、10.*、172.16-31.*、192.168.*、169.254.*、
    ::1、fc00::/7、fe80::/10、.local / .internal 域名等）。AGENT 模式只能使用公网 API 模型，这些地址一律禁止。"""
    u = str(url or "").strip().lower()
    if not u:
        return False
    try:
        pr = urlparse(u)
        h = (pr.hostname or "").lower()
    except Exception:
        h = ""
    if not h:
        m = re.search(r"^(?:[a-z][a-z0-9+.-]*://)?([^/:?#]+)", u)
        h = (m.group(1) if m else "").lower()
    return _is_internal_host(h)


def is_api_provider(p) -> bool:
    """是否为公网 API 服务商：非本机、非内网且填写了接口地址。"""
    return bool(p and str(p.get("base_url") or "").strip() and not is_local_url(p.get("base_url")))


def resolve_agent_llm(provider_id=None, model=None):
    """AGENT 模式专用解析：只能使用公网 API 模型，本机 / 内网模型一律返回 (None, None)。"""
    p, m = resolve_llm(provider_id, model)
    if not p or not m:
        return None, None
    if not is_api_provider(p):
        return None, None
    return p, m


def sanitize_agent_purpose():
    """启动自检：历史 AGENT 配置若不是可用公网 API 模型则清空，并写 settings.agent_notice 供前端提示。"""
    try:
        purposes = db.get_setting("purposes", {}) or {}
        if not isinstance(purposes, dict):
            return None
        ag = purposes.get("agent")
        if not isinstance(ag, dict) or not str(ag.get("provider_id") or "").strip():
            return None
        p = get_provider(ag.get("provider_id"))
        ok = bool(p and (p.get("kind") or "llm") == "llm" and is_api_provider(p) and str(ag.get("model") or "").strip())
        if ok:
            return None
        old_name = (p or {}).get("name") or "未知服务商"
        old_base = (p or {}).get("base_url") or ""
        purposes["agent"] = {"provider_id": "", "model": ""}
        db.set_setting("purposes", purposes)
        notice = {"at": db.now(), "name": old_name, "base_url": old_base,
                  "reason": "原 AGENT 配置不是可用的公网 API 模型（本机 / 内网 / 非文本接口），已自动清理"}
        db.set_setting("agent_notice", notice)
        return notice
    except Exception:
        return None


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


def api_style(provider, model=""):
    """识别接口协议：openai(默认) / anthropic / gemini / responses。"""
    base = str((provider or {}).get("base_url") or "").strip().rstrip("/").lower()
    m = str(model or "").lower()
    if "/anthropic" in base or "api.anthropic.com" in base or base.endswith("/messages"):
        return "anthropic"
    if "/gemini" in base and not base.endswith("/openai"):
        return "gemini"
    if base.endswith("/responses") or m.startswith("gpt-5.3-codex"):
        return "responses"
    return "openai"


def _anthropic_url(base):
    u = str(base or "").strip().rstrip("/")
    if u.endswith("/messages"):
        return u
    if re.search(r"/v\d+$", u):
        return u + "/messages"
    return u + "/v1/messages"


def _anthropic_models_url(base):
    m = _anthropic_url(base)
    return m[: -len("/messages")] + "/models" if m.endswith("/messages") else m + "/models"


def _gemini_base(base):
    u = str(base or "").strip().rstrip("/")
    if not re.search(r"/v1(beta)?$", u):
        u += "/v1beta"
    return u


def _responses_url(base):
    u = str(base or "").strip().rstrip("/")
    if u.endswith("/responses"):
        return u
    if re.search(r"/v\d+$", u):
        return u + "/responses"
    return u + "/v1/responses"


def _models_base(base):
    u = str(base or "").strip().rstrip("/")
    for suf in ("/responses", "/chat/completions", "/messages"):
        if u.endswith(suf):
            u = u[: -len(suf)]
            break
    return u


def _split_system(messages):
    """OpenAI messages → (system_text, [{'role','content'}])；兼容 list 内容块。"""
    sys, msgs = [], []
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = m.get("role") or "user"
        content = m.get("content")
        if isinstance(content, list):
            content = "".join(str(p.get("text") or "") if isinstance(p, dict) else str(p) for p in content)
        content = "" if content is None else str(content)
        if role in ("system", "developer"):
            if content:
                sys.append(content)
        elif role == "tool":
            msgs.append({"role": "user", "content": "[tool_result] " + content})
        else:
            msgs.append({"role": "assistant" if role == "assistant" else "user", "content": content})
    return "\n\n".join(sys), msgs


def _anthropic_body(model, system, msgs, temperature, max_tokens, stream=True):
    amsgs = []
    for m in msgs:
        if m.get("content"):
            amsgs.append({"role": m["role"], "content": m["content"]})
    while amsgs and amsgs[0]["role"] != "user":
        amsgs.pop(0)
    merged = []
    for m in amsgs:
        if merged and merged[-1]["role"] == m["role"]:
            merged[-1]["content"] += "\n\n" + m["content"]
        else:
            merged.append({"role": m["role"], "content": m["content"]})
    body = {"model": model, "max_tokens": int(max_tokens or 4096), "messages": merged or [{"role": "user", "content": ""}], "stream": bool(stream)}
    if system:
        body["system"] = system
    if temperature is not None:
        body["temperature"] = temperature
    return body


def _gemini_body(model, system, msgs, temperature, max_tokens):
    contents = []
    for m in msgs:
        role = "model" if m.get("role") == "assistant" else "user"
        contents.append({"role": role, "parts": [{"text": m.get("content") or ""}]})
    body = {"contents": contents or [{"role": "user", "parts": [{"text": ""}]}]}
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    gc = {}
    if temperature is not None:
        gc["temperature"] = temperature
    if max_tokens:
        gc["maxOutputTokens"] = int(max_tokens)
    if gc:
        body["generationConfig"] = gc
    return body


def _responses_body(model, system, msgs, temperature, max_tokens, stream=True):
    body = {"model": model, "input": msgs or [{"role": "user", "content": ""}], "stream": bool(stream)}
    if system:
        body["instructions"] = system
    if temperature is not None:
        body["temperature"] = temperature
    if max_tokens:
        body["max_output_tokens"] = int(max_tokens)
    return body


async def _other_stream(style, provider, model, messages, temperature, max_tokens, thinking):
    """Anthropic / Gemini / Responses 流式：yield ('reasoning'|'content', text)。"""
    timeout = httpx.Timeout(connect=15, read=300, write=30, pool=15)
    if style == "anthropic":
        sys, msgs = _split_system(messages)
        headers = {"x-api-key": provider.get("api_key") or "", "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        body = _anthropic_body(model, sys, msgs, temperature, max_tokens or 8192, stream=True)
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("POST", _anthropic_url(provider.get("base_url")), headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    t = obj.get("type")
                    if t == "content_block_delta":
                        d = obj.get("delta") or {}
                        if d.get("type") == "text_delta" and d.get("text"):
                            yield ("content", d["text"])
                        elif d.get("type") == "thinking_delta" and d.get("thinking"):
                            yield ("reasoning", d["thinking"])
                    elif t == "error":
                        err = obj.get("error") or {}
                        raise RuntimeError(str(err.get("message") or "Anthropic 流式返回错误")[:300])
        return
    if style == "gemini":
        sys, msgs = _split_system(messages)
        headers = {"x-goog-api-key": provider.get("api_key") or "", "Content-Type": "application/json"}
        body = _gemini_body(model, sys, msgs, temperature, max_tokens or 8192)
        url = "%s/models/%s:streamGenerateContent?alt=sse" % (_gemini_base(provider.get("base_url")), quote(str(model or ""), safe=""))
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("POST", url, headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    if obj.get("error"):
                        raise RuntimeError(str((obj.get("error") or {}).get("message") or "Gemini 流式返回错误")[:300])
                    for cand in obj.get("candidates") or []:
                        for part in ((cand.get("content") or {}).get("parts") or []):
                            txt = part.get("text")
                            if not txt:
                                continue
                            yield ("reasoning" if part.get("thought") else "content", txt)
        return
    # responses（OpenAI Responses API）
    sys, msgs = _split_system(messages)
    headers = {"Authorization": f"Bearer {provider.get('api_key') or ''}", "Content-Type": "application/json"}
    body = _responses_body(model, sys, msgs, temperature, max_tokens or 8192, stream=True)
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream("POST", _responses_url(provider.get("base_url")), headers=headers, json=body) as r:
            if r.status_code >= 400:
                txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
            async for line in r.aiter_lines():
                line = line.strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    obj = json.loads(data)
                except Exception:
                    continue
                t = obj.get("type") or ""
                if t == "response.output_text.delta":
                    d = obj.get("delta") or ""
                    if d:
                        yield ("content", d)
                elif t in ("response.reasoning_summary_text.delta", "response.reasoning_text.delta", "response.reasoning.delta"):
                    d = obj.get("delta") or ""
                    if d:
                        yield ("reasoning", d)
                elif t == "response.failed":
                    err = obj.get("response") or {}
                    msg = ((err.get("error") or {}).get("message")) or "Responses 流式返回失败"
                    raise RuntimeError(str(msg)[:300])


async def _other_once(style, provider, model, messages, temperature, max_tokens, thinking):
    """Anthropic / Gemini / Responses 非流式：返回 {'content': str, 'tool_calls': []}。"""
    timeout = httpx.Timeout(connect=15, read=300, write=30, pool=15)
    if style == "anthropic":
        sys, msgs = _split_system(messages)
        headers = {"x-api-key": provider.get("api_key") or "", "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        body = _anthropic_body(model, sys, msgs, temperature, max_tokens or 4096, stream=False)
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.post(_anthropic_url(provider.get("base_url")), headers=headers, json=body)
            if r.status_code >= 400:
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json()
            texts = []
            for b in obj.get("content") or []:
                if isinstance(b, dict) and b.get("type") == "text":
                    texts.append(b.get("text") or "")
            return {"content": "".join(texts), "tool_calls": []}
    if style == "gemini":
        sys, msgs = _split_system(messages)
        headers = {"x-goog-api-key": provider.get("api_key") or "", "Content-Type": "application/json"}
        body = _gemini_body(model, sys, msgs, temperature, max_tokens or 4096)
        url = "%s/models/%s:generateContent" % (_gemini_base(provider.get("base_url")), quote(str(model or ""), safe=""))
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.post(url, headers=headers, json=body)
            if r.status_code >= 400:
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json()
            texts = []
            for cand in obj.get("candidates") or []:
                for part in ((cand.get("content") or {}).get("parts") or []):
                    if part.get("text") and not part.get("thought"):
                        texts.append(part.get("text") or "")
            return {"content": "".join(texts), "tool_calls": []}
    # responses
    sys, msgs = _split_system(messages)
    headers = {"Authorization": f"Bearer {provider.get('api_key') or ''}", "Content-Type": "application/json"}
    body = _responses_body(model, sys, msgs, temperature, max_tokens or 4096, stream=False)
    async with httpx.AsyncClient(timeout=timeout) as client:
        r = await client.post(_responses_url(provider.get("base_url")), headers=headers, json=body)
        if r.status_code >= 400:
            raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
        obj = r.json()
        texts = []
        out = obj.get("output")
        if isinstance(out, list):
            for item in out:
                if not isinstance(item, dict) or item.get("type") != "message":
                    continue
                for c in item.get("content") or []:
                    if isinstance(c, dict) and c.get("type") in ("output_text", "text"):
                        texts.append(c.get("text") or "")
        if not texts and isinstance(obj.get("output_text"), str):
            texts.append(obj.get("output_text"))
        return {"content": "".join(texts), "tool_calls": []}


async def chat_stream(provider, model, messages, temperature=0.7, thinking=None, max_tokens=8192):
    style = api_style(provider, model)
    if style != "openai":
        async for kind, txt in _other_stream(style, provider, model, messages, temperature, max_tokens, thinking):
            if kind == "content":
                yield txt
        return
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


async def chat_stream_events(provider, model, messages, temperature=0.7, thinking=None, tools=None, tool_choice=None, state=None, max_tokens=8192):
    """同 chat_stream，但同时返回推理过程：yield ('reasoning'|'content', text)。

    tools: OpenAI function tools 列表；若上游不支持会抛出 ToolUnsupported。
    state: 可选 dict，结束后写入 state["content"] / state["reasoning"] / state["tool_calls"]。
    """
    style = api_style(provider, model)
    if style != "openai":
        _content, _reasoning, _tcs = [], [], []
        try:
            async for kind, txt in _other_stream(style, provider, model, messages, temperature, max_tokens, thinking, tools=tools, tool_choice=tool_choice):
                if kind == "reasoning":
                    _reasoning.append(txt)
                    yield ("reasoning", txt)
                elif kind == "tool_calls":
                    _tcs = txt if isinstance(txt, list) else []
                else:
                    _content.append(txt)
                    yield ("content", txt)
        finally:
            if state is not None:
                state["content"] = "".join(_content)
                state["reasoning"] = "".join(_reasoning)
                state["tool_calls"] = _tcs
        return
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    th = (provider.get("thinking") if thinking is None else thinking) or ""
    _content, _reasoning, _tcs = [], [], {}

    def _finish_state():
        if state is not None:
            state["content"] = "".join(_content)
            state["reasoning"] = "".join(_reasoning)
            state["tool_calls"] = [_tcs[i] for i in sorted(_tcs)] if _tcs else []

    for attempt in range(2):
        body = {"model": model, "messages": messages, "stream": True, "temperature": temperature}
        if attempt == 0 and th:
            _add_thinking(body, th)
        if tools:
            body["tools"] = tools
            if tool_choice:
                body["tool_choice"] = tool_choice
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=300, write=30, pool=15)) as client:
            async with client.stream("POST", chat_url(provider["base_url"]), headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    if attempt == 0 and th and r.status_code == 400:
                        continue
                    if tools and r.status_code in (400, 404, 405, 422, 501):
                        raise ToolUnsupported(f"上游返回 {r.status_code}: {txt}")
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
                        _reasoning.append(rc)
                        yield ("reasoning", rc)
                    if delta.get("content"):
                        _content.append(delta["content"])
                        yield ("content", delta["content"])
                    for tc in (delta.get("tool_calls") or []):
                        try:
                            idx = int(tc.get("index", len(_tcs)))
                        except Exception:
                            idx = len(_tcs)
                        cur = _tcs.setdefault(idx, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                        if tc.get("id"):
                            cur["id"] = tc["id"]
                        if tc.get("type"):
                            cur["type"] = tc["type"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            cur["function"]["name"] = str(fn["name"])
                        if fn.get("arguments"):
                            cur["function"]["arguments"] += str(fn["arguments"])
                _finish_state()
                return


async def chat_once_raw(provider, model, messages, temperature=0.4, max_tokens=4096, thinking=None, tools=None, tool_choice=None):
    """非流式补全，返回 message 字典：{"content": str, "tool_calls": list}。"""
    style = api_style(provider, model)
    if style != "openai":
        return await _other_once(style, provider, model, messages, temperature, max_tokens, thinking, tools=tools, tool_choice=tool_choice)
    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    th = (provider.get("thinking") if thinking is None else thinking) or ""
    for attempt in range(2):
        body = {"model": model, "messages": messages, "stream": False, "temperature": temperature, "max_tokens": max_tokens}
        if attempt == 0 and th:
            _add_thinking(body, th)
        if tools:
            body["tools"] = tools
            if tool_choice:
                body["tool_choice"] = tool_choice
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=300, write=30, pool=15)) as client:
            r = await client.post(chat_url(provider["base_url"]), headers=headers, json=body)
            if r.status_code >= 400:
                if attempt == 0 and th and r.status_code == 400:
                    continue
                if tools and r.status_code in (400, 404, 405, 422, 501):
                    raise ToolUnsupported(f"上游返回 {r.status_code}: {r.text[:500]}")
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json()
            ch = (obj.get("choices") or [{}])[0]
            m = ch.get("message") or {}
            return {"content": m.get("content") or "", "tool_calls": m.get("tool_calls") or []}
    return {"content": "", "tool_calls": []}


async def chat_once(provider, model, messages, temperature=0.4, max_tokens=4096, thinking=None):
    msg = await chat_once_raw(provider, model, messages, temperature=temperature, max_tokens=max_tokens, thinking=thinking)
    return msg.get("content") or ""

async def test_provider(provider):
    base = str(provider.get("base_url") or "").strip().rstrip("/")
    key = provider.get("api_key") or ""
    style = api_style(provider, (provider.get("models") or [""])[0])
    async with httpx.AsyncClient(timeout=20) as client:
        if style == "anthropic":
            r = await client.get(_anthropic_models_url(base), headers={"x-api-key": key, "anthropic-version": "2023-06-01"})
        elif style == "gemini":
            r = await client.get(_gemini_base(base) + "/models", headers={"x-goog-api-key": key})
        else:
            u = _models_base(base)
            if not u.endswith(("/v1", "/v3", "/v4", "/api")) and not re.search(r"/v\d+[a-z0-9]*$", u):
                u = u + "/v1"
            r = await client.get(u + "/models", headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        return r.status_code, r.text[:200]


async def list_remote_models(base_url, api_key=""):
    """拉取上游可用模型列表（兼容 OpenAI / Anthropic / Gemini）。"""
    base = str(base_url or "").strip().rstrip("/")
    style = api_style({"base_url": base}, "")
    async with httpx.AsyncClient(timeout=25) as client:
        if style == "anthropic":
            r = await client.get(_anthropic_models_url(base), headers={"x-api-key": api_key or "", "anthropic-version": "2023-06-01"})
            if r.status_code >= 400:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:160]}")
            data = r.json() or {}
            return [str(m.get("id")) for m in (data.get("data") or []) if isinstance(m, dict) and m.get("id")][:200]
        if style == "gemini":
            r = await client.get(_gemini_base(base) + "/models", headers={"x-goog-api-key": api_key or ""})
            if r.status_code >= 400:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:160]}")
            data = r.json() or {}
            out = []
            for m in (data.get("models") or []):
                if isinstance(m, dict) and m.get("name"):
                    out.append(str(m["name"]).replace("models/", "", 1))
            return out[:200]
        u = _models_base(base)
        if u.endswith("/chat/completions"):
            u = u[: -len("/chat/completions")]
        url = u if u.endswith("/models") else (u + "/models" if re.search(r"/v\d+[a-z0-9]*$", u) or u.endswith("/api/paas/v4") else u + "/v1/models")
        r = await client.get(url, headers={"Authorization": f"Bearer {api_key or ''}"})
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:160]}")
        data = r.json() or {}
        return [m.get("id") for m in (data.get("data") or []) if isinstance(m, dict) and m.get("id")][:200]


# ================= 协议工具调用（Anthropic / Gemini / Responses，支持 tools / tool_calls）=================
def _parse_json_maybe(v, default=None):
    if isinstance(v, dict):
        return v
    if isinstance(v, str) and v.strip():
        try:
            x = json.loads(v)
            return x if isinstance(x, dict) else (default if default is not None else {})
        except Exception:
            return default if default is not None else {}
    return default if default is not None else {}


def _anthropic_tools(tools, tool_choice=None):
    out = []
    for t in tools or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if t.get("type") == "function" else t
        if not isinstance(fn, dict):
            continue
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        sch = fn.get("parameters") if isinstance(fn.get("parameters"), dict) else {"type": "object", "properties": {}}
        out.append({"name": name, "description": str(fn.get("description") or "")[:1200], "input_schema": sch})
    tc = None
    if isinstance(tool_choice, str):
        if tool_choice == "auto":
            tc = {"type": "auto"}
        elif tool_choice in ("required", "any"):
            tc = {"type": "any"}
    elif isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        nm = str(((tool_choice.get("function") or {}).get("name")) or "").strip()
        if nm:
            tc = {"type": "tool", "name": nm}
    return out, tc


def _anthropic_body(model, messages, temperature, max_tokens, stream=True, tools=None, tool_choice=None):
    sys_parts, msgs = [], []

    def _push(role, blocks):
        if not blocks:
            return
        if msgs and msgs[-1]["role"] == role:
            msgs[-1]["content"].extend(blocks)
        else:
            msgs.append({"role": role, "content": list(blocks)})

    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = m.get("role") or "user"
        content = m.get("content")
        if isinstance(content, list):
            content = "".join(str(p.get("text") or "") if isinstance(p, dict) else str(p) for p in content)
        content = "" if content is None else str(content)
        if role in ("system", "developer"):
            if content.strip():
                sys_parts.append(content)
        elif role == "tool":
            tid = str(m.get("tool_call_id") or "")
            _push("user", [{"type": "tool_result", "tool_use_id": tid, "content": content}])
        elif role == "assistant":
            blocks = []
            if content.strip():
                blocks.append({"type": "text", "text": content})
            for tc in (m.get("tool_calls") or []):
                fn = (tc or {}).get("function") or {}
                name = str(fn.get("name") or "")
                tid = str((tc or {}).get("id") or ("toolu_%d" % len(blocks)))
                blocks.append({"type": "tool_use", "id": tid, "name": name, "input": _parse_json_maybe(fn.get("arguments"), {})})
            _push("assistant", blocks)
        else:
            _push("user", [{"type": "text", "text": content}] if content.strip() else [])
    cleaned = [m for m in msgs if m.get("content")]
    while cleaned and cleaned[0]["role"] != "user":
        cleaned.pop(0)
    body = {"model": model, "max_tokens": int(max_tokens or 4096), "messages": cleaned or [{"role": "user", "content": [{"type": "text", "text": ""}]}], "stream": bool(stream)}
    if sys_parts:
        body["system"] = "\n\n".join(sys_parts)
    if temperature is not None:
        body["temperature"] = temperature
    if tools:
        ts, tc = _anthropic_tools(tools, tool_choice)
        if ts:
            body["tools"] = ts
        if tc:
            body["tool_choice"] = tc
    return body


def _gemini_tools(tools, tool_choice=None):
    decls = []
    for t in tools or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if t.get("type") == "function" else t
        if not isinstance(fn, dict):
            continue
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        sch = fn.get("parameters") if isinstance(fn.get("parameters"), dict) else {"type": "object", "properties": {}}
        decls.append({"name": name, "description": str(fn.get("description") or "")[:1200], "parameters": sch})
    cfg = None
    if tool_choice:
        mode, allowed = "AUTO", None
        if isinstance(tool_choice, str):
            if tool_choice == "required":
                mode = "ANY"
            elif tool_choice == "none":
                mode = "NONE"
        elif isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
            nm = str(((tool_choice.get("function") or {}).get("name")) or "").strip()
            if nm:
                mode, allowed = "ANY", [nm]
        cfg = {"functionCallingConfig": {"mode": mode}}
        if allowed:
            cfg["functionCallingConfig"]["allowedFunctionNames"] = allowed
    return ([{"functionDeclarations": decls}] if decls else []), cfg


def _gemini_body(model, messages, temperature, max_tokens, tools=None, tool_choice=None):
    sys_parts, contents, id_names = [], [], {}

    def _push(role, parts):
        if not parts:
            return
        if contents and contents[-1].get("role") == role:
            contents[-1]["parts"].extend(parts)
        else:
            contents.append({"role": role, "parts": list(parts)})

    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = m.get("role") or "user"
        content = m.get("content")
        if isinstance(content, list):
            content = "".join(str(p.get("text") or "") if isinstance(p, dict) else str(p) for p in content)
        content = "" if content is None else str(content)
        if role in ("system", "developer"):
            if content.strip():
                sys_parts.append(content)
        elif role == "tool":
            tid = str(m.get("tool_call_id") or "")
            _push("user", [{"functionResponse": {"name": id_names.get(tid) or "tool", "response": {"result": content}}}])
        elif role == "assistant":
            parts = []
            if content.strip():
                parts.append({"text": content})
            for tc in (m.get("tool_calls") or []):
                fn = (tc or {}).get("function") or {}
                name = str(fn.get("name") or "")
                parts.append({"functionCall": {"name": name, "args": _parse_json_maybe(fn.get("arguments"), {})}})
                id_names[str((tc or {}).get("id") or "")] = name
            _push("model", parts)
        else:
            if content.strip():
                _push("user", [{"text": content}])
    body = {"contents": contents or [{"role": "user", "parts": [{"text": ""}]}]}
    if sys_parts:
        body["systemInstruction"] = {"parts": [{"text": "\n\n".join(sys_parts)}]}
    gc = {}
    if temperature is not None:
        gc["temperature"] = temperature
    if max_tokens:
        gc["maxOutputTokens"] = int(max_tokens)
    if gc:
        body["generationConfig"] = gc
    if tools:
        tdefs, cfg = _gemini_tools(tools, tool_choice)
        if tdefs:
            body["tools"] = tdefs
        if cfg:
            body["toolConfig"] = cfg
    return body


def _responses_tools(tools, tool_choice=None):
    out = []
    for t in tools or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if t.get("type") == "function" else t
        if not isinstance(fn, dict):
            continue
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        sch = fn.get("parameters") if isinstance(fn.get("parameters"), dict) else {"type": "object", "properties": {}}
        out.append({"type": "function", "name": name, "description": str(fn.get("description") or "")[:1200], "parameters": sch})
    tc = None
    if isinstance(tool_choice, str) and tool_choice in ("auto", "none", "required"):
        tc = tool_choice
    elif isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        nm = str(((tool_choice.get("function") or {}).get("name")) or "").strip()
        if nm:
            tc = {"type": "function", "name": nm}
    return out, tc


def _responses_body(model, messages, temperature, max_tokens, stream=True, tools=None, tool_choice=None):
    sys_parts, items = [], []
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = m.get("role") or "user"
        content = m.get("content")
        if isinstance(content, list):
            content = "".join(str(p.get("text") or "") if isinstance(p, dict) else str(p) for p in content)
        content = "" if content is None else str(content)
        if role in ("system", "developer"):
            if content.strip():
                sys_parts.append(content)
        elif role == "tool":
            items.append({"type": "function_call_output", "call_id": str(m.get("tool_call_id") or ""), "output": content})
        elif role == "assistant":
            if content.strip():
                items.append({"role": "assistant", "content": content})
            for tc in (m.get("tool_calls") or []):
                fn = (tc or {}).get("function") or {}
                args = fn.get("arguments")
                if not isinstance(args, str):
                    args = json.dumps(args or {}, ensure_ascii=False)
                items.append({"type": "function_call", "call_id": str((tc or {}).get("id") or ""), "name": str(fn.get("name") or ""), "arguments": args})
        else:
            items.append({"role": "user", "content": content})
    body = {"model": model, "input": items or [{"role": "user", "content": ""}], "stream": bool(stream)}
    if sys_parts:
        body["instructions"] = "\n\n".join(sys_parts)
    if temperature is not None:
        body["temperature"] = temperature
    if max_tokens:
        body["max_output_tokens"] = int(max_tokens)
    if tools:
        ts, tc = _responses_tools(tools, tool_choice)
        if ts:
            body["tools"] = ts
        if tc:
            body["tool_choice"] = tc
    return body


async def _other_stream(style, provider, model, messages, temperature, max_tokens, thinking, tools=None, tool_choice=None):
    """Anthropic / Gemini / Responses 流式：yield ('reasoning'|'content'|'tool_calls', ...)。"""
    timeout = httpx.Timeout(connect=15, read=300, write=30, pool=15)
    if style == "anthropic":
        headers = {"x-api-key": provider.get("api_key") or "", "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        body = _anthropic_body(model, messages, temperature, max_tokens or 8192, stream=True, tools=tools, tool_choice=tool_choice)
        tcs = {}
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("POST", _anthropic_url(provider.get("base_url")), headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    if tools and r.status_code in (400, 404, 405, 422, 501):
                        raise ToolUnsupported(f"上游返回 {r.status_code}: {txt}")
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    t = obj.get("type")
                    if t == "content_block_start":
                        blk = obj.get("content_block") or {}
                        if blk.get("type") == "tool_use":
                            idx = obj.get("index", 0)
                            rec = {"id": str(blk.get("id") or ("toolu_%s" % idx)), "name": str(blk.get("name") or ""), "json": ""}
                            if isinstance(blk.get("input"), dict) and blk.get("input"):
                                rec["json"] = json.dumps(blk.get("input"), ensure_ascii=False)
                            tcs[idx] = rec
                    elif t == "content_block_delta":
                        d = obj.get("delta") or {}
                        if d.get("type") == "text_delta" and d.get("text"):
                            yield ("content", d["text"])
                        elif d.get("type") == "thinking_delta" and d.get("thinking"):
                            yield ("reasoning", d["thinking"])
                        elif d.get("type") == "input_json_delta":
                            idx = obj.get("index", 0)
                            if idx in tcs and d.get("partial_json") is not None:
                                tcs[idx]["json"] += str(d["partial_json"])
                    elif t == "error":
                        err = obj.get("error") or {}
                        raise RuntimeError(str(err.get("message") or "Anthropic 流式返回错误")[:300])
        if tcs:
            yield ("tool_calls", [{"id": rec["id"], "type": "function", "function": {"name": rec["name"], "arguments": rec["json"] or "{}"}} for _, rec in sorted(tcs.items())])
        return
    if style == "gemini":
        headers = {"x-goog-api-key": provider.get("api_key") or "", "Content-Type": "application/json"}
        body = _gemini_body(model, messages, temperature, max_tokens or 8192, tools=tools, tool_choice=tool_choice)
        url = "%s/models/%s:streamGenerateContent?alt=sse" % (_gemini_base(provider.get("base_url")), quote(str(model or ""), safe=""))
        tcs = []
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("POST", url, headers=headers, json=body) as r:
                if r.status_code >= 400:
                    txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                    if tools and r.status_code in (400, 404, 405, 422, 501):
                        raise ToolUnsupported(f"上游返回 {r.status_code}: {txt}")
                    raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
                async for line in r.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    if obj.get("error"):
                        raise RuntimeError(str((obj.get("error") or {}).get("message") or "Gemini 流式返回错误")[:300])
                    for cand in obj.get("candidates") or []:
                        for part in ((cand.get("content") or {}).get("parts") or []):
                            if part.get("functionCall"):
                                fc = part.get("functionCall") or {}
                                tcs.append({"id": "call_%d" % len(tcs), "type": "function", "function": {"name": str(fc.get("name") or ""), "arguments": json.dumps(fc.get("args") or {}, ensure_ascii=False)}})
                            txt = part.get("text")
                            if txt:
                                yield ("reasoning" if part.get("thought") else "content", txt)
        if tcs:
            yield ("tool_calls", tcs)
        return
    headers = {"Authorization": f"Bearer {provider.get('api_key') or ''}", "Content-Type": "application/json"}
    body = _responses_body(model, messages, temperature, max_tokens or 8192, stream=True, tools=tools, tool_choice=tool_choice)
    tcs = {}
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream("POST", _responses_url(provider.get("base_url")), headers=headers, json=body) as r:
            if r.status_code >= 400:
                txt = (await r.aread()).decode("utf-8", "ignore")[:500]
                if tools and r.status_code in (400, 404, 405, 422, 501):
                    raise ToolUnsupported(f"上游返回 {r.status_code}: {txt}")
                raise RuntimeError(f"上游返回 {r.status_code}: {txt}")
            async for line in r.aiter_lines():
                line = line.strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    obj = json.loads(data)
                except Exception:
                    continue
                t = obj.get("type") or ""
                if t == "response.output_text.delta":
                    d = obj.get("delta") or ""
                    if d:
                        yield ("content", d)
                elif t in ("response.reasoning_summary_text.delta", "response.reasoning_text.delta", "response.reasoning.delta"):
                    d = obj.get("delta") or ""
                    if d:
                        yield ("reasoning", d)
                elif t == "response.output_item.added":
                    item = obj.get("item") or {}
                    if isinstance(item, dict) and item.get("type") == "function_call":
                        key = str(item.get("id") or item.get("call_id") or len(tcs))
                        tcs[key] = {"id": str(item.get("call_id") or item.get("id") or ("call_%d" % len(tcs))), "name": str(item.get("name") or ""), "args": str(item.get("arguments") or "")}
                elif t == "response.function_call_arguments.delta":
                    key = str(obj.get("item_id") or obj.get("call_id") or "")
                    rec = tcs.get(key)
                    if rec is None:
                        rec = {"id": str(obj.get("call_id") or key or ("call_%d" % len(tcs))), "name": str(obj.get("name") or ""), "args": ""}
                        tcs[key] = rec
                    rec["args"] += str(obj.get("delta") or "")
                elif t == "response.function_call_arguments.done":
                    key = str(obj.get("item_id") or obj.get("call_id") or "")
                    rec = tcs.get(key)
                    if rec is not None and obj.get("arguments") is not None:
                        rec["args"] = str(obj.get("arguments") or "")
                elif t == "response.output_item.done":
                    item = obj.get("item") or {}
                    if isinstance(item, dict) and item.get("type") == "function_call":
                        key = str(item.get("id") or item.get("call_id") or "")
                        rec = tcs.get(key) or {"id": str(item.get("call_id") or item.get("id") or ("call_%d" % len(tcs))), "name": str(item.get("name") or ""), "args": ""}
                        if item.get("arguments"):
                            rec["args"] = str(item.get("arguments"))
                        if item.get("name"):
                            rec["name"] = str(item.get("name"))
                        tcs[key] = rec
                elif t == "response.failed":
                    err = obj.get("response") or {}
                    msg = ((err.get("error") or {}).get("message")) or "Responses 流式返回失败"
                    raise RuntimeError(str(msg)[:300])
    if tcs:
        yield ("tool_calls", [{"id": rec["id"], "type": "function", "function": {"name": rec["name"], "arguments": rec["args"] or "{}"}} for rec in tcs.values()])


async def _other_once(style, provider, model, messages, temperature, max_tokens, thinking, tools=None, tool_choice=None):
    """Anthropic / Gemini / Responses 非流式：返回 {'content': str, 'tool_calls': [...]}。"""
    timeout = httpx.Timeout(connect=15, read=300, write=30, pool=15)
    if style == "anthropic":
        headers = {"x-api-key": provider.get("api_key") or "", "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        body = _anthropic_body(model, messages, temperature, max_tokens or 4096, stream=False, tools=tools, tool_choice=tool_choice)
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.post(_anthropic_url(provider.get("base_url")), headers=headers, json=body)
            if r.status_code >= 400:
                if tools and r.status_code in (400, 404, 405, 422, 501):
                    raise ToolUnsupported(f"上游返回 {r.status_code}: {r.text[:500]}")
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json() or {}
            texts, tcs = [], []
            for b in obj.get("content") or []:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text":
                    texts.append(b.get("text") or "")
                elif b.get("type") == "tool_use":
                    tcs.append({"id": str(b.get("id") or ("toolu_%d" % len(tcs))), "type": "function", "function": {"name": str(b.get("name") or ""), "arguments": json.dumps(b.get("input") or {}, ensure_ascii=False)}})
            return {"content": "".join(texts), "tool_calls": tcs}
    if style == "gemini":
        headers = {"x-goog-api-key": provider.get("api_key") or "", "Content-Type": "application/json"}
        body = _gemini_body(model, messages, temperature, max_tokens or 4096, tools=tools, tool_choice=tool_choice)
        url = "%s/models/%s:generateContent" % (_gemini_base(provider.get("base_url")), quote(str(model or ""), safe=""))
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.post(url, headers=headers, json=body)
            if r.status_code >= 400:
                if tools and r.status_code in (400, 404, 405, 422, 501):
                    raise ToolUnsupported(f"上游返回 {r.status_code}: {r.text[:500]}")
                raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
            obj = r.json() or {}
            texts, tcs = [], []
            for cand in obj.get("candidates") or []:
                for part in ((cand.get("content") or {}).get("parts") or []):
                    if part.get("functionCall"):
                        fc = part.get("functionCall") or {}
                        tcs.append({"id": "call_%d" % len(tcs), "type": "function", "function": {"name": str(fc.get("name") or ""), "arguments": json.dumps(fc.get("args") or {}, ensure_ascii=False)}})
                    elif part.get("text") and not part.get("thought"):
                        texts.append(part.get("text") or "")
            return {"content": "".join(texts), "tool_calls": tcs}
    headers = {"Authorization": f"Bearer {provider.get('api_key') or ''}", "Content-Type": "application/json"}
    body = _responses_body(model, messages, temperature, max_tokens or 4096, stream=False, tools=tools, tool_choice=tool_choice)
    async with httpx.AsyncClient(timeout=timeout) as client:
        r = await client.post(_responses_url(provider.get("base_url")), headers=headers, json=body)
        if r.status_code >= 400:
            if tools and r.status_code in (400, 404, 405, 422, 501):
                raise ToolUnsupported(f"上游返回 {r.status_code}: {r.text[:500]}")
            raise RuntimeError(f"上游返回 {r.status_code}: {r.text[:500]}")
        obj = r.json() or {}
        texts, tcs = [], []
        out = obj.get("output")
        if isinstance(out, list):
            for item in out:
                if not isinstance(item, dict):
                    continue
                if item.get("type") == "message":
                    for c in item.get("content") or []:
                        if isinstance(c, dict) and c.get("type") in ("output_text", "text"):
                            texts.append(c.get("text") or "")
                elif item.get("type") == "function_call":
                    tcs.append({"id": str(item.get("call_id") or item.get("id") or ("call_%d" % len(tcs))), "type": "function", "function": {"name": str(item.get("name") or ""), "arguments": str(item.get("arguments") or "{}")}})
        if not texts and isinstance(obj.get("output_text"), str):
            texts.append(obj.get("output_text"))
        return {"content": "".join(texts), "tool_calls": tcs}


def backup_model(agent_only=False):
    """统一读取备用接口配置，返回 (provider, model, usable)。agent_only=True 时本机备用接口不可用于 AGENT。"""
    bk = db.get_setting("backup_llm", {}) or {}
    p = get_provider(bk.get("provider_id")) if bk.get("provider_id") else None
    model = (bk.get("model") or (p["models"][0] if p and p.get("models") else "")) if p else ""
    usable = bool(bk.get("enabled") and p and model)
    if usable and agent_only and not is_api_provider(p):
        usable = False
    return p, model, usable
