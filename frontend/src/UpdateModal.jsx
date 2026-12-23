import React, { useEffect, useState } from 'react'
import { uiConfirm, uiPrompt, uiAlert } from './ui.js'
import { get, post } from './api.js'

const fmtTime = (ms) => {
  try {
    const d = new Date(ms); const p = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch (e) { return '' }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

export default function UpdateModal({ open, onClose, upd, setUpd, settings, reloadSettings }) {
  const [tab, setTab] = useState('app')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [manifest, setManifest] = useState('')
  const [advOpen, setAdvOpen] = useState(false)
  const [cvers, setCvers] = useState([])
  const [ccur, setCcur] = useState('')
  const [cbusy, setCbusy] = useState('')
  const [cmsg, setCmsg] = useState('')
  const [pos, setPos] = useState({ left: 14, bottom: 78 })

  useEffect(() => {
    if (!open) return
    setMsg(''); setBusy(''); setTab('app'); setAdvOpen(false); setCmsg(''); setCbusy('')
    setManifest((settings && settings.app && settings.app.update_manifest) || '')
  }, [open])

  useEffect(() => {
    if (!open || tab !== 'comfy') return
    get('/api/system/status').then(d => setCcur((d && d.comfy && d.comfy.version) || '')).catch(() => {})
    get('/api/comfy/versions').then(d => setCvers((d && d.versions) || [])).catch(() => setCvers([]))
  }, [open, tab])

  useEffect(() => {
    if (!open) return
    const place = () => {
      const b = document.querySelector('.sb-ver-btn') || document.querySelector('.tb-ver-btn')
      if (b) {
        const r = b.getBoundingClientRect()
        if (b.classList.contains('sb-ver-btn') || r.top > window.innerHeight / 2) {
          // 底栏版本按钮：弹窗向左对齐、贴在按钮上方展开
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

  const check = async () => {
    if (busy) return
    setBusy('check'); setMsg('')
    try { const d = await get('/api/update/check'); setUpd(d) } catch (e) { setMsg('检查失败：' + e.message) }
    setBusy('')
  }
  const apply = async () => {
    if (busy || !hasUpd) return
    if (!(await uiConfirm(`升级到 v${upd.latest}？升级完成后服务会自动重启。`))) return
    setBusy('apply'); setMsg('正在下载升级包并安装…')
    try {
      await post('/api/update/apply', {})
      setMsg('升级完成，服务正在重启…')
      await sleep(1800)
      for (let i = 0; i < 90; i++) {
        await sleep(1000)
        try { const r = await fetch('/api/health', { cache: 'no-store' }); if (r.ok) break } catch (e) {}
      }
      location.reload()
    } catch (e) { setMsg('升级失败：' + e.message); setBusy('') }
  }
  const saveManifest = async () => {
    if (busy) return
    setBusy('save')
    try {
      const appCfg = { ...((settings && settings.app) || {}), update_manifest: manifest.trim() }
      await post('/api/settings/app', appCfg)
      if (reloadSettings) await reloadSettings()
      const d = await get('/api/update/check')
      setUpd(d)
      setMsg(manifest.trim() ? '更新源已保存' : '已清空更新源')
    } catch (e) { setMsg('保存失败：' + e.message) }
    setBusy('')
  }
  const switchComfy = async (v) => {
    if (cbusy || v === ccur) return
    if (!(await uiConfirm(`切换到 ComfyUI v${v}？将安装依赖并重启 ComfyUI。`))) return
    setCbusy(v); setCmsg(`正在切换到 v${v}，安装依赖并重启 ComfyUI…`)
    try {
      await post('/api/comfy/switch', { version: v })
      for (let i = 0; i < 200; i++) {
        await sleep(1500)
        try {
          const d = await get('/api/system/status')
          if (d.comfy && d.comfy.switching) continue
          if (d.comfy && (d.comfy.switch_state === 'rolled_back' || d.comfy.switch_state === 'failed')) { setCmsg('切换未生效，已回滚或失败'); break }
          if (d.comfy && d.comfy.online && d.comfy.version === v) { setCcur(v); setCmsg('已切换到 v' + v); break }
        } catch (e) {}
      }
    } catch (e) { setCmsg('切换失败：' + e.message) }
    setCbusy('')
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
                <div className="upd-b-sub" title={hasUpd ? `升级包已就绪 · v${upd.latest}` : (upd && upd.error ? upd.error : `当前 v${cur}，暂无可用更新`)}>
                  {hasUpd ? `升级包已就绪 · v${upd.latest}` : (upd && upd.error ? upd.error : `当前 v${cur}，暂无可用更新`)}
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

            <div className="upd-section">
              <div className="upd-sec-t">升级记录 <span className="upd-cnt">{hist.length}</span></div>
              {hist.length ? hist.map((h, i) => (
                <div className="upd-hist" key={i}>
                  <span className="uh-ver">v{h.from} → v{h.to}</span>
                  <span className="uh-time">{fmtTime(h.at)}</span>
                </div>
              )) : <div className="upd-empty">暂无升级记录</div>}
            </div>

            <div className="upd-adv">
              <button className="upd-adv-t" onClick={() => setAdvOpen(v => !v)}>高级设置 {advOpen ? '▴' : '▾'}</button>
              {advOpen && (
                <div className="upd-adv-body">
                  <label>更新源（manifest URL）</label>
                  <div className="upd-adv-row">
                    <input value={manifest} onChange={e => setManifest(e.target.value)} placeholder="https://你的存储/update-manifest.json" />
                    <button className="upd-btn" onClick={saveManifest} disabled={!!busy}>{busy === 'save' ? '保存中…' : '保存并检查'}</button>
                  </div>
                  <div className="upd-hint">{'manifest 格式：{"version":"0.2.0","title":"更新标题","notes":"更新说明","url":"升级包 .tar.gz 地址（解压到 /opt/aistudio）","sha256":"可选校验"}'}</div>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'comfy' && (
          <div className="upd-body">
            <div className="upd-banner">
              <div className="upd-b-main">
                <div className="upd-b-title">ComfyUI 版本</div>
                <div className="upd-b-sub">当前 v{ccur || '…'} · 镜像内置 {cvers.length || '…'} 个版本</div>
              </div>
            </div>
            {cmsg && <div className="upd-msg">{cmsg}</div>}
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
        )}
      </div>
    </div>
  )
}