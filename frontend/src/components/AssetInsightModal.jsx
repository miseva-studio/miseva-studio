import React, { useCallback, useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'

/* 素材库二期 · 资产洞察：变体家族 / 母版视觉描述 / 原文语义证据 / 引用归属（与资产卡、镜头、关键帧、成片、画布联动） */
const KIND_LB = { CHR: '人物', SCN: '场景', PRP: '道具', VFX: '特效', image: '图片', video: '视频', audio: '音频' }

export default function AssetInsightModal({ pid, open, onClose }) {
  const [list, setList] = useState([])
  const [q, setQ] = useState('')
  const [sel, setSel] = useState('')
  const [ins, setIns] = useState(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')

  const loadList = useCallback(async () => {
    try {
      const url = pid ? `/api/assets?project_id=${encodeURIComponent(pid)}` : '/api/assets'
      const r = await get(url)
      setList((r || []).filter(a => a.path))
    } catch (e) { setErr('读取素材失败：' + (e.message || e)) }
  }, [pid])
  const loadInsight = useCallback(async (aid) => {
    if (!aid) { setIns(null); return }
    setBusy('ins'); setErr('')
    try { setIns(await get(`/api/assets/${encodeURIComponent(aid)}/insight`)) }
    catch (e) { setErr('读取资产洞察失败：' + (e.message || e)); setIns(null) }
    setBusy('')
  }, [])
  useEffect(() => { if (open) { loadList() } }, [open, loadList])
  useEffect(() => { if (open && sel) loadInsight(sel) }, [open, sel, loadInsight])
  useEffect(() => {
    if (!open) return
    const h = (e) => { if (e.key === 'Escape') onClose && onClose() }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [open, onClose])
  if (!open) return null

  const act = async (label, fn) => {
    if (busy) return
    setBusy(label)
    try { await fn() } catch (e) { toast('操作失败：' + (e.message || e)); setBusy('') }
  }
  const adopt = (aid) => act('adopt', async () => {
    await post(`/api/assets/${encodeURIComponent(aid)}/adopt`, {})
    toast('已设为家族母版资产'); await loadInsight(sel); setBusy('')
  })
  const linkTo = (masterId) => act('link', async () => {
    await post(`/api/assets/${encodeURIComponent(sel)}/link-variant`, { master_id: masterId || '' })
    toast(masterId ? '已归入该资产家族' : '已脱离家族，成为独立主资产')
    await loadInsight(sel); setBusy('')
  })
  const buildEv = () => act('ev', async () => {
    const r = await post(`/api/assets/${encodeURIComponent(sel)}/evidence`, {})
    toast(`已生成原文证据 ${(r.evidence || []).length} 条与母版描述`)
    await loadInsight(sel); setBusy('')
  })

  const shown = list.filter(a => !q.trim() || String(a.name || '').includes(q.trim())).slice(0, 120)
  const u = (ins && ins.usage) || {}

  return (
    <div className="ai-mask" onClick={onClose}>
      <div className="ai-modal" onClick={e => e.stopPropagation()}>
        <div className="ai-head">
          <div>
            <b>资产洞察 · 变体 / 证据 / 引用</b>
            <span className="ai-sub">变体家族与采用、原文语义证据、母版视觉描述、引用归属（镜头资产卡 / 关键帧 / 成片 / 画布）</span>
          </div>
          <button className="btn small" onClick={onClose}>关闭</button>
        </div>
        <div className="ai-body">
          <aside className="ai-side">
            <input className="ai-search" value={q} onChange={e => setQ(e.target.value)} placeholder="筛选资产名称…" />
            <div className="ai-list">
              {shown.map(a => (
                <div key={a.id} className={'ai-item' + (sel === a.id ? ' on' : '')} onClick={() => setSel(a.id)} title={a.name}>
                  <span className="ai-item-k">{KIND_LB[a.kind] || a.kind || '资产'}</span>
                  <span className="ai-item-n">{a.name || a.id}</span>
                </div>
              ))}
              {!shown.length && <div className="hint">没有资产</div>}
            </div>
          </aside>
          <section className="ai-main">
            {err && <div className="ai-err">{err}</div>}
            {!ins && !err && <div className="hint">{busy === 'ins' ? '读取中…' : '左侧选择一个资产，查看它的变体家族、原文证据与引用归属。'}</div>}
            {ins && (
              <>
                <div className="ai-top">
                  {ins.asset.url ? <img className="ai-thumb" src={ins.asset.url} alt="" /> : null}
                  <div className="ai-top-main">
                    <div className="ai-name">{ins.asset.name || ins.asset.id} <span className="ai-kind">{KIND_LB[ins.asset.kind] || ins.asset.kind}</span>
                      {ins.adopted_id === ins.asset.id && <span className="ai-badge ok">当前母版</span>}
                    </div>
                    <div className="ai-desc">{ins.master_desc || '还没有母版视觉描述：点下方「生成原文证据与母版描述」，只从现有剧本/分镜文本里摘录，不重新写稿。'}</div>
                    <div className="ai-ops">
                      <button className="btn small primary" disabled={!!busy} onClick={buildEv}>{busy === 'ev' ? '生成中…' : '生成原文证据与母版描述'}</button>
                      {ins.adopted_id !== ins.asset.id && <button className="btn small" disabled={!!busy} onClick={() => adopt(ins.asset.id)}>设为家族母版</button>}
                      <button className="btn small" onClick={() => loadInsight(sel)}>刷新</button>
                    </div>
                  </div>
                </div>

                <div className="ai-sec">
                  <div className="ai-sec-t">引用归属 <span className="hint">被引用 {u.total || 0} 处 · 删除前请先解除这些绑定</span></div>
                  <div className="ai-usage">
                    <span className="ai-chip">镜头资产卡 <b>{(u.shots || []).length}</b></span>
                    <span className="ai-chip">关键帧 <b>{u.keyframes || 0}</b></span>
                    <span className="ai-chip">成片版本 <b>{u.takes || 0}</b></span>
                    <span className="ai-chip">画布节点 <b>{u.canvases || 0}</b></span>
                    <span className="ai-chip">变体 <b>{u.variants || 0}</b></span>
                  </div>
                  {(u.shots || []).length > 0 && (
                    <div className="ai-shots">
                      {(u.shots || []).map((x, i) => <span key={i} className="ai-chip">片段 {String(x.idx || '').padStart(2, '0')} {x.title || ''} · {(x.kinds || []).join('/')}</span>)}
                    </div>
                  )}
                </div>

                <div className="ai-sec">
                  <div className="ai-sec-t">变体家族 <span className="hint">同族成员共享一个母版；当前母版：{ins.adopted_id}</span></div>
                  <div className="ai-vars">
                    {(ins.variants || []).map(v => (
                      <div className={'ai-var' + (ins.adopted_id === v.id ? ' on' : '')} key={v.id}>
                        {v.url ? <img src={v.url} alt="" /> : <span className="ai-var-ph">无图</span>}
                        <div className="ai-var-m">
                          <b title={v.name}>{v.name || v.id}</b>
                          <em>{v.is_root ? '家族主资产' : '变体'}{ins.adopted_id === v.id ? ' · 当前母版' : ''}</em>
                          <div className="ai-var-ops">
                            {ins.adopted_id !== v.id && <button className="btn small" disabled={!!busy} onClick={() => adopt(v.id)}>设为母版</button>}
                            {v.id !== ins.asset.id && <button className="btn small" disabled={!!busy} onClick={() => linkTo(v.id === ins.family_root ? '' : v.id)} title={v.id === ins.family_root ? '让当前资产脱离家族' : '把当前资产归入该资产家族'}>{v.id === ins.family_root ? '脱离家族' : '归入对方家族'}</button>}
                          </div>
                        </div>
                      </div>
                    ))}
                    <div className="ai-hint">在资产卡里用「生成变体」创建新变体（沿用当前图，可单独改提示词/重生成）；同一家族在提示词生成、引用与素材选择时可当作同一角色/场景的不同造型。</div>
                  </div>
                </div>

                <div className="ai-sec">
                  <div className="ai-sec-t">原文语义证据 <span className="hint">来自现有剧本 / 分镜文本中的首次出现句，只读摘录</span></div>
                  {(ins.evidence || []).length ? (ins.evidence || []).map((x, i) => (
                    <div className="ai-ev" key={i}>
                      <span className="ai-ev-src">{x.source === 'script' ? '剧本' : '分镜'} · {x.title || ''}</span>
                      <span>{x.quote}</span>
                    </div>
                  )) : <div className="hint">还没有证据：点「生成原文证据与母版描述」按资产名称在当前项目剧本/分镜里定位引文。</div>}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
