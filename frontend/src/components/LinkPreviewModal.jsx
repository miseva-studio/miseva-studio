import React, { useState } from 'react'

/* 镜头衔接预览弹层
   - 短剧工作室：传 scopeLabel（只显示当前集），确认/批量操作只影响当前集
   - 项目系统：传 episodes + confirmedScripts，可按集查看与逐集确认；「全部」时保持全项目语义 */
export default function LinkPreviewModal(P) {
  const { segments, linkMap, linkConfirmed, linkBusy, linkTip, onClose, onConfirm, onCycle, onAuto, onSetAll, onRefresh, onParseAssets, inline, scopeLabel, episodes, confirmedScripts } = P
  const [linkFilter, setLinkFilter] = useState('all')
  const [epSel, setEpSel] = useState('')
  const hasEps = Array.isArray(episodes) && episodes.length > 0
  const ep = (hasEps && epSel && episodes.some(e => e.id === epSel)) ? epSel : ''
  const epMeta = ep ? episodes.find(e => e.id === ep) : null
  const scope = scopeLabel || (ep && epMeta ? epMeta.label : '全项目')
  const isEp = !!scopeLabel || !!ep

  const byScript = {}
  for (const s of segments) {
    if (!byScript[s.script_id]) byScript[s.script_id] = []
    byScript[s.script_id].push(s)
  }
  const allEps = hasEps ? episodes.map(e => {
    const list = (byScript[e.id] || []).slice().sort((a, b) => (a.idx || 0) - (b.idx || 0))
    return { ...e, list, count: list.length, confirmed: !!(confirmedScripts && confirmedScripts[e.id]) }
  }) : []
  const srcByScript = {}
  for (const k of Object.keys(byScript)) {
    if (ep && k !== ep) continue
    srcByScript[k] = byScript[k].slice().sort((a, b) => (a.idx || 0) - (b.idx || 0))
  }
  const seq = []
  for (const k of Object.keys(srcByScript)) {
    srcByScript[k].forEach((s, i) => seq.push({ ...s, _first: i === 0 }))
  }
  const eff = (s) => s._first ? '首段' : (linkMap[s.id] || '待处理')
  const counts = { '硬切': 0, '文字承接': 0, '空镜': 0, '尾帧承接': 0, '待处理': 0 }
  for (const s of seq) { if (!s._first) { const t = eff(s); counts[t] = (counts[t] || 0) + 1 } }
  const linked = seq.filter(s => !s._first).length
  const filtered = linkFilter === 'all' ? seq : seq.filter(s => !s._first && eff(s) === linkFilter)
  const firstPending = seq.find(s => !s._first && eff(s) === '待处理') || seq.find(s => !s._first)
  const cls = (t) => t === '硬切' ? 'hard' : t === '文字承接' ? 'text' : t === '空镜' ? 'empty' : t === '尾帧承接' ? 'tail' : t === '首段' ? 'first' : 'pending'

  /* 当前范围的确认状态：按集看 confirmedScripts，工作室 / 全项目看 linkConfirmed */
  const done = ep ? !!(confirmedScripts && confirmedScripts[ep]) : !!linkConfirmed
  const confirmLabel = done
    ? ('✓ ' + (scopeLabel ? scope : (ep ? scope : '全项目')) + '已确认')
    : (isEp ? ('确认' + scope + '衔接') : (hasEps ? '确认全项目衔接' : '确认衔接'))

  return (
    <div className={inline ? 'psys-link-inline' : 'psys-link-mask'} onClick={inline ? undefined : onClose}>
      <div className={'psys-link-panel' + (inline ? ' inline' : '')} onClick={e => e.stopPropagation()}>
        <div className="psys-link-top">
          <div className="psys-link-title">
            <b>镜头衔接预览</b>
            <button className={'psys-link-confirm' + (done ? ' ok' : '')} onClick={() => onConfirm(ep || undefined)}>{confirmLabel}</button>
            <span className="psys-link-tip">{linkBusy === 'auto' ? '' : (linkTip && linkTip.includes('失败') ? linkTip : '')}</span>
          </div>
          {!inline && <button className="psys-link-close" onClick={onClose}>关闭</button>}
        </div>
        {hasEps && (
          <div className="psys-link-epbar">
            <span className="psys-link-epbar-lb">分集</span>
            <div className="psys-link-eptabs">
              <button className={'psys-link-eptab' + (!ep ? ' active' : '')} onClick={() => { setEpSel(''); setLinkFilter('all') }}>
                全部 <em>{Object.keys(byScript).reduce((n, k) => n + byScript[k].length, 0)} 段</em>
              </button>
              {allEps.map(e => {
                const need = e.count > 1
                const st = !e.count ? ' empty' : (need ? (e.confirmed ? ' ok' : ' pend') : ' solo')
                const badge = !e.count ? '未分段' : (need ? (e.confirmed ? '✓ 已确认' : '待确认') : '单段')
                return (
                  <button key={e.id} className={'psys-link-eptab' + (ep === e.id ? ' active' : '') + st} onClick={() => { setEpSel(e.id); setLinkFilter('all') }} title={(e.label || '') + (e.title ? ' · ' + e.title : '') + ' · 点击只查看 / 确认本集'}>
                    {e.label} <em>{e.count} 段</em> <i className="psys-link-epst">{badge}</i>
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <div className="psys-link-bar">
          <div className="psys-link-tabs">
            <button className={'psys-link-tab' + (linkFilter === 'all' ? ' active' : '')} onClick={() => setLinkFilter('all')}>全部 {linked}</button>
            {['硬切', '文字承接', '尾帧承接', '空镜', '待处理'].map(t => (
              <button key={t} className={'psys-link-tab' + (linkFilter === t ? ' active' : '') + ' t-' + cls(t)} onClick={() => setLinkFilter(t)}>{t} {counts[t] || 0}</button>
            ))}
          </div>
          <div className="psys-link-btns">
            <button className={'psys-auto-btn' + (linkBusy === 'auto' ? ' busy' : '')} onClick={() => onAuto(ep || undefined)} disabled={linkBusy === 'auto'} title="调用写作模型判定镜头衔接，未配置时回退规则">{linkBusy === 'auto' ? '大模型判定中…' : '智能重新判定'}</button>
            <button onClick={() => onSetAll('硬切', ep || undefined)}>一键全部硬切</button>
            <button onClick={() => onSetAll('文字承接', ep || undefined)}>一键全部文字承接</button>
            <button onClick={onRefresh}>刷新</button>
          </div>
        </div>
        <div className="psys-link-stat">
          {scope} {seq.length} 段 · 衔接 {linked} · 硬切 {counts['硬切']} · 文字承接 {counts['文字承接']} · 空镜 {counts['空镜']} · 尾帧承接 {counts['尾帧承接']} · 待处理 {counts['待处理']}
        </div>
        <div className="psys-link-hintrow">
          <span>{isEp ? ('批量修改和确认只影响' + scope + '，不会改动其它集的确认。') : (hasEps ? '点击单段只影响所在集的确认；批量操作与确认作用于全部集。' : '批量修改和确认会影响全部集，含跨集衔接。')}</span>
          {firstPending && <span className="psys-link-hl">先出第 {firstPending.idx} 段：{firstPending.title || '未命名'}</span>}
          <span>后面 {Math.max(0, linked - (firstPending ? 1 : 0))} 段可先出片，出片后核对文字衔接。</span>
          <button className="psys-link-next" onClick={onParseAssets}>下一步：去素材页</button>
        </div>
        <div className="psys-link-scroll">
          <div className="psys-link-grid">
            {filtered.map(s => {
              const t = eff(s)
              return (
                <div className="psys-link-cell" key={s.id}>
                  <button className={'psys-link-pill ' + cls(t)} onClick={() => { if (!s._first) onCycle(s.id, s.script_id) }} title={s._first ? '首段·没有衔接' : '点击切换衔接方式（当前：' + t + '）'}>
                    <i /> {t}
                  </button>
                  <div className={'psys-link-card' + (firstPending && s.id === firstPending.id ? ' hl' : '')}>
                    <b>{s.idx}. {s.title || '未命名'}</b>
                    <span>{s.duration || (s.shot_size || '')}</span>
                  </div>
                </div>
              )
            })}
            {!filtered.length && <div className="psys-link-empty">{isEp ? '本集暂无分段，请先在「分段」里完成分段' : '暂无分段，请先在「分段」里完成分段'}</div>}
          </div>
        </div>
      </div>
    </div>
  )
}
