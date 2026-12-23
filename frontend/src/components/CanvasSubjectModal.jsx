import React, { useEffect, useState } from 'react'
import { get } from '../api.js'

const TABS = ['全部', '角色', '场景', '道具', '产品', '风格', '其他']

/* 主体节点弹层：
   import  → 导入主体（分类 / 搜索 / 已选素材 / 确认）
   gen     → 创建你的专属角色（上传参考图 + 描述 + 生成）
   assets  → 从资产库选择
   canvas  → 从画布选择 */
export default function CanvasSubjectModal({ mode, node, items, canvasNodes, onPick, onClose, onGenerate }) {
  const [tab, setTab] = useState('全部')
  const [kw, setKw] = useState('')
  const [sel, setSel] = useState(null)
  const [assets, setAssets] = useState(null)
  const [prompt, setPrompt] = useState('')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    setTab('全部'); setKw(''); setSel(null); setErr('')
    if (mode === 'assets') {
      get('/api/assets').then(list => setAssets((list || []).filter(x => (x.kind || 'image') === 'image').slice(0, 80))).catch(() => setAssets([]))
    }
  }, [mode, node && node.id])

  if (!node) return null

  const pickFile = (f) => {
    if (!f) return
    const fr = new FileReader()
    fr.onload = () => setRef(String(fr.result || ''))
    fr.readAsDataURL(f)
  }

  if (mode === 'gen') {
    const submit = async () => {
      const p = prompt.trim()
      if (!p && !ref) { setErr('请上传参考图或输入描述'); return }
      setBusy(true); setErr('')
      try { await onGenerate(p, ref) } catch (e) { setErr(e.message || String(e)) }
      setBusy(false)
    }
    return (
      <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
        <div className="cxe-char-box" onMouseDown={e => e.stopPropagation()}>
          <button className="cxe-cinema-x cxe-char-x" onClick={onClose} title="关闭">×</button>
          <div className="cxe-char-ic">
            <svg viewBox="0 0 24 24" width="46" height="46" fill="currentColor" aria-hidden="true"><circle cx="12" cy="4.5" r="2.2" /><path d="M12 8c-2.4 0-4.3 1.4-4.9 3.6l-1 4 1.9.5.9-3.2v3.3h1.9v6h2.4v-6h1.9v-3.3l.9 3.2 1.9-.5-1-4C16.3 9.4 14.4 8 12 8z" /></svg>
          </div>
          <div className="cxe-char-t">创建你的专属角色</div>
          <div className="cxe-char-s">主体：{node.name || '主体'}</div>
          <div className="cxe-char-card" onMouseDown={e => e.stopPropagation()}>
            <div className="cxe-char-top">
              <label className="cxe-gp-plus cxe-char-plus" title="上传参考图">
                {ref ? <img src={ref} alt="" /> : '＋'}
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { pickFile(e.target.files && e.target.files[0]); e.target.value = '' }} />
              </label>
            </div>
            <textarea className="cxe-char-ta" rows={3} value={prompt} onChange={e => setPrompt(e.target.value)}
              placeholder="上传参考图、输入文字或 @ 主体，描述你想生成的图片"
              onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() }} />
            <div className="cxe-char-bottom">
              {err && <span className="cxe-char-err">{err}</span>}
              <span className="cxe-gp-chip cxe-char-chip">2K ▾</span>
              <span className="cxe-gp-spacer" />
              <button className="cxe-gp-send" disabled={busy} onClick={submit} title="生成">{busy ? <span className="cxe-spin" /> : '↑'}</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  /* 列表型：import / assets / canvas */
  const source = mode === 'import' ? (items || []) : mode === 'canvas' ? (canvasNodes || []).filter(n => n.type === 'image' && n.url).map(n => ({ id: n.id, name: n.name || '画布图片', thumb: n.url, kind: '其他' })) : (assets || []).map(a => ({ id: a.id, name: a.prompt || a.name || '素材', thumb: a.url, kind: '其他' }))
  const filtered = source.filter(it => {
    if (mode === 'import' && tab !== '全部' && (it.kind || '角色') !== tab) return false
    if (kw.trim() && !((it.name || '').toLowerCase().includes(kw.trim().toLowerCase()))) return false
    return true
  })

  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-subjbox" onMouseDown={e => e.stopPropagation()}>
        <div className="cxe-subj-head">
          <div className="cxe-subj-h-t">{mode === 'import' ? '主体' : mode === 'assets' ? '资产库' : '从画布选择'}</div>
          <button className="cxe-cinema-x" onClick={onClose} title="关闭">×</button>
        </div>
        {mode === 'import' && (
          <div className="cxe-subj-bar">
            <div className="cxe-subj-tabs">
              {TABS.map(t => <button key={t} className={'cxe-subj-tab' + (tab === t ? ' on' : '')} onClick={() => setTab(t)}>{t}</button>)}
            </div>
            <div className="cxe-subj-search">
              <span>⌕</span>
              <input value={kw} onChange={e => setKw(e.target.value)} placeholder="搜索" />
            </div>
          </div>
        )}
        <div className="cxe-subj-body">
          {mode === 'assets' && assets === null && <div className="cxe-subj-empty">正在读取资产库…</div>}
          {!(mode === 'assets' && assets === null) && !filtered.length && <div className="cxe-subj-empty">{mode === 'import' ? '没有可用主体' : '暂时没有可选素材'}</div>}
          {filtered.length > 0 && (
            <div className="cxe-subj-grid">
              {filtered.map(it => (
                <button key={it.id} className={'cxe-subj-item' + (sel && sel.id === it.id ? ' on' : '')} onClick={() => setSel(it)} title={it.name}>
                  <div className="cxe-subj-thumb-wrap">{it.thumb ? <img src={it.thumb} alt="" /> : <span>◌</span>}</div>
                  <div className="cxe-subj-item-t">{it.name || '未命名'}</div>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="cxe-subj-foot">
          <span className="cxe-subj-count">已选择 {(sel ? 1 : 0)} 个素材</span>
          <div className="cxe-gp-spacer" />
          <button className="cxe-subj-cancel" onClick={onClose}>取消</button>
          <button className="cxe-subj-ok" disabled={!sel} onClick={() => { if (sel) onPick(sel) }}>确认</button>
        </div>
      </div>
    </div>
  )
}
