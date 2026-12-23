import React from 'react'

/* 素材库 · 引用所选到项目弹窗 */
export default function AssetQuoteModal(P) {
  const { doQuote, projects, quotePid, sel, setQuoteOpen, setQuotePid } = P
  return (
    <div className="lib-mask" onClick={() => setQuoteOpen(false)}>
      <div className="lib-modal sm" onClick={e => e.stopPropagation()}>
        <div className="lib-modal-head">
          <b>引用所选素材到项目</b>
          <button className="mini-btn" onClick={() => setQuoteOpen(false)}>关闭</button>
        </div>
        <div className="lib-quote-tip">已选 {sel.size} 项素材；引用后在目标项目下生成引用记录，素材原文件保持不变。</div>
        <label className="lib-field">
          <span>选择目标项目</span>
          <select value={quotePid} onChange={e => setQuotePid(e.target.value)}>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="lib-modal-actions">
          <button className="btn small" onClick={() => setQuoteOpen(false)}>取消</button>
          <button className="btn small primary" onClick={doQuote}>确认引用</button>
        </div>
      </div>
    </div>
  )
}
