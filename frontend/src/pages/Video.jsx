import React, { useEffect, useState } from 'react'
import { get } from '../api.js'

export default function Video() {
  const [list, setList] = useState([])
  const [err, setErr] = useState('')
  useEffect(() => { get('/api/workflows').then(l => setList(l.filter(w => w.use === 'video'))).catch(e => setErr(e.message)) }, [])
  const open = (id) => { location.hash = '#/workflows?use=video&select=' + id }
  const ready = list.filter(w => w.runnable).length
  return (
    <div className="page">
      <div className="row-between">
        <h2>视频工坊 <span className="count">{list.length} 套 · 可运行 {ready}</span></h2>
        <span className="hint">点击卡片进入运行页面；不可运行的需要先补自定义节点</span>
      </div>
      {err && <div className="err-line">{err}</div>}
      <div className="wf-grid">
        {list.map(w => (
          <div className="wf-card" key={w.id} onClick={() => open(w.id)}>
            <div className="wf-card-top">
              <span className="wf-use video">视频</span>
              {w.runnable ? <span className="wf-badge ok">可运行</span> : <span className="wf-badge bad">缺 {w.missingNodes.length} 节点</span>}
              {w.required?.images > 0 && <span className="wf-badge">需{w.required.images}图</span>}
              {w.durationMin ? <span className="wf-badge">{w.durationMin}–{w.durationMax}s</span> : null}
            </div>
            <div className="wf-name">{w.name}</div>
            {w.description && <div className="wf-desc">{w.description}</div>}
          </div>
        ))}
        {!list.length && <div className="empty-tip">暂无视频工作流</div>}
      </div>
    </div>
  )
}
