"""觅映联网搜索：可配置搜索引擎（必应 RSS 免费 / Tavily / 博查 / Serper / SearXNG / 自定义），带 SSRF 防护。

- 默认使用必应 RSS（无需密钥即可用），配置了其他引擎后自动切换；
- 搜索引擎服务地址、网页抓取均校验禁止本机 / 内网 / 云元数据地址；
- 密钥加密保存在 settings.web_search（不回显明文）。
"""
import html
import ipaddress
import re
import urllib.parse
import xml.etree.ElementTree as ET

import httpx

from . import db

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36")
PROVIDERS = ["bing", "tavily", "bocha", "serper", "searxng", "custom"]


def _raw():
    v = db.get_setting("web_search", {}) or {}
    return v if isinstance(v, dict) else {}


def get_settings():
    cur = _raw()
    key = db.dec_secret(str(cur.get("api_key") or ""))
    return {"provider": cur.get("provider") if cur.get("provider") in PROVIDERS else "bing",
            "base_url": str(cur.get("base_url") or ""),
            "maxResults": max(1, min(10, int(cur.get("maxResults") or 5))),
            "api_key_set": bool(key), "api_key_mask": (db.mask_key(key) if key else "")}


def save_settings(patch):
    patch = patch if isinstance(patch, dict) else {}
    cur = dict(_raw())
    if patch.get("provider") in PROVIDERS:
        cur["provider"] = patch["provider"]
    if "base_url" in patch:
        cur["base_url"] = str(patch.get("base_url") or "").strip()[:400]
    if "maxResults" in patch:
        try:
            cur["maxResults"] = max(1, min(10, int(patch["maxResults"])))
        except Exception:
            pass
    if patch.get("api_key"):
        cur["api_key"] = db.enc_secret(str(patch["api_key"]).strip())
    if patch.get("clear_key"):
        cur["api_key"] = ""
    db.set_setting("web_search", cur)
    return get_settings()


def _is_public_host(host):
    h = (host or "").strip().lower().strip("[]")
    if not h or h == "localhost" or h.endswith(".local") or h.endswith(".internal") or h.endswith(".localhost"):
        return False
    if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", h):
        try:
            ip = ipaddress.ip_address(h)
            return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified)
        except Exception:
            return False
    if ":" in h:
        try:
            ip = ipaddress.ip_address(h)
            return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified)
        except Exception:
            return False
    return True


def check_url(url):
    try:
        u = urllib.parse.urlparse(str(url or "").strip())
    except Exception:
        raise RuntimeError("地址不合法")
    if u.scheme not in ("http", "https"):
        raise RuntimeError("只支持 http / https 地址")
    if not u.hostname or not _is_public_host(u.hostname):
        raise RuntimeError("为安全起见，禁止访问本机 / 内网 / 云元数据地址")


def _clean(s, n=260):
    s = re.sub(r"<[^>]+>", "", html.unescape(str(s or "")))
    return re.sub(r"\s+", " ", s).strip()[:n]


async def _bing(query, count):
    url = "https://cn.bing.com/search?format=rss&q=" + urllib.parse.quote_plus(query)
    headers = {"User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9"}
    async with httpx.AsyncClient(timeout=httpx.Timeout(connect=6, read=14, write=10, pool=6), follow_redirects=True) as c:
        r = await c.get(url, headers=headers)
        r.raise_for_status()
    root = ET.fromstring(r.text)
    out = []
    for it in root.iter("item"):
        title = html.unescape((it.findtext("title") or "").strip())
        link = (it.findtext("link") or "").strip()
        desc = _clean(it.findtext("description") or "", 240)
        if not title or not link:
            continue
        out.append({"title": title[:120], "url": link[:300], "snippet": desc})
        if len(out) >= count:
            break
    return out


