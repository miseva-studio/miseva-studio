import React from 'react'
import { USE_LABEL } from '../hooks/useWorkflows.js'

/* 工作流库 · 左侧列表 */
export default function WorkflowListPanel(P) {
  const { filtered, list, onlyReady, open, q, sel, setOnlyReady, setQ, setUse, use } = P
  return (
    <div className="panel wf-list-panel">
      <div className="row-between"><h2>工作流 <span className="count">{filtered.length}/{list.length}</span></h2></div>
      <div className="wf-filters">
        {[['all', '全部'], ['image', '图片'], ['video', '视频'], ['audio', '音频']].map(([k, v]) => (
          <button key={k} className={'feed-tab' + (use === k ? ' active' : '')} onClick={() => setUse(k)}>{v}</button>
        ))}
        <label className="wf-ready"><input type="checkbox" checked={onlyReady} onChange={e => setOnlyReady(e.target.checked)} /> 仅可运行</label>
      </div>
      <input className="wf-search" placeholder="搜索工作流…" value={q} onChange={e => setQ(e.target.value)} />
      <div className="wf-cards">
        {filtered.map(w => (
          <div key={w.id} className={'wf-card' + (sel && sel.id === w.id ? ' active' : '')} onClick={() => open(w)}>
            <div className="wf-card-top">
              <span className={'wf-use ' + w.use}>{USE_LABEL[w.use] || w.use}</span>
              {w.runnable ? <span className="wf-badge ok">可运行</span> : <span className="wf-badge bad">缺{w.missingNodes.length ? ` ${w.missingNodes.length} 节点` : ''}{w.missingModels.length ? ` ${w.missingModels.length} 模型` : ''}</span>}
              {w.required?.images > 0 && <span className="wf-badge">需{w.required.images}图</span>}
              {w.durationMin ? <span className="wf-badge">{w.durationMin}–{w.durationMax}s</span> : null}
            </div>
            <div className="wf-name">{w.name}</div>
            {w.description && <div className="wf-desc">{w.description}</div>}
          </div>
        ))}
        {!filtered.length && <div className="empty-tip">没有匹配的工作流</div>}
      </div>
    </div>
  )
}
