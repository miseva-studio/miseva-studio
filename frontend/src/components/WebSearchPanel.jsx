import React, { useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'

/* 接口配置 · 联网搜索：可配置搜索引擎（必应 RSS 免费 / Tavily / 博查 / Serper / SearXNG / 自定义），用于剧本医生/助手的 web_search 工具。 */
const PROVS = [
  ['bing', '必应 RSS（免费，无需密钥）'],
  ['tavily', 'Tavily（api.tavily.com）'],
  ['bocha', '博查 Bocha（api.bochaai.com）'],
  ['serper', 'Serper · Google（google.serper.dev）'],
  ['searxng', 'SearXNG 自建实例（base_url 必填）'],
  ['custom', '自定义 JSON 接口（base_url 必填，支持 {query} 占位或 POST {query}）'],
]

export default function WebSearchPanel() {
  const [s, setS] = useState(null)
  const [apiKey, setApiKey] = useState('')
  const [q, setQ] = useState('')
  const [res, setRes] = useState(null)
  const [busy, setBusy] = useState('')

  const load = async () => { try { setS(await get('/api/web-search/settings')) } catch (e) { toast('读取失败：' + (e.message || e)) } }
  useEffect(() => { load() }, [])

  const save = async () => {
    if (busy) return
    setBusy('save')
    try {
      const r = await post('/api/web-search/settings', { provider: s.provider, base_url: s.base_url, maxResults: s.maxResults, ...(apiKey ? { api_key: apiKey } : {}) })
      setS(r); setApiKey(''); toast('联网搜索设置已保存')
    } catch (e) { toast('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const clearKey = async () => {
    setBusy('clear')
    try { const r = await post('/api/web-search/settings', { clear_key: true }); setS(r); toast('已清除密钥') } catch (e) { toast('清除失败：' + (e.message || e)) }
    setBusy('')
  }
  const test = async () => {
    if (busy) return
    setBusy('test')
    try { const r = await post('/api/web-search/test', {}); toast(`连通正常：${r.provider} · 返回 ${r.count} 条`); setRes(r) } catch (e) { toast(String(e.message || e)) }
    setBusy('')
  }
  const quick = async () => {
    if (!q.trim() || busy) return
    setBusy('q')
    try { setRes(await post('/api/web-search', { query: q.trim() })) } catch (e) { toast('搜索失败：' + (e.message || e)); setRes(null) }
    setBusy('')
  }
  if (!s) return <div className="ac-section"><div className="hint">读取中…</div></div>
  const needKey = s.provider !== 'bing' && s.provider !== 'searxng'
  const needBase = s.provider !== 'bing'
  return (
    <>
      <div className="ac-section">
        <h3>联网搜索设置 <span className="hint">用于剧本医生 / 助手的「联网」开关（web_search 工具）与外部资料查询</span></h3>
        <div className="ac-form-grid">
          <div>
            <label>搜索引擎</label>
            <select value={s.provider} onChange={e => setS({ ...s, provider: e.target.value })}>
              {PROVS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}
            </select>
          </div>
          <div>
            <label>每次返回条数</label>
            <input type="number" min="1" max="10" value={s.maxResults} onChange={e => setS({ ...s, maxResults: Number(e.target.value) || 5 })} />
          </div>
          {needBase && (
            <div className="full"><label>接口地址（base_url）{s.provider === 'searxng' || s.provider === 'custom' ? ' · 必填' : ' · 可选（默认官方地址）'}</label>
              <input value={s.base_url || ''} onChange={e => setS({ ...s, base_url: e.target.value })} placeholder={s.provider === 'searxng' ? 'https://your-searxng.example.com' : (s.provider === 'custom' ? 'https://api.example.com/search/{query}' : '')} style={{ width: '100%' }} />
              <div className="hint" style={{ marginTop: 6 }}>安全提示：本机 / 内网 / 云元数据地址会被拒绝（SSRF 防护）；搜索服务地址需公网可达。</div>
            </div>
          )}
          {needKey && (
            <div className="full">
              <label>API Key {s.api_key_set ? <span className="hint">（已保存 {s.api_key_mask}，留空不修改）</span> : <span className="hint">（必填）</span>}</label>
              <div className="ac-inline">
                <input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="粘贴搜索服务 API Key" />
                {s.api_key_set && <button className="btn" disabled={!!busy} onClick={clearKey}>清除密钥</button>}
              </div>
            </div>
          )}
        </div>
        <div className="row-gap" style={{ marginTop: 10 }}>
          <button className="btn primary" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? '保存中…' : '保存联网搜索设置'}</button>
          <button className="btn" disabled={!!busy} onClick={test}>{busy === 'test' ? '测试中…' : '测试搜索（免费）'}</button>
        </div>
      </div>

      <div className="ac-section">
        <h3>快速搜索试一下</h3>
        <div className="ac-inline">
          <input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') quick() }} placeholder="输入关键词，例如：2026 短剧市场报告" style={{ flex: 1 }} />
          <button className="btn primary" disabled={!!busy || !q.trim()} onClick={quick}>{busy === 'q' ? '搜索中…' : '搜索'}</button>
        </div>
        {res && Array.isArray(res.items) && res.items.length > 0 && (
          <div className="ws-res">
            {res.items.map((x, i) => (
              <a key={i} className="ws-item" href={x.url} target="_blank" rel="noreferrer">
                <b>{x.title || x.url}</b>
                <em>{x.url}</em>
                <span>{x.snippet}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
