import React from 'react'

/* 画布并排对比：优先对比选中的图片节点，否则对比画布全部图片（最多 4 张） */
export default function CanvasCompareModal({ nodes, sel, onClose }) {
  const imgs = nodes.filter(n => n.type === 'image' && n.url)
  const picked = imgs.filter(n => sel.includes(n.id))
  const list = (picked.length >= 2 ? picked : imgs).slice(0, 4)
  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-editbox cxe-cmp-box" onMouseDown={e => e.stopPropagation()}>
        <div className="row-between">
          <div className="cxe-edit-t">⇄ 并排对比（{list.length}）</div>
          <button className="cxe-pv-x" style={{ position: 'static' }} onClick={onClose}>✕</button>
        </div>
        <div className="cxe-edit-hint">{picked.length >= 2 ? '对比当前选中的图片节点' : '未选中 2 张以上图片：对比画布中的全部图片节点（最多 4 张），按住 Shift/Ctrl 点选可指定对比对象'}</div>
        {list.length >= 2 ? (
          <div className="cxe-cmp-grid">
            {list.map(n => (
              <div className="cxe-cmp-item" key={n.id}>
                <div className="cxe-cmp-img"><img src={n.url} alt="" /></div>
                <div className="cxe-cmp-meta">
                  <b title={n.name || ''}>{n.name || '图片'}</b>
                  <span>{n.w && n.h ? `${n.w}×${n.h}` : ''}</span>
                  <a href={n.url} target="_blank" rel="noreferrer">新窗口打开 ↗</a>
                </div>
              </div>
            ))}
          </div>
        ) : <div className="upd-empty">画布中至少需要 2 张图片节点才能并排对比。</div>}
      </div>
    </div>
  )
}
