import React, { useEffect, useRef, useState } from 'react'
import { uiConfirm } from './ui.js'
import { get, post } from './api.js'

const fmtTime = (ms) => {
  try {
    const d = new Date(ms); const p = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch (e) { return '' }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const verNums = (v) => String(v || '').split('.').map(x => parseInt(x, 10) || 0)
const cmpVer = (a, b) => {
  const x = verNums(a), y = verNums(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}
const SRC_LABEL = { public: 'AutoDL 公共文件', 'ghproxy.net': 'ghproxy.net 镜像', 'gh-proxy.com': 'gh-proxy.com 镜像', github: 'GitHub 直连', direct: '直连', remote: '在线清单' }
const srcLabel = (s) => SRC_LABEL[s] || s || '未知源'

export default function UpdateModal({ open, onClose, upd, setUpd, settings }) {
  const [tab, setTab] = useState('app')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [cvers, setCvers] = useState([])
  const [ccur, setCcur] = useState('')
  const [cbusy, setCbusy] = useState('')
  const [cmsg, setCmsg] = useState('')
  const [official, setOfficial] = useState([])
  const [ofBusy, setOfBusy] = useState('')
  const [ofErr, setOfErr] = useState('')
  const [ofAll, setOfAll] = useState(false)
  const [install, setInstall] = useState(null)
  const [pos, setPos] = useState({ left: 14, bottom: 78 })
  const aliveRef = useRef(true)

  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  useEffect(() => {
    if (!open) return
    setMsg(''); setBusy(''); setTab('app'); setCmsg(''); setCbusy(''); setInstall(null); setOfAll(false)
  }, [open])

  const loadVersions = async () => {
    try {
      const d = await get('/api/comfy/versions')
      setCvers((d && d.versions) || [])
      const d2 = await get('/api/system/status')
      setCcur((d2 && d2.comfy && d2.comfy.version) || '')
    } catch (e) {}
  }
  const loadOfficial = async (refresh = 0) => {
    if (ofBusy) return
    setOfBusy('1'); setOfErr('')
    try {
      const d = await get('/api/comfy/official' + (refresh ? '?refresh=1' : ''))
      setOfficial((d && d.versions) || [])
      if (refresh) setOfAll(false)
      if (d && d.error) setOfErr(d.error)
      if (d && d.current) setCcur(d.current)
    } catch (e) { setOfErr('获取官方版本失败：' + (e.message || e)) }
    setOfBusy('')
  }

  useEffect(() => {
    if (!open || tab !== 'comfy') return
    loadVersions()
    loadOfficial(0)
  }, [open, tab])

  useEffect(() => {
    if (!open) return
    const place = () => {
      const b = document.querySelector('.sb-ver-btn') || document.querySelector('.tb-ver-btn')
      if (b) {
        const r = b.getBoundingClientRect()
        if (b.classList.contains('sb-ver-btn') || r.top > window.innerHeight / 2) {
          setPos({ left: Math.max(8, Math.round(r.left)), bottom: Math.max(8, Math.round(window.innerHeight - r.top + 8)) })
        } else {
          setPos({ top: Math.round(r.bottom + 8), right: Math.max(8, Math.round(window.innerWidth - r.right)) })
        }
      } else setPos({ left: 14, bottom: 78 })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])

  if (!open) return null
  const cur = (upd && upd.current) || (settings && settings.app && settings.app.version) || '0.1.0'
  const hasUpd = !!(upd && upd.has_update)
  const hist = (upd && upd.history) || []
  const srcList = (upd && upd.sources) || []

  const check = async () => {
    if (busy) return
    setBusy('check'); setMsg('')
    try { const d = await get('/api/update/check'); setUpd(d) } catch (e) { setMsg('检查失败：' + e.message) }
    setBusy('')
  }
  const apply = async () => {
    if (busy || !hasUpd) return
    if (!(await uiConfirm(`升级到 v${upd.latest}？将自动选择最快的可用更新源，升级完成后服务会自动重启。`))) return
    setBusy('apply'); setMsg('正在探测更新源并下载升级包…')
    try {
      const r = await post('/api/update/apply', {})
      const ds = r && r.download_source ? `（下载源：${srcLabel(r.download_source)}）` : ''
      setMsg('升级完成' + ds + '，服务正在重启…')
      await sleep(1800)
      for (let i = 0; i < 90; i++) {
        await sleep(1000)
        try { const x = await fetch('/api/health', { cache: 'no-store' }); if (x.ok) break } catch (e) {}
      }
      location.reload()
    } catch (e) { setMsg('升级失败：' + e.message); setBusy('') }
  }

  const waitSwitch = async (v) => {
    for (let i = 0; i < 200; i++) {
      await sleep(1500)
      if (!aliveRef.current) return false
      try {
        const d = await get('/api/system/status')
        if (d.comfy && d.comfy.switching) continue
        if (d.comfy && (d.comfy.switch_state === 'rolled_back' || d.comfy.switch_state === 'failed')) { setCmsg('切换未生效，已回滚或失败'); return false }
        if (d.comfy && d.comfy.online && d.comfy.version === v) { setCcur(v); setCmsg('已切换到 v' + v); return true }
      } catch (e) {}
    }
    return false
  }
  const switchComfy = async (v) => {
    if (cbusy || v === ccur) return
    if (!(await uiConfirm(`切换到 ComfyUI v${v}？将安装依赖并重启 ComfyUI。`))) return
    setCbusy(v); setCmsg(`正在切换到 v${v}，安装依赖并重启 ComfyUI…`)
    try {
      await post('/api/comfy/switch', { version: v })
      await waitSwitch(v)
    } catch (e) { setCmsg('切换失败：' + e.message) }
    setCbusy('')
  }

  const installOfficial = async (it) => {
    const v = it.version
    if (cbusy || v === ccur) return
    const isNewer = cmpVer(v, ccur) > 0
    const label = isNewer ? '在线升级' : '下载并切换'
    if (!(await uiConfirm(`${label}到 ComfyUI v${v}？\n将先下载官方源码并安装到新版本目录，完成后自动安装依赖、切换并重启 ComfyUI；失败会回滚。`))) return
    setCbusy(v); setInstall({ state: 'running', version: v, step: '下载', message: '准备下载 ComfyUI v' + v + '…' }); setCmsg('')
    try {
      let r = await post('/api/comfy/install', { version: v })
      if (!r.installed) {
        let done = false
        for (let i = 0; i < 320; i++) {
          await sleep(1200)
          if (!aliveRef.current) return
          const st = await get('/api/comfy/install/status')
          setInstall(st)
          if (st.state === 'running') {
            setCmsg((st.step || '处理中') + (st.message ? '：' + st.message : ''))
            continue
          }
          if (st.state === 'failed') throw new Error(st.error || '下载安装失败')
          if (st.state === 'done') { done = true; break }
        }
        if (!done) throw new Error('下载安装超时，请稍后查看版本列表重试')
      }
      setInstall(null)
      await loadVersions()
      setCmsg(`v${v} 已安装，正在切换并安装依赖…`)
      await post('/api/comfy/switch', { version: v })
      await waitSwitch(v)
      await loadVersions()
      loadOfficial(0)
    } catch (e) {
      setCmsg('在线升级失败：' + (e.message || e))
    }
    setInstall(null); setCbusy('')
  }
  const pickOfficial = (it) => {
    if (cbusy) return
    const isCur = it.version === ccur
    const isInst = it.installed || cvers.includes(it.version)
    if (isCur) return
    if (isInst) switchComfy(it.version)
    else installOfficial(it)
  }

  return (
    <div className="upd-mask" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="upd-panel" style={pos.top != null
        ? { top: pos.top + 'px', right: pos.right + 'px', maxHeight: 'calc(100vh - ' + (pos.top + 12) + 'px)' }
        : { left: pos.left + 'px', bottom: pos.bottom + 'px', maxHeight: 'calc(100vh - ' + (pos.bottom + 16) + 'px)' }}>
        <div className="upd-head">
          <div>
            <div className="upd-title">版本管理</div>
            <div className="upd-sub">觅映 · 当前 v{cur}</div>
          </div>
          <button className="upd-close" onClick={onClose} disabled={!!busy}>✕</button>
        </div>
        <div className="upd-tabs">
          <button className={'upd-tab' + (tab === 'app' ? ' active' : '')} onClick={() => setTab('app')}>
            应用本体 {hasUpd && <i className="upd-dot" />}
          </button>
          <button className={'upd-tab' + (tab === 'comfy' ? ' active' : '')} onClick={() => setTab('comfy')}>ComfyUI</button>
        </div>

        {tab === 'app' && (
          <div className="upd-body">
            <div className={'upd-banner' + (hasUpd ? ' has' : '')}>
              <div className="upd-b-main">
                <div className="upd-b-title">
                  {hasUpd ? '有可用更新' : (upd && upd.error ? '无法检查更新' : '已是最新版本')}
                </div>
                <div className="upd-b-sub" title={hasUpd ? `升级包已就绪 · v${upd.latest}${upd.source ? ' · 源 ' + srcLabel(upd.source) : ''}` : (upd && upd.error ? upd.error : `当前 v${cur}，暂无可用更新`)}>
                  {hasUpd ? `升级包已就绪 · v${upd.latest}${upd.source ? ' · 源 ' + srcLabel(upd.source) : ''}` : (upd && upd.error ? upd.error : `当前 v${cur}，暂无可用更新`)}
                </div>
              </div>
              <div className="upd-actions">
                <button className="upd-btn" onClick={check} disabled={!!busy}>{busy === 'check' ? '检查中…' : '检查更新'}</button>
                <button className="upd-btn primary" onClick={apply} disabled={!!busy || !hasUpd}>{busy === 'apply' ? '升级中…' : '立即升级'}</button>
              </div>
            </div>
            {msg && <div className="upd-msg">{msg}</div>}

            {hasUpd && (
              <div className="upd-section">
                <div className="upd-sec-t">本次升级内容 · v{upd.latest}{upd.title ? ` · ${upd.title}` : ''}</div>
                <div className="upd-notes">{upd.notes || '（更新源未提供更新说明）'}</div>
              </div>
            )}

            {srcList.length > 0 && (
              <div className="upd-section">
                <div className="upd-sec-t">多源自动选择 <span className="upd-cnt">{srcList.filter(s => s.ok).length}/{srcList.length}</span></div>
                <div className="upd-src-list">
                  {srcList.map((s, i) => (
                    <div key={s.name + ':' + i} className={'upd-src' + (s.selected ? ' on' : '') + (s.ok ? '' : ' bad')} title={s.error || s.url || ''}>
                      <span className="us-name">{srcLabel(s.name)}</span>
                      <span className="us-meta">{s.ok ? `${s.version ? 'v' + s.version + ' · ' : ''}${s.ms}ms` : (s.error || '失败')}</span>
                      {s.selected && <span className="us-pick">已选用</span>}
                    </div>
                  ))}
                </div>
                <div className="upd-src-tip">并行探测 公共文件目录 / 镜像 / 直连；以官方直连清单的版本号与 sha256 为权威，镜像清单只有完全一致时才采用并自动选最快下载源（不一致的镜像会被忽略并标记）；升级包逐源校验 sha256，不匹配自动换下一个源。</div>
              </div>
            )}

            <div className="upd-section">
              <div className="upd-sec-t">升级记录 <span className="upd-cnt">{hist.length}</span></div>
              {hist.length ? hist.map((h, i) => (
                <div className="upd-hist" key={i}>
                  <span className="uh-ver">v{h.from} → v{h.to}</span>
                  <span className="uh-time">{fmtTime(h.at)}</span>
                </div>
              )) : <div className="upd-empty">暂无升级记录</div>}
            </div>
          </div>
        )}

        {tab === 'comfy' && (
          <div className="upd-body">
            <div className="upd-banner">
              <div className="upd-b-main">
                <div className="upd-b-title">ComfyUI 版本</div>
                <div className="upd-b-sub">当前 v{ccur || '…'} · 本地已安装 {cvers.length || '…'} 个版本</div>
              </div>
            </div>
            {cmsg && <div className="upd-msg">{cmsg}</div>}
            <div className="upd-section">
              <div className="upd-sec-t">本地已安装版本</div>
              <div className="upd-vlist">
                {cvers.map(v => {
                  const on = v === ccur
                  return (
                    <div key={v} className={'upd-vitem' + (on ? ' active' : '')} onClick={() => switchComfy(v)}>
                      <span>v{v}</span>
                      {on ? <span className="upd-vcur">当前</span> : (cbusy === v ? <span className="upd-vcur">切换中…</span> : <span className="upd-vgo">切换</span>)}
                    </div>
                  )
                })}
                {!cvers.length && <div className="upd-empty">正在获取版本列表…</div>}
              </div>
            </div>

            <div className="upd-section">
              <div className="upd-sec-t">
                官方版本 · 在线升级 <span className="upd-cnt">{official.length}</span>
                <button className="upd-btn mini" onClick={() => loadOfficial(1)} disabled={!!ofBusy || !!cbusy} style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: 11.5 }}>{ofBusy ? '查询中…' : '刷新官方版本'}</button>
              </div>
              {ofErr && <div className="upd-msg">{ofErr}</div>}
              {install && install.state === 'running' && (
                <div className="upd-msg">{install.step || '处理中'}{install.message ? '：' + install.message : ''}</div>
              )}
              <div className="upd-vlist">
                {(ofAll ? official : official.slice(0, 5)).map(it => {
                  const isCur = it.version === ccur || it.current
                  const isInst = it.installed || cvers.includes(it.version)
                  const busy = cbusy === it.version
                  const isNew = cmpVer(it.version, ccur) > 0
                  return (
                    <div key={it.version} className={'upd-vitem upd-ofitem' + (isCur ? ' active' : '')} title={it.notes || ''} onClick={() => pickOfficial(it)}>
                      <span>
                        v{it.version}
                        <em className="upd-vmeta">{String(it.published_at || '').slice(0, 10)}{isNew ? ' · 新版本' : ''}</em>
                      </span>
                      {isCur ? <span className="upd-vcur">当前</span>
                        : busy ? <span className="upd-vcur">处理中…</span>
                          : isInst ? <span className="upd-vgo">切换</span>
                            : <span className="upd-vgo">{isNew ? '在线升级' : '下载并切换'}</span>}
                    </div>
                  )
                })}
                {!official.length && !ofBusy && <div className="upd-empty">{ofErr ? '官方版本获取失败，可点上方刷新重试' : '暂无官方版本'}</div>}
              </div>
              {official.length > 5 && (
                <button className="upd-btn mini upd-more" onClick={() => setOfAll(v => !v)} style={{ width: '100%', marginTop: 6, justifyContent: 'center', textAlign: 'center' }}>
                  {ofAll ? '收起更早版本' : `查看更早版本（还有 ${official.length - 5} 个）`}
                </button>
              )}
              <div className="upd-src-tip">在线升级从 GitHub 官方版本列表查询，下载优先走 gitcode / gitee 镜像（校验提交），失败回退 GitHub 镜像；安装完成后自动进入本地版本列表并切换。</div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
