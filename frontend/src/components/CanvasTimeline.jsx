import React, { useMemo, useState } from 'react'

const fmt = (s) => {
  s = Math.max(0, Number(s) || 0)
  const m = Math.floor(s / 60), x = Math.floor(s % 60)
  return m + ':' + String(x).padStart(2, '0')
}

/* 画布时间线：按 x 坐标从左到右排序视频 / 音频片段；可排序、静音、预览、删除、拼接导出 */
export default function CanvasTimeline({ nodes, onClose, onReorder, onDelete, onPreview, onExport, onSelect, onFocus }) {
  const clips = useMemo(() => nodes.filter(n => (n.type === 'video' || n.type === 'audio') && n.url).slice().sort((a, b) => (a.x - b.x) || (a.y - b.y)), [nodes])
  const vids = clips.filter(c => c.type === 'video')
  const auds = clips.filter(c => c.type === 'audio')
  const [durs, setDurs] = useState({})
  const [muted, setMuted] = useState({})
  const durOf = (c) => durs[c.id] || 0
  const total = vids.reduce((s, c) => s + durOf(c), 0)
  const maxDur = Math.max(1, ...clips.map(durOf))
  const setDur = (id) => (e) => {
    const d = Number(e.target.duration || 0)
    if (d > 0) setDurs(m => (Math.abs((m[id] || 0) - d) < 0.5 ? m : { ...m, [id]: d }))
  }

  const clipRow = (c, track) => {
    const d = durOf(c)
    const w = Math.max(96, Math.round((d / maxDur) * 420) + 60)
    const mu = !!muted[c.id]
    return (
      <div key={c.id} className={'cxe-tl-clip ' + c.type + (mu ? ' muted' : '')} style={{ width: w }} title={c.name || ''} onClick={() => onSelect && onSelect(c.id)}>
        {c.type === 'video'
          ? <video className="cxe-tl-thumb" src={c.url} muted preload="metadata" onLoadedMetadata={setDur(c.id)} />
          : <span className="cxe-tl-thumb aud">♪<audio src={c.url} preload="metadata" onLoadedMetadata={setDur(c.id)} /></span>}
        <div className="cxe-tl-meta">
          <b>{c.name || (c.type === 'video' ? '视频' : '音频')}</b>
          <em>{fmt(d)}{mu ? ' · 已静音' : ''}</em>
        </div>
        <div className="cxe-tl-btns">
          <button title="前移一位" onClick={(e) => { e.stopPropagation(); onReorder(c.id, -1, track) }}>◀</button>
          <button title="后移一位" onClick={(e) => { e.stopPropagation(); onReorder(c.id, 1, track) }}>▶</button>
          <button className={mu ? 'on' : ''} title={mu ? '取消静音' : '静音'} onClick={(e) => { e.stopPropagation(); setMuted(m => ({ ...m, [c.id]: !m[c.id] })) }}>{mu ? '🔇' : '🔊'}</button>
          <button title="预览" onClick={(e) => { e.stopPropagation(); onPreview && onPreview(c.url, c.type) }}>⛶</button>
          <button className="danger" title="删除片段" onClick={(e) => { e.stopPropagation(); onDelete && onDelete(c.id) }}>✕</button>
        </div>
      </div>
    )
  }

  return (
    <div className="cxe-timeline" onMouseDown={e => e.stopPropagation()}>
      <div className="cxe-tl-head">
        <b>▦ 时间线</b>
        <span className="cxe-tl-sum">{vids.length} 视频 · {auds.length} 音频 · 视频轨总时长 {fmt(total)}</span>
        <span className="cxe-gp-spacer" />
        <button className="cvs-back" disabled={!vids.length} title="按时间线从左到右拼接全部视频片段并导出" onClick={() => onExport && onExport(vids.map(v => v.url))}>🎞 拼接导出</button>
        <button className="cvs-back" onClick={onClose}>收起</button>
      </div>
      {!clips.length ? (
        <div className="cxe-tl-empty">时间线还是空的：先在画布上生成视频或音频节点，它们会按从左到右的顺序出现在这里。</div>
      ) : (
        <div className="cxe-tl-body">
          <div className="cxe-tl-track">
            <span className="cxe-tl-lb">视频轨</span>
            <div className="cxe-tl-lane">
              {vids.length ? vids.map(c => clipRow(c, 'video')) : <span className="cxe-tl-none">暂无视频片段</span>}
            </div>
          </div>
          <div className="cxe-tl-track">
            <span className="cxe-tl-lb">音频轨</span>
            <div className="cxe-tl-lane">
              {auds.length ? auds.map(c => clipRow(c, 'audio')) : <span className="cxe-tl-none">暂无音频片段（配乐 / 音效节点会出现在这里）</span>}
            </div>
          </div>
          <div className="cxe-tl-foot">片段顺序按画布 x 坐标从左到右；用 ◀ ▶ 调整顺序，拼接导出使用视频轨。</div>
        </div>
      )}
    </div>
  )
}