async def _provider_search(provider, query, count, key, base):
    timeout = httpx.Timeout(connect=8, read=20, write=10, pool=8)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as c:
        if provider == "tavily":
            b = (base or "https://api.tavily.com").rstrip("/")
            check_url(b)
            r = await c.post(b + "/search", json={"api_key": key, "query": query, "max_results": count, "search_depth": "basic"})
            r.raise_for_status()
            j = r.json()
            return [{"title": _clean(x.get("title"), 120), "url": str(x.get("url") or "")[:300], "snippet": _clean(x.get("content") or x.get("snippet"), 260)} for x in (j.get("results") or [])][:count]
        if provider == "bocha":
            b = (base or "https://api.bochaai.com/v1").rstrip("/")
            check_url(b)
            r = await c.post(b + "/web-search", headers={"Authorization": "Bearer " + key}, json={"query": query, "summary": True, "count": count})
            r.raise_for_status()
            j = r.json()
            vals = (((j.get("data") or {}).get("webPages") or {}).get("value") or [])
            return [{"title": _clean(x.get("name") or x.get("title"), 120), "url": str(x.get("url") or "")[:300], "snippet": _clean(x.get("summary") or x.get("snippet"), 260)} for x in vals][:count]
        if provider == "serper":
            b = (base or "https://google.serper.dev").rstrip("/")
            check_url(b)
            r = await c.post(b + "/search", headers={"X-API-KEY": key, "Content-Type": "application/json"}, json={"q": query, "num": count})
            r.raise_for_status()
            j = r.json()
            return [{"title": _clean(x.get("title"), 120), "url": str(x.get("link") or "")[:300], "snippet": _clean(x.get("snippet"), 260)} for x in (j.get("organic") or [])][:count]
        if provider == "searxng":
            b = (base or "").rstrip("/")
            if not b:
                raise RuntimeError("SearXNG 需要填写实例地址（base_url）")
            check_url(b)
            r = await c.get(b + "/search", params={"q": query, "format": "json", "language": "zh-CN"})
            r.raise_for_status()
            j = r.json()
            return [{"title": _clean(x.get("title"), 120), "url": str(x.get("url") or "")[:300], "snippet": _clean(x.get("content") or x.get("snippet"), 260)} for x in (j.get("results") or [])][:count]
        if provider == "custom":
            b = (base or "").strip()
            if not b:
                raise RuntimeError("自定义搜索需要填写接口地址（base_url）")
            if "{query}" in b:
                check_url(b.replace("{query}", "q"))
                r = await c.get(b.replace("{query}", urllib.parse.quote_plus(query)), headers={"Authorization": ("Bearer " + key) if key else {}})
            else:
                check_url(b)
                r = await c.post(b, headers={"Authorization": ("Bearer " + key) if key else {}, "Content-Type": "application/json"},
                                 json={"query": query, "count": count, "max_results": count})
            r.raise_for_status()
            j = r.json()
            arr = j.get("results") if isinstance(j, dict) else j
            if arr is None and isinstance(j, dict):
                arr = j.get("data") or j.get("items") or []
            out = []
            for x in (arr or [])[:count]:
                if not isinstance(x, dict):
                    continue
                out.append({"title": _clean(x.get("title") or x.get("name"), 120), "url": str(x.get("url") or x.get("link") or "")[:300],
                            "snippet": _clean(x.get("snippet") or x.get("content") or x.get("summary") or x.get("desc"), 260)})
            return out
    raise RuntimeError("未知搜索引擎：" + provider)


async def search(query, count=None):
    """统一搜索入口：返回 [{title,url,snippet}]（按设置选择引擎，未配置密钥时回退必应 RSS）。"""
    q = str(query or "").strip()
    if len(q) < 2:
        raise RuntimeError("请提供搜索关键词（至少 2 个字）")
    s = get_settings()
    n = int(count or s["maxResults"] or 5)
    key = db.dec_secret(str(_raw().get("api_key") or ""))
    prov = s["provider"]
    if prov == "bing" or (not key and prov in ("tavily", "bocha", "serper")):
        return await _bing(q, n)
    return await _provider_search(prov, q, n, key, s["base_url"])


async def test_search():
    items = await search("人工智能", 3)
    return {"ok": True, "provider": get_settings()["provider"], "count": len(items), "sample": items[:2]}


async def fetch_page(url):
    """抓取公开网页正文（纯文本，限制长度；严格禁止内网 / 环回 / 元数据地址）。"""
    check_url(url)
    async with httpx.AsyncClient(timeout=httpx.Timeout(connect=8, read=18, write=10, pool=8), follow_redirects=True) as c:
        r = await c.get(str(url), headers={"User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9"})
        r.raise_for_status()
        # 重定向后的最终地址也要复查
        check_url(str(r.url))
        txt = r.text or ""
    if len(txt) > 2_000_000:
        txt = txt[:2_000_000]
    title = ""
    m = re.search(r"(?is)<title[^>]*>(.*?)</title>", txt)
    if m:
        title = _clean(m.group(1), 160)
    body = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", txt)
    body = re.sub(r"(?is)<[^>]+>", " ", body)
    body = _clean(body, 8000)
    return {"ok": True, "url": str(r.url), "title": title, "text": body[:8000]}
